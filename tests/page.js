/**
 * Runs the real public/ page modules in Node against a small DOM built from index.html, with `fetch` answered by the real Worker handler
 * and a browser-like cookie jar. It covers what the page does (requests, state, text), not how it looks: there is no layout or CSS.
 */
import {cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
const VOID = new Set(['meta', 'link', 'img', 'input', 'br', 'path']);
const camel = s => s.replace(/-(\w)/g, (_, c) => c.toUpperCase());
class Element {
  constructor(tag) { Object.assign(this, {tagName: tag.toUpperCase(), childNodes: [], parentNode: null, attributes: {}, dataset: {}, listeners: {}, hidden: false, disabled: false, checked: false, title: '', style: {setProperty() {}}, clientWidth: 300}); }
  get children() { return this.childNodes.filter(n => n instanceof Element); }
  get className() { return this.attributes.class ?? ''; } set className(v) { this.attributes.class = String(v); }
  get id() { return this.attributes.id ?? ''; } set id(v) { this.attributes.id = String(v); }
  get classList() {
    const el = this, read = () => new Set(el.className.split(/\s+/).filter(Boolean)), write = s => { el.className = [...s].join(' '); };
    return {contains: c => read().has(c), add(...cs) { const s = read(); cs.forEach(c => s.add(c)); write(s); }, remove(...cs) { const s = read(); cs.forEach(c => s.delete(c)); write(s); },
      toggle(c, on = !read().has(c)) { const s = read(); if (on) s.add(c); else s.delete(c); write(s); return on; }};
  }
  get textContent() { return this.childNodes.map(n => n instanceof Element ? n.textContent : n).join(''); } set textContent(v) { this.replaceChildren(String(v)); }
  get options() { return this.querySelectorAll('option'); }
  get value() { return this.tagName === 'SELECT' ? this._value ?? (this.options.find(o => 'selected' in o.attributes) ?? this.options[0])?.value : this._value ?? this.attributes.value ?? ''; } set value(v) { this._value = String(v); }
  append(...nodes) { for (const n of nodes) { if (n instanceof Element) n.parentNode = this; this.childNodes.push(n); } }
  replaceChildren(...nodes) { this.childNodes = []; this.append(...nodes); }
  remove() { if (this.parentNode) this.parentNode.childNodes = this.parentNode.childNodes.filter(n => n !== this); }
  setAttribute(k, v) { this.attributes[k] = String(v); if (k.startsWith('data-')) this.dataset[camel(k.slice(5))] = String(v); if (['hidden', 'disabled', 'checked'].includes(k)) this[k] = true; }
  getAttribute(k) { return this.attributes[k] ?? null; }
  matches(selector) {
    return selector.split(',').some(part => { const [, tag, rest] = /^([a-z]*)(.*)$/.exec(part.trim());
      return (!tag || this.tagName === tag.toUpperCase()) && [...rest.matchAll(/\.([\w-]+)|#([\w-]+)|\[([\w-]+)(?:="?([^"\]]*)"?)?\]/g)].every(([, cls, id, attr, value]) => {
        if (cls) return this.classList.contains(cls); if (id) return this.id === id;
        const actual = attr.startsWith('data-') ? this.dataset[camel(attr.slice(5))] : this.attributes[attr]; return actual !== undefined && (value === undefined || String(actual) === value); }); });
  }
  querySelectorAll(selector) { return this.children.flatMap(c => [...(c.matches(selector) ? [c] : []), ...c.querySelectorAll(selector)]); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  closest(selector) { return this.matches(selector) ? this : this.parentNode?.closest?.(selector) ?? null; }
  contains(node) { for (let n = node; n; n = n.parentNode) if (n === this) return true; return false; }
  addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
  removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] ?? []).filter(f => f !== fn); }
  dispatch(type, init = {}) { const event = {type, target: this, preventDefault() {}, ...init}; for (let n = this; n; n = n.parentNode) { n[`on${type}`]?.(event); for (const fn of n.listeners?.[type] ?? []) fn(event); } }
  click() { if (!this.disabled) this.dispatch('click'); }
  focus() { this.ownerDocument.activeElement = this; } scrollIntoView() {} showModal() { this.open = true; } close() { this.open = false; }
  getBoundingClientRect() { return {top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0}; }
  getContext() { return new Proxy({}, {get: (t, k) => t[k] ?? (() => {}), set: (t, k, v) => { t[k] = v; return true; }}); }
}
function parse(html) {
  const root = new Element('#root'); let at = root;
  for (const [, close, tag, attrs, text] of html.replace(/<!--.*?-->|<!doctype[^>]*>/gis, '').matchAll(/<(\/?)([a-z][a-z0-9]*)((?:[^>"]|"[^"]*")*)>|([^<]+)/gi)) {
    if (text !== undefined) { at.append(text); continue; }
    if (close) { while (at.parentNode && at.tagName !== tag.toUpperCase()) at = at.parentNode; at = at.parentNode ?? root; continue; }
    const el = new Element(tag); for (const [, k, v = ''] of attrs.matchAll(/([a-z][\w-]*)(?:="([^"]*)")?/gi)) el.setAttribute(k, v);
    at.append(el); if (!VOID.has(tag.toLowerCase()) && !attrs.endsWith('/')) at = el;
  }
  return root;
}
/** Everything that outlives one page load in a browser. Set `framed` for a Discord Activity, whose iframe never sends the SameSite cookie. */
export function browser() {
  const store = () => { const m = new Map(); return {getItem: k => m.get(k) ?? null, setItem: (k, v) => { m.set(k, String(v)); }, removeItem: k => { m.delete(k); }}; };
  return {cookie: null, framed: false, localStorage: store(), sessionStorage: store()};
}
/**
 * Load the page. `send(Request)` is the server. The page's modules read browser globals, so only one page can be open at a time: close() it
 * before opening the next. `requests` lists what the page asked for, `confirms` every confirm() it raised. `speed` divides the page's own
 * timer delays; `sdk` is module source that stands in for the vendored Discord SDK.
 */
export async function openPage({origin, send, client = browser(), hash = '', search = '', confirm = () => true, speed = 1, sdk = null}) {
  const root = parse(readFileSync(join(publicDir, 'index.html'), 'utf8')), byId = id => root.querySelector(`#${id}`), requests = [], confirms = [], timers = new Set(), inFlight = new Set(), never = new Promise(() => {}); let closed = false; const windowListeners = {};
  Object.defineProperty(Element.prototype, 'ownerDocument', {configurable: true, get: () => document});
  const document = {body: root.querySelector('body'), documentElement: root.querySelector('html'), hidden: false, listeners: {}, activeElement: null, getElementById: byId, createElement: tag => new Element(tag), createElementNS: (ns, tag) => new Element(tag), createTextNode: String,
    querySelector: s => root.querySelector(s), querySelectorAll: s => root.querySelectorAll(s), addEventListener: Element.prototype.addEventListener, removeEventListener: Element.prototype.removeEventListener};
  const timer = kind => (fn, ms, ...args) => { if (closed) return 0; const t = globals[kind].value(fn, ms / speed, ...args); timers.add(t); return t; };
  const values = {document, Node: Element, Element, localStorage: client.localStorage, sessionStorage: client.sessionStorage, location: {hash, search, pathname: '/', reload() {}}, history: {replaceState() {}, pushState(state, title, url) { values.location.hash = url.includes('#') ? url.slice(url.indexOf('#')) : ''; }},
    innerHeight: 800, innerWidth: 1200, scrollBy() {}, scrollTo() {}, addEventListener: (type, fn) => { (windowListeners[type] ??= []).push(fn); }, getComputedStyle: () => ({position: 'static', getPropertyValue: () => '#000000'}), requestAnimationFrame: fn => fn(),
    confirm: text => { confirms.push(text); return confirm(text); }, prompt: () => null, setInterval: null, setTimeout: null,
    // A closed page never hears back, so whatever it was doing stops there instead of running on into the next page.
    async fetch(path, options = {}) {
      if (closed) return never;
      const headers = new Headers(options.headers), method = options.method ?? 'GET', sent = client.cookie; if (sent) headers.set('cookie', sent); if (method !== 'GET') headers.set('origin', origin);
      requests.push({method, path: String(path), body: options.body ? JSON.parse(options.body) : null});
      const pending = Promise.resolve(send(new Request(new URL(path, origin), {method, headers, body: options.body}))); inFlight.add(pending);
      let response; try { response = await pending; } finally { inFlight.delete(pending); }
      const set = response.headers.get('set-cookie'); if (set && !client.framed) client.cookie = set.split(';')[0];
      return closed ? never : response;
    }};
  const globals = Object.fromEntries(['setInterval', 'setTimeout', 'fetch'].map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  values.setInterval = timer('setInterval'); values.setTimeout = timer('setTimeout');
  for (const [k, value] of Object.entries({...values, window: globalThis})) Object.defineProperty(globalThis, k, {value, configurable: true, writable: true});
  // Browser paths such as '/shared/match.js' mean the site root, so the modules are loaded from a copy whose absolute imports point at it.
  const dir = mkdtempSync(join(tmpdir(), 'page-')), base = pathToFileURL(dir).href;
  cpSync(join(publicDir, 'shared'), join(dir, 'shared'), {recursive: true}); writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
  for (const name of readdirSync(publicDir).filter(f => f.endsWith('.js'))) writeFileSync(join(dir, name), readFileSync(join(publicDir, name), 'utf8').replace(/(from\s*|import\()'\//g, `$1'${base}/`));
  if (sdk) { mkdirSync(join(dir, 'vendor')); writeFileSync(join(dir, 'vendor/discord-embedded-app-sdk.js'), sdk); }
  await import(`${base}/game.js`);
  const page = {$: byId, document, requests, confirms, client, back() { values.location.hash = values.location.hash ? '' : '#reports'; for (const fn of windowListeners.popstate ?? []) fn({}); }, cell: i => root.querySelector(`[data-cell="${i}"]`), text: id => byId(id).textContent,
    posts: path => requests.filter(r => r.method === 'POST' && r.path.endsWith(path)),
    async until(check, what = 'condition') { for (let i = 0; i < 400; i++) { if (check()) return; await new Promise(r => globals.setTimeout.value(r, 5)); } throw new Error(`Timed out waiting for ${what}; notice: ${byId('notice').textContent}`); },
    async close() { if (closed) return; closed = true; for (const t of timers) clearTimeout(t); for (const k of ['setInterval', 'setTimeout', 'fetch']) Object.defineProperty(globalThis, k, globals[k]); rmSync(dir, {recursive: true, force: true}); await Promise.allSettled([...inFlight]); }};
  return page;
}
