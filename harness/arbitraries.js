'use strict';

const fc = require('fast-check');
const { makeMock, isMock } = require('./mock');

const EDGE_STRINGS = ['', ' ', '\n', '\t', '/', '\\', 'a/b/c', 'C:\\temp\\x', '..', '../..', '.', '%', '{', '}', '[', '"', "'", '\u0000', 'undefined', 'null', '0', '-1', 'NaN', '__proto__', 'constructor', 'toString', '😀', 'é', '<script>', '${x}', 'a'.repeat(300), 'file:///tmp/x', 'http://localhost', '#', '?', '*', '**/*.ts'];
const EDGE_NUMBERS = [0, -0, 1, -1, 2, 10, 255, 256, 1000, -1000, 0.5, 1e21, Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER, NaN, Infinity, -Infinity];

function vscodeApi() {
  return require('vscode');
}

let STRING_POOL = [];

function setStringPool(pool) {
  STRING_POOL = [...new Set((pool || []).filter((x) => typeof x === 'string'))].slice(0, 80);
}

function stringArb() {
  const parts = [{ weight: 5, arbitrary: fc.string({ maxLength: 40 }) }, { weight: 2, arbitrary: fc.constantFrom(...EDGE_STRINGS) }, { weight: 1, arbitrary: fc.string({ unit: 'grapheme', maxLength: 20 }) }];
  if (STRING_POOL.length) parts.push({ weight: 3, arbitrary: fc.constantFrom(...STRING_POOL) });
  return fc.oneof(...parts);
}

function numberArb() {
  return fc.oneof({ weight: 4, arbitrary: fc.integer({ min: -1000, max: 1000 }) }, { weight: 2, arbitrary: fc.constantFrom(...EDGE_NUMBERS) }, { weight: 1, arbitrary: fc.double() }, { weight: 1, arbitrary: fc.integer() });
}

function looseArb(withNullish) {
  const parts = [{ weight: 3, arbitrary: fc.object({ maxDepth: 1, maxKeys: 4 }) }, { weight: 2, arbitrary: stringArb() }, { weight: 1, arbitrary: numberArb() }, { weight: 1, arbitrary: fc.boolean() }, { weight: 1, arbitrary: fc.array(fc.oneof(fc.string({ maxLength: 8 }), fc.integer()), { maxLength: 4 }) }];
  if (withNullish) parts.push({ weight: 1, arbitrary: fc.constant(undefined) }, { weight: 1, arbitrary: fc.constant(null) });
  return fc.oneof(...parts);
}

function pathArb() {
  return fc.oneof(
    fc.array(fc.stringMatching(/^[a-zA-Z0-9_.-]{1,10}$/), { minLength: 1, maxLength: 4 }).map((a) => '/' + a.join('/')),
    fc.constantFrom('/', '/tmp', '/a b/c.txt', '/x/../y', '/C:/Users/test/file.ts', '/' + 'd'.repeat(120)),
  );
}

function vscodeArb(name) {
  const v = vscodeApi();
  const pos = fc.tuple(fc.nat(200), fc.nat(200)).map(([l, c]) => new v.Position(l, c));
  const range = fc.tuple(fc.nat(100), fc.nat(120), fc.nat(100), fc.nat(120)).map(([a, b, c, d]) => new v.Range(a, b, c, d));
  const uri = fc.oneof(pathArb().map((p) => v.Uri.file(p)), fc.webUrl().map((u) => v.Uri.parse(u)), fc.constantFrom('untitled:Untitled-1', 'git:/repo/file.ts?ref=HEAD', 'vscode-notebook-cell:/n.ipynb#cell1').map((u) => v.Uri.parse(u)));
  const text = fc.oneof(fc.array(fc.string({ maxLength: 60 }), { maxLength: 8 }).map((l) => l.join('\n')), fc.constantFrom('', 'const x = 1;\nfunction f() {}\n', '{\n  "a": 1\n}', '# Title\n\n- item', '<div class="a">x</div>', 'line1\r\nline2\r\n'));
  const lang = fc.constantFrom('plaintext', 'typescript', 'javascript', 'json', 'markdown', 'python', 'html', 'css', 'yaml');
  const doc = fc.tuple(text, uri, lang).map(([t, u, l]) => v.makeTextDocument(t, u, l));
  switch (name) {
    case 'Uri':
      return uri;
    case 'Position':
      return pos;
    case 'Range':
      return range;
    case 'Selection':
      return fc.tuple(fc.nat(100), fc.nat(120), fc.nat(100), fc.nat(120)).map(([a, b, c, d]) => new v.Selection(a, b, c, d));
    case 'TextDocument':
      return doc;
    case 'TextLine':
      return doc.map((d) => d.lineAt(0));
    case 'TextEditor':
      return fc.tuple(doc, fc.nat(5)).map(([d, l]) => {
        const sel = new v.Selection(Math.min(l, d.lineCount - 1), 0, Math.min(l, d.lineCount - 1), 0);
        return {
          document: d,
          selection: sel,
          selections: [sel],
          visibleRanges: [new v.Range(0, 0, d.lineCount, 0)],
          options: { tabSize: 4, insertSpaces: true, cursorStyle: 1, lineNumbers: 1 },
          viewColumn: 1,
          edit: (cb) => {
            if (typeof cb === 'function') cb({ replace() {}, insert() {}, delete() {}, setEndOfLine() {} });
            return Promise.resolve(true);
          },
          insertSnippet: () => Promise.resolve(true),
          setDecorations() {},
          revealRange() {},
          show() {},
          hide() {},
        };
      });
    case 'CancellationToken':
      return fc.boolean().map((b) => ({ isCancellationRequested: b, onCancellationRequested: () => new v.Disposable(() => {}) }));
    case 'ExtensionContext':
      return fc.constant(null).map(() => v.makeExtensionContext());
    case 'WorkspaceConfiguration':
      return fc.constant(null).map(() => v.makeConfiguration());
    case 'WorkspaceFolder':
      return fc.tuple(uri, fc.string({ maxLength: 10 }), fc.nat(3)).map(([u, n, i]) => ({ uri: u, name: n, index: i }));
    case 'Diagnostic':
      return fc.tuple(range, fc.string({ maxLength: 30 }), fc.integer({ min: 0, max: 3 })).map(([r, m, s]) => new v.Diagnostic(r, m, s));
    case 'Location':
      return fc.tuple(uri, range).map(([u, r]) => new v.Location(u, r));
    case 'MarkdownString':
      return fc.string({ maxLength: 40 }).map((s) => new v.MarkdownString(s));
    case 'Disposable':
      return fc.constant(null).map(() => new v.Disposable(() => {}));
    case 'OutputChannel':
    case 'LogOutputChannel':
      return fc.constant(null).map(() => v.window.createOutputChannel('test'));
    case 'EventEmitter':
      return fc.constant(null).map(() => new v.EventEmitter());
    case 'ThemeIcon':
      return fc.string({ maxLength: 10 }).map((s) => new v.ThemeIcon(s));
    case 'EndOfLine':
    case 'DiagnosticSeverity':
    case 'ViewColumn':
    case 'StatusBarAlignment':
    case 'TreeItemCollapsibleState':
    case 'CompletionItemKind':
    case 'SymbolKind':
    case 'ConfigurationTarget':
    case 'FileType':
      return fc.integer({ min: -1, max: 8 });
    default:
      return fc.constant(null).map(() => makeMock('vscode.' + name));
  }
}

function build(d, depth) {
  const dd = (depth || 0) + 1;
  if (!d) return looseArb(false);
  switch (d.k) {
    case 'string':
      return stringArb();
    case 'number':
      return numberArb();
    case 'bigint':
      return fc.bigInt();
    case 'boolean':
      return fc.boolean();
    case 'null':
      return fc.constant(null);
    case 'undefined':
    case 'void':
      return fc.constant(undefined);
    case 'never':
      return fc.constant(undefined);
    case 'symbol':
      return fc.constant(Symbol('fc'));
    case 'lit':
      return fc.constant(d.v);
    case 'bigintlit':
      return fc.constant(BigInt(d.v));
    case 'lits':
      return d.vs.length ? fc.constantFrom(...d.vs) : fc.constant(undefined);
    case 'union':
      return fc.oneof(...d.of.map((x) => build(x, dd)));
    case 'array':
      return fc.array(build(d.of, dd), { maxLength: 6 });
    case 'tuple':
      return d.of.length ? fc.tuple(...d.of.map((x) => build(x, dd))) : fc.constant([]);
    case 'object': {
      if (!d.props || d.props.length === 0) return fc.object({ maxDepth: 1, maxKeys: 4 });
      const model = {};
      const required = [];
      for (const p of d.props) {
        model[p.n] = build(p.d, dd);
        if (!p.opt) required.push(p.n);
      }
      return fc.record(model, { requiredKeys: required });
    }
    case 'dict':
      return fc.dictionary(fc.string({ maxLength: 8 }), build(d.of, dd), { maxKeys: 5 });
    case 'func':
      return (d.ret && d.ret.k !== 'any' && d.ret.k !== 'void' ? build(d.ret, dd) : fc.constantFrom(undefined, 0, '', true)).map((v) => {
        const generated = function () {
          return v;
        };
        return generated;
      });
    case 'promise':
      return build(d.of, dd).map((v) => Promise.resolve(v));
    case 'map':
      return fc.array(fc.tuple(build(d.key, dd), build(d.val, dd)), { maxLength: 4 }).map((e) => new Map(e));
    case 'set':
      return fc.array(build(d.of, dd), { maxLength: 5 }).map((a) => new Set(a));
    case 'date':
      return fc.date();
    case 'regexp':
      return fc.constantFrom(/a/, /.*/g, /^$/, /[a-z]+/i, /\d+/g);
    case 'bytes':
      return fc.uint8Array({ maxLength: 32 });
    case 'buffer':
      return fc.uint8Array({ maxLength: 32 }).map((a) => Buffer.from(a));
    case 'error':
      return fc.string({ maxLength: 20 }).map((m) => new Error(m));
    case 'vscode':
      return vscodeArb(d.name);
    case 'mock':
      return fc.constant(null).map(() => makeMock(d.name || 'object'));
    case 'deep':
      return fc.oneof(fc.constant(undefined), fc.object({ maxDepth: 1, maxKeys: 3 }), fc.string({ maxLength: 5 }));
    case 'unknown':
      return looseArb(true);
    case 'any':
    default:
      return looseArb(false);
  }
}

function forParam(p) {
  let a = build(p.desc, 0);
  if (p.rest) return fc.array(a, { maxLength: 3 });
  if (p.optional) a = fc.option(a, { nil: undefined, freq: 4 });
  return a;
}

function isThenable(v) {
  return v !== null && (typeof v === 'object' || typeof v === 'function') && typeof v.then === 'function' && !isMock(v);
}

function conforms(v, d, strictNull, depth) {
  if (!d) return true;
  const lvl = depth || 0;
  if (isMock(v)) return true;
  if (!strictNull && (v === null || v === undefined) && !['lit', 'lits'].includes(d.k)) return true;
  switch (d.k) {
    case 'string':
      return typeof v === 'string';
    case 'number':
      return typeof v === 'number';
    case 'bigint':
      return typeof v === 'bigint';
    case 'boolean':
      return typeof v === 'boolean';
    case 'null':
      return v === null;
    case 'undefined':
      return v === undefined;
    case 'lit':
      return v === d.v || (!strictNull && (v === null || v === undefined));
    case 'lits':
      return d.vs.includes(v) || (!strictNull && (v === null || v === undefined));
    case 'union':
      return d.of.some((x) => conforms(v, x, strictNull, lvl));
    case 'array':
      if (!Array.isArray(v)) return false;
      if (lvl >= 1) return true;
      return v.slice(0, 20).every((x) => conforms(x, d.of, strictNull, lvl + 1));
    case 'tuple':
      return Array.isArray(v);
    case 'object':
    case 'dict':
      return v !== null && (typeof v === 'object' || typeof v === 'function');
    case 'func':
      return typeof v === 'function';
    case 'map':
      return v instanceof Map;
    case 'set':
      return v instanceof Set;
    case 'date':
      return v instanceof Date;
    case 'regexp':
      return v instanceof RegExp;
    case 'bytes':
      return ArrayBuffer.isView(v) || v instanceof ArrayBuffer;
    case 'buffer':
      return Buffer.isBuffer(v) || ArrayBuffer.isView(v);
    case 'promise':
      return conforms(v, d.of, strictNull, lvl);
    default:
      return true;
  }
}

function checkable(d) {
  if (!d) return false;
  if (['any', 'unknown', 'void', 'never', 'deep', 'mock', 'vscode', 'symbol'].includes(d.k)) return false;
  if (d.k === 'promise') return checkable(d.of);
  if (d.k === 'union') return d.of.every((x) => checkable(x) || x.k === 'void');
  return true;
}

module.exports = { setStringPool, build, forParam, conforms, checkable, isThenable, stringArb, numberArb };
