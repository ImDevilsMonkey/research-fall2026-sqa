'use strict';

const { parentPort, workerData } = require('worker_threads');
const runtime = require('./runtime');

runtime.install({ mockMissing: true, sandboxDir: workerData.sandboxDir });
for (const k of ['log', 'info', 'warn', 'error', 'debug', 'trace', 'dir', 'dirxml', 'table', 'group', 'groupCollapsed', 'groupEnd', 'time', 'timeEnd', 'timeLog', 'count', 'countReset', 'assert']) {
  console[k] = () => {};
}
process.stdout.write = () => true;
process.stderr.write = () => true;
process.emitWarning = () => {};
process.removeAllListeners('warning');
if (workerData.dom) require('./dom').installDom();
try {
  process.setSourceMapsEnabled(true);
} catch (e) {}

const path = require('path');
const fc = require('fast-check');
const A = require('./arbitraries');
A.setStringPool(workerData.literals || []);
const { makeMock, isMock } = require('./mock');
const { show, valueType, errorInfo } = require('./util');

for (const g of ['describe', 'it', 'suite', 'test', 'before', 'after', 'beforeEach', 'afterEach', 'setup', 'teardown', 'suiteSetup', 'suiteTeardown', 'beforeAll', 'afterAll', 'context', 'specify', 'xit', 'xdescribe']) {
  if (typeof globalThis[g] === 'undefined') {
    const fn = function () {};
    fn.skip = fn;
    fn.only = fn;
    fn.each = () => fn;
    globalThis[g] = fn;
  }
}
if (typeof globalThis.expect === 'undefined') globalThis.expect = require('./mock').makeMock('expect');
if (typeof globalThis.jest === 'undefined') globalThis.jest = require('./mock').makeMock('jest');

const pending = [];
process.on('unhandledRejection', (r) => pending.push({ how: 'unhandledRejection', err: r }));
process.on('uncaughtException', (e) => pending.push({ how: 'uncaughtException', err: e }));

class ReturnTypeViolation extends Error {
  constructor(expected, actual) {
    super('Expected return type ' + expected + ' but function returned ' + actual);
    this.name = 'ReturnTypeViolation';
  }
}

class AsyncTimeout extends Error {
  constructor(ms) {
    super('Returned promise did not settle within ' + ms + ' ms');
    this.name = 'AsyncTimeout';
  }
}

class UnhandledAsyncError extends Error {
  constructor(how, inner) {
    const i = errorInfo(inner);
    super(how + ': ' + i.name + ': ' + i.message);
    this.name = how === 'uncaughtException' ? 'UncaughtAsyncException' : 'UnhandledRejection';
    this.inner = i;
  }
}

function withTimeout(p, ms) {
  let t;
  return Promise.race([
    p.finally(() => clearTimeout(t)),
    new Promise((res, rej) => {
      t = setTimeout(() => rej(new AsyncTimeout(ms)), ms);
    }),
  ]);
}

function frameOrigin(stack, sourceFile) {
  const lines = String(stack || '').split('\n').slice(1);
  for (const l of lines) {
    const m = /\(?((?:[A-Za-z]:)?[^():]+):(\d+):(\d+)\)?\s*$/.exec(l.trim());
    if (!m) continue;
    const file = m[1].replace(/\\/g, '/');
    if (file.startsWith('node:') || file.includes('/fast-check/')) continue;
    if (file.endsWith('/harness/fc-worker.js')) continue;
    if (/\/harness\/(vscode-stub|mock|runtime)\.js$/.test(file)) return { origin: 'vscode-api-stub', file, line: +m[2] };
    if (file.includes('/node_modules/')) return { origin: 'dependency', file, line: +m[2] };
    if (sourceFile && file === sourceFile.replace(/\\/g, '/')) return { origin: 'target-file', file, line: +m[2] };
    return { origin: 'project', file, line: +m[2] };
  }
  return { origin: 'unknown', file: '', line: 0 };
}

function post(msg) {
  parentPort.postMessage(msg);
}

async function activate(mod) {
  const act = mod.__fchAct || (workerData.selfActivate ? mod : null);
  const fn = act && (typeof act.activate === 'function' ? act.activate : act.default && typeof act.default.activate === 'function' ? act.default.activate : null);
  if (!fn) return 'not available';
  try {
    await withTimeout(Promise.resolve().then(() => fn(require('vscode').makeExtensionContext())), 4000);
    return 'activated';
  } catch (e) {
    const i = errorInfo(e);
    return 'activate() failed: ' + (i.name + ': ' + i.message).split('\n')[0].slice(0, 120);
  } finally {
    await new Promise((r) => setTimeout(r, 30));
    pending.length = 0;
  }
}

async function main() {
  const w = workerData;
  let mod;
  try {
    mod = require(w.bundle);
  } catch (e) {
    const info = errorInfo(e);
    post({ phase: 'load', error: info, frame: frameOrigin(info.stack, w.sourceFile), missing: [...runtime.missingModules] });
    return;
  }
  const activation = await activate(mod);
  const c = w.candidate;
  const exp = c.kind === 'default-function' ? (mod.default && typeof mod.default === 'function' ? mod.default : mod.__fcTarget) : mod.__fcTarget;
  let factory;
  let instanceMode = '';
  if (c.kind === 'function' || c.kind === 'default-function') {
    if (typeof exp !== 'function') return post({ phase: 'target', error: { name: 'TargetMissing', message: 'function ' + c.name + ' not reachable after bundling' } });
    factory = () => exp;
  } else if (c.kind === 'static') {
    if (!exp || typeof exp[c.name] !== 'function') return post({ phase: 'target', error: { name: 'TargetMissing', message: 'static method ' + c.className + '.' + c.name + ' not found' } });
    factory = () => exp[c.name].bind(exp);
  } else {
    if (typeof exp !== 'function') return post({ phase: 'target', error: { name: 'TargetMissing', message: 'class ' + c.className + ' not reachable' } });
    let ctorArgs = [];
    try {
      const arbs = (c.ctorParams || []).map((p) => A.forParam(p));
      if (arbs.length) ctorArgs = fc.sample(fc.tuple(...arbs), { numRuns: 1, seed: w.seed })[0];
    } catch (e) {
      ctorArgs = [];
    }
    const builders = [
      ['constructor(generated args)', () => new exp(...ctorArgs)],
      ['constructor(mock args)', () => new exp(...(c.ctorParams || []).map((p, i) => makeMock('ctorArg' + i)))],
      ['prototype (constructor bypassed)', () => Object.create(exp.prototype)],
    ];
    let chosen = null;
    for (const [mode, b] of builders) {
      try {
        const inst = b();
        if (inst && typeof inst[c.name] === 'function') {
          chosen = b;
          instanceMode = mode;
          break;
        }
      } catch (e) {}
    }
    pending.length = 0;
    if (!chosen) return post({ phase: 'target', error: { name: 'TargetMissing', message: 'method ' + c.className + '.' + c.name + ' not found on instance' } });
    factory = () => {
      let inst;
      try {
        inst = chosen();
      } catch (e) {
        inst = Object.create(exp.prototype);
      }
      return inst[c.name].bind(inst);
    };
  }

  const params = c.params || [];
  const arbs = params.map((p) => A.forParam(p));
  const checkRet = A.checkable(c.ret.desc);
  let sample = null;
  let lastFailure = null;
  const prop = fc.asyncProperty(...(arbs.length ? arbs : [fc.constant(null)]), async (...gen) => {
    const callArgs = [];
    if (arbs.length) {
      params.forEach((p, i) => {
        if (p.rest && Array.isArray(gen[i])) callArgs.push(...gen[i]);
        else callArgs.push(gen[i]);
      });
    }
    const blockedBefore = runtime.counters.blocked;
    const subsBefore = globalThis.__fchEventSubs || 0;
    pending.length = 0;
    let out;
    try {
      const f = factory();
      out = f(...callArgs);
      if (A.isThenable(out)) out = await withTimeout(Promise.resolve(out), w.perCallMs);
      if (out && typeof out === 'object' && !isMock(out) && typeof out.next === 'function' && c.isGenerator) {
        const items = [];
        for (let i = 0; i < 50; i++) {
          let r = out.next();
          if (A.isThenable(r)) r = await withTimeout(Promise.resolve(r), w.perCallMs);
          if (!r || r.done) break;
          items.push(r.value);
        }
        out = items;
      }
    } catch (e) {
      if (runtime.isSandboxError(e)) fc.pre(false);
      if (runtime.counters.blocked > blockedBefore) fc.pre(false);
      if (e instanceof AsyncTimeout) fc.pre(false);
      lastFailure = { kind: e instanceof AsyncTimeout ? 'timeout' : 'exception' };
      throw e;
    }
    await new Promise((r) => setImmediate(r));
    const real = pending.filter((p) => !runtime.isSandboxError(p.err));
    if (real.length && runtime.counters.blocked > blockedBefore) fc.pre(false);
    if (real.length && frameOrigin(errorInfo(real[0].err).stack, w.sourceFile).origin !== 'target-file') fc.pre(false);
    if (real.length) {
      lastFailure = { kind: 'unhandled' };
      throw new UnhandledAsyncError(real[0].how, real[0].err);
    }
    if (checkRet && !A.conforms(out, c.ret.desc, w.strictNull)) {
      lastFailure = { kind: 'contract', actual: show(out, 80), actualType: valueType(out) };
      throw new ReturnTypeViolation(c.ret.text, show(out, 60) + ' (' + valueType(out) + ')');
    }
    sample = { args: callArgs.map((a) => show(a, 60)), out: show(out, 100), type: valueType(out) };
    return true;
  });
  const started = Date.now();
  const details = await fc.check(prop, {
    numRuns: w.numRuns,
    seed: w.seed,
    interruptAfterTimeLimit: w.timeLimitMs,
    markInterruptAsFailure: false,
    maxSkipsPerRun: 20,
  });
  const res = {
    phase: 'done',
    failed: details.failed,
    interrupted: details.interrupted,
    numRuns: details.numRuns,
    numSkips: details.numSkips,
    numShrinks: details.numShrinks,
    seed: details.seed,
    ms: Date.now() - started,
    instanceMode,
    activation,
    sample,
    checkedReturn: checkRet,
    blocked: [...new Set(runtime.blockedEffects)].slice(0, 10),
    missing: [...runtime.missingModules].slice(0, 10),
  };
  if (details.failed) {
    if (details.counterexample) {
      res.counterexample = (arbs.length ? details.counterexample : []).map((v) => show(v, 80));
      const info = errorInfo(details.errorInstance);
      res.error = info;
      res.frame = frameOrigin(info.stack, w.sourceFile);
      if (details.errorInstance && details.errorInstance.inner) res.inner = details.errorInstance.inner;
      res.failureKind = details.errorInstance instanceof ReturnTypeViolation ? 'contract' : details.errorInstance instanceof AsyncTimeout ? 'timeout' : details.errorInstance instanceof UnhandledAsyncError ? 'unhandled' : 'exception';
    } else {
      res.tooManySkips = true;
    }
  }
  post(res);
}

main().catch((e) => post({ phase: 'crash', error: errorInfo(e) }));
