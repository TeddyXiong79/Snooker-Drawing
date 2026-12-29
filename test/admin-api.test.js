import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boot, call, cookieOf, login, adminState, peopleLines } from './helpers.js';

test('名单录入、校验、版本冲突与锁定', async () => {
  const { server, base } = await boot({});
  try {
    const { cookie } = await login(base);
    let state = await adminState(base, cookie);
    assert.equal(state.version, 0);

    const added = await call(base, '/api/admin/participants', {
      method: 'POST', cookie,
      headers: { 'x-expected-version': '0' },
      jsonBody: { name: '选手A', phone: '13800000001' },
    });
    assert.equal(added.status, 200);
    assert.equal((await added.json()).version, 1);

    const stale = await call(base, '/api/admin/participants', {
      method: 'POST', cookie,
      headers: { 'x-expected-version': '0' },
      jsonBody: { name: '选手B', phone: '13800000002' },
    });
    assert.equal(stale.status, 409);
    assert.equal((await stale.json()).error.code, 'stale');

    const duplicate = await call(base, '/api/admin/participants', {
      method: 'POST', cookie,
      headers: { 'x-expected-version': '1' },
      jsonBody: { name: '重复', phone: '13800000001' },
    });
    assert.equal(duplicate.status, 409);
    assert.equal((await duplicate.json()).error.code, 'phone_dup');

    const bulk = await call(base, '/api/admin/participants/bulk', {
      method: 'POST', cookie,
      headers: { 'x-expected-version': '1' },
      jsonBody: { text: peopleLines(41, 2) },
    });
    assert.equal(bulk.status, 200);
    state = await adminState(base, cookie);
    assert.equal(state.event.participants.length, 42);
    assert.equal(state.event.participants[0].phone, '13800000001');
    assert.equal(state.event.participants[1].name, '选手02');

    const oneBad = await call(base, '/api/admin/participants/bulk', {
      method: 'POST', cookie,
      headers: { 'x-expected-version': String(state.version) },
      jsonBody: { text: '好人 13900000001\n坏人 123' },
    });
    assert.equal(oneBad.status, 400);
    const unchanged = await adminState(base, cookie);
    assert.equal(unchanged.event.participants.length, 42);

    const tooMany = await call(base, '/api/admin/participants/bulk', {
      method: 'POST', cookie,
      headers: { 'x-expected-version': String(unchanged.version) },
      jsonBody: { text: peopleLines(23, 100) },
    });
    assert.equal(tooMany.status, 409);
    assert.equal((await tooMany.json()).error.code, 'too_many');

    const rename = await call(base, '/api/admin/event', {
      method: 'PUT', cookie,
      headers: { 'x-expected-version': String(unchanged.version) },
      jsonBody: { title: '酒窝Snooker5月月赛' },
    });
    assert.equal(rename.status, 200);
    const renamed = await rename.json();
    assert.equal(renamed.state.event.month, 5);
    assert.equal(renamed.state.event.side, 'upper', '奇数人数时固定由上半区多 1 人');
    // 不再允许把多出的 1 人改放到下半区
    const changeSide = await call(base, '/api/admin/event', {
      method: 'PUT', cookie,
      headers: { 'x-expected-version': String(renamed.version) },
      jsonBody: { side: 'lower' },
    });
    assert.equal(changeSide.status, 400);
    assert.equal((await changeSide.json()).error.code, 'bad_side');

    const start = await call(base, '/api/admin/draw/start', {
      method: 'POST', cookie,
      headers: { 'x-expected-version': String(renamed.version) },
    });
    assert.equal(start.status, 200);
    const started = await start.json();
    assert.equal(started.state.event.phase, 'running');

    const lockedAdd = await call(base, '/api/admin/participants', {
      method: 'POST', cookie,
      headers: { 'x-expected-version': String(started.version) },
      jsonBody: { name: '迟到', phone: '13900000009' },
    });
    assert.equal(lockedAdd.status, 409);
    assert.equal((await lockedAdd.json()).error.code, 'roster_locked');

    const pause = await call(base, '/api/admin/draw/pause', {
      method: 'POST', cookie,
      headers: { 'x-expected-version': String(started.version) },
    });
    assert.equal(pause.status, 200);
    const pausedBody = await pause.json();
    assert.equal(pausedBody.stopped, true);

    const resume = await call(base, '/api/admin/draw/resume', {
      method: 'POST', cookie,
      headers: { 'x-expected-version': String(pausedBody.version) },
    });
    assert.equal(resume.status, 200);
    assert.equal((await resume.json()).state.event.phase, 'running');

    const publicState = await (await call(base, '/api/state')).json();
    assert.ok(!JSON.stringify(publicState).includes('13800000001'));
    const logs = (await adminState(base, cookie)).event.logs;
    assert.ok(!JSON.stringify(logs).includes('13800000001'));

    const beforeNew = (await adminState(base, cookie)).version;
    const fresh = await call(base, '/api/admin/event/new', {
      method: 'POST', cookie, headers: { 'x-expected-version': String(beforeNew) },
    });
    assert.equal(fresh.status, 200);
    const after = await fresh.json();
    assert.equal(after.state.event.participants.length, 0);
    assert.equal(after.state.history.length, 1);
    assert.equal(after.state.event.phase, 'draft');
  } finally {
    await server.close();
  }
});

test('少于 33 人不能开始；演示名单与空状态', async () => {
  const { server, base } = await boot({});
  try {
    const { cookie } = await login(base);
    let state = await adminState(base, cookie);
    const add = await call(base, '/api/admin/participants', {
      method: 'POST', cookie, headers: { 'x-expected-version': '0' },
      jsonBody: { name: '独苗', phone: '13800000001' },
    });
    state = await add.json();
    const start = await call(base, '/api/admin/draw/start', {
      method: 'POST', cookie, headers: { 'x-expected-version': String(state.version) },
    });
    assert.equal(start.status, 400);
    assert.equal((await start.json()).error.code, 'bad_count');

    const newEvent = await call(base, '/api/admin/event/new', {
      method: 'POST', cookie, headers: { 'x-expected-version': String(state.version) },
    });
    const blank = await newEvent.json();
    const demo = await call(base, '/api/admin/participants/demo', {
      method: 'POST', cookie, headers: { 'x-expected-version': String(blank.version) },
    });
    assert.equal(demo.status, 200);
    const demoState = await demo.json();
    assert.equal(demoState.state.event.participants.length, 42);
    assert.equal(demoState.state.event.demo, true);
    assert.match(demoState.state.event.title, /演示/);
  } finally {
    await server.close();
  }
});

test('管理员立即随机分配：结束后名单与签位锁定，参赛者不能再抽', async () => {
  const { server, base } = await boot({});
  try {
    const { cookie } = await login(base);
    let state = await adminState(base, cookie);
    const added = await call(base, '/api/admin/participants/bulk', {
      method: 'POST', cookie, headers: { 'x-expected-version': String(state.version) }, jsonBody: { text: peopleLines(42) },
    });
    assert.equal(added.status, 200);
    state = await adminState(base, cookie);
    const started = await call(base, '/api/admin/draw/start', {
      method: 'POST', cookie, headers: { 'x-expected-version': String(state.version) }, jsonBody: {},
    });
    assert.equal(started.status, 200);
    state = await adminState(base, cookie);

    const noAuth = await call(base, '/api/admin/draw/assign', { method: 'POST' });
    assert.equal(noAuth.status, 401);
    const stale = await call(base, '/api/admin/draw/assign', {
      method: 'POST', cookie, headers: { 'x-expected-version': '0' },
    });
    assert.equal(stale.status, 409);

    const identified = await call(base, '/api/identify', { method: 'POST', jsonBody: { query: '0001' } });
    const player = cookieOf(identified, 'jw_player');
    const drawn = await call(base, '/api/draw', { method: 'POST', cookie: player });
    const manualSlot = (await drawn.json()).person.slot;
    state = await adminState(base, cookie);

    const assigned = await call(base, '/api/admin/draw/assign', {
      method: 'POST', cookie, headers: { 'x-expected-version': String(state.version) },
    });
    assert.equal(assigned.status, 200);
    const body = await assigned.json();
    assert.equal(body.assigned, 41);
    assert.equal(body.state.event.phase, 'finished');
    assert.equal(body.state.counts.drawn, 42);

    const publicState = await (await call(base, '/api/state')).json();
    assert.equal(publicState.event.phase, 'finished');
    assert.equal(publicState.me, null);
    const again = await call(base, '/api/draw', { method: 'POST', cookie: player });
    assert.equal((await again.json()).person.slot, manualSlot);

    const second = await call(base, '/api/admin/draw/assign', {
      method: 'POST', cookie, headers: { 'x-expected-version': String(body.version) },
    });
    assert.equal(second.status, 409);
    const locked = await call(base, '/api/admin/participants', {
      method: 'POST', cookie, headers: { 'x-expected-version': String(body.version) },
      jsonBody: { name: '迟到', phone: '13900000009' },
    });
    assert.equal(locked.status, 409);
  } finally {
    await server.close();
  }
});
