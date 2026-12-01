'use strict';

const path = require('path');
const fs = require('fs');
const os = require('os');
const { Worker } = require('worker_threads');
const { analyzeRaceFiles } = require('./race-analyze');
const { bundle, stop } = require('./bundle');
const { needsDom } = require('./dom');

function parseArgs(argv) {
  const o = { jobs: 2, numRuns: 40, timeLimit: 8000, perCall: 1500, perRun: 2500, hardTimeout: 40000 };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    const v = argv[i + 1];
    if (a === '--repo') o.repo = path.resolve(v), i++;
    else if (a === '--files') o.files = v, i++;
    else if (a === '--out') o.out = v, i++;
    else if (a === '--jobs') o.jobs = +v, i++;
    else if (a === '--num-runs') o.numRuns = +v, i++;
    else if (a === '--time-limit') o.timeLimit = +v, i++;
    else if (a === '--hard-timeout') o.hardTimeout = +v, i++;
    else if (a === '--sandbox') o.sandbox = v, i++;
    else if (a === '--activate') o.activate = path.resolve(v), i++;
  }
  return o;
}

function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function runWorker(data, hardTimeout) {
  return new Promise((resolve) => {
    let done = false;
    const w = new Worker(path.join(__dirname, 'race-worker.js'), { workerData: data, stdout: true, stderr: true, resourceLimits: { maxOldGenerationSizeMb: 768 } });
    w.stdout.resume();
    w.stderr.resume();
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      w.terminate();
      resolve({ phase: 'hang', ms: hardTimeout });
    }, hardTimeout);
    w.on('message', (m) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(m);
      w.terminate();
    });
    w.on('error', (e) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ phase: 'crash', error: { name: e && e.name, message: String(e && e.message) } });
    });
    w.on('exit', () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ phase: 'crash', error: { name: 'WorkerExit', message: 'worker exited without result' } });
    });
  });
}

function makeTransform(c) {
  return (src) => {
    let text = src.charCodeAt(0) === 0xfeff ? src.slice(1) : src;
    for (const a of c.awaits) {
      if (text.slice(a.start, a.start + a.text.length) !== a.text) throw new Error('source offsets mismatch');
    }
    const edits = [];
    c.awaits.forEach((a, i) => {
      edits.push({ pos: a.start, text: 'globalThis.__fchAwait((', order: 1 });
      edits.push({ pos: a.end, text: '), ' + i + ')', order: 0 });
    });
    edits.sort((x, y) => y.pos - x.pos || x.order - y.order);
    for (const e of edits) text = text.slice(0, e.pos) + e.text + text.slice(e.pos);
    return text;
  };
}

function appendix(c, file, entry) {
  const parts = ['export { ' + c.localName + ' as __fcTarget };'];
  if (entry && path.resolve(file) !== path.resolve(entry)) parts.push('import * as __fchAct from ' + JSON.stringify(entry.split(path.sep).join('/')) + ';', 'export { __fchAct };');
  for (const k of c.moduleKeys || []) parts.push('export { ' + k + ' as __fchState_' + k + ' };');
  return parts.join('\n');
}

function slim(c) {
  return { name: c.name, className: c.className, kind: c.kind, line: c.line, keys: c.keys, windows: c.windows };
}

async function main() {
  const o = parseArgs(process.argv);
  const files = JSON.parse(fs.readFileSync(o.files, 'utf8'));
  const sandbox = o.sandbox || fs.mkdtempSync(path.join(os.tmpdir(), 'fch-t4-'));
  fs.mkdirSync(sandbox, { recursive: true });
  const out = fs.createWriteStream(o.out, { flags: 'w' });
  const write = (rec) => out.write(JSON.stringify(rec) + '\n');
  const t0 = Date.now();
  const analysis = analyzeRaceFiles(files, o.repo);
  process.stderr.write('race analysis ' + files.length + ' files in ' + (Date.now() - t0) + ' ms\n');
  let idx = 0;
  let confirmed = 0;
  async function one(file, n) {
    const rel = path.relative(o.repo, file).split(path.sep).join('/');
    const a = analysis.get(file) || { error: 'not analyzed' };
    if (a.error) return write({ rel, status: 'error', reason: a.error });
    if (!a.candidates || a.candidates.length === 0) return write({ rel, status: 'no-candidate', asyncFunctions: a.asyncFunctions || 0 });
    if (a.exportEq) return write({ rel, status: 'error', reason: 'file uses export = (CommonJS export assignment)', asyncFunctions: a.asyncFunctions });
    const results = [];
    for (const c of a.candidates) {
      let b;
      try {
        b = await bundle(file, appendix(c, file, o.activate), makeTransform(c));
        if (!b.ok && o.activate) b = await bundle(file, appendix(c, file, null), makeTransform(c));
      } catch (e) {
        b = { ok: false, error: String(e && e.message) };
      }
      if (!b.ok) {
        results.push({ candidate: slim(c), phase: 'bundle', error: b.error });
        continue;
      }
      const tmp = path.join(path.dirname(file), '.fch_t4_' + process.pid + '_' + n + '.cjs');
      fs.writeFileSync(tmp, b.code);
      let r;
      const data = {
        bundle: tmp,
        sourceFile: file,
        candidate: c,
        numRuns: o.numRuns,
        timeLimitMs: o.timeLimit,
        perCallMs: o.perCall,
        perRunMs: o.perRun,
        seed: hash(rel + '#' + c.name) % 2147483647,
        sandboxDir: path.join(sandbox, String(n)),
        literals: a.literals || [],
        dom: false,
      };
      try {
        r = await runWorker(data, o.hardTimeout);
        if (r.phase === 'load' && needsDom(r.error && r.error.name + ': ' + r.error.message)) {
          data.dom = true;
          r = await runWorker(data, o.hardTimeout);
          r.dom = true;
        }
      } finally {
        try {
          fs.unlinkSync(tmp);
        } catch (e) {}
      }
      if (r.phase === 'done' && r.consequences) confirmed++;
      results.push(Object.assign({ candidate: slim(c) }, r));
      if (r.phase === 'load') break;
    }
    write({ rel, status: 'analyzed', asyncFunctions: a.asyncFunctions, totalCandidates: a.totalCandidates, results });
  }
  const queue = files.slice();
  const workers = [];
  for (let j = 0; j < Math.max(1, o.jobs); j++) {
    workers.push(
      (async () => {
        while (queue.length) {
          const f = queue.shift();
          const n = idx++;
          try {
            await one(f, n);
          } catch (e) {
            write({ rel: path.relative(o.repo, f).split(path.sep).join('/'), status: 'error', reason: 'harness error: ' + String(e && e.message).split('\n')[0] });
          }
        }
      })(),
    );
  }
  await Promise.all(workers);
  await stop();
  await new Promise((r) => out.end(r));
  try {
    fs.rmSync(sandbox, { recursive: true, force: true });
  } catch (e) {}
  process.stderr.write('confirmed races ' + confirmed + ' in ' + files.length + ' files, ' + Math.round((Date.now() - t0) / 1000) + ' s\n');
}

main().catch((e) => {
  process.stderr.write('fatal: ' + (e && e.stack) + '\n');
  process.exit(1);
});
