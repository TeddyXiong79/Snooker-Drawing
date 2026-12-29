import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as C from '../server/draw-core.js';
import { boot, call, cookieOf, login, peopleLines } from './helpers.js';

function roster(count) {
  return Array.from({ length: count }, (_, i) => ({ name: `选手${String(i + 1).padStart(2, '0')}`, phone: `1380000${String(i + 1).padStart(4, '0')}` }));
}

test('64 人同时抽签：签位唯一、抽满即结束', async () => {
  const { server, base } = await boot({});
  try {
    server.engine.run((s) => C.addRows(s, roster(64)));
    server.engine.run((s, h, ctx) => C.start(s, ctx.now(), ctx.durationMs));
    const cookies = [];
    for (let i = 1; i <= 64; i++) {
      const res = await call(base, '/api/identify', { method: 'POST', jsonBody: { query: String(i).padStart(4, '0') } });
      cookies.push(cookieOf(res, 'jw_player'));
    }
    const results = await Promise.all(cookies.map((cookie) => call(base, '/api/draw', { method: 'POST', cookie })));
    assert.ok(results.every((res) => res.status === 200), 'all draws succeed');
    const slots = await Promise.all(results.map((res) => res.json()));
    assert.equal(new Set(slots.map((r) => r.person.slot)).size, 64);
    const kept = new Set(C.plan(64, 'upper').kept);
    assert.ok(slots.every((r) => kept.has(r.person.slot)));
    assert.equal(server.engine.read().phase, 'finished');
  } finally {
    await server.close();
  }
});

test('同一人连点 5 次：只分配一个签位', async () => {
  const { server, base } = await boot({});
  try {
    server.engine.run((s) => C.addRows(s, roster(33)));
    server.engine.run((s, h, ctx) => C.start(s, ctx.now(), ctx.durationMs));
    const identified = await call(base, '/api/identify', { method: 'POST', jsonBody: { query: '0001' } });
    const cookie = cookieOf(identified, 'jw_player');
    const results = await Promise.all(Array.from({ length: 5 }, () => call(base, '/api/draw', { method: 'POST', cookie })));
    const slots = await Promise.all(results.map((res) => res.json()));
    assert.equal(new Set(slots.map((r) => r.person.slot)).size, 1);
    assert.equal(server.engine.read().participants.filter((p) => p.slot !== null).length, 1);
  } finally {
    await server.close();
  }
});

test('重启：未到点继续倒计时，已过点立即补签', async () => {
  const { server, base, dataDir } = await boot({});
  let deadlineAt = 0;
  try {
    const { cookie } = await login(base);
    const state = await (await call(base, '/api/admin/state', { cookie })).json();
    await call(base, '/api/admin/participants/bulk', {
      method: 'POST', cookie, headers: { 'x-expected-version': String(state.version) }, jsonBody: { text: peopleLines(40) },
    });
    const loaded = await (await call(base, '/api/admin/state', { cookie })).json();
    const started = await call(base, '/api/admin/draw/start', {
      method: 'POST', cookie, headers: { 'x-expected-version': String(loaded.version) },
    });
    assert.equal(started.status, 200);
    deadlineAt = server.engine.read().deadlineAt;
  } finally {
    await server.close();
  }

  const { startServer } = await import('../server/index.js');
  const again = await startServer({ dataDir, port: 0, env: {} });
  try {
    assert.equal(again.engine.read().phase, 'running');
    assert.equal(again.engine.read().deadlineAt, deadlineAt);
    assert.equal(again.engine.read().participants.length, 40);
  } finally {
    await again.close();
  }
});

test('重启时已过截止时间：启动即补签并落盘', async () => {
  const { server, dataDir } = await boot({ DRAW_DURATION_MS: '200' });
  try {
    server.engine.run((s) => C.addRows(s, roster(33)));
    server.engine.run((s, h, ctx) => C.start(s, ctx.now(), ctx.durationMs));
  } finally {
    await server.close();
  }
  await new Promise((resolve) => setTimeout(resolve, 400));
  const { startServer } = await import('../server/index.js');
  const again = await startServer({ dataDir, port: 0, env: {} });
  try {
    const current = again.engine.read();
    assert.equal(current.phase, 'finished');
    assert.equal(current.participants.filter((p) => p.slot !== null).length, 33);
  } finally {
    await again.close();
  }
});

test('state.json 损坏：拒绝启动且不覆盖原文件', async () => {
  const { server, dataDir } = await boot({});
  await server.close();
  const file = path.join(dataDir, 'state.json');
  const broken = '{"schema":2,"current":{"broken":true}';
  fs.writeFileSync(file, broken);
  const { startServer } = await import('../server/index.js');
  await assert.rejects(() => startServer({ dataDir, port: 0, env: {} }), /state\.json/);
  assert.equal(fs.readFileSync(file, 'utf8'), broken);
});

test('口令与数据在重启后保留；删除 auth.json 回到初始口令', async () => {
  const { server, base, dataDir } = await boot({});
  try {
    const { cookie } = await login(base);
    const change = await call(base, '/api/admin/password', {
      method: 'POST', cookie, jsonBody: { current: '147abc', next: 'Jiuwo2026' },
    });
    assert.equal(change.status, 200);
  } finally {
    await server.close();
  }
  const { startServer } = await import('../server/index.js');
  const again = await startServer({ dataDir, port: 0, env: {} });
  const base2 = `http://127.0.0.1:${again.port}`;
  try {
    assert.equal((await login(base2, '147abc')).res.status, 401);
    assert.equal((await login(base2, 'Jiuwo2026')).res.status, 200);
  } finally {
    await again.close();
  }
  fs.rmSync(path.join(dataDir, 'auth.json'));
  const third = await startServer({ dataDir, port: 0, env: {} });
  try {
    assert.equal((await login(`http://127.0.0.1:${third.port}`, '147abc')).res.status, 200);
  } finally {
    await third.close();
  }
});

test('同一数据目录不能被两个实例同时打开', async () => {
  const { server, dataDir } = await boot({});
  const { startServer } = await import('../server/index.js');
  try {
    await assert.rejects(() => startServer({ dataDir, port: 0, env: {} }), /使用/);
  } finally {
    await server.close();
  }
});
