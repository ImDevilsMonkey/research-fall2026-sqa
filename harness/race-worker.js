'use strict';

const { parentPort, workerData } = require('worker_threads');
const runtime = require('./runtime');

runtime.install({ mockMissing: true, sandboxDir: workerData.sandboxDir });
for (const k of ['log', 'info', 'warn', 'error', 'debug', 'trace', 'dir', 'dirxml', 'table', 'group', 'groupCollapsed', 'groupEnd', 'time', 'timeEnd', 'timeLog', 'count', 'countReset', 'assert']) {
  console[k] = () => {};
}
process.stdout.write = () => true;
process.stderr.write = () => true;
if (workerData.dom) require('./dom').installDom();
try {
  process.setSourceMapsEnabled(true);
} catch (e) {}

for (const g of ['describe', 'it', 'suite', 'test', 'before', 'after', 'beforeEach', 'afterEach', 'setup', 'teardown', 'suiteSetup', 'suiteTeardown', 'beforeAll', 'afterAll']) {
  if (typeof globalThis[g] === 'undefined') globalThis[g] = function () {};
}

const fc = require('fast-check');
const A = require('./arbitraries');
A.setStringPool(workerData.literals || []);
const { makeMock, isMock } = require('./mock');
const { show, errorInfo } = require('./util');

process.on('unhandledRejection', () => {});
process.on('uncaughtException', () => {});

const w = workerData;
const c = w.candidate;

globalThis.__fchAwait = async function (v, site) {
  const st = globalThis.__fchState;
  if (st) st.counts[site] = (st.counts[site] || 0) + 1;
  let r;
  let err;
  let ok = true;
  try {
    r = await v;
  } catch (x) {
    ok = false;
    err = x;
  }
  if (st && st.sched) await st.sched.schedule(Promise.resolve(site), 'await@L' + (c.awaits[site] ? c.awaits[site].line : '?'));
  if (!ok) throw err;
  return r;
};

class RaceDetected extends Error {
  constructor(consequences) {
    super(consequences.map((x) => x.text).join('; '));
    this.name = 'RaceDetected';
    this.consequences = consequences;
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function withTimeout(p, ms) {
  let t;
  return Promise.race([
    p.finally(() => clearTimeout(t)),
    new Promise((res, rej) => {
      t = setTimeout(() => rej(Object.assign(new Error('call did not settle within ' + ms + ' ms'), { name: 'AsyncTimeout' })), ms);
    }),
  ]);
}

let cachedModule = null;
let activated = false;
let activation = 'not available';

async function activateOnce(mod) {
  if (activated) return;
  activated = true;
  const act = mod.__fchAct;
  const fn = act && (typeof act.activate === 'function' ? act.activate : act.default && typeof act.default.activate === 'function' ? act.default.activate : null);
  if (!fn) return;
  try {
    await withTimeout(Promise.resolve().then(() => fn(require('vscode').makeExtensionContext())), 4000);
    activation = 'activated';
  } catch (e) {
    activation = 'activate() failed: ' + sig(e).slice(0, 120);
  }
}

function loadModule() {
  const id = require.resolve(w.bundle);
  if (c.kind === 'method' && cachedModule) return cachedModule;
  delete require.cache[id];
  cachedModule = require(id);
  return cachedModule;
}

let instanceMode = '';
let builderIndex = -1;
let ctorArgs = [];

function construct(C) {
  const builders = [
    () => new C(...ctorArgs),
    () => new C(...(c.ctorParams || []).map((p, i) => makeMock('ctorArg' + i))),
    () => Object.create(C.prototype),
  ];
  const modes = ['constructor(generated args)', 'constructor(mock args)', 'prototype (constructor bypassed)'];
  if (builderIndex >= 0) {
    try {
      return builders[builderIndex]();
    } catch (e) {
      return Object.create(C.prototype);
    }
  }
  for (let i = 0; i < builders.length; i++) {
    try {
      const inst = builders[i]();
      if (inst && typeof inst[c.name] === 'function') {
        builderIndex = i;
        instanceMode = modes[i];
        return inst;
      }
    } catch (e) {}
  }
  return null;
}

function subject(mod) {
  const T = mod.__fcTarget;
  if (c.kind === 'function') {
    if (typeof T !== 'function') return null;
    return { call: (args) => T(...args), snap: () => snapModule(mod) };
  }
  if (c.kind === 'static') {
    if (!T || typeof T[c.name] !== 'function') return null;
    return { call: (args) => T[c.name](...args), snap: () => Object.assign(snapModule(mod), snapKeys(T, 'static.')) };
  }
  if (typeof T !== 'function') return null;
  const inst = construct(T);
  if (!inst) return null;
  return { call: (args) => inst[c.name](...args), snap: () => Object.assign(snapModule(mod), snapKeys(inst, 'this.')) };
}

function snapKeys(obj, prefix) {
  const out = {};
  for (const k of c.keys) {
    if (!k.startsWith(prefix)) continue;
    const name = k.slice(prefix.length);
    let v;
    try {
      v = obj[name];
    } catch (e) {
      v = '<getter threw>';
    }
    out[k] = norm(v);
  }
  return out;
}

function snapModule(mod) {
  const out = {};
  for (const name of c.moduleKeys || []) {
    let v;
    try {
      v = mod['__fchState_' + name];
    } catch (e) {
      v = '<unreadable>';
    }
    out['module.' + name] = norm(v);
  }
  return out;
}

function norm(v) {
  if (isMock(v)) return '<mock>';
  if (v instanceof Map) return 'Map{' + [...v.keys()].slice(0, 20).map((k) => show(k, 30)).sort().join(',') + '}#' + v.size;
  if (v instanceof Set) return 'Set{' + [...v].slice(0, 20).map((k) => show(k, 30)).sort().join(',') + '}#' + v.size;
  if (Array.isArray(v)) return 'Array#' + v.length + ':' + show(v, 120);
  return show(v, 120);
}

function sig(e) {
  const i = errorInfo(e);
  return i.name + ': ' + String(i.message).split('\n')[0].slice(0, 160);
}

async function sequential(args, k) {
  const mod = loadModule();
  const subj = subject(mod);
  if (!subj) return null;
  const st = { counts: {}, sched: null };
  globalThis.__fchState = st;
  const outcomes = [];
  let hung = 0;
  for (let i = 0; i < k; i++) {
    try {
      await withTimeout(Promise.resolve().then(() => subj.call(args)), w.perCallMs);
      outcomes.push({ ok: true });
    } catch (e) {
      if (e && e.name === 'AsyncTimeout') hung++;
      outcomes.push({ ok: false, err: sig(e), sandbox: runtime.isSandboxError(e) });
    }
  }
  globalThis.__fchState = null;
  return { counts: st.counts, snap: subj.snap(), outcomes, hung };
}

async function concurrent(s, args, k) {
  const mod = loadModule();
  const subj = subject(mod);
  if (!subj) return null;
  const st = { counts: {}, sched: s };
  globalThis.__fchState = st;
  const settled = new Array(k).fill(false);
  const outcomes = new Array(k);
  for (let i = 0; i < k; i++) {
    s.schedule(Promise.resolve('start call #' + (i + 1)), 'start#' + (i + 1))
      .then(() => subj.call(args))
      .then(
        () => {
          settled[i] = true;
          outcomes[i] = { ok: true };
        },
        (e) => {
          settled[i] = true;
          outcomes[i] = { ok: false, err: sig(e), frame: errorInfo(e).stack };
        },
      );
  }
  const deadline = Date.now() + w.perRunMs;
  while (settled.some((x) => !x) && Date.now() < deadline) {
    await s.waitIdle();
    await sleep(1);
  }
  globalThis.__fchState = null;
  return { counts: st.counts, snap: subj.snap(), outcomes, hung: settled.filter((x) => !x).length };
}

function targetLine(stack) {
  const lines = String(stack || '').split('\n');
  const want = String(w.sourceFile).replace(/\\/g, '/');
  for (const l of lines) {
    const m = /\(?((?:[A-Za-z]:)?[^():]+):(\d+):(\d+)\)?\s*$/.exec(l.trim());
    if (m && m[1].replace(/\\/g, '/') === want) return +m[2];
  }
  return 0;
}

async function main() {
  try {
    await activateOnce(loadModule());
  } catch (e) {
    const i = errorInfo(e);
    return parentPort.postMessage({ phase: 'load', error: { name: i.name, message: String(i.message).split('\n')[0] } });
  }
  try {
    const arbs = (c.ctorParams || []).map((p) => A.forParam(p));
    if (arbs.length) ctorArgs = fc.sample(fc.tuple(...arbs), { numRuns: 1, seed: w.seed })[0];
  } catch (e) {
    ctorArgs = [];
  }
  const probe = loadModule();
  try {
    const T = probe.__fcTarget;
    const inst = c.kind === 'method' && typeof T === 'function' ? construct(T) : c.kind === 'static' ? T : null;
    const extra = [];
    if (inst) {
      for (const k of Object.keys(inst)) {
        const v = inst[k];
        if (v instanceof Map || v instanceof Set) for (const key of v.keys()) if (typeof key === 'string') extra.push(key);
        else if (v && typeof v === 'object' && !Array.isArray(v) && !isMock(v)) for (const key of Object.keys(v).slice(0, 20)) extra.push(key);
      }
    }
    if (extra.length) A.setStringPool((w.literals || []).concat(extra.slice(0, 40)));
  } catch (e) {}
  if (!subject(loadModule())) return parentPort.postMessage({ phase: 'target', error: { name: 'TargetMissing', message: (c.className ? c.className + '.' : '') + c.name + ' not reachable' } });
  const params = c.params || [];
  const argArb = params.length ? fc.tuple(...params.map((p) => A.forParam(p))) : fc.constant([]);
  let sequentialOnlyHang = false;
  let lastSchedulerReport = '';
  let skippedOnly = '';
  const prop = fc.asyncProperty(fc.scheduler(), fc.integer({ min: 2, max: 3 }), argArb, async (s, k, gen) => {
    const args = [];
    params.forEach((p, i) => {
      if (p.rest && Array.isArray(gen[i])) args.push(...gen[i]);
      else args.push(gen[i]);
    });
    const b1 = await sequential(args, k);
    const b2 = await sequential(args, k);
    if (!b1 || !b2) fc.pre(false);
    if (b1.hung || b2.hung) {
      sequentialOnlyHang = true;
      fc.pre(false);
    }
    const nondetKeys = new Set(Object.keys(b1.snap).filter((key) => b1.snap[key] !== b2.snap[key]));
    const sites = new Set([...Object.keys(b1.counts), ...Object.keys(b2.counts)]);
    const nondetSites = new Set([...sites].filter((x) => (b1.counts[x] || 0) !== (b2.counts[x] || 0)));
    const seqErrors = new Set([...b1.outcomes, ...b2.outcomes].filter((o) => !o.ok).map((o) => o.err));
    const cc = await concurrent(s, args, k);
    if (!cc) fc.pre(false);
    const found = [];
    if (cc.hung > 0) {
      const pendingSite = c.awaits.length ? c.awaits[0].line : c.line;
      found.push({ type: 'hang', line: pendingSite, text: 'Hang: ' + cc.hung + ' of ' + k + ' concurrent calls never settled while the same ' + k + ' calls completed when run one after another' });
    }
    for (const o of cc.outcomes) {
      if (o && !o.ok && !seqErrors.has(o.err) && !runtime.isSandboxError({ message: o.err })) {
        found.push({ type: 'crash', line: targetLine(o.frame), text: 'Crash: ' + o.err + ' thrown only under a concurrent interleaving (sequential calls did not throw it)' });
        break;
      }
    }
    for (const site of new Set([...sites, ...Object.keys(cc.counts)])) {
      if (nondetSites.has(site)) continue;
      const a = cc.counts[site] || 0;
      const b = b1.counts[site] || 0;
      if (a !== b) {
        const aw = c.awaits[+site];
        found.push({
          type: a > b ? 'duplicate' : 'skipped',
          line: aw ? aw.line : c.line,
          text: (a > b ? 'Duplicate execution: ' : 'Skipped execution: ') + 'awaited operation at line ' + (aw ? aw.line : '?') + ' ran ' + a + ' time(s) for ' + k + ' concurrent calls but ' + b + ' time(s) for the same calls run sequentially',
        });
      }
    }
    for (const key of Object.keys(b1.snap)) {
      if (nondetKeys.has(key)) continue;
      if (cc.snap[key] !== b1.snap[key]) {
        const win = c.windows.find((x) => x.key === key);
        found.push({ type: 'state', key, line: win ? win.writeLine : c.line, text: 'Inconsistent state (lost update): ' + key + ' = ' + cc.snap[key] + ' after ' + k + ' concurrent calls but ' + b1.snap[key] + ' after the same calls run sequentially' });
      }
    }
    if (found.length && found.every((x) => x.type === 'skipped')) {
      skippedOnly = found.map((x) => x.text).join('; ');
      return true;
    }
    if (found.length) {
      try {
        lastSchedulerReport = s
          .report()
          .map((t) => t.label + ':' + t.status)
          .join(' > ')
          .slice(0, 300);
      } catch (e) {}
      throw new RaceDetected(found);
    }
    return true;
  });
  const t0 = Date.now();
  const d = await fc.check(prop, { numRuns: w.numRuns, seed: w.seed, interruptAfterTimeLimit: w.timeLimitMs, markInterruptAsFailure: false, maxSkipsPerRun: 10 });
  const res = { phase: 'done', activation, skippedOnly, failed: d.failed, numRuns: d.numRuns, numSkips: d.numSkips, numShrinks: d.numShrinks, interrupted: d.interrupted, ms: Date.now() - t0, instanceMode, sequentialOnlyHang, blocked: [...new Set(runtime.blockedEffects)].slice(0, 8) };
  if (d.failed && d.errorInstance && d.errorInstance.consequences) {
    res.consequences = d.errorInstance.consequences;
    res.counterexample = d.counterexample ? [String(d.counterexample[0]).slice(0, 400), d.counterexample[1], show(d.counterexample[2], 120)] : null;
    res.schedule = lastSchedulerReport;
  } else if (d.failed && d.errorInstance) {
    const i = errorInfo(d.errorInstance);
    res.harnessError = i.name + ': ' + String(i.message).split('\n')[0].slice(0, 200);
  } else if (d.failed) {
    res.tooManySkips = true;
  }
  parentPort.postMessage(res);
}

main().catch((e) => parentPort.postMessage({ phase: 'crash', error: errorInfo(e) }));
