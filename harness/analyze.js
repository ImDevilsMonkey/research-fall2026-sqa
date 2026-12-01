'use strict';

const path = require('path');
const fs = require('fs');
const ts = require('typescript');

const MAX_DEPTH = 3;
const MAX_PROPS = 12;
const CHUNK = 200;

function findTsconfig(dir, stopAt) {
  let cur = dir;
  while (true) {
    const cand = path.join(cur, 'tsconfig.json');
    if (fs.existsSync(cand)) return cand;
    if (cur === stopAt || path.dirname(cur) === cur) return null;
    cur = path.dirname(cur);
  }
}

function compilerOptionsFor(tsconfig) {
  const base = {
    target: ts.ScriptTarget.ES2020,
    module: ts.ModuleKind.CommonJS,
    moduleResolution: ts.ModuleResolutionKind.Node10,
    esModuleInterop: true,
    allowSyntheticDefaultImports: true,
    experimentalDecorators: true,
    jsx: ts.JsxEmit.Preserve,
    strict: false,
  };
  if (!tsconfig) return base;
  try {
    const cfg = ts.readConfigFile(tsconfig, ts.sys.readFile);
    if (cfg.error) return base;
    const parsed = ts.parseJsonConfigFileContent(cfg.config, ts.sys, path.dirname(tsconfig));
    const o = Object.assign({}, base, parsed.options);
    if (o.moduleResolution === ts.ModuleResolutionKind.Bundler && o.module !== ts.ModuleKind.ESNext && o.module !== ts.ModuleKind.Preserve) o.module = ts.ModuleKind.ESNext;
    return o;
  } catch (e) {
    return base;
  }
}

function isVscodeDecl(sym) {
  const decls = (sym && sym.declarations) || [];
  return decls.some((d) => {
    const f = d.getSourceFile().fileName.replace(/\\/g, '/');
    return /\/@types\/vscode\/|\/vscode\/vscode\.d\.ts$|vscode\.d\.ts$|vscode\.proposed\./.test(f);
  });
}

function typeText(checker, type) {
  try {
    return checker.typeToString(type, undefined, ts.TypeFormatFlags.NoTruncation).slice(0, 120);
  } catch (e) {
    return 'unknown';
  }
}

function describe(checker, type, depth, seen) {
  if (!type) return { k: 'any' };
  const f = type.flags;
  if (f & ts.TypeFlags.Any) return { k: 'any' };
  if (f & ts.TypeFlags.Unknown) return { k: 'unknown' };
  if (f & ts.TypeFlags.Never) return { k: 'never' };
  if (f & ts.TypeFlags.StringLiteral) return { k: 'lit', v: type.value };
  if (f & ts.TypeFlags.NumberLiteral) return { k: 'lit', v: type.value };
  if (f & ts.TypeFlags.BigIntLiteral) return { k: 'bigintlit', v: (type.value.negative ? '-' : '') + type.value.base10Value };
  if (f & ts.TypeFlags.BooleanLiteral) return { k: 'lit', v: type.intrinsicName === 'true' };
  if (f & ts.TypeFlags.String || f & ts.TypeFlags.TemplateLiteral || f & ts.TypeFlags.StringMapping) return { k: 'string' };
  if (f & ts.TypeFlags.Number) return { k: 'number' };
  if (f & ts.TypeFlags.BigInt) return { k: 'bigint' };
  if (f & ts.TypeFlags.Boolean) return { k: 'boolean' };
  if (f & ts.TypeFlags.Null) return { k: 'null' };
  if (f & ts.TypeFlags.Undefined) return { k: 'undefined' };
  if (f & ts.TypeFlags.Void) return { k: 'void' };
  if (f & ts.TypeFlags.ESSymbolLike) return { k: 'symbol' };
  if (f & ts.TypeFlags.NonPrimitive) return { k: 'object', props: [] };
  if (f & ts.TypeFlags.TypeParameter) {
    const c = checker.getBaseConstraintOfType(type);
    if (c && c !== type && !(c.flags & ts.TypeFlags.Unknown)) return describe(checker, c, depth, seen);
    return { k: 'any' };
  }
  if (f & ts.TypeFlags.Union) {
    const parts = type.types.map((t) => describe(checker, t, depth, seen));
    const hasTrue = parts.some((p) => p.k === 'lit' && p.v === true);
    const hasFalse = parts.some((p) => p.k === 'lit' && p.v === false);
    let merged = parts;
    if (hasTrue && hasFalse) merged = parts.filter((p) => !(p.k === 'lit' && typeof p.v === 'boolean')).concat([{ k: 'boolean' }]);
    if (merged.every((p) => p.k === 'lit')) return { k: 'lits', vs: merged.map((p) => p.v) };
    if (merged.length === 1) return merged[0];
    return { k: 'union', of: merged.slice(0, 8) };
  }
  if (f & ts.TypeFlags.Intersection) {
    const objs = type.types.filter((t) => t.flags & ts.TypeFlags.Object);
    if (objs.length === 0) return describe(checker, type.types[0], depth, seen);
    return describeObject(checker, type, depth, seen);
  }
  if (f & ts.TypeFlags.Object) return describeObject(checker, type, depth, seen);
  if (f & ts.TypeFlags.Index || f & ts.TypeFlags.IndexedAccess || f & ts.TypeFlags.Conditional || f & ts.TypeFlags.Substitution) {
    const c = checker.getBaseConstraintOfType(type);
    if (c && c !== type) return describe(checker, c, depth, seen);
    return { k: 'any' };
  }
  return { k: 'any' };
}

function typeArgs(checker, type) {
  try {
    return checker.getTypeArguments(type) || [];
  } catch (e) {
    return type.typeArguments || type.aliasTypeArguments || [];
  }
}

function describeObject(checker, type, depth, seen) {
  if (checker.isTupleType && checker.isTupleType(type)) {
    if (depth >= MAX_DEPTH) return { k: 'deep' };
    return { k: 'tuple', of: typeArgs(checker, type).slice(0, 8).map((t) => describe(checker, t, depth + 1, seen)) };
  }
  if (checker.isArrayType && checker.isArrayType(type)) {
    if (depth >= MAX_DEPTH) return { k: 'array', of: { k: 'deep' } };
    const a = typeArgs(checker, type);
    return { k: 'array', of: describe(checker, a[0], depth + 1, seen) };
  }
  const sym = type.aliasSymbol && isVscodeDecl(type.aliasSymbol) ? type.aliasSymbol : type.getSymbol();
  const name = sym ? sym.getName() : '';
  if (sym && isVscodeDecl(sym)) return { k: 'vscode', name };
  const args = type.aliasTypeArguments || typeArgs(checker, type);
  if (name === 'Promise' || name === 'PromiseLike' || name === 'Thenable') return { k: 'promise', of: describe(checker, args[0], depth + 1, seen) };
  if (name === 'Array' || name === 'ReadonlyArray') return { k: 'array', of: describe(checker, args[0], depth + 1, seen) };
  if (name === 'Map' || name === 'ReadonlyMap' || name === 'WeakMap') return { k: 'map', key: describe(checker, args[0], MAX_DEPTH, seen), val: describe(checker, args[1], depth + 1, seen) };
  if (name === 'Set' || name === 'ReadonlySet' || name === 'WeakSet') return { k: 'set', of: describe(checker, args[0], MAX_DEPTH, seen) };
  if (name === 'Date') return { k: 'date' };
  if (name === 'RegExp') return { k: 'regexp' };
  if (name === 'Buffer') return { k: 'buffer' };
  if (/^(Uint8|Int8|Uint16|Int16|Uint32|Int32|Float32|Float64|Uint8Clamped)Array$/.test(name) || name === 'ArrayBuffer') return { k: 'bytes' };
  if (name === 'Error' || /Error$/.test(name)) return { k: 'error' };
  if (name === 'Function' || name === 'CallableFunction') return { k: 'func', ret: { k: 'any' } };
  const calls = type.getCallSignatures();
  if (calls.length > 0) {
    const ret = depth >= MAX_DEPTH ? { k: 'any' } : describe(checker, calls[0].getReturnType(), depth + 1, seen);
    return { k: 'func', ret };
  }
  const strIdx = type.getStringIndexType && type.getStringIndexType();
  const numIdx = type.getNumberIndexType && type.getNumberIndexType();
  const props = checker.getPropertiesOfType(type);
  if ((strIdx || numIdx) && props.length === 0) {
    if (depth >= MAX_DEPTH) return { k: 'deep' };
    return { k: 'dict', of: describe(checker, strIdx || numIdx, depth + 1, seen) };
  }
  if (depth >= MAX_DEPTH) return { k: 'deep' };
  const id = type.id;
  if (seen.has(id)) return { k: 'deep' };
  const isClass = !!(sym && sym.flags & ts.SymbolFlags.Class);
  if (props.length > MAX_PROPS) return { k: 'mock', name: name || 'object' };
  seen.add(id);
  const out = [];
  for (const p of props) {
    const pn = p.getName();
    if (pn.startsWith('__@') || pn.startsWith('#')) continue;
    let pt;
    try {
      pt = checker.getTypeOfSymbol ? checker.getTypeOfSymbol(p) : checker.getTypeOfSymbolAtLocation(p, p.valueDeclaration || p.declarations[0]);
    } catch (e) {
      pt = undefined;
    }
    out.push({ n: pn, d: describe(checker, pt, depth + 1, seen), opt: !!(p.flags & ts.SymbolFlags.Optional) });
  }
  seen.delete(id);
  return { k: 'object', props: out, cls: isClass ? name : undefined };
}

function paramScore(d) {
  switch (d.k) {
    case 'string':
    case 'number':
    case 'boolean':
    case 'bigint':
    case 'lit':
    case 'lits':
      return 4;
    case 'array':
      return ['string', 'number', 'boolean', 'lit', 'lits'].includes(d.of.k) ? 4 : 2;
    case 'union':
      return 3;
    case 'vscode':
      return ['Uri', 'Position', 'Range', 'Selection', 'TextDocument', 'TextLine', 'CancellationToken'].includes(d.name) ? 3 : 1;
    case 'object':
    case 'tuple':
    case 'dict':
    case 'map':
    case 'set':
    case 'date':
    case 'regexp':
    case 'bytes':
    case 'buffer':
      return 2;
    case 'func':
      return 1;
    case 'mock':
      return -2;
    default:
      return 0;
  }
}

function hasModifier(node, kind) {
  const mods = ts.canHaveModifiers && ts.canHaveModifiers(node) ? ts.getModifiers(node) : node.modifiers;
  return !!(mods && mods.some((m) => m.kind === kind));
}

function unwrapFn(expr) {
  let e = expr;
  while (e && (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || (ts.isSatisfiesExpression && ts.isSatisfiesExpression(e)) || ts.isTypeAssertionExpression(e))) e = e.expression;
  if (e && (ts.isArrowFunction(e) || ts.isFunctionExpression(e))) return e;
  return null;
}

function signatureOf(checker, decl) {
  try {
    return checker.getSignatureFromDeclaration(decl);
  } catch (e) {
    return undefined;
  }
}

function paramsOf(checker, decl, sig) {
  const params = [];
  decl.parameters.forEach((p, i) => {
    let name = ts.isIdentifier(p.name) ? p.name.text : 'arg' + i;
    if (!ts.isIdentifier(p.name)) name = ts.isObjectBindingPattern(p.name) ? '{' + p.name.elements.map((e) => (ts.isIdentifier(e.name) ? e.name.text : '_')).join(', ') + '}' : '[' + i + ']';
    if (name === 'this') return;
    let t;
    try {
      t = checker.getTypeAtLocation(p);
    } catch (e) {
      t = undefined;
    }
    const rest = !!p.dotDotDotToken;
    let d = describe(checker, t, 0, new Set());
    if (rest && d.k === 'array') d = d.of;
    else if (rest) d = { k: 'any' };
    params.push({
      name,
      desc: d,
      typeText: p.type ? p.type.getText().replace(/\s+/g, ' ').slice(0, 120) : t ? typeText(checker, t) : 'any',
      optional: !!p.questionToken || !!p.initializer,
      rest,
    });
  });
  return params;
}

function returnOf(checker, decl, sig) {
  let rt;
  try {
    rt = sig ? sig.getReturnType() : undefined;
  } catch (e) {
    rt = undefined;
  }
  const d = rt ? describe(checker, rt, 1, new Set()) : { k: 'any' };
  return { desc: d, text: decl.type ? decl.type.getText().replace(/\s+/g, ' ').slice(0, 120) : rt ? typeText(checker, rt) : 'any', declared: !!decl.type };
}

function candidateScore(c) {
  let s = { function: 30, 'default-function': 30, static: 20, method: 14 }[c.kind] || 10;
  if (c.exported) s += 6;
  if (c.params.length === 0) s -= 4;
  if (c.params.length > 6) s -= 6;
  for (const p of c.params) s += paramScore(p.desc);
  if (/^(activate|deactivate|main|run|dispose)$/.test(c.name)) s -= 8;
  if (c.isGenerator) s -= 3;
  if (c.ret.desc.k !== 'any' && c.ret.desc.k !== 'void' && c.ret.desc.k !== 'unknown') s += 2;
  return s;
}

function collectCandidates(checker, sf) {
  const out = [];
  const lineOf = (node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  for (const st of sf.statements) {
    if (ts.isFunctionDeclaration(st) && st.body) {
      if (hasModifier(st, ts.SyntaxKind.DeclareKeyword)) continue;
      const isDefault = hasModifier(st, ts.SyntaxKind.DefaultKeyword);
      if (!st.name && !isDefault) continue;
      const sig = signatureOf(checker, st);
      out.push({
        kind: st.name ? 'function' : 'default-function',
        name: st.name ? st.name.text : 'default',
        localName: st.name ? st.name.text : null,
        exported: hasModifier(st, ts.SyntaxKind.ExportKeyword),
        isAsync: hasModifier(st, ts.SyntaxKind.AsyncKeyword),
        isGenerator: !!st.asteriskToken,
        line: lineOf(st),
        params: paramsOf(checker, st, sig),
        ret: returnOf(checker, st, sig),
      });
    } else if (ts.isVariableStatement(st) && !hasModifier(st, ts.SyntaxKind.DeclareKeyword)) {
      for (const d of st.declarationList.declarations) {
        if (!ts.isIdentifier(d.name) || !d.initializer) continue;
        const fn = unwrapFn(d.initializer);
        if (!fn) continue;
        const sig = signatureOf(checker, fn);
        out.push({
          kind: 'function',
          name: d.name.text,
          localName: d.name.text,
          exported: hasModifier(st, ts.SyntaxKind.ExportKeyword),
          isAsync: hasModifier(fn, ts.SyntaxKind.AsyncKeyword),
          isGenerator: !!fn.asteriskToken,
          line: lineOf(d),
          params: paramsOf(checker, fn, sig),
          ret: returnOf(checker, fn, sig),
        });
      }
    } else if (ts.isClassDeclaration(st) && st.name && !hasModifier(st, ts.SyntaxKind.DeclareKeyword)) {
      const cls = st.name.text;
      const abstractClass = hasModifier(st, ts.SyntaxKind.AbstractKeyword);
      const exported = hasModifier(st, ts.SyntaxKind.ExportKeyword);
      let ctorParams = [];
      for (const m of st.members) {
        if (ts.isConstructorDeclaration(m) && m.body) ctorParams = paramsOf(checker, m, signatureOf(checker, m));
      }
      for (const m of st.members) {
        const isStatic = hasModifier(m, ts.SyntaxKind.StaticKeyword);
        if (hasModifier(m, ts.SyntaxKind.AbstractKeyword)) continue;
        if (abstractClass && !isStatic) continue;
        let fn = null;
        let mname = null;
        if (ts.isMethodDeclaration(m) && m.body && m.name && (ts.isIdentifier(m.name) || ts.isStringLiteral(m.name))) {
          fn = m;
          mname = m.name.text;
        } else if (ts.isPropertyDeclaration(m) && m.initializer && m.name && ts.isIdentifier(m.name)) {
          fn = unwrapFn(m.initializer);
          mname = m.name.text;
        }
        if (!fn || !mname) continue;
        const sig = signatureOf(checker, fn);
        out.push({
          kind: isStatic ? 'static' : 'method',
          name: mname,
          className: cls,
          localName: cls,
          exported,
          isAsync: hasModifier(fn, ts.SyntaxKind.AsyncKeyword),
          isGenerator: !!fn.asteriskToken,
          isPrivate: hasModifier(m, ts.SyntaxKind.PrivateKeyword),
          line: lineOf(m),
          params: paramsOf(checker, fn, sig),
          ret: returnOf(checker, fn, sig),
          ctorParams: isStatic ? [] : ctorParams,
        });
      }
    }
  }
  return out;
}

function stringLiterals(sf) {
  const out = new Set();
  function visit(n) {
    if (out.size >= 60) return;
    if (ts.isImportDeclaration(n) || ts.isExportDeclaration(n) || ts.isImportEqualsDeclaration(n) || (ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword)) return;
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'require') return;
    if ((ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) && n.text.length > 0 && n.text.length <= 60) out.add(n.text);
    ts.forEachChild(n, visit);
  }
  visit(sf);
  return [...out];
}

function hasExportAssignment(sf) {
  return sf.statements.some((s) => ts.isExportAssignment(s) && s.isExportEquals);
}

function forEachSourceFile(files, stopAt, cb) {
  const groups = new Map();
  for (const f of files) {
    const cfg = findTsconfig(path.dirname(f), stopAt);
    const key = cfg || '';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(f);
  }
  for (const [cfg, list] of groups) {
    const options = compilerOptionsFor(cfg || null);
    const strictNull = !!(options.strict || options.strictNullChecks) && options.strictNullChecks !== false;
    options.noEmit = true;
    options.skipLibCheck = true;
    options.allowJs = false;
    options.checkJs = false;
    options.incremental = false;
    options.composite = false;
    options.declaration = false;
    delete options.tsBuildInfoFile;
    delete options.outFile;
    for (let i = 0; i < list.length; i += CHUNK) {
      const chunk = list.slice(i, i + CHUNK);
      let program;
      try {
        program = ts.createProgram({ rootNames: chunk, options });
      } catch (e) {
        for (const f of chunk) cb(f, null, null, strictNull, 'type analysis failed: ' + String(e && e.message).split('\n')[0]);
        continue;
      }
      const checker = program.getTypeChecker();
      for (const f of chunk) {
        const sf = program.getSourceFile(f);
        if (!sf) {
          cb(f, null, null, strictNull, 'file not part of program');
          continue;
        }
        try {
          cb(f, checker, sf, strictNull, null);
        } catch (e) {
          cb(f, null, null, strictNull, 'type analysis failed: ' + String(e && e.message).split('\n')[0]);
        }
      }
      program = null;
    }
  }
}

function analyzeFiles(files, stopAt) {
  const results = new Map();
  forEachSourceFile(files, stopAt, (f, checker, sf, strictNull, err) => {
    if (err) return results.set(f, { error: err });
    const cands = collectCandidates(checker, sf).filter((c) => !c.isGenerator || c.params.length > 0);
    const exportEq = hasExportAssignment(sf);
    for (const c of cands) c.score = candidateScore(c);
    cands.sort((a, b) => b.score - a.score || a.line - b.line);
    results.set(f, { candidates: cands.slice(0, 3), total: cands.length, strictNull, exportEq, isModule: !!sf.externalModuleIndicator, literals: cands.length ? stringLiterals(sf) : [] });
  });
  return results;
}

module.exports = { stringLiterals, forEachSourceFile, hasExportAssignment, analyzeFiles, describe, findTsconfig, compilerOptionsFor, isVscodeDecl, hasModifier, typeText, paramsOf, signatureOf, collectCandidates };
