import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as C from '../server/draw-core.js';
import { boot, call, login, adminState, peopleLines } from './helpers.js';

test('最多 12 期历史：归档、查看、删除、清空', async () => {
  const { server, base } = await boot({});
  try {
    const { cookie } = await login(base);
    let version = 0;
    for (let i = 0; i < 14; i++) {
      const add = await call(base, '/api/admin/participants', {
        method: 'POST', cookie,
        headers: { 'x-expected-version': String(version) },
        jsonBody: { name: `选手${i + 1}`, phone: `1380000${String(1000 + i)}` },
      });
      assert.equal(add.status, 200);
      const added = await add.json();
      const next = await call(base, '/api/admin/event/new', {
        method: 'POST', cookie, headers: { 'x-expected-version': String(added.version) },
      });
      assert.equal(next.status, 200);
      version = (await next.json()).version;
    }
    const history = await call(base, '/api/admin/history', { cookie });
    const payload = await history.json();
    assert.equal(payload.history.length, 12);
    assert.equal(payload.history[0].participants, 1);

    const id = payload.history[0].id;
    const one = await call(base, `/api/admin/history/${encodeURIComponent(id)}`, { cookie });
    assert.equal(one.status, 200);
    const archived = await one.json();
    assert.equal(archived.event.participants.length, 1);
    const archivedName = archived.event.participants[0].name;

    const csv = await call(base, `/api/admin/history/${encodeURIComponent(id)}/export.csv`, { cookie });
    assert.equal(csv.status, 200);
    assert.match(csv.headers.get('content-type'), /text\/csv/);
    const bytes = Buffer.from(await csv.arrayBuffer());
    assert.equal(bytes.subarray(0, 3).toString('hex'), 'efbbbf');
    const text = bytes.toString('utf8');
    assert.ok(text.includes('"待抽签"'), '未抽签的历史签位按待抽签导出');

    const del = await call(base, `/api/admin/history/${encodeURIComponent(id)}`, {
      method: 'DELETE', cookie, headers: { 'x-expected-version': String(version) },
    });
    assert.equal(del.status, 200);
    const afterDelete = await del.json();
    assert.equal(afterDelete.state.history.length, 11);
    version = afterDelete.version;

    const clear = await call(base, '/api/admin/history', {
      method: 'DELETE', cookie, headers: { 'x-expected-version': String(version) },
    });
    assert.equal(clear.status, 200);
    assert.equal((await clear.json()).state.history.length, 0);
  } finally {
    await server.close();
  }
});

test('CSV：BOM、64 行、无手机号、防公式注入', async () => {
  const { server, base } = await boot({});
  try {
    const { cookie } = await login(base);
    const state = await adminState(base, cookie);
    const added = await call(base, '/api/admin/participants/bulk', {
      method: 'POST', cookie,
      headers: { 'x-expected-version': String(state.version) },
      jsonBody: { text: `=cmd 13800000001\n${peopleLines(41, 2)}` },
    });
    assert.equal(added.status, 200);
    server.engine.run((s, h, ctx) => C.start(s, ctx.now(), ctx.durationMs));
    const people = server.engine.read().participants;
    server.engine.draw(people[0].id);
    server.engine.draw(people[1].id);
    const csv = await call(base, '/api/admin/export.csv', { cookie });
    assert.equal(csv.status, 200);
    const bytes = Buffer.from(await csv.arrayBuffer());
    assert.equal(bytes.subarray(0, 3).toString('hex'), 'efbbbf');
    const text = bytes.toString('utf8');
    assert.ok(!text.includes('13800000001'));
    assert.ok(text.includes(`"'=cmd"`));
    assert.ok(text.includes('"选手02"'));
    assert.equal(text.trimEnd().split('\r\n').length, 68);
    const disposition = csv.headers.get('content-disposition');
    assert.match(disposition, /attachment/);
  } finally {
    await server.close();
  }
});
