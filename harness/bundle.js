'use strict';

const path = require('path');
const fs = require('fs');
const esbuild = require('esbuild');

const MOCK_PATH = path.join(__dirname, 'mock.js');

const LOADERS = {
  '.css': 'empty',
  '.scss': 'empty',
  '.sass': 'empty',
  '.less': 'empty',
  '.styl': 'empty',
  '.png': 'empty',
  '.jpg': 'empty',
  '.jpeg': 'empty',
  '.gif': 'empty',
  '.webp': 'empty',
  '.ico': 'empty',
  '.woff': 'empty',
  '.woff2': 'empty',
  '.ttf': 'empty',
  '.eot': 'empty',
  '.wasm': 'empty',
  '.node': 'empty',
  '.vue': 'empty',
  '.svelte': 'empty',
  '.svg': 'text',
  '.html': 'text',
  '.htm': 'text',
  '.md': 'text',
  '.txt': 'text',
  '.yaml': 'text',
  '.yml': 'text',
  '.graphql': 'text',
  '.gql': 'text',
  '.sql': 'text',
  '.tmpl': 'text',
  '.hbs': 'text',
  '.ejs': 'text',
};

const INTEROP = 'var __fchInterop = function (m) { if (m === null || m === undefined) return { default: m }; if (typeof m !== "object" && typeof m !== "function") return { default: m }; if (m.__esModule) return m; try { if (!Object.prototype.hasOwnProperty.call(m, "default")) Object.defineProperty(m, "default", { value: m, enumerable: false, configurable: true, writable: true }); } catch (e) {} return m; };\n';

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isBare(p) {
  return !(p.startsWith('.') || p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p) || p.startsWith('node:'));
}

function externalPlugin() {
  return {
    name: 'fch-external',
    setup(build) {
      build.onResolve({ filter: /.*/ }, async (args) => {
        if (args.pluginData && args.pluginData.fchInner) return undefined;
        if (args.kind === 'entry-point') return undefined;
        if (args.path === 'vscode') return { path: 'vscode', external: true };
        if (args.path === MOCK_PATH) return { path: MOCK_PATH, external: true };
        if (!isBare(args.path)) {
          if (args.path.startsWith('node:')) return undefined;
          const rr = await build.resolve(args.path, { kind: args.kind, resolveDir: args.resolveDir, importer: args.importer, pluginData: { fchInner: true } });
          if (rr.errors.length > 0) return { path: args.path, namespace: 'fch-missing', pluginData: { from: args.importer } };
          return { path: rr.path, namespace: rr.namespace || 'file', external: rr.external, pluginData: rr.pluginData };
        }
        const r = await build.resolve(args.path, { kind: args.kind, resolveDir: args.resolveDir, importer: args.importer, pluginData: { fchInner: true } });
        if (r.errors.length > 0) return { path: args.path, external: true };
        if (r.external) return { path: args.path, external: true };
        if (r.path.replace(/\\/g, '/').includes('/node_modules/')) return { path: args.path, external: true };
        return { path: r.path, namespace: r.namespace || 'file', pluginData: r.pluginData };
      });
      build.onLoad({ filter: /.*/, namespace: 'fch-missing' }, (args) => ({
        contents: 'module.exports = require(' + JSON.stringify(MOCK_PATH) + ').makeMock(' + JSON.stringify('missing:' + args.path) + ');',
        loader: 'js',
      }));
    },
  };
}

function injectPlugin(file, appendix, transform) {
  const base = path.basename(file);
  return {
    name: 'fch-inject',
    setup(build) {
      build.onLoad({ filter: new RegExp(escapeRe(base) + '$') }, async (args) => {
        if (path.resolve(args.path) !== path.resolve(file)) return undefined;
        let src = await fs.promises.readFile(args.path, 'utf8');
        if (transform) src = transform(src);
        const ext = path.extname(file).toLowerCase();
        return { contents: src + '\n' + appendix + '\n', loader: ext === '.tsx' ? 'tsx' : 'ts', resolveDir: path.dirname(args.path) };
      });
    },
  };
}

async function bundle(file, appendix, transform) {
  try {
    const r = await esbuild.build({
      entryPoints: [file],
      bundle: true,
      platform: 'node',
      format: 'cjs',
      target: 'node18',
      write: false,
      logLevel: 'silent',
      sourcemap: 'inline',
      sourcesContent: false,
      keepNames: true,
      loader: LOADERS,
      mainFields: ['main', 'module'],
      plugins: [externalPlugin(), injectPlugin(file, appendix, transform)],
    });
    let code = r.outputFiles[0].text;
    code = code.replace(/__toESM\((require\("[^"]+"\))(?:, 1)?\)/g, '__fchInterop($1)');
    code = code.replace('var __toESM = (', 'var __toESM = (mod, isNodeMode, target) => (mod && (typeof mod === "object" || typeof mod === "function") && mod[Symbol.for("fcharness.mock")] !== undefined ? mod : __fchToESM(mod, isNodeMode, target));\nvar __fchToESM = (');
    return { ok: true, code: INTEROP + code };
  } catch (e) {
    const first = e && e.errors && e.errors[0] ? e.errors[0] : null;
    const msg = first ? first.text + (first.location ? ' (' + path.basename(first.location.file) + ':' + first.location.line + ')' : '') : String(e && e.message).split('\n')[0];
    return { ok: false, error: msg };
  }
}

async function stop() {
  try {
    await esbuild.stop();
  } catch (e) {}
}

module.exports = { bundle, stop };
