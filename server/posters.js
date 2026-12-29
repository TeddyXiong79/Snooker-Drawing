import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { readJson, writeJsonAtomic } from './persistence.js';

const MAX_BYTES = 1_500_000;
const MIME = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
const EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp'];

function posterError(code, message, status = 400) {
  const error = new Error(message);
  error.code = code;
  error.status = status;
  return error;
}

function imageKind(buf) {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8) return { ext: 'jpg', mime: 'image/jpeg' };
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return { ext: 'png', mime: 'image/png' };
  }
  if (buf.length > 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
    return { ext: 'webp', mime: 'image/webp' };
  }
  return null;
}

export function createPosters({ dataDir, seedDir }) {
  const root = path.join(dataDir, 'posters');
  const manifestFile = path.join(root, 'manifest.json');
  let manifest = null;

  function pad(month) { return String(month).padStart(2, '0'); }
  function genDir(generation) { return path.join(root, generation); }
  function fileFor(entry, generation) { return path.join(genDir(generation), entry.file); }

  function validateManifest(value) {
    // 月份 1—12 必须齐全；“空”（月份 0）允许缺失——旧版本创建的数据卷里没有它，启动时自动升级补齐。
    if (!value || value.schema !== 1 || typeof value.generation !== 'string') return false;
    if (!value.months || typeof value.months !== 'object') return false;
    for (let m = 1; m <= 12; m++) {
      const entry = value.months[String(m)];
      if (!entry || typeof entry.file !== 'string' || typeof entry.mime !== 'string' || !Number.isInteger(entry.bytes)) return false;
    }
    return true;
  }

  function seedFor(month) {
    const base = pad(month);
    for (const ext of EXTENSIONS) {
      const file = path.join(seedDir, `${base}.${ext}`);
      if (fs.existsSync(file)) return { file, ext };
    }
    throw posterError('seed_missing', `缺少默认海报 ${base}`, 500);
  }

  // 旧版本的数据卷里只有 1—12 月共 12 个槽位。启动时把旧清单升级为 13 槽：
  // 复制原有 12 张到新的 generation，“空”海报使用内置的 00.jpg，然后原子替换清单、删除旧 generation。
  function upgradeLegacy(old) {
    const generation = `g-${Date.now()}-${crypto.randomInt(1_000_000)}`;
    const dir = genDir(generation);
    fs.mkdirSync(dir, { recursive: true });
    const months = {};
    for (let m = 1; m <= 12; m++) {
      const source = old.months[String(m)];
      fs.copyFileSync(fileFor(source, old.generation), path.join(dir, source.file));
      months[String(m)] = { ...source };
    }
    const seed = seedFor(0);
    const file = `00.${seed.ext}`;
    fs.copyFileSync(seed.file, path.join(dir, file));
    months['0'] = { file, mime: MIME[seed.ext], bytes: fs.statSync(path.join(dir, file)).size, updatedAt: Date.now() };
    const next = { schema: 1, generation, updatedAt: Date.now(), months };
    writeJsonAtomic(manifestFile, next);
    fs.rmSync(genDir(old.generation), { recursive: true, force: true });
    manifest = next;
    console.log('[posters] 已将海报数据从 12 槽升级为 13 槽（新增“空”海报）');
    return next;
  }

  function load() {
    if (!fs.existsSync(manifestFile)) return null;
    let value;
    try {
      value = readJson(manifestFile);
    } catch (_) {
      throw posterError('poster_invalid', '海报 manifest 无法解析；请恢复默认海报或恢复数据备份', 500);
    }
    if (!validateManifest(value)) throw posterError('poster_invalid', '海报 manifest 校验未通过');
    for (let m = 1; m <= 12; m++) {
      const file = fileFor(value.months[String(m)], value.generation);
      if (!fs.existsSync(file)) throw posterError('poster_invalid', `海报文件缺失：${pad(m)}`, 500);
    }
    if (!value.months['0']) return upgradeLegacy(value);
    if (!fs.existsSync(fileFor(value.months['0'], value.generation))) throw posterError('poster_invalid', '海报文件缺失：00', 500);
    return value;
  }

  function replaceWithSeed() {
    const generation = `g-${Date.now()}-${crypto.randomInt(1_000_000)}`;
    const dir = genDir(generation);
    fs.mkdirSync(dir, { recursive: true });
    const months = {};
    for (let m = 0; m <= 12; m++) {
      const seed = seedFor(m);
      const file = `${pad(m)}.${seed.ext}`;
      fs.copyFileSync(seed.file, path.join(dir, file));
      months[String(m)] = {
        file,
        mime: MIME[seed.ext],
        bytes: fs.statSync(path.join(dir, file)).size,
        updatedAt: Date.now(),
      };
    }
    const next = { schema: 1, generation, updatedAt: Date.now(), months };
    writeJsonAtomic(manifestFile, next);
    if (manifest && manifest.generation !== generation) {
      fs.rmSync(genDir(manifest.generation), { recursive: true, force: true });
    }
    manifest = next;
    return next;
  }

  function init() {
    fs.mkdirSync(root, { recursive: true });
    manifest = load();
    if (!manifest) replaceWithSeed();
    return status();
  }

  function status() {
    if (!manifest) manifest = load() ?? replaceWithSeed();
    return {
      generation: manifest.generation,
      updatedAt: manifest.updatedAt,
      // 列表按 1—12 月排列，“空”海报固定在最后。
      months: [
        ...Array.from({ length: 12 }, (_, i) => ({
          month: i + 1,
          bytes: manifest.months[String(i + 1)].bytes,
          mime: manifest.months[String(i + 1)].mime,
          updatedAt: manifest.months[String(i + 1)].updatedAt,
        })),
        {
          month: 0,
          bytes: manifest.months['0'].bytes,
          mime: manifest.months['0'].mime,
          updatedAt: manifest.months['0'].updatedAt,
        },
      ],
    };
  }

  function pathFor(month) {
    if (!manifest) return null;
    const entry = manifest.months[String(month)];
    if (!entry) return null;
    const file = fileFor(entry, manifest.generation);
    if (!fs.existsSync(file)) return null;
    const st = fs.statSync(file);
    return { file, mime: entry.mime, etag: `"${manifest.generation}-${entry.bytes}-${st.mtimeMs}"` };
  }

  function putMonth(month, buffer) {
    if (!Number.isInteger(month) || month < 0 || month > 12) throw posterError('bad_month', '月份必须是 0—12（0 为空）');
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw posterError('bad_image', '上传内容为空');
    if (buffer.length > MAX_BYTES) throw posterError('too_large', '单张海报不能超过 1.5MB', 413);
    const kind = imageKind(buffer);
    if (!kind) throw posterError('bad_image', '上传内容不是有效图片（仅支持 JPEG/WebP/PNG）', 415);
    if (!manifest) manifest = load();
    if (!manifest) throw posterError('poster_missing', '海报数据尚未初始化', 500);

    const generation = `g-${Date.now()}-${crypto.randomInt(1_000_000)}`;
    const dir = genDir(generation);
    fs.mkdirSync(dir, { recursive: true });
    const months = {};
    for (let m = 0; m <= 12; m++) {
      const source = manifest.months[String(m)];
      if (m === month) {
        const file = `${pad(m)}.${kind.ext}`;
        fs.writeFileSync(path.join(dir, file), buffer);
        months[String(m)] = { file, mime: kind.mime, bytes: buffer.length, updatedAt: Date.now() };
      } else {
        const file = `${pad(m)}.${source.file.split('.').pop()}`;
        fs.copyFileSync(fileFor(source, manifest.generation), path.join(dir, file));
        months[String(m)] = { ...source, file };
      }
    }
    const next = { schema: 1, generation, updatedAt: Date.now(), months };
    writeJsonAtomic(manifestFile, next);
    fs.rmSync(genDir(manifest.generation), { recursive: true, force: true });
    manifest = next;
    return { month, updatedAt: Date.now(), bytes: buffer.length, mime: kind.mime };
  }

  function reset() {
    const next = replaceWithSeed();
    return { generation: next.generation, updatedAt: next.updatedAt };
  }

  return {
    init,
    status,
    pathFor,
    putMonth,
    reset,
    get version() {
      if (!manifest) manifest = load() ?? replaceWithSeed();
      return `${manifest.generation}:${manifest.updatedAt}`;
    },
  };
}
