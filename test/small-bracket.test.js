import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as C from '../server/draw-core.js';
import { boot, call, cookieOf, json, login, adminState, peopleLines, tmpDir } from './helpers.js';
import { createEngine } from '../server/engine.js';

async function setup(base, cookie, count) {
  let state = await adminState(base, cookie);
  const added = await call(base, '/api/admin/participants/bulk', {
    method: 'POST', cookie, headers: { 'x-expected-version': String(state.version) }, jsonBody: { text: peopleLines(count) },
  });
  assert.equal(added.status, 200);
  return adminState(base, cookie);
}

async function start(base, cookie, state) {
  return call(base, '/api/admin/draw/start', {
    method: 'POST', cookie, headers: { 'x-expected-version': String(state.version) },
  });
}

test('24 人：没有附加赛，尽力配对，首轮即正赛', async () => {
  const { server, base } = await boot({});
  try {
    const { cookie } = await login(base);
    const before = await setup(base, cookie, 24);
    assert.equal(before.plan.slots, 32);
    assert.equal(before.plan.games, 12, '24 人首轮有 12 场正赛');
    assert.equal(before.plan.empty.length, 8, '其余 8 个签位轮空');
    assert.equal(before.plan.firstRound.name, '正赛');
    assert.equal(before.board.length, 32);
    assert.equal(before.board.filter((b) => b.half === 'upper').length, 16);
    assert.equal(before.board.filter((b) => b.half === 'lower').length, 16);
    assert.ok(Math.abs(before.plan.upper.games - before.plan.lower.games) <= 1);
    const quarters = [1, 2, 3, 4].map((q) => before.board.filter((b) => !b.bye && Math.ceil(b.slot / 8) === q).length);
    assert.ok(Math.max(...quarters) - Math.min(...quarters) <= 1, `四个 1/4 区的人数均衡：${quarters}`);

    const started = await start(base, cookie, before);
    assert.equal(started.status, 200);

    const publicState = await json(await call(base, '/api/state'));
    assert.equal(publicState.event.phase, 'running');
    assert.equal(publicState.board.length, 32);
    assert.equal(publicState.plan.firstRound.name, '正赛');
    assert.equal(publicState.plan.firstRound.detail, '32 进 16');

    // 参赛者抽到的签位都在 32 个签位之内
    const slots = new Set();
    for (let i = 1; i <= 24; i++) {
      const identified = await call(base, '/api/identify', { method: 'POST', jsonBody: { query: String(i).padStart(4, '0') } });
      assert.equal(identified.status, 200);
      const drawn = await call(base, '/api/draw', { method: 'POST', cookie: cookieOf(identified, 'jw_player') });
      assert.equal(drawn.status, 200);
      slots.add((await drawn.json()).person.slot);
    }
    assert.equal(slots.size, 24, '24 个人的签位互不相同');
    const kept = new Set(C.plan(24, 'upper').kept);
    assert.ok([...slots].every((slot) => kept.has(slot)), '签位都在有效签池内');
    assert.equal(server.engine.read().phase, 'finished');

    const csv = await call(base, '/api/admin/export.csv', { cookie });
    const text = Buffer.from(await csv.arrayBuffer()).toString('utf8');
    assert.equal(text.trimEnd().split('\r\n').length, 32 + 4, '导出的签表包含 32 个签位加 4 行表头');
    assert.equal(text.split('\r\n').filter((line) => line.includes('轮空/BYE')).length, 8, '导出内容里有 8 个轮空签位');
  } finally {
    await server.close();
  }
});

test('32 人：正好排满 32 个签位，没有轮空', async () => {
  const { server, base } = await boot({});
  try {
    const { cookie } = await login(base);
    const state = await setup(base, cookie, 32);
    assert.equal(state.plan.slots, 32);
    assert.equal(state.plan.empty.length, 0);
    assert.equal(state.plan.games, 16);
    assert.equal((await start(base, cookie, state)).status, 200);
    assert.equal((await json(await call(base, '/api/state'))).board.length, 32);
  } finally {
    await server.close();
  }
});

test('15 人：少于最低人数，不能开始抽签，也不显示签池', async () => {
  const { server, base } = await boot({});
  try {
    const { cookie } = await login(base);
    const state = await setup(base, cookie, 15);
    assert.equal(state.plan.preview, true, '不足 16 人时没有正式签池');
    assert.equal(state.plan.slots, 32);
    assert.equal(state.plan.n, 16, '示意使用的是最低人数的签表，而不是 42 人');
    const started = await start(base, cookie, state);
    assert.equal(started.status, 400);
    assert.equal((await started.json()).error.code, 'bad_count');
    assert.equal((await adminState(base, cookie)).event.phase, 'draft');
  } finally {
    await server.close();
  }
});

test('16 人：达到最低人数，配成 8 场正赛，无人轮空', async () => {
  const { server, base } = await boot({});
  try {
    const { cookie } = await login(base);
    const state = await setup(base, cookie, 16);
    assert.equal(state.plan.preview, false);
    assert.equal(state.plan.slots, 32);
    assert.equal(state.plan.games, 8, '16 人配成 8 场正赛');
    assert.equal(state.plan.empty.length, 16, '其余 16 个签位轮空');
    assert.equal(state.plan.total, 15);
    assert.equal((await start(base, cookie, state)).status, 200);
    const publicState = await json(await call(base, '/api/state'));
    assert.equal(publicState.plan.preview, false);
    assert.equal(publicState.board.length, 32);
  } finally {
    await server.close();
  }
});

test('17—32 人的赛事保存后可以重新加载，签位仍然有效', () => {
  const dir = tmpDir();
  const engine = createEngine({ dataDir: dir, now: () => 1000 });
  engine.boot();
  engine.run((s) => C.addRows(s, Array.from({ length: 20 }, (_, i) => ({ name: `选手${i + 1}`, phone: `1370000${String(1000 + i)}` }))));
  engine.run((s, h, ctx) => C.start(s, ctx.now(), ctx.durationMs));
  for (const person of engine.read().participants) engine.draw(person.id);
  assert.equal(engine.read().phase, 'finished');
  const saved = JSON.parse(fs.readFileSync(`${dir}/state.json`, 'utf8'));
  assert.equal(C.validState(saved.current), true);
  const again = createEngine({ dataDir: dir, now: () => 5000 });
  assert.equal(again.boot().current.phase, 'finished');
  assert.equal(again.snapshot('public').plan.slots, 32);
});
