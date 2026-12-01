'use strict';

const { isMock, MOCK } = require('./mock');

function show(v, max) {
  const limit = max || 120;
  let s;
  try {
    s = render(v, 0);
  } catch (e) {
    s = '<unprintable>';
  }
  s = s.replace(/[\r\n\t]+/g, ' ');
  return s.length > limit ? s.slice(0, limit - 3) + '...' : s;
}

function render(v, depth) {
  if (isMock(v)) return '<mock ' + String(v[MOCK]).slice(0, 40) + '>';
  if (v === undefined) return 'undefined';
  if (v === null) return 'null';
  const t = typeof v;
  if (t === 'string') return JSON.stringify(v);
  if (t === 'number') return Object.is(v, -0) ? '-0' : String(v);
  if (t === 'bigint') return v + 'n';
  if (t === 'boolean') return String(v);
  if (t === 'symbol') return v.toString();
  if (t === 'function') return '[Function ' + (v.name || 'anonymous') + ']';
  if (depth > 2) return Array.isArray(v) ? '[...]' : '{...}';
  if (Array.isArray(v)) return '[' + v.slice(0, 8).map((x) => render(x, depth + 1)).join(', ') + (v.length > 8 ? ', ...' : '') + ']';
  if (v instanceof Date) return isNaN(v.getTime()) ? 'Invalid Date' : 'Date(' + v.toISOString() + ')';
  if (v instanceof RegExp) return String(v);
  if (v instanceof Map) return 'Map(' + v.size + ')';
  if (v instanceof Set) return 'Set(' + v.size + ')';
  if (v instanceof Error) return v.name + '(' + JSON.stringify(String(v.message).slice(0, 60)) + ')';
  if (typeof v.then === 'function') return 'Promise';
  if (ArrayBuffer.isView(v)) return v.constructor.name + '(' + v.length + ')';
  if (v && v.scheme !== undefined && v.path !== undefined && typeof v.toString === 'function' && v.constructor && v.constructor.name === 'Uri') return 'Uri(' + v.toString() + ')';
  if (v && v.constructor && (v.constructor.name === 'Position')) return 'Position(' + v.line + ',' + v.character + ')';
  if (v && v.constructor && (v.constructor.name === 'Range' || v.constructor.name === 'Selection')) return v.constructor.name + '(' + v.start.line + ',' + v.start.character + ',' + v.end.line + ',' + v.end.character + ')';
  if (v && typeof v.getText === 'function' && typeof v.lineAt === 'function') return 'TextDocument(' + JSON.stringify(String(v.getText()).slice(0, 40)) + ')';
  const keys = Object.keys(v).slice(0, 8);
  const name = v.constructor && v.constructor !== Object && v.constructor.name ? v.constructor.name + ' ' : '';
  return name + '{' + keys.map((k) => k + ': ' + render(v[k], depth + 1)).join(', ') + (Object.keys(v).length > 8 ? ', ...' : '') + '}';
}

function valueType(v) {
  if (isMock(v)) return 'mock';
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  if (v instanceof Map) return 'Map';
  if (v instanceof Set) return 'Set';
  if (v instanceof Date) return 'Date';
  if (typeof v === 'object' && v.constructor && v.constructor !== Object && v.constructor.name) return v.constructor.name;
  return typeof v;
}

function errorInfo(e) {
  if (e === undefined) return { name: 'undefined', message: 'undefined was thrown', stack: '' };
  if (e === null || (typeof e !== 'object' && typeof e !== 'function')) return { name: 'NonErrorThrow', message: 'non-Error value thrown: ' + show(e, 80), stack: '' };
  let name = 'Error';
  let message = '';
  let stack = '';
  try {
    name = e.name || (e.constructor && e.constructor.name) || 'Error';
  } catch (x) {}
  try {
    message = e.message !== undefined ? String(e.message) : show(e, 80);
  } catch (x) {
    message = '<unprintable>';
  }
  try {
    stack = typeof e.stack === 'string' ? e.stack : '';
  } catch (x) {}
  return { name: String(name).slice(0, 200), message: String(message).slice(0, 2000), stack: String(stack).slice(0, 4000), code: e.code !== undefined ? String(e.code).slice(0, 100) : undefined, explicit: !!e.__fchExplicit };
}

function firstLine(s) {
  return String(s || '').split(/\r?\n/).find((l) => l.trim().length > 0) || '';
}

module.exports = { show, valueType, errorInfo, firstLine };
