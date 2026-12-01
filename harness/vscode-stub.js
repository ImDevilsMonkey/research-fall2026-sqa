'use strict';

const path = require('path');
const { makeMock } = require('./mock');

class Disposable {
  constructor(fn) {
    this._fn = typeof fn === 'function' ? fn : undefined;
  }
  static from(...items) {
    return new Disposable(() => items.forEach((d) => d && typeof d.dispose === 'function' && d.dispose()));
  }
  dispose() {
    if (this._fn) {
      const f = this._fn;
      this._fn = undefined;
      f();
    }
  }
}

class EventEmitter {
  constructor() {
    this._listeners = [];
    this.event = (listener, thisArg, disposables) => {
      globalThis.__fchEventSubs = (globalThis.__fchEventSubs || 0) + 1;
      const entry = { listener, thisArg };
      this._listeners.push(entry);
      const d = new Disposable(() => {
        this._listeners = this._listeners.filter((e) => e !== entry);
      });
      if (Array.isArray(disposables)) disposables.push(d);
      return d;
    };
  }
  fire(data) {
    for (const e of this._listeners.slice()) e.listener.call(e.thisArg, data);
  }
  dispose() {
    this._listeners = [];
  }
}

class Uri {
  constructor(scheme, authority, p, query, fragment) {
    this.scheme = scheme || 'file';
    this.authority = authority || '';
    this.path = p || '/';
    this.query = query || '';
    this.fragment = fragment || '';
  }
  get fsPath() {
    return this.scheme === 'file' ? path.normalize(this.path) : this.path;
  }
  static file(p) {
    const s = String(p).replace(/\\/g, '/');
    return new Uri('file', '', s.startsWith('/') ? s : '/' + s, '', '');
  }
  static parse(value) {
    const s = String(value);
    const m = /^([a-zA-Z][\w+.-]*):(?:\/\/([^/?#]*))?([^?#]*)(?:\?([^#]*))?(?:#(.*))?$/.exec(s);
    if (!m) throw new Error('[UriError]: Scheme is missing: {scheme: "", authority: "", path: "' + s + '"}');
    return new Uri(m[1], m[2], m[3], m[4], m[5]);
  }
  static joinPath(base, ...segments) {
    return new Uri(base.scheme, base.authority, path.posix.join(base.path, ...segments), base.query, base.fragment);
  }
  static from(c) {
    return new Uri(c.scheme, c.authority, c.path, c.query, c.fragment);
  }
  with(change) {
    return new Uri(
      change.scheme ?? this.scheme,
      change.authority ?? this.authority,
      change.path ?? this.path,
      change.query ?? this.query,
      change.fragment ?? this.fragment,
    );
  }
  toString() {
    const auth = this.authority || this.scheme === 'file' ? '//' + this.authority : '';
    return this.scheme + ':' + auth + this.path + (this.query ? '?' + this.query : '') + (this.fragment ? '#' + this.fragment : '');
  }
  toJSON() {
    return { scheme: this.scheme, authority: this.authority, path: this.path, query: this.query, fragment: this.fragment };
  }
}

class Position {
  constructor(line, character) {
    if (line < 0 || character < 0) throw new Error('Illegal argument: line or character must be non-negative');
    this.line = line;
    this.character = character;
  }
  isBefore(o) {
    return this.line < o.line || (this.line === o.line && this.character < o.character);
  }
  isBeforeOrEqual(o) {
    return this.isBefore(o) || this.isEqual(o);
  }
  isAfter(o) {
    return !this.isBeforeOrEqual(o);
  }
  isAfterOrEqual(o) {
    return !this.isBefore(o);
  }
  isEqual(o) {
    return this.line === o.line && this.character === o.character;
  }
  compareTo(o) {
    return this.isBefore(o) ? -1 : this.isEqual(o) ? 0 : 1;
  }
  translate(a, b) {
    if (typeof a === 'object' && a) return new Position(this.line + (a.lineDelta || 0), this.character + (a.characterDelta || 0));
    return new Position(this.line + (a || 0), this.character + (b || 0));
  }
  with(a, b) {
    if (typeof a === 'object' && a) return new Position(a.line ?? this.line, a.character ?? this.character);
    return new Position(a ?? this.line, b ?? this.character);
  }
}

class Range {
  constructor(a, b, c, d) {
    let start;
    let end;
    if (typeof a === 'number') {
      start = new Position(a, b);
      end = new Position(c, d);
    } else {
      start = a;
      end = b;
    }
    if (!start || !end) throw new Error('Illegal argument');
    if (end.isBefore && end.isBefore(start)) {
      this.start = end;
      this.end = start;
    } else {
      this.start = start;
      this.end = end;
    }
  }
  get isEmpty() {
    return this.start.isEqual(this.end);
  }
  get isSingleLine() {
    return this.start.line === this.end.line;
  }
  contains(x) {
    if (x instanceof Range) return this.contains(x.start) && this.contains(x.end);
    return x.isAfterOrEqual(this.start) && x.isBeforeOrEqual(this.end);
  }
  isEqual(o) {
    return this.start.isEqual(o.start) && this.end.isEqual(o.end);
  }
  intersection(o) {
    const s = this.start.isAfter(o.start) ? this.start : o.start;
    const e = this.end.isBefore(o.end) ? this.end : o.end;
    return s.isAfter(e) ? undefined : new Range(s, e);
  }
  union(o) {
    const s = this.start.isBefore(o.start) ? this.start : o.start;
    const e = this.end.isAfter(o.end) ? this.end : o.end;
    return new Range(s, e);
  }
  with(a, b) {
    if (a && !(a instanceof Position) && typeof a === 'object') return new Range(a.start ?? this.start, a.end ?? this.end);
    return new Range(a ?? this.start, b ?? this.end);
  }
}

class Selection extends Range {
  constructor(a, b, c, d) {
    if (typeof a === 'number') super(a, b, c, d);
    else super(a, b);
    this.anchor = typeof a === 'number' ? new Position(a, b) : a;
    this.active = typeof a === 'number' ? new Position(c, d) : b;
  }
  get isReversed() {
    return this.anchor === this.end;
  }
}

class CancellationTokenSource {
  constructor() {
    const emitter = new EventEmitter();
    this._emitter = emitter;
    this.token = { isCancellationRequested: false, onCancellationRequested: emitter.event };
  }
  cancel() {
    this.token.isCancellationRequested = true;
    this._emitter.fire();
  }
  dispose() {}
}

class ThemeIcon {
  constructor(id, color) {
    this.id = id;
    this.color = color;
  }
}
ThemeIcon.File = new ThemeIcon('file');
ThemeIcon.Folder = new ThemeIcon('folder');

class ThemeColor {
  constructor(id) {
    this.id = id;
  }
}

class MarkdownString {
  constructor(value, supportThemeIcons) {
    this.value = value || '';
    this.supportThemeIcons = !!supportThemeIcons;
    this.isTrusted = false;
  }
  appendText(v) {
    this.value += String(v).replace(/[\\`*_{}[\]()#+\-.!]/g, '\\$&');
    return this;
  }
  appendMarkdown(v) {
    this.value += v;
    return this;
  }
  appendCodeblock(code, lang) {
    this.value += '\n```' + (lang || '') + '\n' + code + '\n```\n';
    return this;
  }
}

class SnippetString {
  constructor(value) {
    this.value = value || '';
  }
  appendText(s) {
    this.value += String(s).replace(/\$|}|\\/g, '\\$&');
    return this;
  }
  appendPlaceholder(s, n) {
    this.value += '${' + (n || 1) + ':' + s + '}';
    return this;
  }
  appendTabstop(n) {
    this.value += '$' + (n || 0);
    return this;
  }
  appendVariable(name, def) {
    this.value += '${' + name + (def ? ':' + def : '') + '}';
    return this;
  }
}

class CodeActionKind {
  constructor(value) {
    this.value = value;
  }
  append(part) {
    return new CodeActionKind(this.value ? this.value + '.' + part : part);
  }
  intersects(other) {
    return this.contains(other) || other.contains(this);
  }
  contains(other) {
    return this.value === other.value || this.value === '' || other.value.startsWith(this.value + '.');
  }
}
CodeActionKind.Empty = new CodeActionKind('');
CodeActionKind.QuickFix = new CodeActionKind('quickfix');
CodeActionKind.Refactor = new CodeActionKind('refactor');
CodeActionKind.RefactorExtract = new CodeActionKind('refactor.extract');
CodeActionKind.RefactorInline = new CodeActionKind('refactor.inline');
CodeActionKind.RefactorMove = new CodeActionKind('refactor.move');
CodeActionKind.RefactorRewrite = new CodeActionKind('refactor.rewrite');
CodeActionKind.Source = new CodeActionKind('source');
CodeActionKind.SourceOrganizeImports = new CodeActionKind('source.organizeImports');
CodeActionKind.SourceFixAll = new CodeActionKind('source.fixAll');
CodeActionKind.Notebook = new CodeActionKind('notebook');

class TreeItem {
  constructor(labelOrUri, collapsibleState) {
    if (labelOrUri instanceof Uri) this.resourceUri = labelOrUri;
    else this.label = labelOrUri;
    this.collapsibleState = collapsibleState || 0;
  }
}

class TextEdit {
  constructor(range, newText) {
    this.range = range;
    this.newText = newText;
  }
  static replace(range, newText) {
    return new TextEdit(range, newText);
  }
  static insert(position, newText) {
    return new TextEdit(new Range(position, position), newText);
  }
  static delete(range) {
    return new TextEdit(range, '');
  }
}

class WorkspaceEdit {
  constructor() {
    this._edits = [];
  }
  replace(uri, range, newText) {
    this._edits.push({ uri, edit: new TextEdit(range, newText) });
  }
  insert(uri, position, newText) {
    this._edits.push({ uri, edit: TextEdit.insert(position, newText) });
  }
  delete(uri, range) {
    this._edits.push({ uri, edit: TextEdit.delete(range) });
  }
  set(uri, edits) {
    for (const e of edits || []) this._edits.push({ uri, edit: e });
  }
  get size() {
    return this._edits.length;
  }
  entries() {
    return this._edits.map((e) => [e.uri, [e.edit]]);
  }
}

class Location {
  constructor(uri, rangeOrPosition) {
    this.uri = uri;
    this.range = rangeOrPosition instanceof Position ? new Range(rangeOrPosition, rangeOrPosition) : rangeOrPosition;
  }
}

class Diagnostic {
  constructor(range, message, severity) {
    this.range = range;
    this.message = message;
    this.severity = severity === undefined ? 0 : severity;
  }
}

class simpleCtor {
  constructor(...args) {
    this.args = args;
  }
}

function plainClass(fields) {
  return class {
    constructor(...args) {
      fields.forEach((f, i) => {
        this[f] = args[i];
      });
    }
  };
}

function makeEnum(names, start) {
  const e = {};
  names.forEach((n, i) => {
    e[n] = (start || 0) + i;
    e[(start || 0) + i] = n;
  });
  return e;
}

function makeTextDocument(text, uri, languageId) {
  const content = typeof text === 'string' ? text : '';
  const lines = content.split(/\r?\n/);
  const docUri = uri || Uri.file('/sandbox/document.txt');
  const offsetAt = (pos) => {
    let off = 0;
    const line = Math.max(0, Math.min(pos.line, lines.length - 1));
    for (let i = 0; i < line; i++) off += lines[i].length + 1;
    return off + Math.max(0, Math.min(pos.character, lines[line].length));
  };
  const positionAt = (offset) => {
    let rem = Math.max(0, Math.min(offset, content.length));
    for (let i = 0; i < lines.length; i++) {
      if (rem <= lines[i].length) return new Position(i, rem);
      rem -= lines[i].length + 1;
    }
    return new Position(lines.length - 1, lines[lines.length - 1].length);
  };
  const lineAt = (x) => {
    const n = typeof x === 'number' ? x : x.line;
    if (n < 0 || n >= lines.length) throw new Error('Illegal value for `line`');
    const t = lines[n];
    const first = t.search(/\S|$/);
    return {
      lineNumber: n,
      text: t,
      range: new Range(n, 0, n, t.length),
      rangeIncludingLineBreak: new Range(n, 0, n + 1, 0),
      firstNonWhitespaceCharacterIndex: first,
      isEmptyOrWhitespace: first === t.length,
    };
  };
  return {
    uri: docUri,
    fileName: docUri.fsPath,
    isUntitled: false,
    languageId: languageId || 'plaintext',
    version: 1,
    isDirty: false,
    isClosed: false,
    eol: 1,
    lineCount: lines.length,
    save: () => Promise.resolve(true),
    getText: (range) => {
      if (!range) return content;
      return content.slice(offsetAt(range.start), offsetAt(range.end));
    },
    lineAt,
    offsetAt,
    positionAt,
    getWordRangeAtPosition: (pos, re) => {
      const t = lines[Math.max(0, Math.min(pos.line, lines.length - 1))];
      const rx = new RegExp(re ? re.source : '[\\w$]+', 'g');
      let m;
      while ((m = rx.exec(t))) {
        if (m.index <= pos.character && pos.character <= m.index + m[0].length) return new Range(pos.line, m.index, pos.line, m.index + m[0].length);
        if (m[0].length === 0) rx.lastIndex++;
      }
      return undefined;
    },
    validateRange: (r) => r,
    validatePosition: (p) => p,
  };
}

let configDefaults = null;

function loadConfigDefaults() {
  if (configDefaults) return configDefaults;
  configDefaults = new Map();
  const root = process.env.FCH_EXT_ROOT;
  if (!root) return configDefaults;
  try {
    const pkg = JSON.parse(require('fs').readFileSync(path.join(root, 'package.json'), 'utf8'));
    const contrib = pkg.contributes && pkg.contributes.configuration;
    const blocks = Array.isArray(contrib) ? contrib : contrib ? [contrib] : [];
    for (const b of blocks) {
      const props = (b && b.properties) || {};
      for (const [k, v] of Object.entries(props)) if (v && Object.prototype.hasOwnProperty.call(v, 'default')) configDefaults.set(k, v.default);
    }
  } catch (e) {}
  return configDefaults;
}

function makeConfiguration(section) {
  const values = new Map();
  const prefix = typeof section === 'string' && section ? section + '.' : '';
  const defaults = loadConfigDefaults();
  const lookup = (key) => {
    const full = prefix + key;
    if (defaults.has(full)) return defaults.get(full);
    const nested = {};
    let found = false;
    for (const [k, v] of defaults) {
      if (k.startsWith(full + '.')) {
        nested[k.slice(full.length + 1)] = v;
        found = true;
      }
    }
    return found ? nested : undefined;
  };
  return {
    get: (key, def) => {
      if (values.has(key)) return values.get(key);
      if (key === undefined || key === null) return def;
      const d = lookup(key);
      if (d !== undefined) return JSON.parse(JSON.stringify(d));
      return def;
    },
    has: (key) => values.has(key) || lookup(key) !== undefined,
    inspect: () => undefined,
    update: (key, value) => {
      values.set(key, value);
      return Promise.resolve();
    },
  };
}

function makeMemento() {
  const m = new Map();
  return {
    get: (k, d) => (m.has(k) ? m.get(k) : d),
    update: (k, v) => {
      m.set(k, v);
      return Promise.resolve();
    },
    keys: () => [...m.keys()],
    setKeysForSync: () => {},
  };
}

function makeOutputChannel(name) {
  return {
    name: name || 'output',
    append() {},
    appendLine() {},
    replace() {},
    clear() {},
    show() {},
    hide() {},
    dispose() {},
    trace() {},
    debug() {},
    info() {},
    warn() {},
    error() {},
    logLevel: 2,
    onDidChangeLogLevel: new EventEmitter().event,
  };
}

function makeExtensionContext(root) {
  const base = root || process.env.FCH_EXT_ROOT || '/sandbox/extension';
  const secrets = new Map();
  return {
    subscriptions: [],
    workspaceState: makeMemento(),
    globalState: makeMemento(),
    secrets: {
      get: (k) => Promise.resolve(secrets.get(k)),
      store: (k, v) => {
        secrets.set(k, v);
        return Promise.resolve();
      },
      delete: (k) => {
        secrets.delete(k);
        return Promise.resolve();
      },
      onDidChange: new EventEmitter().event,
    },
    extensionUri: Uri.file(base),
    extensionPath: base,
    environmentVariableCollection: makeMock('environmentVariableCollection'),
    asAbsolutePath: (p) => path.join(base, p),
    storageUri: Uri.file('/sandbox/storage'),
    storagePath: '/sandbox/storage',
    globalStorageUri: Uri.file('/sandbox/globalStorage'),
    globalStoragePath: '/sandbox/globalStorage',
    logUri: Uri.file('/sandbox/log'),
    logPath: '/sandbox/log',
    extensionMode: 3,
    extension: ownExtension() || { id: 'sandbox.extension', extensionUri: Uri.file(base), extensionPath: base, isActive: true, packageJSON: {}, exports: undefined, activate: () => Promise.resolve() },
  };
}

function disposableFn() {
  return () => new Disposable(() => {});
}

function eventFn() {
  return new EventEmitter().event;
}

const window = makeMock('vscode.window');
function firstChoice(args) {
  const items = args.slice(1).filter((x) => x !== undefined && x !== null && !(typeof x === 'object' && !Array.isArray(x) && x.modal !== undefined && x.title === undefined && x.label === undefined));
  return items.length ? items[0] : undefined;
}

Object.assign(window, {
  showInformationMessage: (...a) => Promise.resolve(firstChoice(a)),
  showWarningMessage: (...a) => Promise.resolve(firstChoice(a)),
  showErrorMessage: (...a) => Promise.resolve(firstChoice(a)),
  showQuickPick: (items) =>
    Promise.resolve(items).then((list) => {
      if (Array.isArray(list) && list.length) return list[0];
      return undefined;
    }),
  showInputBox: (opts) => Promise.resolve(opts && typeof opts.value === 'string' && opts.value ? opts.value : 'input'),
  showOpenDialog: () => Promise.resolve(undefined),
  showSaveDialog: () => Promise.resolve(undefined),
  showTextDocument: () => Promise.resolve(makeMock('TextEditor')),
  showWorkspaceFolderPick: () => Promise.resolve(undefined),
  createOutputChannel: (name) => makeOutputChannel(name),
  createStatusBarItem: () => makeMock('StatusBarItem'),
  createTerminal: () => makeMock('Terminal'),
  createWebviewPanel: () => makeMock('WebviewPanel'),
  createTreeView: () => makeMock('TreeView'),
  createQuickPick: () => makeMock('QuickPick'),
  createInputBox: () => makeMock('InputBox'),
  createTextEditorDecorationType: () => makeMock('TextEditorDecorationType'),
  registerTreeDataProvider: disposableFn(),
  registerWebviewViewProvider: disposableFn(),
  registerWebviewPanelSerializer: disposableFn(),
  registerCustomEditorProvider: disposableFn(),
  registerUriHandler: disposableFn(),
  registerFileDecorationProvider: disposableFn(),
  registerTerminalLinkProvider: disposableFn(),
  registerTerminalProfileProvider: disposableFn(),
  withProgress: (opts, task) => Promise.resolve().then(() => task({ report() {} }, new CancellationTokenSource().token)),
  setStatusBarMessage: () => new Disposable(() => {}),
  onDidChangeActiveTextEditor: eventFn(),
  onDidChangeVisibleTextEditors: eventFn(),
  onDidChangeTextEditorSelection: eventFn(),
  onDidChangeTextEditorVisibleRanges: eventFn(),
  onDidChangeWindowState: eventFn(),
  onDidChangeActiveColorTheme: eventFn(),
  onDidOpenTerminal: eventFn(),
  onDidCloseTerminal: eventFn(),
  onDidChangeActiveTerminal: eventFn(),
  activeTextEditor: undefined,
  visibleTextEditors: [],
  terminals: [],
  state: { focused: true },
  activeColorTheme: { kind: 2 },
});

const workspaceFs = makeMock('vscode.workspace.fs');
Object.assign(workspaceFs, {
  readFile: () => Promise.resolve(new Uint8Array(0)),
  writeFile: () => Promise.resolve(),
  delete: () => Promise.resolve(),
  rename: () => Promise.resolve(),
  copy: () => Promise.resolve(),
  createDirectory: () => Promise.resolve(),
  readDirectory: () => Promise.resolve([]),
  stat: () => Promise.reject(Object.assign(new Error('EntryNotFound (FileSystemError)'), { code: 'FileNotFound' })),
});

const workspace = makeMock('vscode.workspace');
Object.assign(workspace, {
  getConfiguration: (section) => makeConfiguration(section),
  workspaceFolders: undefined,
  rootPath: undefined,
  name: undefined,
  workspaceFile: undefined,
  textDocuments: [],
  fs: workspaceFs,
  isTrusted: true,
  findFiles: () => Promise.resolve([]),
  openTextDocument: (x) => Promise.resolve(makeTextDocument(typeof x === 'object' && x && typeof x.content === 'string' ? x.content : '', x instanceof Uri ? x : undefined)),
  applyEdit: () => Promise.resolve(true),
  saveAll: () => Promise.resolve(true),
  getWorkspaceFolder: () => undefined,
  asRelativePath: (p) => (typeof p === 'string' ? p : p && p.fsPath ? p.fsPath : ''),
  createFileSystemWatcher: () => ({
    onDidCreate: eventFn(),
    onDidChange: eventFn(),
    onDidDelete: eventFn(),
    dispose() {},
  }),
  registerTextDocumentContentProvider: disposableFn(),
  registerFileSystemProvider: disposableFn(),
  registerTaskProvider: disposableFn(),
  registerNotebookSerializer: disposableFn(),
  onDidChangeConfiguration: eventFn(),
  onDidOpenTextDocument: eventFn(),
  onDidCloseTextDocument: eventFn(),
  onDidSaveTextDocument: eventFn(),
  onDidChangeTextDocument: eventFn(),
  onWillSaveTextDocument: eventFn(),
  onDidChangeWorkspaceFolders: eventFn(),
  onDidCreateFiles: eventFn(),
  onDidDeleteFiles: eventFn(),
  onDidRenameFiles: eventFn(),
  onDidGrantWorkspaceTrust: eventFn(),
  onDidOpenNotebookDocument: eventFn(),
  onDidCloseNotebookDocument: eventFn(),
});

const commands = makeMock('vscode.commands');
Object.assign(commands, {
  registerCommand: disposableFn(),
  registerTextEditorCommand: disposableFn(),
  executeCommand: () => Promise.resolve(undefined),
  getCommands: () => Promise.resolve([]),
});

const languages = makeMock('vscode.languages');
for (const k of [
  'registerCompletionItemProvider',
  'registerHoverProvider',
  'registerDefinitionProvider',
  'registerCodeActionsProvider',
  'registerCodeLensProvider',
  'registerDocumentFormattingEditProvider',
  'registerDocumentRangeFormattingEditProvider',
  'registerOnTypeFormattingEditProvider',
  'registerDocumentSymbolProvider',
  'registerWorkspaceSymbolProvider',
  'registerReferenceProvider',
  'registerRenameProvider',
  'registerSignatureHelpProvider',
  'registerDocumentLinkProvider',
  'registerColorProvider',
  'registerFoldingRangeProvider',
  'registerDocumentHighlightProvider',
  'registerImplementationProvider',
  'registerTypeDefinitionProvider',
  'registerDeclarationProvider',
  'registerSelectionRangeProvider',
  'registerInlayHintsProvider',
  'registerDocumentSemanticTokensProvider',
  'registerInlineCompletionItemProvider',
  'setLanguageConfiguration',
]) {
  languages[k] = disposableFn();
}
Object.assign(languages, {
  createDiagnosticCollection: (name) => {
    const m = new Map();
    return {
      name,
      set: (u, d) => (u && !Array.isArray(u) ? m.set(u.toString(), d) : undefined),
      delete: (u) => m.delete(u.toString()),
      clear: () => m.clear(),
      get: (u) => m.get(u.toString()),
      has: (u) => m.has(u.toString()),
      forEach: (cb) => m.forEach((v, k) => cb(Uri.parse(k), v)),
      dispose: () => m.clear(),
    };
  },
  getLanguages: () => Promise.resolve([]),
  match: () => 0,
  getDiagnostics: () => [],
  onDidChangeDiagnostics: eventFn(),
  setTextDocumentLanguage: (d) => Promise.resolve(d),
});

const env = makeMock('vscode.env');
Object.assign(env, {
  appName: 'Visual Studio Code',
  appRoot: '/sandbox/vscode',
  language: 'en',
  machineId: 'sandbox-machine',
  sessionId: 'sandbox-session',
  uriScheme: 'vscode',
  remoteName: undefined,
  shell: '/bin/sh',
  uiKind: 1,
  isTelemetryEnabled: false,
  onDidChangeTelemetryEnabled: eventFn(),
  clipboard: { readText: () => Promise.resolve(''), writeText: () => Promise.resolve() },
  openExternal: () => Promise.resolve(true),
  asExternalUri: (u) => Promise.resolve(u),
  createTelemetryLogger: () => makeMock('TelemetryLogger'),
});

function ownExtension() {
  const root = process.env.FCH_EXT_ROOT;
  if (!root) return undefined;
  let pkg = {};
  try {
    pkg = JSON.parse(require('fs').readFileSync(path.join(root, 'package.json'), 'utf8'));
  } catch (e) {}
  const id = ((pkg.publisher || 'publisher') + '.' + (pkg.name || 'extension'));
  return { id, extensionUri: Uri.file(root), extensionPath: root, isActive: true, packageJSON: pkg, extensionKind: 1, exports: undefined, activate: () => Promise.resolve(undefined) };
}

const dependencyExtensions = new Map();

function dependencyExtension(id) {
  const own = ownExtension();
  const deps = own && Array.isArray(own.packageJSON.extensionDependencies) ? own.packageJSON.extensionDependencies.map((d) => String(d).toLowerCase()) : [];
  const key = String(id).toLowerCase();
  if (!deps.includes(key)) return undefined;
  if (!dependencyExtensions.has(key)) {
    const exportsMock = makeMock('extension:' + id + '.exports');
    dependencyExtensions.set(key, { id, extensionUri: Uri.file('/sandbox/extensions/' + id), extensionPath: '/sandbox/extensions/' + id, isActive: true, packageJSON: { name: id }, extensionKind: 1, exports: exportsMock, activate: () => Promise.resolve(exportsMock) });
  }
  return dependencyExtensions.get(key);
}

const extensions = makeMock('vscode.extensions');
Object.assign(extensions, {
  getExtension: (id) => {
    if (typeof id !== 'string') return undefined;
    const own = ownExtension();
    if (own && own.id.toLowerCase() === id.toLowerCase()) return own;
    return dependencyExtension(id);
  },
  all: [],
  onDidChange: eventFn(),
});

const api = {
  version: '1.95.0',
  Disposable,
  EventEmitter,
  Uri,
  Position,
  Range,
  Selection,
  CancellationTokenSource,
  CancellationError: class CancellationError extends Error {
    constructor() {
      super('Canceled');
      this.name = 'Canceled';
    }
  },
  ThemeIcon,
  ThemeColor,
  MarkdownString,
  SnippetString,
  TreeItem,
  TextEdit,
  WorkspaceEdit,
  Location,
  Diagnostic,
  DiagnosticRelatedInformation: plainClass(['location', 'message']),
  Hover: plainClass(['contents', 'range']),
  CodeLens: plainClass(['range', 'command']),
  CodeAction: plainClass(['title', 'kind']),
  CompletionItem: plainClass(['label', 'kind']),
  CompletionList: plainClass(['items', 'isIncomplete']),
  DocumentLink: plainClass(['range', 'target']),
  FoldingRange: plainClass(['start', 'end', 'kind']),
  SymbolInformation: plainClass(['name', 'kind', 'containerName', 'location']),
  DocumentSymbol: class {
    constructor(name, detail, kind, range, selectionRange) {
      Object.assign(this, { name, detail, kind, range, selectionRange, children: [] });
    }
  },
  ParameterInformation: plainClass(['label', 'documentation']),
  SignatureInformation: class {
    constructor(label, documentation) {
      Object.assign(this, { label, documentation, parameters: [] });
    }
  },
  SignatureHelp: class {
    constructor() {
      Object.assign(this, { signatures: [], activeSignature: 0, activeParameter: 0 });
    }
  },
  Color: plainClass(['red', 'green', 'blue', 'alpha']),
  ColorInformation: plainClass(['range', 'color']),
  ColorPresentation: plainClass(['label']),
  InlayHint: plainClass(['position', 'label', 'kind']),
  SemanticTokensLegend: plainClass(['tokenTypes', 'tokenModifiers']),
  SemanticTokensBuilder: class {
    constructor() {
      this.data = [];
    }
    push(...a) {
      this.data.push(...a.filter((x) => typeof x === 'number'));
    }
    build() {
      return { data: new Uint32Array(this.data) };
    }
  },
  RelativePattern: plainClass(['base', 'pattern']),
  ShellExecution: simpleCtor,
  ProcessExecution: simpleCtor,
  Task: simpleCtor,
  TaskGroup: { Build: {}, Test: {}, Clean: {}, Rebuild: {} },
  DebugAdapterExecutable: simpleCtor,
  DebugAdapterServer: simpleCtor,
  DebugAdapterInlineImplementation: simpleCtor,
  SourceBreakpoint: simpleCtor,
  FunctionBreakpoint: simpleCtor,
  TestMessage: simpleCtor,
  NotebookCellData: plainClass(['kind', 'value', 'languageId']),
  NotebookData: plainClass(['cells']),
  NotebookCellOutput: plainClass(['items', 'metadata']),
  NotebookCellOutputItem: Object.assign(plainClass(['data', 'mime']), {
    text: (v, mime) => ({ data: Buffer.from(String(v)), mime: mime || 'text/plain' }),
    json: (v, mime) => ({ data: Buffer.from(JSON.stringify(v)), mime: mime || 'application/json' }),
    error: (e) => ({ data: Buffer.from(String(e && e.message)), mime: 'application/vnd.code.notebook.error' }),
  }),
  FileSystemError: Object.assign(
    class FileSystemError extends Error {
      constructor(m) {
        super(typeof m === 'string' ? m : 'FileSystemError');
        this.code = 'Unknown';
      }
    },
    {
      FileNotFound: (m) => Object.assign(new Error(String(m || 'FileNotFound')), { code: 'FileNotFound' }),
      FileExists: (m) => Object.assign(new Error(String(m || 'FileExists')), { code: 'FileExists' }),
      FileNotADirectory: (m) => Object.assign(new Error(String(m || 'FileNotADirectory')), { code: 'FileNotADirectory' }),
      FileIsADirectory: (m) => Object.assign(new Error(String(m || 'FileIsADirectory')), { code: 'FileIsADirectory' }),
      NoPermissions: (m) => Object.assign(new Error(String(m || 'NoPermissions')), { code: 'NoPermissions' }),
      Unavailable: (m) => Object.assign(new Error(String(m || 'Unavailable')), { code: 'Unavailable' }),
    },
  ),
  StatusBarAlignment: makeEnum(['Left', 'Right'], 1),
  ViewColumn: Object.assign(makeEnum(['One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine'], 1), { Active: -1, Beside: -2 }),
  TreeItemCollapsibleState: makeEnum(['None', 'Collapsed', 'Expanded'], 0),
  DiagnosticSeverity: makeEnum(['Error', 'Warning', 'Information', 'Hint'], 0),
  DiagnosticTag: makeEnum(['Unnecessary', 'Deprecated'], 1),
  ConfigurationTarget: makeEnum(['Global', 'Workspace', 'WorkspaceFolder'], 1),
  EndOfLine: makeEnum(['LF', 'CRLF'], 1),
  OverviewRulerLane: { Left: 1, Center: 2, Right: 4, Full: 7 },
  DecorationRangeBehavior: makeEnum(['OpenOpen', 'ClosedClosed', 'OpenClosed', 'ClosedOpen'], 0),
  TextEditorRevealType: makeEnum(['Default', 'InCenter', 'InCenterIfOutsideViewport', 'AtTop'], 0),
  TextEditorCursorStyle: makeEnum(['Line', 'Block', 'Underline', 'LineThin', 'BlockOutline', 'UnderlineThin'], 1),
  ProgressLocation: { SourceControl: 1, Window: 10, Notification: 15 },
  CompletionItemKind: makeEnum(
    ['Text', 'Method', 'Function', 'Constructor', 'Field', 'Variable', 'Class', 'Interface', 'Module', 'Property', 'Unit', 'Value', 'Enum', 'Keyword', 'Snippet', 'Color', 'File', 'Reference', 'Folder', 'EnumMember', 'Constant', 'Struct', 'Event', 'Operator', 'TypeParameter', 'User', 'Issue'],
    0,
  ),
  SymbolKind: makeEnum(
    ['File', 'Module', 'Namespace', 'Package', 'Class', 'Method', 'Property', 'Field', 'Constructor', 'Enum', 'Interface', 'Function', 'Variable', 'Constant', 'String', 'Number', 'Boolean', 'Array', 'Object', 'Key', 'Null', 'EnumMember', 'Struct', 'Event', 'Operator', 'TypeParameter'],
    0,
  ),
  FileType: { Unknown: 0, File: 1, Directory: 2, SymbolicLink: 64 },
  ExtensionMode: makeEnum(['Production', 'Development', 'Test'], 1),
  ExtensionKind: makeEnum(['UI', 'Workspace'], 1),
  UIKind: makeEnum(['Desktop', 'Web'], 1),
  ColorThemeKind: makeEnum(['Light', 'Dark', 'HighContrast', 'HighContrastLight'], 1),
  FoldingRangeKind: makeEnum(['Comment', 'Imports', 'Region'], 1),
  IndentAction: makeEnum(['None', 'Indent', 'IndentOutdent', 'Outdent'], 0),
  TextDocumentSaveReason: makeEnum(['Manual', 'AfterDelay', 'FocusOut'], 1),
  NotebookCellKind: makeEnum(['Markup', 'Code'], 1),
  TaskScope: { Global: 1, Workspace: 2 },
  TaskRevealKind: makeEnum(['Always', 'Silent', 'Never'], 1),
  TaskPanelKind: makeEnum(['Shared', 'Dedicated', 'New'], 1),
  QuickPickItemKind: { Separator: -1, Default: 0 },
  InlayHintKind: makeEnum(['Type', 'Parameter'], 1),
  CodeActionKind: CodeActionKind,
  window,
  workspace,
  commands,
  languages,
  env,
  extensions,
  debug: makeMock('vscode.debug'),
  tasks: makeMock('vscode.tasks'),
  scm: makeMock('vscode.scm'),
  tests: makeMock('vscode.tests'),
  notebooks: makeMock('vscode.notebooks'),
  authentication: makeMock('vscode.authentication'),
  comments: makeMock('vscode.comments'),
  l10n: { t: (m, ...a) => (typeof m === 'string' ? m.replace(/\{(\d+)\}/g, (x, i) => String(a[i])) : m && m.message ? m.message : ''), bundle: undefined, uri: undefined },
  lm: makeMock('vscode.lm'),
  chat: makeMock('vscode.chat'),
  makeTextDocument,
  makeExtensionContext,
  makeConfiguration,
};

const root = makeMock('vscode');
for (const [k, v] of Object.entries(api)) root[k] = v;
root.default = root;
root.__esModule = true;

module.exports = root;
