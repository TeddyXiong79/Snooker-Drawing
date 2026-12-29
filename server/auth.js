import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { readJson, writeJsonAtomic } from './persistence.js';

const DEFAULT_PASSWORD = '147abc';
const PARAMS = Object.freeze({ N: 16384, r: 8, p: 1, keylen: 64 });

function derive(password, salt, params = PARAMS) {
  return crypto.scryptSync(password, salt, params.keylen, { N: params.N, r: params.r, p: params.p });
}

function authError(code, message, status = 400) {
  const error = new Error(message);
  error.code = code;
  error.status = status;
  return error;
}

export function createAuth({
  dataDir,
  initialPassword = DEFAULT_PASSWORD,
  adminTtlMs = 12 * 86400000,
  playerTtlMs = 7 * 86400000,
  secure = false,
  now = Date.now,
}) {
  const authFile = path.join(dataDir, 'auth.json');
  const secretFile = path.join(dataDir, 'secret');
  let secret = null;
  let cached = null;

  function stampOf(file) {
    const st = fs.statSync(file, { bigint: true });
    return `${st.mtimeNs}:${st.size}`;
  }

  function ensureSecret() {
    if (secret) return secret;
    fs.mkdirSync(dataDir, { recursive: true });
    if (fs.existsSync(secretFile)) {
      secret = Buffer.from(fs.readFileSync(secretFile, 'utf8').trim(), 'base64');
      if (secret.length !== 32) throw authError('auth_invalid', 'secret 文件损坏，无法校验会话', 500);
    } else {
      secret = crypto.randomBytes(32);
      fs.writeFileSync(secretFile, secret.toString('base64'), { mode: 0o600 });
    }
    return secret;
  }

  function loadAuth() {
    if (!fs.existsSync(authFile)) return null;
    const stamp = stampOf(authFile);
    if (cached && cached.stamp === stamp) return cached.value;
    let raw;
    try {
      raw = readJson(authFile);
    } catch (_) {
      throw authError('auth_invalid', 'auth.json 无法解析。为避免覆盖，已停止处理；请恢复备份或重置口令。', 500);
    }
    const valid = raw && raw.schema === 1 && Number.isInteger(raw.version) && raw.version >= 1
      && typeof raw.salt === 'string' && typeof raw.hash === 'string'
      && raw.params && Object.keys(PARAMS).every((k) => raw.params[k] === PARAMS[k]);
    if (!valid) throw authError('auth_invalid', 'auth.json 校验未通过。为避免覆盖，已停止处理；请恢复备份或重置口令。', 500);
    cached = { stamp, value: raw };
    return raw;
  }

  function writePassword(password, version) {
    ensureSecret();
    const salt = crypto.randomBytes(16);
    const hash = derive(password, salt);
    const value = {
      schema: 1,
      version,
      salt: salt.toString('base64'),
      hash: hash.toString('base64'),
      params: PARAMS,
      updatedAt: now(),
    };
    writeJsonAtomic(authFile, value);
    cached = { stamp: stampOf(authFile), value };
    return value;
  }

  function init() {
    ensureSecret();
    const existing = loadAuth();
    if (!existing) writePassword(initialPassword, 1);
    return true;
  }

  function currentVersion() {
    const value = loadAuth();
    if (!value) throw authError('auth_missing', 'auth.json 不存在，请重新初始化', 500);
    return value.version;
  }

  function checkPassword(password) {
    const value = loadAuth();
    if (!value) return false;
    const candidate = String(password ?? '');
    if (!candidate || candidate.length > 128) return false;
    const salt = Buffer.from(value.salt, 'base64');
    const expected = Buffer.from(value.hash, 'base64');
    let actual;
    try {
      actual = derive(candidate, salt);
    } catch (_) {
      return false;
    }
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  }

  function changePassword(current, next) {
    if (!checkPassword(current)) throw authError('bad_password', '当前口令不正确', 401);
    // 先检查是否与当前口令相同，再检查长度：初始口令可能不足 8 位，改回同样的值时应提示"相同"而不是"长度"。
    if (next === current) throw authError('same_password', '新口令不能与当前口令相同');
    if (typeof next !== 'string' || next.length < 6 || next.length > 11) {
      throw authError('bad_new_password', '新口令长度必须为 6—11 位');
    }
    if (!/\d/.test(next) || !/[A-Za-z]/.test(next)) {
      throw authError('bad_new_password', '新口令必须同时包含数字和字母');
    }
    writePassword(next, currentVersion() + 1);
    return true;
  }

  function resetToInitial() {
    ensureSecret();
    const version = loadAuth()?.version ?? 0;
    writePassword(initialPassword, version + 1);
    return true;
  }

  function sign(payload) {
    ensureSecret();
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const mac = crypto.createHmac('sha256', secret).update(body).digest('base64url');
    return `${body}.${mac}`;
  }

  function verify(token) {
    if (typeof token !== 'string' || token.length > 4096) return null;
    const dot = token.lastIndexOf('.');
    if (dot < 1) return null;
    const body = token.slice(0, dot);
    const mac = token.slice(dot + 1);
    ensureSecret();
    const expected = crypto.createHmac('sha256', secret).update(body).digest('base64url');
    if (mac.length !== expected.length) return null;
    if (!crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(expected))) return null;
    try {
      return JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    } catch (_) {
      return null;
    }
  }

  function ageOk(iat, ttlMs) {
    if (!Number.isFinite(iat)) return false;
    const age = now() - iat;
    return age >= -60000 && age <= ttlMs;
  }

  function adminToken() {
    return sign({ role: 'admin', iat: now(), v: currentVersion() });
  }

  function playerToken(eventId, personId) {
    return sign({ role: 'player', iat: now(), e: eventId, p: personId });
  }

  function verifyAdmin(token) {
    const payload = verify(token);
    if (!payload || payload.role !== 'admin') return false;
    if (!ageOk(payload.iat, adminTtlMs)) return false;
    try {
      return payload.v === currentVersion();
    } catch (_) {
      return false;
    }
  }

  function verifyPlayer(token, eventId) {
    const payload = verify(token);
    if (!payload || payload.role !== 'player') return null;
    if (!ageOk(payload.iat, playerTtlMs)) return null;
    if (payload.e !== eventId || typeof payload.p !== 'string') return null;
    return payload.p;
  }

  function cookie(name, value, maxAgeSeconds) {
    return `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure ? '; Secure' : ''}`;
  }

  function clearCookie(name) {
    return `${name}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT${secure ? '; Secure' : ''}`;
  }

  return {
    init,
    checkPassword,
    changePassword,
    resetToInitial,
    adminToken,
    playerToken,
    verifyAdmin,
    verifyPlayer,
    cookie,
    clearCookie,
    get version() { return currentVersion(); },
    get adminMaxAgeSeconds() { return Math.floor(adminTtlMs / 1000); },
    get playerMaxAgeSeconds() { return Math.floor(playerTtlMs / 1000); },
  };
}
