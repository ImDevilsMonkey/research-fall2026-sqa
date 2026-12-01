'use strict';

const MOCK = Symbol.for('fcharness.mock');

function isMock(v) {
  return (typeof v === 'function' || (typeof v === 'object' && v !== null)) && v[MOCK] !== undefined;
}

function makeMock(name, thenable) {
  const canThen = thenable !== false;
  const store = new Map();
  const target = function () {};
  let proxy;
  const handler = {
    get(t, p) {
      if (p === MOCK) return name;
      if (p === 'then') {
        if (!canThen) return undefined;
        return (onFulfilled, onRejected) => Promise.resolve(makeMock(name + '.awaited', false)).then(onFulfilled, onRejected);
      }
      if (p === Symbol.toPrimitive) return (hint) => (hint === 'number' ? 0 : '');
      if (p === Symbol.iterator) return function* () {};
      if (p === Symbol.asyncIterator) return async function* () {};
      if (p === Symbol.toStringTag) return 'Mock';
      if (p === 'toString' || p === 'toLocaleString') return () => '';
      if (p === 'toJSON') return () => ({});
      if (p === 'valueOf') return () => 0;
      if (p === 'length' || p === 'size') return 0;
      if (p === 'prototype') return t.prototype;
      if (p === 'constructor') return Object;
      if (typeof p === 'symbol') return undefined;
      if (store.has(p)) return store.get(p);
      const child = makeMock(name + '.' + p);
      store.set(p, child);
      return child;
    },
    set(t, p, v) {
      store.set(p, v);
      return true;
    },
    has(t, p) {
      if (p === 'then') return canThen;
      return store.has(p);
    },
    deleteProperty(t, p) {
      store.delete(p);
      return true;
    },
    ownKeys() {
      return ['prototype', ...store.keys()].filter((k) => typeof k === 'string');
    },
    getOwnPropertyDescriptor(t, p) {
      if (p === 'prototype') return Object.getOwnPropertyDescriptor(t, 'prototype');
      if (store.has(p)) return { value: store.get(p), writable: true, enumerable: true, configurable: true };
      return undefined;
    },
    apply() {
      if (/\.on[A-Z][A-Za-z]*$/.test(name)) globalThis.__fchEventSubs = (globalThis.__fchEventSubs || 0) + 1;
      return makeMock(name + '()');
    },
    construct(t, args, newTarget) {
      if (newTarget === proxy) return makeMock('new ' + name);
      return Reflect.construct(function () {}, args, newTarget);
    },
  };
  proxy = new Proxy(target, handler);
  return proxy;
}

module.exports = { makeMock, isMock, MOCK };
