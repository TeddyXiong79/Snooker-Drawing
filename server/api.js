import crypto from 'node:crypto';
import fs from 'node:fs';
import zlib from 'node:zlib';
import * as C from './draw-core.js';

const ADMIN_COOKIE = 'jw_admin';
const PLAYER_COOKIE = 'jw_player';
const MAX_JSON = 64 * 1024;
const MAX_POSTER = 1_500_000;

export const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' blob: data:; script-src 'self'; style-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
};

export class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function parseCookies(req) {
  const out = {};
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0) out[part.slice(0, eq).trim()] = part.slice(eq + 1).trim();
  }
  return out;
}

async function readBody(req, limit) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > limit) throw new HttpError(413, 'too_large', '请求内容过大');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson(req) {
  const buffer = await readBody(req, MAX_JSON);
  if (!buffer.length) return {};
  if (!/^application\/json/i.test(req.headers['content-type'] || '')) {
    throw new HttpError(415, 'bad_content_type', '请求必须是 JSON');
  }
  try {
    return JSON.parse(buffer.toString('utf8'));
  } catch (_) {
    throw new HttpError(400, 'bad_json', '请求内容不是有效 JSON');
  }
}

function csvCell(value) {
  let text = String(value);
  if (/^\s*[=+@-]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

function resultRows(event) {
  const real = event.participants.length >= C.MIN_PLAYERS;
  const p = C.plan(real ? event.participants.length : C.MIN_PLAYERS, event.side);
  const halfSize = p.slots / 2;
  const bySlot = new Map(event.participants.filter((x) => x.slot !== null).map((x) => [x.slot, x]));
  return Array.from({ length: p.slots }, (_, i) => {
    const slot = i + 1;
    const person = bySlot.get(slot);
    const bye = p.empty.includes(slot);
    return [
      slot,
      slot <= halfSize ? '上半区' : '下半区',
      person ? C.displayName(person) : bye ? '轮空/BYE' : '待抽签',
      bye ? '空签' : person ? (person.source === 'auto' ? '系统自动分配' : '主动抽签') : '尚未分配',
    ];
  });
}

function csvText(event) {
  const rows = [
    ['赛事', event.title],
    ['状态', event.phase],
    ['数据类型', event.demo ? '虚构演示' : '正式'],
    ['签号', '半区', '姓名', '来源'],
    ...resultRows(event),
  ];
  return '\ufeff' + rows.map((row) => row.map(csvCell).join(',')).join('\r\n');
}

export function createApi({ engine, auth, posters }) {
  const identifyBucket = new Map();
  const loginBucket = new Map();

  function clientIp(req) {
    return req.socket.remoteAddress || 'unknown';
  }

  function allow(map, key, limit, windowMs) {
    const now = Date.now();
    const entry = map.get(key);
    if (!entry || now >= entry.reset) {
      map.set(key, { count: 1, reset: now + windowMs });
      return true;
    }
    entry.count += 1;
    return entry.count <= limit;
  }

  function checkCsrf(req, method) {
    if (method === 'GET' || method === 'HEAD') return;
    if (req.headers['x-jw-request'] !== '1') throw new HttpError(403, 'csrf', '缺少请求标记');
    const origin = req.headers.origin;
    if (origin) {
      let host = null;
      try { host = new URL(origin).host; } catch (_) { /* invalid origin */ }
      if (host !== req.headers.host) throw new HttpError(403, 'origin', '请求来源不匹配');
    }
  }

  function sendJson(req, res, status, payload, { etag = null, cache = 'no-store', headers = {} } = {}) {
    const raw = Buffer.from(JSON.stringify(payload));
    const output = {};
    output['Content-Type'] = 'application/json; charset=utf-8';
    output['Cache-Control'] = cache;
    Object.assign(output, SECURITY_HEADERS, headers);
    if (etag) output.ETag = etag;
    output['X-Server-Time'] = String(Date.now());
    let body = raw;
    const accept = String(req.headers['accept-encoding'] || '');
    if (raw.length > 512 && status !== 304) {
      if (/\bbr\b/i.test(accept)) {
        body = zlib.brotliCompressSync(raw);
        output['Content-Encoding'] = 'br';
        output.Vary = output.Vary ? `${output.Vary}, Accept-Encoding` : 'Accept-Encoding';
      } else if (/\bgzip\b/i.test(accept)) {
        body = zlib.gzipSync(raw);
        output['Content-Encoding'] = 'gzip';
        output.Vary = output.Vary ? `${output.Vary}, Accept-Encoding` : 'Accept-Encoding';
      }
    }
    if (status === 304) {
      res.writeHead(304, output);
      res.end();
      return;
    }
    output['Content-Length'] = body.length;
    res.writeHead(status, output);
    res.end(body);
  }

  function adminState() {
    return { ...engine.snapshot('admin'), posters: posters.status() };
  }

  function adminOk(req, res, extra = {}) {
    sendJson(req, res, 200, { ok: true, version: engine.version, state: adminState(), ...extra }, { cache: 'no-store' });
  }

  function requireAdmin(req) {
    const cookies = parseCookies(req);
    if (!auth.verifyAdmin(cookies[ADMIN_COOKIE])) throw new HttpError(401, 'unauthorized', '请先登录管理员');
  }

  function requireVersion(req) {
    const raw = req.headers['x-expected-version'];
    const value = Number(raw);
    if (!Number.isInteger(value)) throw new HttpError(400, 'missing_version', '缺少版本号，请刷新后重试');
    return value;
  }

  function playerId(req) {
    const cookies = parseCookies(req);
    const id = auth.verifyPlayer(cookies[PLAYER_COOKIE], engine.eventId);
    if (!id) throw new HttpError(401, 'no_identity', '请先核对参赛信息');
    return id;
  }

  function conflictStatus(code) {
    if (['not_found', 'poster_missing'].includes(code)) return 404;
    if ([
      'bad_count', 'bad_side', 'phone_bad', 'phone_empty', 'name_empty', 'empty_rows', 'bad_month',
      'bad_image', 'bad_password', 'bad_new_password', 'same_password', 'empty_selection',
      'bad_ids', 'missing_version', 'bad_json',
    ].includes(code)) return 400;
    if (code === 'too_large') return 413;
    if ([
      'roster_locked', 'not_started', 'paused', 'finished', 'already_started', 'not_paused',
      'too_many', 'phone_dup', 'stale', 'duplicate', 'inconsistent', 'no_slots', 'stale_selection',
    ].includes(code)) return 409;
    return 500;
  }

  async function dispatch(req, res, url) {
    const method = req.method || 'GET';
    const pathname = url.pathname;
    checkCsrf(req, method);

    if (pathname === '/healthz' && method === 'GET') {
      sendJson(req, res, 200, { ok: true, version: engine.version, phase: engine.read().phase, time: Date.now() }, { cache: 'no-store' });
      return;
    }

    if (pathname === '/api/state' && method === 'GET') {
      let identity = null;
      const cookies = parseCookies(req);
      try { identity = auth.verifyPlayer(cookies[PLAYER_COOKIE], engine.eventId); } catch (_) { identity = null; }
      const snapshot = engine.snapshot('public', { identity });
      snapshot.posterVersion = posters.version;
      const stable = { ...snapshot };
      delete stable.now;
      const etag = `"${crypto.createHash('sha256').update(JSON.stringify(stable)).digest('base64url').slice(0, 18)}"`;
      if (req.headers['if-none-match'] === etag) {
        sendJson(req, res, 304, null, { etag, cache: 'private, no-cache', headers: { Vary: 'Cookie' } });
        return;
      }
      sendJson(req, res, 200, snapshot, { etag, cache: 'private, no-cache', headers: { Vary: 'Cookie' } });
      return;
    }

    if (pathname === '/api/identify' && method === 'POST') {
      // 俱乐部 Wi-Fi 下所有手机共用一个出口 IP，限额按"整场同时核对"来定，而不是按单个用户。
      if (!allow(identifyBucket, clientIp(req), 100, 60_000)) throw new HttpError(429, 'rate_limit', '尝试次数过多，请稍后再试');
      const body = await readJson(req);
      const matches = engine.identify(String(body.query || ''), String(body.secondary || ''));
      if (matches.length === 1) {
        const person = matches[0];
        res.setHeader('Set-Cookie', auth.cookie(PLAYER_COOKIE, auth.playerToken(engine.eventId, person.id), auth.playerMaxAgeSeconds));
        sendJson(req, res, 200, {
          ok: true,
          version: engine.version,
          person: {
            id: person.id,
            displayName: C.displayName(person),
            phoneMasked: `${person.phone.slice(0, 3)}****${person.phone.slice(-4)}`,
            slot: person.slot,
            source: person.source,
          },
        }, { cache: 'no-store' });
        return;
      }
      if (matches.length > 1) {
        throw new HttpError(409, 'duplicate', body.secondary ? '仍不能唯一确定，请联系管理员核实' : '姓名或尾号重复，请补充另一项信息');
      }
      throw new HttpError(404, 'not_found', String(body.query || '').trim() ? '未找到匹配，请检查输入或联系管理员' : '请输入姓名或手机号后 4 位');
    }

    if (pathname === '/api/identify/clear' && method === 'POST') {
      res.setHeader('Set-Cookie', auth.clearCookie(PLAYER_COOKIE));
      sendJson(req, res, 200, { ok: true, version: engine.version }, { cache: 'no-store' });
      return;
    }

    if (pathname === '/api/draw' && method === 'POST') {
      const id = playerId(req);
      const person = engine.draw(id);
      sendJson(req, res, 200, {
        ok: true,
        version: engine.version,
        person: {
          id: person.id,
          displayName: C.displayName(person),
          slot: person.slot,
          source: person.source,
        },
      }, { cache: 'no-store' });
      return;
    }

    const posterMatch = pathname.match(/^\/api\/poster\/(\d{1,2})\/?$/);
    if (posterMatch && method === 'GET') {
      const month = Number(posterMatch[1]);
      if (month < 0 || month > 12) throw new HttpError(404, 'poster_missing', '没有该月份海报');
      const found = posters.pathFor(month);
      if (!found) throw new HttpError(404, 'poster_missing', '没有该月份海报');
      const headers = { ...SECURITY_HEADERS, 'Content-Type': found.mime, 'Cache-Control': 'no-cache', ETag: found.etag };
      if (req.headers['if-none-match'] === found.etag) {
        res.writeHead(304, headers);
        res.end();
        return;
      }
      const buffer = fs.readFileSync(found.file);
      headers['Content-Length'] = buffer.length;
      res.writeHead(200, headers);
      res.end(buffer);
      return;
    }

    if (pathname === '/api/admin/login' && method === 'POST') {
      const ip = clientIp(req);
      const bucket = loginBucket.get(ip);
      if (bucket && bucket.failures >= 5 && Date.now() < bucket.reset) {
        const retry = Math.ceil((bucket.reset - Date.now()) / 1000);
        res.setHeader('Retry-After', String(retry));
        throw new HttpError(429, 'login_locked', '尝试次数过多，请稍后再试');
      }
      const body = await readJson(req);
      if (!auth.checkPassword(String(body.password || ''))) {
        const now = Date.now();
        const current = loginBucket.get(ip);
        if (!current || now >= current.reset) loginBucket.set(ip, { failures: 1, reset: now + 10 * 60_000 });
        else current.failures += 1;
        throw new HttpError(401, 'bad_password', '口令不正确');
      }
      loginBucket.delete(ip);
      res.setHeader('Set-Cookie', auth.cookie(ADMIN_COOKIE, auth.adminToken(), auth.adminMaxAgeSeconds));
      sendJson(req, res, 200, { ok: true }, { cache: 'no-store' });
      return;
    }

    if (pathname === '/api/admin/logout' && method === 'POST') {
      res.setHeader('Set-Cookie', auth.clearCookie(ADMIN_COOKIE));
      sendJson(req, res, 200, { ok: true }, { cache: 'no-store' });
      return;
    }

    if (pathname === '/api/admin/password' && method === 'POST') {
      requireAdmin(req);
      const body = await readJson(req);
      auth.changePassword(String(body.current || ''), String(body.next || ''));
      res.setHeader('Set-Cookie', auth.clearCookie(ADMIN_COOKIE));
      sendJson(req, res, 200, { ok: true, mustRelogin: true }, { cache: 'no-store' });
      return;
    }

    if (pathname.startsWith('/api/admin/')) requireAdmin(req);

    if (pathname === '/api/admin/state' && method === 'GET') {
      sendJson(req, res, 200, adminState(), { cache: 'no-store' });
      return;
    }

    if (pathname === '/api/admin/participants' && method === 'POST') {
      const body = await readJson(req);
      engine.run((s) => C.addRows(s, [{ name: body.name, phone: body.phone }]), { expectedVersion: requireVersion(req) });
      adminOk(req, res);
      return;
    }

    if (pathname === '/api/admin/participants/bulk' && method === 'POST') {
      const body = await readJson(req);
      const rows = C.parseBulk(String(body.text || ''));
      engine.run((s) => C.addRows(s, rows), { expectedVersion: requireVersion(req) });
      adminOk(req, res);
      return;
    }

    if (pathname === '/api/admin/participants/delete' && method === 'POST') {
      const body = await readJson(req);
      if (!Array.isArray(body.ids)) throw new HttpError(400, 'bad_ids', '请提供要删除的名单');
      engine.run((s) => C.removeRows(s, body.ids), { expectedVersion: requireVersion(req) });
      adminOk(req, res);
      return;
    }

    if (pathname === '/api/admin/participants/demo' && method === 'POST') {
      engine.run((s, h, ctx) => {
        if (s.participants.length || s.phase !== 'draft') throw Object.assign(new Error('仅空名单可以载入演示'), { code: 'roster_locked' });
        C.addRows(s, Array.from({ length: 42 }, (_, i) => ({
          name: `体验选手${String(i + 1).padStart(2, '0')}`,
          phone: `1000000${String(i + 1).padStart(4, '0')}`,
        })), ctx.now());
        s.demo = true;
        s.title = s.month === 0 ? '成都Snooker赛事 · 演示' : `酒窝Snooker${s.month}月月赛 · 演示`;
      }, { expectedVersion: requireVersion(req) });
      adminOk(req, res);
      return;
    }

    const participantMatch = pathname.match(/^\/api\/admin\/participants\/([^/]+)$/);
    if (participantMatch && (method === 'PUT' || method === 'DELETE')) {
      const id = decodeURIComponent(participantMatch[1]);
      if (method === 'PUT') {
        const body = await readJson(req);
        engine.run((s, h, ctx) => C.editRow(s, id, { name: body.name, phone: body.phone }, ctx.now()), { expectedVersion: requireVersion(req) });
      } else {
        engine.run((s, h, ctx) => C.removeRows(s, [id], ctx.now()), { expectedVersion: requireVersion(req) });
      }
      adminOk(req, res);
      return;
    }

    if (pathname === '/api/admin/event' && method === 'PUT') {
      const body = await readJson(req);
      engine.run((s, h, ctx) => {
        if (s.phase !== 'draft') throw Object.assign(new Error('抽签已开始，赛事设置已锁定'), { code: 'roster_locked' });
        if (typeof body.title === 'string') {
          s.title = body.title.trim().slice(0, 60) || '成都Snooker赛事';
          const month = C.monthFromTitle(s.title);
          if (month) s.month = month;
        }
        if (body.month !== undefined) {
          if (!Number.isInteger(body.month) || body.month < 0 || body.month > 12) throw Object.assign(new Error('月份必须是 0—12（0 为空）'), { code: 'bad_month' });
          s.month = body.month;
          if (/^酒窝Snooker(?:\d{1,2}月)?月赛(?: · 演示)?$/.test(s.title)) {
            s.title = `酒窝Snooker${s.month}月月赛${s.demo ? ' · 演示' : ''}`;
          }
        }
        // 奇数人数时固定由上半区多 1 人，不再提供选择。旧赛事保存的设置会继续被读取，这里不允许再修改。
        if (body.side !== undefined && body.side !== s.side) {
          throw Object.assign(new Error('奇数人数时固定由上半区多 1 人，不能更改'), { code: 'bad_side' });
        }
        C.log(s, '更新赛事设置', ctx.now());
      }, { expectedVersion: requireVersion(req) });
      adminOk(req, res);
      return;
    }

    if (pathname.startsWith('/api/admin/draw/') && method === 'POST') {
      const action = pathname.slice('/api/admin/draw/'.length);
      if (!['start', 'pause', 'resume', 'assign'].includes(action)) throw new HttpError(404, 'not_found', '未知操作');
      const expectedVersion = requireVersion(req);
      const result = engine.run((s, h, ctx) => {
        if (action === 'start') return C.start(s, ctx.now(), ctx.durationMs);
        if (action === 'pause') return C.pause(s, ctx.now());
        if (action === 'assign') return C.assignNow(s, ctx.now());
        return C.resume(s, ctx.now(), ctx.durationMs);
      }, { expectedVersion });
      adminOk(req, res, action === 'pause' ? { stopped: result } : action === 'assign' ? { assigned: result } : {});
      return;
    }

    if (pathname === '/api/admin/event/new' && method === 'POST') {
      engine.run((s, h, ctx) => {
        ctx.backup();
        if (s.participants.length) h.push({ ...structuredClone(s), archivedAt: ctx.now() });
        Object.assign(s, C.fresh(ctx.now()));
      }, { expectedVersion: requireVersion(req) });
      adminOk(req, res);
      return;
    }

    if (pathname === '/api/admin/history' && method === 'GET') {
      sendJson(req, res, 200, { history: engine.history }, { cache: 'no-store' });
      return;
    }

    if (pathname === '/api/admin/history' && method === 'DELETE') {
      engine.run((s, h, ctx) => {
        ctx.backup();
        h.length = 0;
      }, { expectedVersion: requireVersion(req) });
      adminOk(req, res);
      return;
    }

    const historyMatch = pathname.match(/^\/api\/admin\/history\/([^/]+)(\/export\.csv)?$/);
    if (historyMatch && historyMatch[2] && method === 'GET') {
      const event = engine.historyEvent(decodeURIComponent(historyMatch[1]));
      if (!event) throw new HttpError(404, 'not_found', '该期历史不存在');
      const csv = Buffer.from(csvText(event));
      const filename = encodeURIComponent(`${event.title}-历史签表.csv`);
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="history.csv"; filename*=UTF-8''${filename}`,
        'Content-Length': csv.length,
        'Cache-Control': 'no-store',
      });
      res.end(csv);
      return;
    }
    if (historyMatch && method === 'GET') {
      const event = engine.historyEvent(decodeURIComponent(historyMatch[1]));
      if (!event) throw new HttpError(404, 'not_found', '该期历史不存在');
      sendJson(req, res, 200, engine.describe(event), { cache: 'no-store' });
      return;
    }
    if (historyMatch && method === 'DELETE') {
      const id = decodeURIComponent(historyMatch[1]);
      engine.run((s, h, ctx) => {
        const index = h.findIndex((x) => x.id === id);
        if (index < 0) throw Object.assign(new Error('该期历史不存在'), { code: 'not_found' });
        ctx.backup();
        h.splice(index, 1);
      }, { expectedVersion: requireVersion(req) });
      adminOk(req, res);
      return;
    }

    if (pathname === '/api/admin/export.csv' && method === 'GET') {
      const current = engine.read();
      const csv = Buffer.from(csvText(current));
      const filename = encodeURIComponent(`${current.title}-首轮签表.csv`);
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="draw.csv"; filename*=UTF-8''${filename}`,
        'Content-Length': csv.length,
        'Cache-Control': 'no-store',
      });
      res.end(csv);
      return;
    }

    if (pathname === '/api/admin/posters' && method === 'GET') {
      sendJson(req, res, 200, posters.status(), { cache: 'no-store' });
      return;
    }

    if (pathname === '/api/admin/posters/reset' && method === 'POST') {
      posters.reset();
      sendJson(req, res, 200, { ok: true, posters: posters.status() }, { cache: 'no-store' });
      return;
    }

    const posterPut = pathname.match(/^\/api\/admin\/posters\/(\d{1,2})$/);
    if (posterPut && method === 'PUT') {
      const month = Number(posterPut[1]);
      const body = await readBody(req, MAX_POSTER);
      posters.putMonth(month, body);
      sendJson(req, res, 200, { ok: true, posters: posters.status() }, { cache: 'no-store' });
      return;
    }

    throw new HttpError(404, 'not_found', '接口不存在');
  }

  async function handle(req, res, url) {
    try {
      await dispatch(req, res, url);
    } catch (error) {
      const status = error.status || conflictStatus(error.code);
      if (status >= 500) console.error('[api]', error.message);
      const message = status >= 500 ? '服务器处理失败，请稍后重试' : error.message;
      if (!res.headersSent) sendJson(req, res, status, { error: { code: error.code || 'server_error', message } }, { cache: 'no-store' });
      else res.end();
      return true;
    }
    return true;
  }

  return { handle, maxPoster: MAX_POSTER };
}
