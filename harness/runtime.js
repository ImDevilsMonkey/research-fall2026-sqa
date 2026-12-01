'use strict';

const Module = require('module');
const path = require('path');
const os = require('os');
const fs = require('fs');
const { EventEmitter } = require('events');
const { Readable, Writable } = require('stream');
const { makeMock } = require('./mock');

const STUB = path.join(__dirname, 'vscode-stub.js');
const MARK = '[sandbox]';
const missingModules = new Set();
const blockedEffects = [];
const counters = { blocked: 0 };
let installed = false;
let sandboxDir = null;

function sandboxError(what) {
  const e = new Error(MARK + ' ' + what + ' blocked by test sandbox');
  e.code = 'ESANDBOX';
  e.sandbox = true;
  return e;
}

function isSandboxError(e) {
  return !!e && (e.sandbox === true || e.code === 'ESANDBOX' || (typeof e.message === 'string' && e.message.indexOf(MARK) !== -1));
}

function isBare(request) {
  if (typeof request !== 'string' || request.length === 0) return false;
  if (request.startsWith('.') || request.startsWith('/') || request.startsWith('node:')) return false;
  if (/^[a-zA-Z]:[\\/]/.test(request) || request.startsWith('\\\\')) return false;
  return !Module.isBuiltin || !Module.isBuiltin(request);
}

function insideSandbox(p) {
  if (sandboxDir === null) return false;
  try {
    let s = p;
    if (s instanceof URL) s = s.pathname;
    if (Buffer.isBuffer(s)) s = s.toString();
    if (typeof s !== 'string') return false;
    const abs = path.resolve(s);
    const rel = path.relative(sandboxDir, abs);
    return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
  } catch (e) {
    return false;
  }
}

function note(what) {
  counters.blocked++;
  if (blockedEffects.length < 200) blockedEffects.push(what);
}

function patchFs() {
  const pathArgs = {
    writeFile: [0],
    appendFile: [0],
    unlink: [0],
    rm: [0],
    rmdir: [0],
    rename: [0, 1],
    mkdir: [0],
    copyFile: [1],
    cp: [1],
    truncate: [0],
    chmod: [0],
    lchmod: [0],
    chown: [0],
    lchown: [0],
    symlink: [1],
    link: [1],
    utimes: [0],
    lutimes: [0],
    mkdtemp: [0],
  };
  for (const [name, idx] of Object.entries(pathArgs)) {
    const allowed = (args) => idx.every((i) => insideSandbox(args[i]));
    if (typeof fs[name] === 'function') {
      const orig = fs[name];
      fs[name] = function (...args) {
        if (allowed(args)) return orig.apply(this, args);
        note('fs.' + name);
        const cb = args[args.length - 1];
        if (typeof cb === 'function') process.nextTick(() => cb(null, name === 'mkdtemp' ? path.join(sandboxDir, 'tmp') : undefined));
      };
    }
    const syncName = name + 'Sync';
    if (typeof fs[syncName] === 'function') {
      const orig = fs[syncName];
      fs[syncName] = function (...args) {
        if (allowed(args)) return orig.apply(this, args);
        note('fs.' + syncName);
        return name === 'mkdtemp' ? path.join(sandboxDir, 'tmp') : undefined;
      };
    }
    if (fs.promises && typeof fs.promises[name] === 'function') {
      const orig = fs.promises[name];
      fs.promises[name] = function (...args) {
        if (allowed(args)) return orig.apply(this, args);
        note('fs.promises.' + name);
        return Promise.resolve(name === 'mkdtemp' ? path.join(sandboxDir, 'tmp') : undefined);
      };
    }
  }
  const writes = (flags) => typeof flags === 'string' && /[wax+]/.test(flags);
  const origOpen = fs.open;
  fs.open = function (p, flags, ...rest) {
    if (writes(flags) && !insideSandbox(p)) {
      note('fs.open');
      const cb = rest[rest.length - 1];
      if (typeof cb === 'function') process.nextTick(() => cb(sandboxError('fs.open for writing')));
      return;
    }
    return origOpen.call(this, p, flags, ...rest);
  };
  const origOpenSync = fs.openSync;
  fs.openSync = function (p, flags, ...rest) {
    if (writes(flags) && !insideSandbox(p)) {
      note('fs.openSync');
      throw sandboxError('fs.openSync for writing');
    }
    return origOpenSync.call(this, p, flags, ...rest);
  };
  if (fs.promises) {
    const origPOpen = fs.promises.open;
    fs.promises.open = function (p, flags, ...rest) {
      if (writes(flags) && !insideSandbox(p)) {
        note('fs.promises.open');
        return Promise.reject(sandboxError('fs.promises.open for writing'));
      }
      return origPOpen.call(this, p, flags, ...rest);
    };
  }
  const origWS = fs.createWriteStream;
  fs.createWriteStream = function (p, ...rest) {
    if (insideSandbox(p)) return origWS.call(this, p, ...rest);
    note('fs.createWriteStream');
    const w = new Writable({
      write(chunk, enc, cb) {
        cb();
      },
    });
    w.path = p;
    w.bytesWritten = 0;
    w.close = (cb) => {
      w.end();
      if (typeof cb === 'function') process.nextTick(cb);
    };
    return w;
  };
}

function fakeChild() {
  const c = new EventEmitter();
  c.stdout = Readable.from([]);
  c.stderr = Readable.from([]);
  c.stdin = new Writable({
    write(chunk, enc, cb) {
      cb();
    },
  });
  c.pid = undefined;
  c.exitCode = null;
  c.killed = false;
  c.kill = () => {
    c.killed = true;
    return true;
  };
  c.ref = () => c;
  c.unref = () => c;
  c.disconnect = () => {};
  c.send = () => false;
  setImmediate(() => {
    c.exitCode = 1;
    c.emit('exit', 1, null);
    c.emit('close', 1, null);
  });
  return c;
}

function patchChildProcess() {
  const cp = require('child_process');
  for (const name of ['spawn', 'fork']) {
    cp[name] = function () {
      note('child_process.' + name);
      return fakeChild();
    };
  }
  for (const name of ['exec', 'execFile']) {
    cp[name] = function (...args) {
      note('child_process.' + name);
      const cb = args.reverse().find((a) => typeof a === 'function');
      const child = fakeChild();
      if (cb) process.nextTick(() => cb(sandboxError('child_process.' + name), '', ''));
      return child;
    };
  }
  for (const name of ['execSync', 'execFileSync']) {
    cp[name] = function () {
      note('child_process.' + name);
      throw sandboxError('child_process.' + name);
    };
  }
  cp.spawnSync = function () {
    note('child_process.spawnSync');
    return { pid: 0, status: 1, signal: null, output: [null, Buffer.alloc(0), Buffer.alloc(0)], stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), error: sandboxError('child_process.spawnSync') };
  };
}

function fakeRequest(what) {
  const r = new EventEmitter();
  r.write = () => true;
  r.end = () => r;
  r.abort = () => {};
  r.destroy = () => r;
  r.setTimeout = () => r;
  r.setHeader = () => {};
  r.on('newListener', () => {});
  process.nextTick(() => {
    if (r.listenerCount('error') > 0) r.emit('error', sandboxError(what));
  });
  return r;
}

function patchNetwork() {
  for (const modName of ['http', 'https']) {
    const m = require(modName);
    m.request = () => {
      note(modName + '.request');
      return fakeRequest(modName + '.request');
    };
    m.get = () => {
      note(modName + '.get');
      return fakeRequest(modName + '.get');
    };
  }
  const net = require('net');
  net.connect = net.createConnection = () => {
    note('net.connect');
    return fakeRequest('net.connect');
  };
  const tls = require('tls');
  tls.connect = () => {
    note('tls.connect');
    return fakeRequest('tls.connect');
  };
  const dns = require('dns');
  dns.lookup = (h, o, cb) => {
    note('dns.lookup');
    const f = typeof o === 'function' ? o : cb;
    if (typeof f === 'function') process.nextTick(() => f(sandboxError('dns.lookup')));
  };
  if (dns.promises) dns.promises.lookup = () => Promise.reject(sandboxError('dns.promises.lookup'));
  globalThis.fetch = () => {
    note('fetch');
    return Promise.reject(sandboxError('fetch'));
  };
}

function patchProcess() {
  process.exit = (code) => {
    note('process.exit');
    throw sandboxError('process.exit(' + code + ')');
  };
  process.abort = () => {
    throw sandboxError('process.abort');
  };
  process.kill = () => {
    note('process.kill');
    return true;
  };
  try {
    process.chdir = () => {
      note('process.chdir');
    };
  } catch (e) {}
}

function install(options) {
  if (installed) return;
  installed = true;
  const opts = options || {};
  sandboxDir = path.resolve(opts.sandboxDir || process.env.FCH_SANDBOX || path.join(os.tmpdir(), 'fch-sandbox'));
  try {
    fs.mkdirSync(sandboxDir, { recursive: true });
  } catch (e) {}
  const origResolve = Module._resolveFilename;
  Module._resolveFilename = function (request, parent, isMain, o) {
    if (request === 'vscode') return STUB;
    try {
      return origResolve.call(this, request, parent, isMain, o);
    } catch (e) {
      if (opts.mockMissing !== false && e && e.code === 'MODULE_NOT_FOUND' && isBare(request)) {
        const fake = path.join(__dirname, '__missing__', request.replace(/[\\/:]/g, '__') + '.js');
        if (!Module._cache[fake]) {
          const m = new Module(fake, parent);
          m.filename = fake;
          m.loaded = true;
          m.exports = makeMock('module:' + request);
          Module._cache[fake] = m;
          missingModules.add(request);
        }
        return fake;
      }
      throw e;
    }
  };
  if (opts.sandbox !== false) {
    patchFs();
    patchChildProcess();
    patchNetwork();
    patchProcess();
  }
}

module.exports = {
  install,
  isSandboxError,
  sandboxError,
  missingModules,
  blockedEffects,
  counters,
  STUB,
  getSandboxDir: () => sandboxDir,
};
