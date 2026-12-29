import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeJsonAtomic, readJson, backupFile } from '../server/persistence.js';

test('原子写入并读回', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jw-persist-'));
  const file = path.join(dir, 'state.json');
  writeJsonAtomic(file, { a: 1 });
  assert.deepEqual(readJson(file), { a: 1 });
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  writeJsonAtomic(file, { a: 2 });
  assert.deepEqual(readJson(file), { a: 2 });
  assert.equal(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp')).length, 0);
});

test('备份只保留最近 10 份', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jw-backup-'));
  const file = path.join(dir, 'state.json');
  writeJsonAtomic(file, {});
  for (let i = 0; i < 12; i++) backupFile(file, path.join(dir, 'backups'), 'state');
  assert.equal(fs.readdirSync(path.join(dir, 'backups')).length, 10);
});

test('缺失文件返回 null', () => {
  assert.equal(readJson('/definitely/not/here/state.json'), null);
});
