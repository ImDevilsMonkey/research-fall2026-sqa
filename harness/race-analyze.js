'use strict';

const ts = require('typescript');
const { stringLiterals, forEachSourceFile, hasExportAssignment, hasModifier, paramsOf, signatureOf } = require('./analyze');

const MUTATORS = new Set(['push', 'pop', 'shift', 'unshift', 'splice', 'set', 'add', 'delete', 'clear', 'sort', 'reverse', 'fill', 'copyWithin']);
const MAX_CANDIDATES_PER_FILE = 5;

function isFunctionLike(n) {
  return ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isArrowFunction(n) || ts.isMethodDeclaration(n) || ts.isGetAccessor(n) || ts.isSetAccessor(n) || ts.isConstructorDeclaration(n);
}

function unwrap(e) {
  let x = e;
  while (x && (ts.isParenthesizedExpression(x) || ts.isNonNullExpression(x) || ts.isAsExpression(x) || ts.isTypeAssertionExpression(x))) x = x.expression;
  return x;
}

function moduleState(sf) {
  const vars = new Set();
  for (const st of sf.statements) {
    if (!ts.isVariableStatement(st) || hasModifier(st, ts.SyntaxKind.DeclareKeyword)) continue;
    const isConst = (st.declarationList.flags & ts.NodeFlags.Const) !== 0;
    for (const d of st.declarationList.declarations) {
      if (!ts.isIdentifier(d.name)) continue;
      if (!isConst) {
        vars.add(d.name.text);
        continue;
      }
      const init = d.initializer ? unwrap(d.initializer) : null;
      if (!init) continue;
      if (ts.isNewExpression(init) && ts.isIdentifier(init.expression) && /^(Map|Set|WeakMap|Array)$/.test(init.expression.text)) vars.add(d.name.text);
      else if (ts.isArrayLiteralExpression(init) || ts.isObjectLiteralExpression(init)) vars.add(d.name.text);
    }
  }
  return vars;
}

function stateKey(expr, ctx) {
  const e = unwrap(expr);
  if (!e) return null;
  if (ts.isPropertyAccessExpression(e)) {
    const base = unwrap(e.expression);
    if (base.kind === ts.SyntaxKind.ThisKeyword) {
      if (ctx.isStatic) return 'static.' + e.name.text;
      if (ctx.inClass) return 'this.' + e.name.text;
      return null;
    }
    if (ctx.className && ts.isIdentifier(base) && base.text === ctx.className) return 'static.' + e.name.text;
    return stateKey(base, ctx);
  }
  if (ts.isElementAccessExpression(e)) return stateKey(e.expression, ctx);
  if (ts.isIdentifier(e) && ctx.moduleVars.has(e.text) && !ctx.locals.has(e.text)) return 'module.' + e.text;
  return null;
}

function isAssignOp(k) {
  return k >= ts.SyntaxKind.FirstAssignment && k <= ts.SyntaxKind.LastAssignment;
}

function collectEvents(fn, ctx, sf) {
  const events = [];
  const awaits = [];
  const line = (pos) => sf.getLineAndCharacterOfPosition(pos).line + 1;
  const push = (t, key, pos) => events.push({ t, key, pos, line: line(pos) });
  function visit(n) {
    if (n !== fn && isFunctionLike(n)) return;
    if (ts.isVariableDeclaration(n)) {
      if (ts.isIdentifier(n.name)) ctx.locals.add(n.name.text);
      if (n.initializer) visit(n.initializer);
      return;
    }
    if (ts.isParameter(n)) {
      if (ts.isIdentifier(n.name)) ctx.locals.add(n.name.text);
      if (n.initializer) visit(n.initializer);
      return;
    }
    if (ts.isPropertyAssignment(n)) {
      visit(n.initializer);
      return;
    }
    if (ts.isTypeNode && ts.isTypeNode(n)) return;
    if (ts.isAwaitExpression(n)) {
      visit(n.expression);
      const op = n.expression;
      awaits.push({ start: op.getStart(sf), end: op.getEnd(), line: line(n.getStart(sf)), text: sf.text.slice(op.getStart(sf), Math.min(op.getEnd(), op.getStart(sf) + 24)) });
      events.push({ t: 'await', pos: n.getEnd(), line: line(n.getStart(sf)), site: awaits.length - 1 });
      return;
    }
    if (ts.isBinaryExpression(n) && isAssignOp(n.operatorToken.kind)) {
      const key = stateKey(n.left, ctx);
      if (key) {
        if (n.operatorToken.kind !== ts.SyntaxKind.EqualsToken) push('read', key, n.left.getStart(sf));
        const l = unwrap(n.left);
        if (ts.isElementAccessExpression(l)) visit(l.argumentExpression);
        visit(n.right);
        push('write', key, n.getEnd());
        return;
      }
    }
    if ((ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n)) && (n.operator === ts.SyntaxKind.PlusPlusToken || n.operator === ts.SyntaxKind.MinusMinusToken)) {
      const key = stateKey(n.operand, ctx);
      if (key) {
        push('read', key, n.getStart(sf));
        push('write', key, n.getEnd());
        return;
      }
    }
    if (ts.isDeleteExpression(n)) {
      const key = stateKey(n.expression, ctx);
      if (key) {
        push('read', key, n.getStart(sf));
        push('write', key, n.getEnd());
        return;
      }
    }
    if (ts.isCallExpression(n)) {
      const callee = unwrap(n.expression);
      if (ts.isPropertyAccessExpression(callee) && MUTATORS.has(callee.name.text)) {
        const key = stateKey(callee.expression, ctx);
        if (key) {
          push('read', key, callee.getStart(sf));
          n.arguments.forEach(visit);
          push('write', key, n.getEnd());
          return;
        }
      }
    }
    if (ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n) || ts.isIdentifier(n)) {
      const key = stateKey(n, ctx);
      if (key) {
        push('read', key, n.getStart(sf));
        if (ts.isElementAccessExpression(n)) visit(n.argumentExpression);
        return;
      }
      if (ts.isPropertyAccessExpression(n)) {
        visit(n.expression);
        return;
      }
    }
    ts.forEachChild(n, visit);
  }
  for (const p of fn.parameters || []) if (ts.isIdentifier(p.name)) ctx.locals.add(p.name.text);
  if (fn.body) visit(fn.body);
  return { events, awaits };
}

function findWindows(events) {
  const out = [];
  const byKey = new Map();
  for (const ev of events) {
    if (ev.t === 'await') continue;
    if (!byKey.has(ev.key)) byKey.set(ev.key, []);
    byKey.get(ev.key).push(ev);
  }
  const awaitsEv = events.filter((e) => e.t === 'await');
  for (const [key, evs] of byKey) {
    const reads = evs.filter((e) => e.t === 'read');
    const writes = evs.filter((e) => e.t === 'write');
    let best = null;
    for (const r of reads) {
      for (const w of writes) {
        if (w.pos <= r.pos) continue;
        const a = awaitsEv.find((x) => x.pos > r.pos && x.pos <= w.pos);
        if (!a) continue;
        if (!best || w.pos < best.w.pos) best = { r, a, w };
      }
      if (best) break;
    }
    if (best) out.push({ key, readLine: best.r.line, awaitLine: best.a.line, awaitSite: best.a.site, writeLine: best.w.line });
  }
  return out;
}

function asyncFunctions(sf) {
  const out = [];
  for (const st of sf.statements) {
    if (ts.isFunctionDeclaration(st) && st.body && st.name && hasModifier(st, ts.SyntaxKind.AsyncKeyword)) {
      out.push({ fn: st, kind: 'function', name: st.name.text, localName: st.name.text, inClass: false, isStatic: false, className: null });
    } else if (ts.isVariableStatement(st)) {
      for (const d of st.declarationList.declarations) {
        if (!ts.isIdentifier(d.name) || !d.initializer) continue;
        const f = unwrap(d.initializer);
        if (f && (ts.isArrowFunction(f) || ts.isFunctionExpression(f)) && hasModifier(f, ts.SyntaxKind.AsyncKeyword)) out.push({ fn: f, kind: 'function', name: d.name.text, localName: d.name.text, inClass: false, isStatic: false, className: null });
      }
    } else if (ts.isClassDeclaration(st) && st.name && !hasModifier(st, ts.SyntaxKind.DeclareKeyword)) {
      const abstractClass = hasModifier(st, ts.SyntaxKind.AbstractKeyword);
      for (const m of st.members) {
        const isStatic = hasModifier(m, ts.SyntaxKind.StaticKeyword);
        if (abstractClass && !isStatic) continue;
        let f = null;
        let name = null;
        if (ts.isMethodDeclaration(m) && m.body && m.name && (ts.isIdentifier(m.name) || ts.isStringLiteral(m.name)) && hasModifier(m, ts.SyntaxKind.AsyncKeyword)) {
          f = m;
          name = m.name.text;
        } else if (ts.isPropertyDeclaration(m) && m.initializer && ts.isIdentifier(m.name)) {
          const init = unwrap(m.initializer);
          if (init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) && hasModifier(init, ts.SyntaxKind.AsyncKeyword)) {
            f = init;
            name = m.name.text;
          }
        }
        if (f) out.push({ fn: f, kind: isStatic ? 'static' : 'method', name, localName: st.name.text, inClass: true, isStatic, className: st.name.text, cls: st });
      }
    }
  }
  return out;
}

function analyzeRaceFiles(files, stopAt) {
  const results = new Map();
  forEachSourceFile(files, stopAt, (f, checker, sf, strictNull, err) => {
    if (err) return results.set(f, { error: err });
    const modVars = moduleState(sf);
    const fns = asyncFunctions(sf);
    const cands = [];
    let asyncCount = 0;
    for (const a of fns) {
      const ctx = { inClass: a.inClass, isStatic: a.isStatic, className: a.className, moduleVars: modVars, locals: new Set() };
      const { events, awaits } = collectEvents(a.fn, ctx, sf);
      if (awaits.length === 0) continue;
      asyncCount++;
      const windows = findWindows(events);
      if (windows.length === 0) continue;
      let ctorParams = [];
      if (a.kind === 'method' && a.cls) {
        for (const m of a.cls.members) if (ts.isConstructorDeclaration(m) && m.body) ctorParams = paramsOf(checker, m, signatureOf(checker, m));
      }
      const sig = signatureOf(checker, a.fn);
      cands.push({
        kind: a.kind,
        name: a.name,
        className: a.className,
        localName: a.localName,
        line: sf.getLineAndCharacterOfPosition(a.fn.getStart(sf)).line + 1,
        windows,
        keys: [...new Set(windows.map((w) => w.key))],
        moduleKeys: [...new Set(windows.filter((w) => w.key.startsWith('module.')).map((w) => w.key.slice(7)))],
        awaits,
        params: paramsOf(checker, a.fn, sig),
        ctorParams,
      });
    }
    cands.sort((x, y) => y.windows.length - x.windows.length || x.line - y.line);
    results.set(f, { candidates: cands.slice(0, MAX_CANDIDATES_PER_FILE), totalCandidates: cands.length, asyncFunctions: asyncCount, strictNull, exportEq: hasExportAssignment(sf), literals: cands.length ? stringLiterals(sf) : [] });
  });
  return results;
}

module.exports = { analyzeRaceFiles };
