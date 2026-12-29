import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  try {
    const fd = fs.openSync(tmp, 'w', 0o600);
    try {
      fs.writeFileSync(fd, JSON.stringify(value));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, file);
    const dfd = fs.openSync(path.dirname(file), 'r');
    try {
      fs.fsyncSync(dfd);
    } finally {
      fs.closeSync(dfd);
    }
  } catch (error) {
    try { fs.unlinkSync(tmp); } catch (_) { /* already gone */ }
    throw error;
  }
}

export function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

let backupSeq = 0;

export function backupFile(file, backupDir, label) {
  fs.mkdirSync(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  backupSeq += 1;
  const target = path.join(backupDir, `${label}-${stamp}-${String(backupSeq).padStart(4, '0')}.json`);
  fs.copyFileSync(file, target);
  const entries = fs.readdirSync(backupDir).filter((name) => name.startsWith(`${label}-`)).sort();
  while (entries.length > 10) {
    const oldest = entries.shift();
    fs.rmSync(path.join(backupDir, oldest), { force: true });
  }
  return target;
}

const acquiredDirs = new Set();

export function acquireLock(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const lockFile = path.join(dataDir, '.lock');
  const key = path.resolve(dataDir);
  if (acquiredDirs.has(key)) {
    throw new Error(`数据目录已由当前进程的另一个实例使用：${key}`);
  }
  if (fs.existsSync(lockFile)) {
    let previous = null;
    try { previous = readJson(lockFile); } catch (_) { /* corrupt lock */ }
    // 同一进程内残留的锁一定属于已经关闭的实例，可以安全地重新获取；
    // 别的进程留下的锁只有在那个进程确实还活着时才算数。
    if (previous && Number.isInteger(previous.pid) && previous.pid !== process.pid) {
      try {
        process.kill(previous.pid, 0);
        throw new Error(`数据目录正被进程 ${previous.pid} 使用；若确认没有其它实例，请删除 ${lockFile}`);
      } catch (error) {
        if (error.code !== 'ESRCH') throw error;
      }
    }
    fs.rmSync(lockFile, { force: true });
  }
  writeJsonAtomic(lockFile, { pid: process.pid, host: os.hostname(), at: Date.now() });
  acquiredDirs.add(key);
  return lockFile;
}

export function releaseLock(lockFile) {
  if (!lockFile) return;
  acquiredDirs.delete(path.resolve(path.dirname(lockFile)));
  try {
    const holder = readJson(lockFile);
    if (!holder || holder.pid === process.pid) fs.rmSync(lockFile, { force: true });
  } catch (_) { /* ignore */ }
}
