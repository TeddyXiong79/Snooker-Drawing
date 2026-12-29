import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAuth } from '../server/auth.js';

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'jw-auth-')); }
function fresh(opts = {}) {
  const dir = tmp();
  let clock = 1_000_000;
  const auth = createAuth({ dataDir: dir, now: () => clock, ...opts });
  auth.init();
  return { dir, auth, advance: (ms) => { clock += ms; } };
}

test('首次初始化为 147abc，文件无明文', () => {
  const { dir, auth } = fresh();
  assert.equal(auth.checkPassword('147abc'), true);
  assert.equal(auth.checkPassword('wrong'), false);
  const raw = fs.readFileSync(path.join(dir, 'auth.json'), 'utf8');
  assert.ok(!raw.includes('147abc'));
  assert.equal(fs.statSync(path.join(dir, 'auth.json')).mode & 0o777, 0o600);
});

test('改密：长度与重复校验，旧会话失效', () => {
  const { auth } = fresh();
  assert.equal(auth.checkPassword('147abc'), true);
  const oldToken = auth.adminToken();
  assert.equal(auth.verifyAdmin(oldToken), true);
  assert.throws(() => auth.changePassword('147abc', '12345'), /6/);
  assert.throws(() => auth.changePassword('147abc', '147abc'), /相同/);
  // 必须同时包含数字和字母
  assert.throws(() => auth.changePassword('147abc', '123456'), /数字和字母/);
  assert.throws(() => auth.changePassword('147abc', 'abcdef'), /数字和字母/);
  // 超过 11 位被拒绝
  assert.throws(() => auth.changePassword('147abc', 'abcdef123456'), /6—11/);
  // 6 位且同时含数字和字母的新口令是允许的
  auth.changePassword('147abc', 'abc147');
  assert.equal(auth.checkPassword('147abc'), false);
  assert.equal(auth.checkPassword('abc147'), true);
  auth.changePassword('abc147', 'Jiuwo2026');
  assert.equal(auth.checkPassword('abc147'), false);
  assert.equal(auth.checkPassword('Jiuwo2026'), true);
  assert.equal(auth.verifyAdmin(oldToken), false);
  assert.equal(auth.verifyAdmin(auth.adminToken()), true);
});

test('管理员令牌 12 天（测试用短 TTL）后失效', () => {
  const { auth, advance } = fresh({ adminTtlMs: 1000 });
  const token = auth.adminToken();
  assert.equal(auth.verifyAdmin(token), true);
  advance(999);
  assert.equal(auth.verifyAdmin(token), true);
  advance(2);
  assert.equal(auth.verifyAdmin(token), false);
});

test('参赛者令牌绑定赛事', () => {
  const { auth } = fresh();
  const token = auth.playerToken('event-a', 'p1');
  assert.equal(auth.verifyPlayer(token, 'event-a'), 'p1');
  assert.equal(auth.verifyPlayer(token, 'event-b'), null);
  assert.equal(auth.verifyAdmin(token), false);
  assert.equal(auth.verifyPlayer('garbage', 'event-a'), null);
});

test('reset-admin 恢复初始口令并作废旧会话', () => {
  const { auth } = fresh();
  auth.changePassword('147abc', 'Jiuwo2026');
  const session = auth.adminToken();
  auth.resetToInitial();
  assert.equal(auth.checkPassword('147abc'), true);
  assert.equal(auth.checkPassword('Jiuwo2026'), false);
  assert.equal(auth.verifyAdmin(session), false);
});

test('会话令牌可跨实例识别（重启不掉线）', () => {
  const dir = tmp();
  const first = createAuth({ dataDir: dir, now: () => 1000 });
  first.init();
  const token = first.adminToken();
  first.changePassword('147abc', 'Jiuwo2026');
  const token2 = first.adminToken();
  const second = createAuth({ dataDir: dir, now: () => 2000 });
  second.init();
  assert.equal(second.verifyAdmin(token), false);
  assert.equal(second.verifyAdmin(token2), true);
});
