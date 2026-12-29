import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPosters } from '../server/posters.js';

const SEED = path.resolve('web/assets/seed-posters');
const JPEG = Buffer.from('ffd8ffe000104a46494600010100000100010000ffd9', 'hex');

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'jw-posters-')); }
function setup() {
  const dir = tmp();
  const posters = createPosters({ dataDir: dir, seedDir: SEED });
  posters.init();
  return { dir, posters };
}

test('首次初始化 13 张（12 个月 + 空），“空”排在最后，只有一个 generation', () => {
  const { dir, posters } = setup();
  const status = posters.status();
  assert.equal(status.months.length, 13);
  assert.deepEqual(status.months.map((m) => m.month), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 0], '“空”固定在最后');
  assert.ok(status.months.every((m) => m.bytes > 10_000));
  const gens = fs.readdirSync(path.join(dir, 'posters')).filter((n) => n.startsWith('g-'));
  assert.equal(gens.length, 1);
  assert.equal(gens[0], status.generation);
});

test('可以替换单月，也可以替换“空”海报；其余不变，ETag 变化', () => {
  const { dir, posters } = setup();
  const before = [1, 2, 4].map((m) => fs.readFileSync(posters.pathFor(m).file));
  const etag3 = posters.pathFor(3).etag;
  posters.putMonth(3, JPEG);
  assert.notEqual(posters.pathFor(3).etag, etag3);
  [1, 2, 4].forEach((m, i) => assert.deepEqual(fs.readFileSync(posters.pathFor(m).file), before[i]));
  const gens = fs.readdirSync(path.join(dir, 'posters')).filter((n) => n.startsWith('g-'));
  assert.equal(gens.length, 1);
  // “空”海报同样可以替换
  const before0 = fs.readFileSync(posters.pathFor(0).file);
  const etag0 = posters.pathFor(0).etag;
  posters.putMonth(0, JPEG);
  assert.notEqual(posters.pathFor(0).etag, etag0);
  assert.notDeepEqual(fs.readFileSync(posters.pathFor(0).file), before0);
  assert.deepEqual(fs.readFileSync(posters.pathFor(3).file), JPEG);
});

test('拒绝非图片与超大文件', () => {
  const { posters } = setup();
  assert.throws(() => posters.putMonth(3, Buffer.from('not an image')), /图片/);
  const huge = Buffer.concat([JPEG, Buffer.alloc(1_500_000)]);
  assert.throws(() => posters.putMonth(3, huge), /过大|1.5/);
  assert.equal(posters.status().months[2].bytes > 10_000, true);
});

test('旧版本 12 槽的数据卷启动时自动升级为 13 槽', () => {
  const { dir, posters } = setup();
  // 手工构造一份旧版本格式的数据：manifest 只有 1—12 月，目录里只有 12 张图
  const status = posters.status();
  const oldGeneration = status.generation;
  const oldDir = path.join(dir, 'posters', oldGeneration);
  const legacy = {
    schema: 1,
    generation: oldGeneration,
    updatedAt: status.updatedAt,
    months: Object.fromEntries(
      status.months.filter((m) => m.month !== 0).map((m) => {
        const file = `${String(m.month).padStart(2, '0')}.jpg`;
        return [String(m.month), { file, mime: 'image/jpeg', bytes: m.bytes, updatedAt: m.updatedAt }];
      }),
    ),
  };
  fs.writeFileSync(path.join(dir, 'posters', 'manifest.json'), JSON.stringify(legacy));
  // 重新初始化：应当自动升级为 13 槽，旧 generation 被清理
  const reloaded = createPosters({ dataDir: dir, seedDir: SEED });
  reloaded.init();
  const after = reloaded.status();
  assert.equal(after.months.length, 13);
  assert.equal(after.months[12].month, 0, '“空”海报补在最后');
  assert.ok(after.months[12].bytes > 10_000, '“空”海报来自内置种子');
  assert.equal(
    after.months.find((m) => m.month === 5).bytes,
    status.months.find((m) => m.month === 5).bytes,
    '原有 12 张的内容不变',
  );
  const gens = fs.readdirSync(path.join(dir, 'posters')).filter((n) => n.startsWith('g-'));
  assert.equal(gens.length, 1);
  assert.equal(gens[0], after.generation);
  assert.ok(reloaded.pathFor(0), '升级后可以正常提供“空”海报');
});

test('恢复默认 13 张', () => {
  const { posters } = setup();
  posters.putMonth(3, JPEG);
  assert.ok(fs.statSync(posters.pathFor(3).file).size < 1000);
  posters.reset();
  assert.ok(fs.statSync(posters.pathFor(3).file).size > 10_000);
  assert.deepEqual(
    fs.readFileSync(posters.pathFor(3).file),
    fs.readFileSync(path.join(SEED, '03.jpg')),
  );
});
