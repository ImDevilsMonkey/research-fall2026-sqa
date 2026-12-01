'use strict';

const path = require('path');
const fs = require('fs');
const os = require('os');
const { Worker } = require('worker_threads');
const { analyzeFiles } = require('./analyze');
const { bundle, stop } = require('./bundle');
const { needsDom } = require('./dom');

function parseArgs(argv) {
  const o = { jobs: 2, numRuns: 100, timeLimit: 6000, perCall: 2500, hardTimeout: 30000 };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    const v = argv[i + 1];
    if (a === '--repo') o.repo = path.resolve(v), i++;
    else if (a === '--files') o.files = v, i++;
    else if (a === '--out') o.out = v, i++;
    else if (a === '--jobs') o.jobs = +v, i++;
    else if (a === '--num-runs') o.numRuns = +v, i++;
    else if (a === '--time-limit') o.timeLimit = +v, i++;
    else if (a === '--per-call') o.perCall = +v, i++;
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
    const w = new Worker(path.join(__dirname, 'fc-worker.js'), { workerData: data, stdout: true, stderr: true, resourceLimits: { maxOldGenerationSizeMb: 768 } });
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
      const oom = e && (e.code === 'ERR_WORKER_OUT_OF_MEMORY' || /out of memory/i.test(String(e.message)));
      resolve({ phase: oom ? 'oom' : 'crash', error: { name: e && e.name, message: String(e && e.message) } });
    });
    w.on('exit', () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ phase: 'crash', error: { name: 'WorkerExit', message: 'worker exited without result' } });
    });
  });
}

function activationImport(file, entry) {
  if (!entry || path.resolve(file) === path.resolve(entry)) return '';
  return '\nimport * as __fchAct from ' + JSON.stringify(entry.split(path.sep).join('/')) + ';\nexport { __fchAct };';
}

function appendixFor(c, file, entry) {
  const act = activationImport(file, entry);
  if (c.kind === 'default-function') return (c.localName ? 'export { ' + c.localName + ' as __fcTarget };' : '') + act;
  return 'export { ' + c.localName + ' as __fcTarget };' + act;
}

function slim(c) {
  return {
    name: c.name,
    className: c.className,
    kind: c.kind,
    line: c.line,
    exported: c.exported,
    isAsync: c.isAsync,
    params: c.params.map((p) => ({ name: p.name, typeText: p.typeText, optional: p.optional, rest: p.rest })),
    retText: c.ret.text,
  };
}

async function main() {
  const o = parseArgs(process.argv);
  const files = JSON.parse(fs.readFileSync(o.files, 'utf8'));
  const sandbox = o.sandbox || fs.mkdtempSync(path.join(os.tmpdir(), 'fch-t3-'));
  fs.mkdirSync(sandbox, { recursive: true });
  const out = fs.createWriteStream(o.out, { flags: 'w' });
  const write = (rec) => out.write(JSON.stringify(rec) + '\n');
  const t0 = Date.now();
  const analysis = analyzeFiles(files, o.repo);
  process.stderr.write('analysis ' + files.length + ' files in ' + (Date.now() - t0) + ' ms\n');
  let idx = 0;
  let tested = 0;
  let failed = 0;
  async function one(file, n) {
    const rel = path.relative(o.repo, file).split(path.sep).join('/');
    const a = analysis.get(file) || { error: 'not analyzed' };
    if (a.error) return write({ rel, status: 'skipped', reason: a.error });
    if (!a.candidates || a.candidates.length === 0) return write({ rel, status: 'skipped', reason: 'no top-level function or class method in file' });
    if (a.exportEq) return write({ rel, status: 'skipped', reason: 'file uses export = (CommonJS export assignment)' });
    let lastReason = '';
    for (const c of a.candidates) {
      let b = await bundle(file, appendixFor(c, file, o.activate));
      if (!b.ok && o.activate) b = await bundle(file, appendixFor(c, file, null));
      if (!b.ok) return write({ rel, status: 'skipped', reason: 'bundle failed: ' + b.error, candidate: slim(c) });
      const tmp = path.join(path.dirname(file), '.fch_t3_' + process.pid + '_' + n + '.cjs');
      fs.writeFileSync(tmp, b.code);
      let r;
      const data = {
        bundle: tmp,
        sourceFile: file,
        candidate: c,
        strictNull: a.strictNull,
        numRuns: o.numRuns,
        timeLimitMs: o.timeLimit,
        perCallMs: o.perCall,
        seed: hash(rel + '#' + c.name) % 2147483647,
        sandboxDir: path.join(sandbox, String(n)),
        literals: a.literals || [],
        selfActivate: !!o.activate && path.resolve(file) === path.resolve(o.activate),
        dom: false,
      };
      try {
        r = await runWorker(data, o.hardTimeout);
        const msg = r && r.error ? r.error.name + ': ' + r.error.message : '';
        if ((r.phase === 'load' || (r.phase === 'done' && r.failed)) && needsDom(msg)) {
          data.dom = true;
          r = await runWorker(data, o.hardTimeout);
          r.dom = true;
        }
      } finally {
        try {
          fs.unlinkSync(tmp);
        } catch (e) {}
      }
      if (r.phase === 'target') {
        lastReason = r.error.message;
        continue;
      }
      if (r.phase === 'load') return write({ rel, status: 'skipped', reason: 'module load failed: ' + r.error.name + ': ' + String(r.error.message).split('\n')[0].slice(0, 200), candidate: slim(c), result: r });
      if (r.phase === 'crash') return write({ rel, status: 'skipped', reason: 'harness crash: ' + String(r.error && r.error.message).slice(0, 200), candidate: slim(c) });
      if (r.phase === 'done' && (r.tooManySkips || r.numRuns === 0)) return write({ rel, status: 'skipped', reason: 'inconclusive: every generated input reached a sandboxed side effect (' + (r.blocked || []).join(', ') + ')', candidate: slim(c), result: r });
      tested++;
      if (r.phase !== 'done' || r.failed) failed++;
      return write({ rel, status: 'tested', isModule: a.isModule, candidate: slim(c), result: r });
    }
    return write({ rel, status: 'skipped', reason: 'target not reachable: ' + lastReason });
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
            write({ rel: path.relative(o.repo, f).split(path.sep).join('/'), status: 'skipped', reason: 'harness error: ' + String(e && e.message).split('\n')[0] });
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
  process.stderr.write('tested ' + tested + ' failed ' + failed + ' of ' + files.length + ' in ' + Math.round((Date.now() - t0) / 1000) + ' s\n');
}

main().catch((e) => {
  process.stderr.write('fatal: ' + (e && e.stack) + '\n');
  process.exit(1);
});
