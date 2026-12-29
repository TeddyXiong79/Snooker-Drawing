import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createEngine, StaleVersionError } from '../server/engine.js';
import * as C from '../server/draw-core.js';

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'jw-engine-')); }
function addPeople(engine, n, startIndex = 1) {
  return engine.run((s) => {
    C.addRows(s, Array.from({ length: n }, (_, i) => ({
      name: `选手${startIndex + i}`,
      phone: `1370000${String(1000 + startIndex + i).slice(-4)}`,
    })));
  });
}

test('boot 与版本', () => {
  const e = createEngine({ dataDir: tmp(), now: () => 1000 });
  const snapshot = e.boot();
  assert.equal(snapshot.current.phase, 'draft');
  assert.equal(e.version, 0);
  addPeople(e, 1);
  assert.equal(e.version, 1);
  assert.throws(() => e.run(() => {}, { expectedVersion: 0 }), StaleVersionError);
});

test('短窗口自动补签并持久化', () => {
  const dir = tmp();
  const e = createEngine({ dataDir: dir, durationMs: 300, now: () => 1000 });
  e.boot();
  addPeople(e, 33);
  e.run((s, h, ctx) => C.start(s, 1000, ctx.durationMs));
  assert.equal(e.tick(1299), false);
  assert.equal(e.tick(1300), true);
  assert.equal(e.read().participants.filter((p) => p.slot !== null).length, 33);
  const reloaded = createEngine({ dataDir: dir, durationMs: 300, now: () => 5000 });
  reloaded.boot();
  assert.equal(reloaded.read().participants.filter((p) => p.slot !== null).length, 33);
});

test('重启后过期 running 立即结算', () => {
  const dir = tmp();
  const e = createEngine({ dataDir: dir, durationMs: 300, now: () => 1000 });
  e.boot();
  addPeople(e, 33);
  e.run((s, h, ctx) => C.start(s, 1000, ctx.durationMs));
  const again = createEngine({ dataDir: dir, durationMs: 300, now: () => 999999 });
  const snapshot = again.boot();
  assert.equal(snapshot.current.phase, 'finished');
});

test('新一期归档，历史最多 12 条，淘汰最旧的', () => {
  const e = createEngine({ dataDir: tmp(), now: () => 1000 });
  e.boot();
  const archivedIds = [];
  for (let i = 0; i < 14; i++) {
    addPeople(e, 1, i + 1);
    archivedIds.push(e.read().id);
    e.run((s, h, ctx) => {
      h.push({ ...structuredClone(s), archivedAt: ctx.now() + i });
      Object.assign(s, C.fresh(ctx.now()));
    });
  }
  const history = e.snapshot('admin').history;
  assert.equal(history.length, 12);
  assert.deepEqual(history.map((h) => h.id), archivedIds.slice(2).reverse(), '保留最近 12 期，最旧的 2 期被淘汰');
});

test('坏文件拒绝启动且不覆盖', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'state.json'), '{"schema":2,"current":{}}');
  const e = createEngine({ dataDir: dir, now: () => 1000 });
  assert.throws(() => e.boot(), /state\.json/);
  assert.equal(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'), '{"schema":2,"current":{}}');
});
