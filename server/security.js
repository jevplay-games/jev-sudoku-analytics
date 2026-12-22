import { hash, hmac, b64url, fromB64url, utf8, text, hexBytes, same, token, httpError, now } from './util.js';
import { invariant } from '../public/shared/sudoku.js';
import { one } from './db.js';
export { same, token, hash, httpError };
// New launch tokens carry the jevplay.games audience; tokens issued before the rename (aud 'jev-arcade', game 'sudoku') still verify.
// They live ten minutes, so the legacy pair can be dropped one deploy after the rename ships.
export const LAUNCH_AUDIENCE = { aud: 'jevplay.games', game: 'typedoku' };
const LEGACY_LAUNCH_AUDIENCES = [{ aud: 'jev-arcade', game: 'sudoku' }];
export async function signLaunch(payload, key) {
  const body = b64url(utf8(JSON.stringify(payload)));
  return `${body}.${b64url(await hmac(key, body))}`;
}
export async function verifyLaunch(value, key, at = Date.now()) {
  invariant(typeof value === 'string' && value.length < 4096, 'invalid_launch');
  const [body, sig, extra] = value.split('.'); invariant(!extra && body && sig, 'invalid_launch');
  invariant(same(sig, b64url(await hmac(key, body))), 'invalid_launch_signature');
  let p; try { p = JSON.parse(text(fromB64url(body))); } catch { throw new Error('invalid_launch'); }
  invariant(p.v === 1 && [LAUNCH_AUDIENCE, ...LEGACY_LAUNCH_AUDIENCES].some(a => p.aud === a.aud && p.game === a.game), 'invalid_launch_audience');
  invariant(Number.isSafeInteger(p.exp) && Number.isSafeInteger(p.iat) && p.exp > at && p.iat <= at + 30000 && p.exp - p.iat <= 600000, 'launch_expired');
  invariant([p.sub, p.guild_id, p.channel_id].every(s => typeof s === 'string' && /^\d{5,25}$/.test(s)) && typeof p.jti === 'string', 'invalid_launch_context');
  return p;
}
/** Discord interaction signature: Ed25519 over timestamp + raw body, verified with Web Crypto. */
export async function verifyDiscord(raw, timestamp, signature, publicKey, at = Date.now()) {
  if (!/^\d{10,13}$/.test(timestamp || '') || Math.abs(at - Number(timestamp) * 1000) > 300000 || !/^[a-f\d]{128}$/i.test(signature || '') || !/^[a-f\d]{64}$/i.test(publicKey || '')) return false;
  try {
    const key = await crypto.subtle.importKey('raw', hexBytes(publicKey), { name: 'Ed25519' }, false, ['verify']);
    const prefix = utf8(timestamp), message = new Uint8Array(prefix.length + raw.length); message.set(prefix); message.set(raw, prefix.length);
    return await crypto.subtle.verify('Ed25519', key, hexBytes(signature), message);
  } catch { return false; }
}
export function cookies(header = '') {
  const out = {}; for (const part of header.split(';')) { const index = part.indexOf('='); if (index > 0) out[part.slice(0, index).trim()] = part.slice(index + 1).trim(); } return out;
}
export const sessionCookie = (raw, secure, maxAge = 604800) => `jev_session=${raw}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
export async function prepareSession(env, { userId = null, context = null, consent = 0, ttlMs = 7 * 86400000, at = now(env) } = {}) {
  const raw = token(), row = { hash: await hash(raw), user_id: userId, csrf: token(), context_json: context ? JSON.stringify(context) : null, telemetry_consent: consent, created_at: at, expires_at: at + ttlMs };
  const insert = env.DB.prepare('INSERT INTO sessions(hash,user_id,csrf,context_json,telemetry_consent,created_at,expires_at) VALUES(?,?,?,?,?,?,?)').bind(row.hash, row.user_id, row.csrf, row.context_json, row.telemetry_consent, row.created_at, row.expires_at);
  return { raw, row, insert };
}
export async function issueSession(env, options) { const s = await prepareSession(env, options); await s.insert.run(); return { raw: s.raw, row: s.row }; }
// Inside a Discord Activity the browser will not send our SameSite cookie, so the game holds the session token in memory
// and presents it as a bearer credential. A bearer that matches no session falls through to the cookie path unchanged.
export async function getSession(env, request, at = now(env)) {
  const bearer = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(request.headers.get('authorization') || '')?.[1];
  if (bearer) { const row = await one(env, 'SELECT * FROM sessions WHERE hash=? AND expires_at>?', await hash(bearer), at); if (row) return { ...row, via: 'bearer' }; }
  const raw = cookies(request.headers.get('cookie') || '').jev_session; if (!raw || raw.length > 100) return null;
  return (await one(env, 'SELECT * FROM sessions WHERE hash=? AND expires_at>?', await hash(raw), at)) || null;
}
export function requireCsrf(request, session, origin, activityOrigin = null) {
  // The Activity origin is honoured only for bearer sessions, never for cookie sessions. `origin` is the origin the request was sent
  // to (see servedOrigin), so a page on one served hostname cannot post to another.
  const requestOrigin = request.headers.get('origin');
  const allowed = requestOrigin === origin || (session?.via === 'bearer' && !!activityOrigin && requestOrigin === activityOrigin);
  if (!session || !allowed || !same(request.headers.get('x-csrf-token'), session.csrf)) throw httpError(403, 'csrf_rejected');
}
// Opaque player references for the Reports filters. A reference is the player's id under authenticated encryption, with the verified scope it was
// issued for as associated data: it shows nothing, cannot be made up, and does not open in another server, channel or the world view.
const REF_WIDTH = 24;
async function refKeys(secret) {
  const derive = use => crypto.subtle.digest('SHA-256', utf8(`${secret}|player-ref-v1|${use}`));
  return { seal: await crypto.subtle.importKey('raw', await derive('seal'), { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']), nonce: await crypto.subtle.importKey('raw', await derive('nonce'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']) };
}
export const refScope = (scope, context) => scope === 'server' ? `server|${context.guildId}` : scope === 'channel' ? `channel|${context.guildId}|${context.channelId}` : scope;
export async function playerRefs(secret, boundTo) {
  const keys = await refKeys(secret), additionalData = utf8(boundTo);
  return {
    // The nonce is derived from the scope and the id, so one player keeps one reference within a scope and no nonce is used for two inputs.
    async seal(id) {
      const iv = new Uint8Array(await crypto.subtle.sign('HMAC', keys.nonce, utf8(`${boundTo}|${id}`))).slice(0, 12);
      const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData }, keys.seal, utf8(String(id).padEnd(REF_WIDTH)))), all = new Uint8Array(12 + sealed.length);
      all.set(iv); all.set(sealed, 12); return b64url(all);
    },
    async open(ref) {
      try { const all = fromB64url(ref); return text(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: all.slice(0, 12), additionalData }, keys.seal, all.slice(12))).trimEnd(); }
      catch { return null; }
    }
  };
}
/**
 * Per-isolate, in-memory limiter. It is a best-effort brake on cheap reads only: an isolate can be evicted or duplicated at any
 * time. Anything that spends money or writes durable state uses the D1-backed reserve()/quota() in db.js instead.
 */
export class RateLimiter {
  constructor(maxKeys = 10000) { this.buckets = new Map(); this.maxKeys = maxKeys; }
  allow(key, limit, windowMs, at = Date.now()) {
    let b = this.buckets.get(key); if (!b || b.reset <= at) { b = { count: 0, reset: at + windowMs }; this.buckets.set(key, b); }
    b.count++;
    if (this.buckets.size > this.maxKeys) { for (const [k, v] of this.buckets) if (v.reset <= at) this.buckets.delete(k); if (this.buckets.size > this.maxKeys) this.buckets.delete(this.buckets.keys().next().value); }
    return b.count <= limit;
  }
}
