import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { SECURITY_HEADERS, createApi } from './api.js';
import { createAuth } from './auth.js';
import * as C from './draw-core.js';
import { createEngine } from './engine.js';
import { acquireLock, releaseLock } from './persistence.js';
import { createPosters } from './posters.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WEB = path.join(ROOT, 'web');

const TEXT_TYPES = new Set(['.html', '.css', '.js', '.json', '.svg']);
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

const compressionCache = new Map();

function mimeOf(file) {
  return MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
}

function encode(file, encoding) {
  if (!TEXT_TYPES.has(path.extname(file).toLowerCase()) || encoding === 'identity') return null;
  const key = `${file}:${encoding}`;
  const stat = fs.statSync(file);
  const cached = compressionCache.get(key);
  if (cached && cached.mtimeMs === stat.mtimeMs) return cached.buffer;
  const raw = fs.readFileSync(file);
  const buffer = encoding === 'br' ? zlib.brotliCompressSync(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } }) : zlib.gzipSync(raw, { level: 6 });
  compressionCache.set(key, { mtimeMs: stat.mtimeMs, buffer });
  return buffer;
}

function safeJoin(base, relative) {
  let decoded;
  try { decoded = decodeURIComponent(relative); } catch (_) { return null; }
  if (!decoded || decoded.includes('\0')) return null;
  const resolved = path.resolve(base, decoded);
  const root = path.resolve(base);
  return resolved === root || resolved.startsWith(root + path.sep) ? resolved : null;
}

function notFound(res, text = '页面不存在') {
  const body = Buffer.from(text);
  res.writeHead(404, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': body.length, 'Cache-Control': 'no-store' });
  res.end(body);
}

// 静态文件的版本号取自它们的最后修改时间：文件一变，地址就变，
// 手机上缓存的旧脚本不会被继续使用，而不必手工维护版本号。
function computeAssetVersion() {
  let latest = 0;
  for (const dir of ['css', 'js']) {
    for (const name of fs.readdirSync(path.join(WEB, dir))) {
      latest = Math.max(latest, fs.statSync(path.join(WEB, dir, name)).mtimeMs);
    }
  }
  return String(Math.floor(latest));
}
const ASSET_VERSION = computeAssetVersion();
const htmlCache = new Map();

function serveHtml(req, res, file) {
  let stat;
  try { stat = fs.statSync(file); } catch (_) { notFound(res); return; }
  let entry = htmlCache.get(file);
  if (!entry || entry.mtimeMs !== stat.mtimeMs) {
    const html = Buffer.from(fs.readFileSync(file, 'utf8').replaceAll('__V__', ASSET_VERSION));
    entry = {
      mtimeMs: stat.mtimeMs,
      variants: {
        identity: html,
        br: zlib.brotliCompressSync(html, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } }),
        gzip: zlib.gzipSync(html, { level: 6 }),
      },
    };
    htmlCache.set(file, entry);
  }
  const etag = `"${stat.mtimeMs}-${stat.size}-${ASSET_VERSION}"`;
  const headers = { ...SECURITY_HEADERS, 'Content-Type': MIME['.html'], ETag: etag, 'Cache-Control': 'no-cache' };
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, headers);
    res.end();
    return;
  }
  const accept = String(req.headers['accept-encoding'] || '');
  const encoding = /\bbr\b/i.test(accept) ? 'br' : /\bgzip\b/i.test(accept) ? 'gzip' : 'identity';
  const body = entry.variants[encoding];
  if (encoding !== 'identity') {
    headers['Content-Encoding'] = encoding;
    headers.Vary = 'Accept-Encoding';
  }
  headers['Content-Length'] = body.length;
  res.writeHead(200, headers);
  res.end(req.method === 'HEAD' ? undefined : body);
}

function serveFile(req, res, file, cacheControl) {
  let stat;
  try { stat = fs.statSync(file); } catch (_) { notFound(res); return; }
  if (!stat.isFile()) { notFound(res); return; }
  const etag = `"${stat.mtimeMs}-${stat.size}"`;
  const headers = { ...SECURITY_HEADERS, 'Content-Type': mimeOf(file), ETag: etag, 'Cache-Control': cacheControl };
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, headers);
    res.end();
    return;
  }
  const accept = String(req.headers['accept-encoding'] || '');
  let buffer = fs.readFileSync(file);
  if (/\bbr\b/i.test(accept)) {
    const compressed = encode(file, 'br');
    if (compressed) { buffer = compressed; headers['Content-Encoding'] = 'br'; headers.Vary = 'Accept-Encoding'; }
  } else if (/\bgzip\b/i.test(accept)) {
    const compressed = encode(file, 'gzip');
    if (compressed) { buffer = compressed; headers['Content-Encoding'] = 'gzip'; headers.Vary = 'Accept-Encoding'; }
  }
  headers['Content-Length'] = buffer.length;
  res.writeHead(200, headers);
  res.end(req.method === 'HEAD' ? undefined : buffer);
}

export async function startServer({ dataDir, port = 0, env = process.env } = {}) {
  if (!dataDir) throw new Error('缺少 dataDir');
  const lock = acquireLock(dataDir);
  try {
    const auth = createAuth({
      dataDir,
      initialPassword: env.ADMIN_INITIAL_PASSWORD || '147abc',
      secure: env.COOKIE_SECURE === '1',
    });
    auth.init();
    const durationMs = Number(env.DRAW_DURATION_MS) > 0 ? Number(env.DRAW_DURATION_MS) : C.DRAW_DURATION_MS;
    const engine = createEngine({ dataDir, durationMs });
    engine.boot();
    const posters = createPosters({ dataDir, seedDir: path.join(WEB, 'assets', 'seed-posters') });
    posters.init();
    const api = createApi({ engine, auth, posters });

    const handler = async (req, res) => {
      try {
        const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
        if (url.pathname === '/healthz' || url.pathname.startsWith('/api/')) {
          await api.handle(req, res, url);
          return;
        }
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.writeHead(405, { ...SECURITY_HEADERS, 'Allow': 'GET, HEAD', 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Method Not Allowed');
          return;
        }
        if (url.pathname === '/' || url.pathname === '/index.html') {
          serveHtml(req, res, path.join(WEB, 'participant.html'));
          return;
        }
        if (url.pathname === '/mgmt' || url.pathname === '/mgmt/') {
          serveHtml(req, res, path.join(WEB, 'admin.html'));
          return;
        }
        if (url.pathname === '/favicon.ico') {
          serveFile(req, res, path.join(WEB, 'assets', 'logo.png'), 'public, max-age=86400');
          return;
        }
        const cacheControl = url.searchParams.has('v') ? 'public, max-age=31536000, immutable' : 'no-cache';
        for (const prefix of ['/assets/', '/css/', '/js/']) {
          if (url.pathname.startsWith(prefix)) {
            const folder = path.join(WEB, prefix.replace(/^\/|\/$/g, ''));
            const file = safeJoin(folder, url.pathname.slice(prefix.length));
            if (file) serveFile(req, res, file, cacheControl);
            else notFound(res);
            return;
          }
        }
        notFound(res);
      } catch (error) {
        console.error('[http]', error.message);
        if (!res.headersSent) notFound(res, '服务器处理失败');
        else res.end();
      }
    };

    const server = http.createServer(handler);
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '0.0.0.0', () => { server.off('error', reject); resolve(); });
    });
    const timer = setInterval(() => {
      try { engine.tick(); } catch (error) { console.error('[tick]', error.message); }
    }, 1000);
    timer.unref?.();

    const close = async () => {
      clearInterval(timer);
      await new Promise((resolve) => {
        server.close(() => resolve());
        server.closeIdleConnections?.();
        server.closeAllConnections?.();
      });
      releaseLock(lock);
    };
    return { port: server.address().port, server, close, engine, auth, posters };
  } catch (error) {
    releaseLock(lock);
    throw error;
  }
}

function lanAddresses() {
  const out = [];
  for (const addresses of Object.values(os.networkInterfaces())) {
    for (const address of addresses || []) {
      if (address.family === 'IPv4' && !address.internal) out.push(address.address);
    }
  }
  return out;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const dataDir = path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data'));
  const initialPassword = process.env.ADMIN_INITIAL_PASSWORD || '147abc';
  if (process.argv.includes('reset-admin')) {
    const auth = createAuth({ dataDir, initialPassword });
    auth.init();
    auth.resetToInitial();
    console.log('管理员口令已重置为初始口令（默认 147abc）。');
    process.exit(0);
  }
  const port = Number(process.env.PORT) > 0 ? Number(process.env.PORT) : 16161;
  startServer({ dataDir, port, env: process.env })
    .then(({ port: actual, close }) => {
      console.log(`数据目录：${dataDir}`);
      console.log(`管理员：http://127.0.0.1:${actual}/mgmt`);
      console.log(`参赛者：http://127.0.0.1:${actual}/`);
      for (const ip of lanAddresses()) {
        console.log(`局域网：http://${ip}:${actual}/  与  http://${ip}:${actual}/mgmt`);
      }
      const shutdown = async () => {
        try { await close(); } finally { process.exit(0); }
      };
      process.once('SIGINT', shutdown);
      process.once('SIGTERM', shutdown);
    })
    .catch((error) => {
      console.error(error.message);
      process.exit(1);
    });
}
