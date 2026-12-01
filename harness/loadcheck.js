'use strict';

const path = require('path');
const runtime = require('./runtime');

const entry = path.resolve(process.argv[2]);
const extRoot = path.resolve(process.argv[3] || path.dirname(entry));
const result = { entry, loaded: false, hasActivate: false, activated: false, error: '', activateError: '', missingModules: [], blockedEffects: [] };

function firstLine(e) {
  if (!e) return '';
  const name = e && e.name ? e.name : 'Error';
  const msg = e && e.message !== undefined ? String(e.message) : String(e);
  return (name + ': ' + msg).split('\n')[0].slice(0, 300);
}

function finish() {
  result.missingModules = [...runtime.missingModules];
  result.blockedEffects = [...new Set(runtime.blockedEffects)];
  process.stdout.write('\n@@LOADCHECK@@' + JSON.stringify(result) + '\n', () => process.exitCode = 0);
  setTimeout(() => process.reallyExit(0), 50);
}

process.on('uncaughtException', (e) => {
  if (!result.activateError && result.loaded) result.activateError = 'uncaught: ' + firstLine(e);
});
process.on('unhandledRejection', (e) => {
  if (!result.activateError && result.loaded) result.activateError = 'unhandled rejection: ' + firstLine(e);
});

runtime.install({ mockMissing: false });

(async () => {
  let mod;
  try {
    mod = require(entry);
    result.loaded = true;
  } catch (e) {
    result.error = firstLine(e);
    return finish();
  }
  const activate = mod && (typeof mod.activate === 'function' ? mod.activate : mod.default && typeof mod.default.activate === 'function' ? mod.default.activate : undefined);
  result.hasActivate = typeof activate === 'function';
  if (result.hasActivate) {
    const vscode = require('vscode');
    const ctx = vscode.makeExtensionContext(extRoot);
    try {
      const r = activate(ctx);
      await Promise.race([
        Promise.resolve(r),
        new Promise((res, rej) => setTimeout(() => rej(new Error('activate() did not settle within 15s')), 15000).unref()),
      ]);
      result.activated = true;
    } catch (e) {
      result.activateError = firstLine(e);
    }
  }
  finish();
})();
