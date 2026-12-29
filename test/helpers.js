import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../server/index.js';

export function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'jw-api-'));
}

export async function boot(env = {}) {
  const dataDir = tmpDir();
  const server = await startServer({ dataDir, port: 0, env });
  const base = `http://127.0.0.1:${server.port}`;
  return { server, base, dataDir };
}

export function cookieOf(res, name) {
  const list = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [res.headers.get('set-cookie')];
  const hit = (list || []).filter(Boolean).find((c) => c.startsWith(`${name}=`));
  return hit ? hit.split(';')[0] : '';
}

export async function call(base, pathname, { method = 'GET', jsonBody, body, cookie, headers = {} } = {}) {
  const h = { ...headers };
  if (cookie) h.cookie = cookie;
  if (method !== 'GET' && method !== 'HEAD') h['x-jw-request'] = '1';
  let payload = body;
  if (jsonBody !== undefined) {
    h['content-type'] = 'application/json';
    payload = JSON.stringify(jsonBody);
  }
  return fetch(base + pathname, { method, headers: h, body: payload });
}

export async function json(res) {
  return res.json();
}

export async function login(base, password = '147abc') {
  const res = await call(base, '/api/admin/login', { method: 'POST', jsonBody: { password } });
  return { res, cookie: res.ok ? cookieOf(res, 'jw_admin') : '' };
}

export async function adminState(base, cookie) {
  const res = await call(base, '/api/admin/state', { cookie });
  if (!res.ok) throw new Error(`admin state ${res.status}`);
  return res.json();
}

export async function addBulk(base, cookie, version, lines) {
  const res = await call(base, '/api/admin/participants/bulk', {
    method: 'POST',
    cookie,
    headers: { 'x-expected-version': String(version) },
    jsonBody: { text: lines },
  });
  return res;
}

export function peopleLines(count, start = 1) {
  return Array.from({ length: count }, (_, i) => {
    const n = start + i;
    return `选手${String(n).padStart(2, '0')} 1380000${String(n).padStart(4, '0')}`;
  }).join('\n');
}
