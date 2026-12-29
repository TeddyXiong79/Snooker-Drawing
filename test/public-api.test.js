import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as C from '../server/draw-core.js';
import { boot, call, cookieOf, json } from './helpers.js';

function roster(count) {
  return Array.from({ length: count }, (_, i) => {
    const n = i + 1;
    return { name: `选手${String(n).padStart(2, '0')}`, phone: `1380000${String(n).padStart(4, '0')}` };
  });
}

test('核对、抽签、暂停、公示的完整公开流程', async () => {
  const { server, base } = await boot({});
  try {
    const people = roster(42);
    people.push({ name: '尾号甲', phone: '13700001234' }, { name: '尾号乙', phone: '13600001234' });
    server.engine.run((s) => C.addRows(s, people));

    const drawNoIdentity = await call(base, '/api/draw', { method: 'POST' });
    assert.equal(drawNoIdentity.status, 401);

    const identify = await call(base, '/api/identify', { method: 'POST', jsonBody: { query: '0001' } });
    assert.equal(identify.status, 200);
    const playerCookie = cookieOf(identify, 'jw_player');
    assert.ok(playerCookie);
    const identified = await identify.json();
    assert.equal(identified.person.displayName, '选手01');
    assert.match(identified.person.phoneMasked, /138\*\*\*\*0001/);

    const early = await call(base, '/api/draw', { method: 'POST', cookie: playerCookie });
    assert.equal(early.status, 409);
    assert.equal((await early.json()).error.code, 'not_started');

    server.engine.run((s, h, ctx) => C.start(s, ctx.now(), ctx.durationMs));

    const identifyAfter = await call(base, '/api/identify', { method: 'POST', jsonBody: { query: '0001' } });
    const cookie = cookieOf(identifyAfter, 'jw_player');
    const draw = await call(base, '/api/draw', { method: 'POST', cookie });
    assert.equal(draw.status, 200);
    const drawn = await draw.json();
    assert.ok(drawn.person.slot >= 1 && drawn.person.slot <= 64);
    const second = await call(base, '/api/draw', { method: 'POST', cookie });
    assert.equal((await second.json()).person.slot, drawn.person.slot);

    const state = await json(await call(base, '/api/state', { cookie }));
    assert.equal(state.me.slot, drawn.person.slot);
    assert.ok(C.BALL_COLOURS.includes(state.me.ball), '抽到签位后返回有效的球色');
    assert.equal(state.me.ball, (await json(await call(base, '/api/state', { cookie }))).me.ball, '球色保持不变');
    assert.equal(state.me.source, 'manual');
    assert.ok(!JSON.stringify(state).includes('1380000'), '公开状态不得包含完整手机号');
    assert.ok(state.board.some((slot) => slot.name === '选手01'));

    const withCookieEtag = (await call(base, '/api/state', { cookie })).headers.get('etag');
    const anonymousEtag = (await call(base, '/api/state')).headers.get('etag');
    assert.notEqual(withCookieEtag, anonymousEtag);

    const dup = await call(base, '/api/identify', { method: 'POST', jsonBody: { query: '1234' } });
    assert.equal(dup.status, 409);
    assert.equal((await dup.json()).error.code, 'duplicate');
    const dup2 = await call(base, '/api/identify', { method: 'POST', jsonBody: { query: '1234', secondary: '尾号甲' } });
    assert.equal(dup2.status, 200);

    server.engine.run((s, h, ctx) => C.pause(s, ctx.now()));
    const paused = await call(base, '/api/draw', { method: 'POST', cookie: 'jw_player=x' });
    assert.equal(paused.status, 401); // 伪造 cookie 直接拒绝

    const identify02 = await call(base, '/api/identify', { method: 'POST', jsonBody: { query: '0002' } });
    const cookie02 = cookieOf(identify02, 'jw_player');
    const pausedDraw = await call(base, '/api/draw', { method: 'POST', cookie: cookie02 });
    assert.equal(pausedDraw.status, 409);
    assert.equal((await pausedDraw.json()).error.code, 'paused');
    assert.equal((await json(await call(base, '/api/state', { cookie: cookie02 }))).me.ball, null, '尚未抽到签位时没有球色');

    server.engine.run((s, h, ctx) => C.resume(s, ctx.now(), ctx.durationMs));
    const resumed = await call(base, '/api/draw', { method: 'POST', cookie: cookie02 });
    assert.equal(resumed.status, 200);

    const clear = await call(base, '/api/identify/clear', { method: 'POST', cookie: cookie });
    assert.equal(clear.status, 200);
    assert.equal(cookieOf(clear, 'jw_player'), 'jw_player=');
  } finally {
    await server.close();
  }
});

test('缺少请求标记的写请求被拒绝', async () => {
  const { server, base } = await boot({});
  try {
    const res = await fetch(`${base}/api/draw`, { method: 'POST' });
    assert.equal(res.status, 403);
    assert.equal((await res.json()).error.code, 'csrf');
  } finally {
    await server.close();
  }
});

test('核对接口限流', async () => {
  const { server, base } = await boot({});
  try {
    let last = null;
    for (let i = 0; i < 101; i++) {
      last = await call(base, '/api/identify', { method: 'POST', jsonBody: { query: `不存在${i}` } });
      if (i < 100) assert.equal(last.status, 404);
    }
    assert.equal(last.status, 429);
  } finally {
    await server.close();
  }
});

test('海报 ETag 与 304', async () => {
  const { server, base } = await boot({});
  try {
    const state = await json(await call(base, '/api/state'));
    const month = state.event.month;
    const first = await call(base, `/api/poster/${month}`);
    assert.equal(first.status, 200);
    assert.match(first.headers.get('content-type'), /image\/jpeg/);
    const etag = first.headers.get('etag');
    const second = await call(base, `/api/poster/${month}`, { headers: { 'if-none-match': etag } });
    assert.equal(second.status, 304);
  } finally {
    await server.close();
  }
});

test('截止后自动补签（服务端计时）', async () => {
  const { server, base } = await boot({ DRAW_DURATION_MS: '250' });
  try {
    server.engine.run((s) => C.addRows(s, roster(33)));
    server.engine.run((s, h, ctx) => C.start(s, ctx.now(), ctx.durationMs));
    await new Promise((resolve) => setTimeout(resolve, 350));
    server.engine.tick();
    const state = await json(await call(base, '/api/state'));
    assert.equal(state.event.phase, 'finished');
    assert.equal(state.counts.drawn, 33);
    assert.equal(new Set(state.board.filter((b) => b.name).map((b) => b.slot)).size, 33);
  } finally {
    await server.close();
  }
});
