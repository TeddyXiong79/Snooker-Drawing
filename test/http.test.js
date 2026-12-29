import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from './helpers.js';

test('静态页面、健康检查与安全头', async () => {
  const { server, base } = await boot({});
  try {
    const home = await fetch(`${base}/`);
    assert.equal(home.status, 200);
    assert.match(home.headers.get('content-type'), /text\/html/);
    assert.match(home.headers.get('content-security-policy'), /default-src 'self'/);
    assert.equal(home.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(home.headers.get('cache-control'), 'no-cache');

    const mgmt = await fetch(`${base}/mgmt`);
    assert.equal(mgmt.status, 200);
    assert.match(mgmt.headers.get('content-type'), /text\/html/);

    const health = await fetch(`${base}/healthz`);
    assert.equal(health.status, 200);
    const payload = await health.json();
    assert.equal(payload.ok, true);
    assert.equal(payload.phase, 'draft');

    const missing = await fetch(`${base}/nope`);
    assert.equal(missing.status, 404);

    const post = await fetch(`${base}/`, { method: 'POST' });
    assert.equal(post.status, 405);
  } finally {
    await server.close();
  }
});

test('/api/state 的 ETag 与 304', async () => {
  const { server, base } = await boot({});
  try {
    const first = await fetch(`${base}/api/state`);
    assert.equal(first.status, 200);
    const etag = first.headers.get('etag');
    assert.ok(etag);
    assert.match(first.headers.get('cache-control'), /private, no-cache/);
    const body = await first.json();
    assert.equal(body.event.phase, 'draft');
    assert.equal(body.me, null);
    const second = await fetch(`${base}/api/state`, { headers: { 'if-none-match': etag } });
    assert.equal(second.status, 304);
    assert.ok(second.headers.get('x-server-time'));
  } finally {
    await server.close();
  }
});

test('拒绝路径穿越', async () => {
  const { server, base } = await boot({});
  try {
    for (const p of ['/assets/%2e%2e/server/auth.js', '/assets/..%2fserver%2fauth.js', '/css/%2e%2e/server/engine.js']) {
      const res = await fetch(base + p);
      assert.equal(res.status, 404, p);
    }
    const logo = await fetch(`${base}/assets/logo.png`);
    assert.equal(logo.status, 200);
    assert.equal(logo.headers.get('content-type'), 'image/png');
  } finally {
    await server.close();
  }
});
