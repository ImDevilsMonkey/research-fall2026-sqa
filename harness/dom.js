'use strict';

function installDom() {
  const { JSDOM } = require('jsdom');
  const dom = new JSDOM('<!doctype html><html><head></head><body><div id="root"></div><div id="app"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
  const win = dom.window;
  const skip = new Set(['undefined', 'globalThis', 'global', 'process', 'console', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'clearImmediate', 'queueMicrotask', 'structuredClone', 'crypto', 'performance', 'fetch', 'URL', 'URLSearchParams', 'TextEncoder', 'TextDecoder', 'AbortController', 'AbortSignal', 'Blob', 'Event', 'EventTarget']);
  for (const key of Object.getOwnPropertyNames(win)) {
    if (skip.has(key) || key in globalThis) continue;
    try {
      Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: win[key] });
    } catch (e) {}
  }
  globalThis.window = win;
  globalThis.self = win;
  globalThis.document = win.document;
  try {
    Object.defineProperty(globalThis, 'navigator', { configurable: true, writable: true, value: win.navigator });
  } catch (e) {}
  globalThis.Event = win.Event;
  globalThis.EventTarget = win.EventTarget;
  const state = { value: undefined };
  globalThis.acquireVsCodeApi = () => ({
    postMessage() {},
    getState: () => state.value,
    setState: (v) => {
      state.value = v;
      return v;
    },
  });
  if (!win.CSSStyleSheet || typeof win.CSSStyleSheet.prototype.replaceSync !== 'function') {
    class CSSStyleSheetShim {
      constructor() {
        this.cssRules = [];
      }
      replaceSync() {}
      replace() {
        return Promise.resolve(this);
      }
      insertRule() {
        return 0;
      }
    }
    globalThis.CSSStyleSheet = CSSStyleSheetShim;
  }
  const mm = (q) => ({ matches: false, media: String(q), onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false });
  if (typeof win.matchMedia !== 'function') win.matchMedia = mm;
  globalThis.matchMedia = win.matchMedia;
  {
    try {
      win.HTMLCanvasElement.prototype.getContext = function () {
        return null;
      };
    } catch (e) {}
  }
  win.scrollTo = () => {};
  if (typeof globalThis.requestAnimationFrame !== 'function') globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 16);
  if (typeof globalThis.cancelAnimationFrame !== 'function') globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
  if (typeof globalThis.ResizeObserver !== 'function') {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  if (typeof globalThis.IntersectionObserver !== 'function') {
    globalThis.IntersectionObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
    };
  }
  return dom;
}

const BROWSER_RE = /\b(document|window|navigator|acquireVsCodeApi|HTMLElement|HTMLInputElement|HTMLCanvasElement|localStorage|sessionStorage|requestAnimationFrame|location|getComputedStyle|MutationObserver|ResizeObserver|IntersectionObserver|customElements|Element|DOMParser|self|CSSStyleSheet|Node|NodeList|KeyboardEvent|MouseEvent|CustomEvent|XMLHttpRequest|indexedDB|alert|history|screen|Image|DOMRect)\s+is not defined/;

function needsDom(message) {
  return BROWSER_RE.test(String(message || ''));
}

module.exports = { installDom, needsDom };
