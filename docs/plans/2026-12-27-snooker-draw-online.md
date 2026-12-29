# 酒窝 Snooker 在线抽签 · 实施计划

> **For agentic workers:** 按任务顺序执行，每个任务先写测试、再实现、再验证。步骤用 `- [ ]` 跟踪。本目录当前**不是 git 仓库**，因此用"测试通过 + 本地运行验证"作为检查点，不做提交。

**Goal:** 把现有浏览器端抽签程序改造成单容器、服务端持有状态的在线抽签服务；先在本机用 Node 起服务、用 HTML 页面完整测试，测试全部通过后再封装 Docker。

**Architecture:** Node 22 单进程，零运行时依赖。`draw-core.js` 提供纯规则函数，被服务端与测试共用。`engine.js` 串行处理变更、原子写入 `state.json`、按服务端时钟自动补签。HTTP 层提供 `/api`、静态页面和海报；`/` 参赛者页、`/mgmt` 管理页。管理员口令用 scrypt 存哈希、HMAC 签名 cookie（5 天）；参赛者核对后用签名 cookie 记住身份。

**Tech Stack:** Node 22（本机 Node 26 兼容）、ESM、`node:http`、`node:crypto`、`node:zlib`、`node:test`、纯 HTML/CSS/JS。

**Spec:** `docs/specs/2026-12-27-snooker-draw-container-design.md`

## Global Constraints

- 运行期零 npm 依赖；页面不请求任何外部域名。
- Node 22 LTS 为目标版本；写代码只用标准库与 Web 标准 API。
- `/data`（本地测试用 `./data`）是唯一可写目录；测试一律用临时目录。
- 名单、签位、计时、历史只在服务端；浏览器不存业务数据（只有身份 cookie）。
- 参赛者公开接口与 CSV 永不含手机号。
- 33–64 人；10 分钟窗口；截止自动补签；历史最多 3 期、只读。
- 初始管理员口令 `147abc`（仅首次、仅在无 `auth.json` 时写入）。
- UI 文案中文；手机单列优先。
- 每个任务结束时 `node --test` 必须全绿，且本机能起服务。

## 文件结构

```
server/draw-core.js   纯规则：plan/shuffle/draw/settle/identify/validState（服务端+测试共用）
server/persistence.js 原子 JSON 读写、备份、陈旧锁
server/engine.js      内存状态、串行队列、version、定时补签、快照
server/auth.js        scrypt、cookie 签名、会话、口令重置
server/posters.js     generation/manifest、magic bytes 校验
server/api.js         接口路由与处理、限流、错误
server/index.js       HTTP 服务、静态资源/压缩/ETag、启动与 CLI
web/participant.html  参赛者页
web/admin.html        管理员页
web/css/base.css      共享样式
web/css/participant.css
web/css/admin.css
web/js/api.js         公共请求封装
web/js/board.js       对阵渲染（两页共用）
web/js/participant.js
web/js/admin.js
web/assets/logo.png
web/assets/seed-posters/01.jpg … 12.jpg
test/*.test.js
tools/extract-assets.mjs
Dockerfile
docker-compose.yml
README.md
legacy/               旧三份 HTML + export/ + local_server.py（最后一步归档）
```

---

## Task 1: 骨架 + 从旧文件提取海报/Logo

**Files:** `package.json`、`tools/extract-assets.mjs`、`web/assets/`、`test/assets.test.js`

**Interfaces:**
- Produces: `web/assets/seed-posters/01.jpg … 12.jpg`（1000×350，单张 ≤120KB）、`web/assets/logo.png`（≤100KB）
- Produces: `package.json` scripts `start` / `test`

- [ ] **Step 1: 建骨架**

创建 `package.json`：

```json
{
  "name": "Snooker-Draw",
  "version": "1.0.0",
  "private": true,
  "type": "module",
  "scripts": { "start": "node server/index.js", "test": "node --test" }
}
```

创建 `.gitignore`：`data/`、`*.tmp`、`.DS_Store`、`node_modules/`。

- [ ] **Step 2: 写资源提取脚本**

`tools/extract-assets.mjs`：

```js
import fs from 'node:fs';
import path from 'node:path';
const SOURCE = '酒窝Snooker月赛抽签程序-本地版.html';
const text = fs.readFileSync(SOURCE, 'utf8');
const posters = JSON.parse(text.match(/<script id="month-posters"[^>]*>([\s\S]*?)<\/script>/)[1]);
const outDir = 'web/assets/seed-posters';
fs.mkdirSync(outDir, { recursive: true });
for (const [month, uri] of Object.entries(posters)) {
  const mime = uri.slice(5, uri.indexOf(';'));
  const ext = mime === 'image/jpeg' ? 'jpg' : 'png';
  fs.writeFileSync(path.join(outDir, `${String(month).padStart(2, '0')}.${ext}`), Buffer.from(uri.split(',')[1], 'base64'));
}
const logo = text.match(/class="brand-logo" src="data:image\/(png|jpeg);base64,([^"]+)"/);
if (!logo) throw new Error('logo not found');
fs.mkdirSync('web/assets', { recursive: true });
fs.writeFileSync('web/assets/logo.png', Buffer.from(logo[2], 'base64'));
console.log('extracted 12 posters + logo');
```

- [ ] **Step 3: 转成 JPEG/缩放**

```bash
node tools/extract-assets.mjs
for f in web/assets/seed-posters/*.png; do
  sips -s format jpeg -s formatOptions 82 --out "${f%.png}.jpg" "$f" >/dev/null
done
rm web/assets/seed-posters/*.png
sips --resampleWidth 236 --out web/assets/logo.png web/assets/logo.png >/dev/null
```

- [ ] **Step 4: 写资源测试**

`test/assets.test.js`：

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
for (let m = 1; m <= 12; m++) {
  const file = `web/assets/seed-posters/${String(m).padStart(2, '0')}.jpg`;
  test(`poster ${m}`, () => {
    const st = fs.statSync(file);
    assert.ok(st.size > 10_000 && st.size <= 120_000, `${file} ${st.size}`);
    const head = fs.readFileSync(file).subarray(0, 3);
    assert.deepEqual([...head], [0xff, 0xd8, 0xff]);
  });
}
test('logo', () => {
  const st = fs.statSync('web/assets/logo.png');
  assert.ok(st.size <= 100_000, `logo ${st.size}`);
});
```

- [ ] **Step 5: 验证**

Run: `node --test test/assets.test.js`
Expected: PASS ×13；`node tools/extract-assets.mjs` 可重复执行（会覆盖）。

---

## Task 2: `draw-core.js` 规则核心

**Files:** Create `server/draw-core.js`、`test/core.test.js`

**Interfaces:**
- `PRIORITY`
- `plan(n, side) -> {n, side, kept, empty, matches, games, total, upper, lower}`
- `fresh(now) -> state`（`schema:2`，`phase:"draft"`，空名单）
- `normalizePhone(raw) -> string`、`normalizeRows(rows, existing) -> [{name, phone}]`、`parseBulk(text) -> rows`
- `randomInt(max) -> int`、`shuffle(items, rng?) -> array`
- `monthFromTitle(title) -> 1..12|null`、`monthFor(state) -> 1..12`
- `displayName(person) -> string`
- `available(state) -> number[]`
- `addRows(state, rows, now)`、`editRow(state, id, row, now)`、`removeRows(state, ids, now)`
- `start(state, now)`、`pause(state, now) -> bool`、`resume(state, now)`
- `settle(state, now, rng?) -> bool`、`draw(state, personId, now, rng?) -> person`
- `identify(people, query, secondary) -> person[]`
- `validState(s) -> bool`

- [ ] **Step 1: 写核心测试**

`test/core.test.js`：

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as C from '../server/draw-core.js';

test('33–64 人签池守恒与均衡', () => {
  for (let n = 33; n <= 64; n++) {
    for (const side of ['upper', 'lower']) {
      const p = C.plan(n, side);
      assert.equal(p.kept.length, n);
      assert.equal(p.empty.length, 64 - n);
      assert.equal(p.matches.length, 32);
      assert.equal(p.games, n - 32);
      assert.equal(p.total, n - 1);
      assert.equal(p.matches.reduce((a, m) => a + (m.playing ? 2 : 1), 0), n);
      assert.equal(p.matches.filter((m) => m.playing).length, n - 32);
      assert.ok(Math.abs(p.upper.players - p.lower.players) <= 1, `n=${n} ${side}`);
      const quarters = [1, 2, 3, 4].map((q) => p.kept.filter((v) => Math.ceil(v / 16) === q).length);
      assert.ok(Math.max(...quarters) - Math.min(...quarters) <= 1, `n=${n} ${side} ${quarters}`);
    }
  }
});

test('抽签唯一、幂等，抽满即结束', () => {
  const s = C.fresh(1000);
  C.addRows(s, Array.from({ length: 42 }, (_, i) => ({ name: `P${i + 1}`, phone: `1380000${String(1000 + i)}` })));
  C.start(s, 2000);
  for (const p of s.participants) C.draw(s, p.id, 2001);
  assert.equal(new Set(s.participants.map((p) => p.slot)).size, 42);
  assert.equal(s.phase, 'finished');
  assert.equal(C.draw(s, s.participants[0].id, 2002).slot, s.participants[0].slot);
});

test('截止自动补签并使用剩余有效签位', () => {
  const s = C.fresh(1000);
  C.addRows(s, Array.from({ length: 40 }, (_, i) => ({ name: `P${i + 1}`, phone: `1390000${String(1000 + i)}` })));
  C.start(s, 2000);
  C.draw(s, s.participants[0].id, 2001);
  assert.equal(C.settle(s, 2000 + 10 * 60 * 1000), true);
  assert.equal(s.participants.filter((p) => p.slot !== null).length, 40);
  const kept = new Set(C.plan(40, 'upper').kept);
  assert.ok(s.participants.every((p) => kept.has(p.slot)));
});

test('校验拒绝脏数据', () => {
  const s = C.fresh(1);
  C.addRows(s, [{ name: 'A', phone: '13800000001' }]);
  assert.ok(C.validState(s)); // draft 允许少于 33
  const dirty = structuredClone(s);
  dirty.participants.push({ ...dirty.participants[0], id: 'p2', index: 2 });
  assert.equal(C.validState(dirty), false);
});
```

- [ ] **Step 2: 运行确认失败**

Run: `node --test test/core.test.js`
Expected: FAIL，`Cannot find module '../server/draw-core.js'`。

- [ ] **Step 3: 实现 `draw-core.js`**

直接把现有 `酒窝Snooker月赛抽签程序-本地版.html` 中 `<script id="draw-core">` 的函数移植为 ESM：

- `validState` 的 `schema` 从 1 改为 2；其余校验规则不动。
- 抽出 `available(state)`；`settle` 与 `draw` 保持现有顺序（先补签，再判断阶段）。
- 所有函数 `export`，`PRIORITY` 冻结导出。
- `fresh` 用 `crypto.randomInt` 或 `randomInt` 生成 id；不依赖 DOM/localStorage。

- [ ] **Step 4: 运行确认通过**

Run: `node --test test/core.test.js`
Expected: PASS 4/4。

---

## Task 3: 持久化

**Files:** Create `server/persistence.js`、`test/persistence.test.js`

**Interfaces:**
- `writeJsonAtomic(file, value)`：tmp + fsync + rename + 目录 fsync，文件 0600
- `readJson(file)`：存在则解析返回，不存在返回 `null`
- `backupFile(file, backupDir, label)`：复制为 `<label>-<时间戳>.json`，目录内只保留最近 10 个
- `acquireLock(dataDir)` / `releaseLock(dataDir)`：pid + 陈旧锁处理

- [ ] **Step 1: 写测试**

```js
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
});

test('备份只保留最近 10 份', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jw-backup-'));
  const file = path.join(dir, 'state.json');
  writeJsonAtomic(file, {});
  for (let i = 0; i < 12; i++) backupFile(file, path.join(dir, 'backups'), 'state');
  assert.equal(fs.readdirSync(path.join(dir, 'backups')).length, 10);
});
```

- [ ] **Step 2: 运行确认失败**

Run: `node --test test/persistence.test.js`
Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现**

`writeJsonAtomic` 使用同步 API（数据量小，避免半写）：`openSync(tmp,'w',0o600)` → `writeFileSync(fd, JSON.stringify(value))` → `fsyncSync(fd)` → `closeSync` → `renameSync` → 打开目录 fsync。失败时删除 tmp 并原样抛出。

`backupFile` 复制前 `mkdirSync(backupDir,{recursive:true})`，文件名带毫秒时间戳；完成后按名字排序删除最旧。

`acquireLock`：写入 `data/.lock`（pid + hostname + 时间）；若已存在且 pid 存活则抛错，否则删除后重写。`releaseLock` 在 SIGTERM/正常退出时删除。

- [ ] **Step 4: 验证**

Run: `node --test test/persistence.test.js`
Expected: PASS 2/2。

---

## Task 4: Engine（状态、队列、快照）

**Files:** Create `server/engine.js`、`test/engine.test.js`

**Interfaces:**
- `createEngine({ dataDir, durationMs = 600000, now = () => Date.now() }) -> engine`
- `engine.boot()`：加载/初始化 `state.json`（`{schema:2,current,history}`），过期的 running 立即结算
- `engine.read()`：当前赛事深拷贝
- `engine.snapshot('public', { identity })` / `engine.snapshot('admin')`
- `engine.run(operation, { expectedVersion })`：串行；operation 签名为 `(current, history, ctx)`，返回值原样返回；版本号 +1
- `engine.tick(at = now())`：running 且到期则结算
- `engine.identify(query, secondary)`
- `engine.draw(personId, at = now())`
- `engine.version`
- `engine.newEvent(at)`、`engine.pruneHistory()`
- 错误类 `StaleVersionError`（`code:"stale"`）、`StateError`（`code:"invalid"`）

- [ ] **Step 1: 写测试**

覆盖：
1. 空目录启动生成 draft 赛事；同名文件第二次加载一致。
2. `run` 版本号递增；`expectedVersion` 不符抛 `StaleVersionError`。
3. 写入失败时内存状态不变（把 state.json 改成不可写目录模拟，或用非法操作抛错）。
4. `identify` 姓名/尾号命中、尾号冲突返回多人。
5. `draw` 幂等；截止（短 `durationMs`）后 `tick` 自动补签并落盘。
6. 重启后过期 running 在 `boot` 中结算。
7. `newEvent` 归档并保留最多 3 期；空名单不归档。

测试骨架：

```js
test('boot 与版本', () => {
  const e = createEngine({ dataDir: tmp(), now: () => 1000 });
  const s = e.boot();
  assert.equal(s.current.phase, 'draft');
  assert.equal(e.version, 0);
  addPeople(e, 1);
  assert.equal(e.version, 1);
  assert.throws(() => e.run(() => {}, { expectedVersion: 0 }), StaleVersionError);
});

test('short window 自动补签并持久化', () => {
  const dir = tmp();
  const e = createEngine({ dataDir: dir, durationMs: 300, now: () => 1000 });
  e.boot();
  addPeople(e, 33);
  e.run((s) => C.start(s, 1000));
  assert.equal(e.tick(1299), false);       // 未到点
  assert.equal(e.tick(1300), true);        // 到点补签
  assert.equal(e.read().participants.filter((p) => p.slot !== null).length, 33);
  const reloaded = createEngine({ dataDir: dir, durationMs: 300, now: () => 5000 });
  assert.equal(reloaded.boot().current.participants.filter((p) => p.slot !== null).length, 33);
});

test('重启后过期 running 立即结算', () => {
  const dir = tmp();
  const e = createEngine({ dataDir: dir, durationMs: 300, now: () => 1000 });
  e.boot();
  addPeople(e, 33);
  e.run((s) => C.start(s, 1000));
  const again = createEngine({ dataDir: dir, durationMs: 300, now: () => 999999 });
  const s = again.boot();
  assert.equal(s.current.phase, 'finished');
});

test('新一期归档，历史最多 3 条，空名单不归档', () => {
  const e = createEngine({ dataDir: tmp(), now: () => 1000 });
  e.boot();
  for (let i = 0; i < 5; i++) {
    if (i % 2 === 0) addPeople(e, 1, i + 1);
    e.run((s, h) => {
      if (s.participants.length) h.push({ ...structuredClone(s), archivedAt: 1000 + i });
    });
    e.run((s) => Object.assign(s, C.fresh(1000 + i)));
  }
  assert.equal(e.snapshot('admin').history.length, 3);
});
```

- [ ] **Step 2: 运行确认失败**

Run: `node --test test/engine.test.js`
Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现**

关键实现：

```js
function enqueue(job) {
  const run = tail.then(() => job());
  tail = run.then(() => {}, () => {});
  return run;
}
function run(operation, { expectedVersion } = {}) {
  return enqueue(() => {
    if (expectedVersion !== undefined && expectedVersion !== version) throw new StaleVersionError();
    const next = structuredClone(data);
    const result = operation(next.current, next.history, { now: now() });
    if (!C.validState(next.current)) throw new StateError('数据校验未通过');
    if (next.history.some((h) => !C.validState(h))) throw new StateError('历史数据校验未通过');
    next.history = next.history.slice().sort((a, b) => b.archivedAt - a.archivedAt).slice(0, 3);
    writeJsonAtomic(stateFile, next);
    data = next; version += 1;
    return result;
  });
}
```

`boot` 在 `run` 之前先用 `readJson` + `validState` 校验；失败抛出且不改文件。`now` 可注入，测试不用真睡。

`mention`：`engine.tick` 必须在队列内比较 `phase==='running' && at>=deadlineAt`；补签使用 `C.settle(current, at)`。

- [ ] **Step 4: 验证**

Run: `node --test test/engine.test.js`
Expected: PASS 全部。

---

## Task 5: 鉴权与会话

**Files:** Create `server/auth.js`、`test/auth.test.js`

**Interfaces:**
- `createAuth({ dataDir, initialPassword, adminTtlMs = 5*864e5, playerTtlMs = 7*864e5, secure = false, now = Date.now })`
- `auth.init()`：无 `auth.json` 时写入初始口令哈希
- `auth.checkPassword(password) -> bool`
- `auth.changePassword(current, next)`：长度 8–128、不同；写回并 `version+1`
- `auth.resetToInitial()`：写回初始口令并 `version+1`
- `auth.adminToken()` / `auth.playerToken(eventId, personId)` -> cookie 值
- `auth.verifyAdmin(token) -> bool`
- `auth.verifyPlayer(token, currentEventId) -> personId | null`
- `auth.cookie(name, value, maxAgeSeconds)` / `auth.clearCookie(name)`
- `auth.adminVersion`
- 重置命令由 `index.js` CLI 调用

- [ ] **Step 1: 写测试**

1. 首次 init 后 `checkPassword('147abc')` 为真，且 `auth.json` 中无明文。
2. 错误口令为假。
3. 改密后旧假、新真；`verifyAdmin` 旧 token 失效。
4. admin token 超过 TTL（注入 now 前进 6 天）失效。
5. player token 与 eventId 不匹配返回 null。
6. 新口令 7 字符 / 与旧相同被拒。

- [ ] **Step 2: 运行确认失败**

Run: `node --test test/auth.test.js`
Expected: FAIL。

- [ ] **Step 3: 实现**

```js
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };
function hash(password, salt) {
  return crypto.scryptSync(password, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
}
function sign(payload, secret) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const mac = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  return `${body}.${mac}`;
}
```

校验用 `timingSafeEqual`。`auth.json` 每次读取时对比 `mtimeMs`，变化即重载（让 `reset-admin` 在运行中生效）。`secret` 不存在则 `randomBytes(32)` 写入，0600。

- [ ] **Step 4: 验证**

Run: `node --test test/auth.test.js`
Expected: PASS。

---

## Task 6: 海报存储

**Files:** Create `server/posters.js`、`test/posters.test.js`

**Interfaces:**
- `createPosters({ dataDir, seedDir })`
- `posters.init()`：无 manifest 时从 seed 建 `g-seed-*`
- `posters.pathFor(month) -> {file, mime, etag} | null`
- `posters.putMonth(month, buffer) -> {month, updatedAt}`：校验 magic bytes 与大小，写新 generation、复制其余 11 张、原子更新 manifest、删除旧 generation
- `posters.reset()`：恢复 seed 为一套新 generation
- `posters.status() -> {generation, updatedAt, months:[{month, bytes, updatedAt}]}`

- [ ] **Step 1: 写测试**

1. 首次 init 后 12 个月都有文件，`status().months.length === 12`。
2. `putMonth(3, jpegBytes)` 后 3 号内容变化，其余 11 张字节不变；目录里只有一套 generation。
3. 上传文本字节（非图片）抛出 `code:"bad_image"`；>1.5MB 抛出 `code:"too_large"`。
4. `reset()` 后回到 seed 内容。
5. `etag` 在替换后变化。

测试用 1×1 JPEG 的最小完整字节（含 SOI/EOI）：`ffd8ffe000104a46494600010100000100010000ffd9`（十六进制转 Buffer）。

- [ ] **Step 2: 运行确认失败**

Run: `node --test test/posters.test.js`
Expected: FAIL。

- [ ] **Step 3: 实现**

magic 判定：

```js
function imageKind(buf) {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8) return { ext: 'jpg', mime: 'image/jpeg' };
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { ext: 'png', mime: 'image/png' };
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return { ext: 'webp', mime: 'image/webp' };
  return null;
}
```

替换顺序：建新目录 → 写/复制 12 张 → 原子写 manifest → `rm(旧 generation)`。manifest 结构 `{schema:1, generation, updatedAt, months:{"1":{file:"01.jpg", mime, bytes},…}}`。

- [ ] **Step 4: 验证**

Run: `node --test test/posters.test.js`
Expected: PASS。

---

## Task 7: HTTP 骨架、静态资源、`/api/state`

**Files:** Create `server/index.js`、`server/api.js`、占位 `web/participant.html` / `web/admin.html`、`test/http.test.js`

**Interfaces:**
- `startServer({ dataDir, port = 0, env = process.env }) -> {port, close(), engine, auth, posters}`
- 路由：`GET /`、`GET /mgmt`、`GET /assets/*`、`GET /api/state`、`GET /healthz`
- 安全头、`br`/`gzip`、ETag/304、`Cache-Control`

- [ ] **Step 1: 写测试**

```js
test('静态与健康检查', async () => {
  const { port, close } = await startServer({ dataDir: tmp(), env: {} });
  const base = `http://127.0.0.1:${port}`;
  const home = await fetch(base + '/');
  assert.equal(home.status, 200);
  assert.match(home.headers.get('content-type'), /text\/html/);
  assert.equal((await fetch(base + '/mgmt')).status, 200);
  const health = await fetch(base + '/healthz');
  assert.deepEqual((await health.json()).ok, true);
  await close();
});
```

另测：`/api/state` 200 + `etag`；用同 ETag 请求返回 304；`/nope` 404；`/../server/auth.js` 不泄露；首屏无外部域名。

- [ ] **Step 2: 运行确认失败**

Run: `node --test test/http.test.js`
Expected: FAIL。

- [ ] **Step 3: 实现**

- 静态白名单：`/`→`web/participant.html`，`/mgmt`→`web/admin.html`，`/assets/<安全相对路径>`；`path.resolve` 后必须位于 `web/assets`。
- 文本压缩：按 `Accept-Encoding` 选 `br` → `gzip`，结果缓存 `Map<path+mtime+enc>`。
- ETag：静态 `"mtime-size"`；`/api/state` 用响应体的 SHA-256 前 16 位（天然包含身份）。
- `Cache-Control`：HTML `no-cache`；带 `?v=` 的 assets `public,max-age=31536000,immutable`；其余 assets `no-cache`。
- 安全头：CSP（见设计 §16）、`X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`、`X-Frame-Options: DENY`。
- 启动时打印本机与局域网地址；`SIGTERM` 清理定时器并关闭服务。

- [ ] **Step 4: 验证**

Run: `node --test test/http.test.js`；再 `DATA_DIR=./data node server/index.js` 后 `curl -i http://127.0.0.1:16161/healthz`。
Expected: PASS；curl 200。

---

## Task 8: 公开接口（核对 / 抽签 / 海报）

**Files:** Modify `server/api.js`、`test/public-api.test.js`

- [ ] **Step 1: 写测试**

完整流程（用 `startServer` + 手动 cookie jar 字符串）：

1. 管理接口临时未建时，先直接改 engine 造 42 人并 start（或本任务先提供测试后门 `engine.run`）。
2. `POST /api/identify {query:"选手01"}` → 200，`set-cookie` 含 `jw_player`，响应无手机号。
3. 用该 cookie `POST /api/draw` → 200，slot 在有效池。
4. 再次 draw → 同一 slot。
5. `POST /api/draw` 无 cookie → 401。
6. `GET /api/state` 无 cookie 不含 `me`；带 cookie 含本人签位，且 JSON 全文不含手机号。
7. 尾号冲突：构造两人尾号相同 → `/api/identify` 409 `duplicate`。
8. 未开始时 draw → 409 `not_started`；暂停时 → 409 `paused`。
9. `GET /api/poster/3` 返回 `image/jpeg` + ETag；`If-None-Match` 304。
10. 限流：21 次 identify 请求后 429。
11. CSRF：无 `X-JW-Request` 的 POST 返回 403。

- [ ] **Step 2: 运行确认失败**

Run: `node --test test/public-api.test.js`
Expected: FAIL。

- [ ] **Step 3: 实现**

- `readBody(req, limit)`（JSON ≤64KB）；非 JSON 变更请求 415。
- cookie 解析、`X-JW-Request: 1` + Origin/Host 同源校验。
- `identify` 调 `engine.identify`；成功设置 `jw_player`（7 天）并返回 `{id, displayName, phoneMasked, slot, source}`。
- `draw` 用 cookie 中 personId；错误映射成 `{error:{code,message}}`。
- `/api/state` 的身份只来自 `verifyPlayer(token, current.id)`，不信任请求体。
- 限流器：`Map<ip,{count,resetAt}>`，每分钟 20 次 identify、5 次失败登录。

- [ ] **Step 4: 验证**

Run: `node --test test/public-api.test.js`
Expected: PASS。

---

## Task 9: 管理员认证接口

**Files:** Modify `server/api.js`、`test/admin-auth.test.js`

- [ ] **Step 1: 写测试**

1. `POST /api/admin/login` 口令 `147abc` → 200 + `jw_admin` cookie，`Max-Age` 含 5 天。
2. 错口令 → 401；连续 5 次失败后第 6 次 429。
3. 无 cookie `GET /api/admin/state` → 401；伪造签名 → 401。
4. `POST /api/admin/password` 改密成功 → 返回 `{mustRelogin:true}`，旧 cookie 再访问 401，旧口令 401，新口令可登录。
5. `reset-admin` CLI：直接调用 `auth.resetToInitial()`，旧会话 401，`147abc` 可登录。
6. TTL：用 `adminTtlMs=1000` + 注入 `now` 前进 2s，cookie 失效。
7. `logout` 后 cookie 失效。

- [ ] **Step 2: 运行确认失败**

Run: `node --test test/admin-auth.test.js`
Expected: FAIL。

- [ ] **Step 3: 实现**

- 登录失败计数按 IP 保存 10 分钟；成功清零。
- 登录/改密/登出均要求 `X-JW-Request`。
- 改密成功后清 cookie，`authVersion + 1`。
- CLI：`node server/index.js reset-admin` → 读取 `DATA_DIR`，重置并打印结果，退出。

- [ ] **Step 4: 验证**

Run: `node --test test/admin-auth.test.js`
Expected: PASS。

---

## Task 10: 管理员名单/赛事/进度接口

**Files:** Modify `server/api.js`、`test/admin-api.test.js`

**接口：** `POST/PUT/DELETE /api/admin/participants*`、`POST /api/admin/participants/bulk|delete|demo`、`PUT /api/admin/event`、`POST /api/admin/draw/start|pause|resume`、`POST /api/admin/event/new`

- [ ] **Step 1: 写测试**

1. 添加 42 人成功；重复手机号 409；第 65 人 409。
2. `bulk` 中有一行错 → 整批不导入。
3. 抽签开始后：改名单、改标题、改半区全部 409 `roster_locked`；暂停期间也不能改。
4. `start` 少于 33 人 → 409；成功后 phase running，deadline = 启动时刻 + 10 分钟（测试用短窗口）。
5. `pause` 后 `resume`：已抽签位不变，deadline 重置。
6. `expectedVersion` 过期 → 409 `stale`，且状态未变。
7. `demo` 载入 42 人且 `demo:true`。
8. `newEvent` 后当前为空、历史 +1。
9. 管理快照含完整手机号；公开快照不含。

- [ ] **Step 2: 运行确认失败**

Run: `node --test test/admin-api.test.js`
Expected: FAIL。

- [ ] **Step 3: 实现**

所有管理员变更：校验 cookie → 校验 `X-Expected-Version` 与 `engine.version` → `engine.run`。名单操作优先复用 `draw-core` 的 `addRows/editRow/removeRows`，保证校验一致。

- [ ] **Step 4: 验证**

Run: `node --test test/admin-api.test.js`
Expected: PASS。

---

## Task 11: 历史、CSV、海报上传接口

**Files:** Modify `server/api.js`、`test/admin-history.test.js`、`test/admin-posters.test.js`

- [ ] **Step 1: 写历史测试**

1. 连续 `newEvent` 4 次 → `GET /api/admin/history` 只有 3 条，最旧的被淘汰。
2. `GET /api/admin/history/:id` 返回完整名单；`DELETE` 指定一条后剩 2 条；`DELETE /api/admin/history` 清空。
3. `GET /api/admin/export.csv`：有 BOM、含全部 64 行、不含手机号、以 `=` 开头的姓名被加 `'`。
4. 历史 CSV 同理。
5. 历史接口全部要求管理员 cookie。

- [ ] **Step 2: 写海报上传测试**

1. `PUT /api/admin/posters/3` 带合法 JPEG → 200；`GET /api/poster/3` 内容变为新图。
2. 非图片字节 → 415 `bad_image`；1.6MB → 413 `too_large`。
3. 无管理员 cookie → 401。
4. `POST /api/admin/posters/reset` 恢复 seed。
5. `/data/posters` 始终只有一个 generation。

- [ ] **Step 3: 运行确认失败**

Run: `node --test test/admin-history.test.js test/admin-posters.test.js`
Expected: FAIL。

- [ ] **Step 4: 实现**

CSV 生成器：

```js
function csvCell(value) {
  let s = String(value);
  if (/^\s*[=+\-@]/.test(s)) s = "'" + s;
  return '"' + s.replace(/"/g, '""') + '"';
}
```

`Content-Disposition: attachment; filename*=UTF-8''<encodeURIComponent(name)>`；正文 `\ufeff + rows.join('\r\n')`。

海报上传读取原始字节（≤1.5MB），不解析 JSON；成功后使 `/api/poster/:month` 的 ETag 变化。

- [ ] **Step 5: 验证**

Run: `node --test test/admin-history.test.js test/admin-posters.test.js`
Expected: PASS。

---

## Task 12: 参赛者页面

**Files:** Create `web/participant.html`、`web/css/base.css`、`web/css/participant.css`、`web/js/api.js`、`web/js/board.js`、`web/js/participant.js`、`test/pages.test.js`

- [ ] **Step 1: 写页面结构测试**

`test/pages.test.js`：

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const pages = ['web/participant.html', 'web/admin.html'];
for (const file of pages) {
  test(`${file} 无外部依赖与内联脚本`, () => {
    const html = fs.readFileSync(file, 'utf8');
    assert.ok(!/https?:\/\//.test(html), `${file} 含外部 URL`);
    const inline = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>/g)];
    assert.equal(inline.length, 0, `${file} 含内联脚本`);
    assert.match(html, /<script type="module" src="/);
    assert.match(html, /<meta name="viewport"/);
    assert.match(html, /font-family:[\s\S]*Songti SC/);
  });
}
test('参赛者页关键节点', () => {
  const html = fs.readFileSync('web/participant.html', 'utf8');
  for (const id of ['page-title','month-poster','phase-badge','clock','identify-form','identity-query',
    'draw-button','result-card','result-slot','upper-matches','lower-matches','filter-all','filter-games','clear-identity']) {
    assert.match(html, new RegExp(`id="${id}"`), id);
  }
});
```

- [ ] **Step 2: 写页面与脚本**

- HTML：单列，顺序为品牌头 → 海报 → 赛事/阶段/倒计时 → 核对表单 → 结果卡 → 对阵 → 规则。无内联脚本/样式。
- `base.css`：颜色变量（沿用 `#28634f/#183d36/#f4f5f0`）、按钮 44px、焦点环、卡片、触控尺寸、`prefers-reduced-motion`。标题字体栈：`"Songti SC","STSong","Source Han Serif SC","Noto Serif CJK SC",serif`。
- `api.js`：`request(path,{method,body,headers})`，统一解析 `{error:{code,message}}`。
- `board.js`：`renderBoard(el, snapshot, filter, {interactive})`，输出 32 场；`轮空`/姓名/`待抽签`。
- `participant.js`：
  - 轮询：`GET /api/state`，保存 ETag；`304` 直接返回；间隔 2s，`document.hidden` 时暂停。
  - 倒计时：`offset = snapshot.now - Date.now()`；每 250ms 刷新显示；到 0 时立即拉一次状态。
  - 核对：提交后 `POST /api/identify`，按 200/404/409/429 分别提示；成功后显示 `me`。
  - 抽签：`POST /api/draw`，成功渲染球号卡片；重复/自动分配显示来源。
  - "不是本人"：`POST /api/identify/clear` 后清空本地选中状态。
  - 海报：`img.src = '/api/poster/' + month`，仅月份变化时改 src。
  - 对阵：全部/实赛筛选、上下半区；随轮询更新。
- 可访问性：表单 label、结果区 `aria-live`、倒计时 `role="timer"`。

- [ ] **Step 3: 验证**

Run: `node --test test/pages.test.js`
Expected: PASS。

Run: `node --test`（当前已有测试全绿）。

Run: `DATA_DIR=./data node server/index.js`，浏览器打开 `http://127.0.0.1:16161/`。
Expected: 页面无外部请求、无手机号；未开始显示等待；管理员开始后能核对与抽签（见 Task 13 手工清单）。

---

## Task 13: 管理员页面

**Files:** Create `web/admin.html`、`web/css/admin.css`、`web/js/admin.js`；Modify `test/pages.test.js`

- [ ] **Step 1: 扩展页面测试**

断言 `web/admin.html` 含：`login-view`、`login-form`、`login-password`、`login-message`、`app-view`、tabs `tab-admin/tab-board/tab-history/tab-posters`、名单 `entry-form/entry-name/entry-phone/bulk-input/roster-list/roster-page-info`、`event-title/event-month/extra-side/start-draw/pause-draw/resume-draw/event-new`、`history-list`、`poster-grid`、`password-form`、`logout`。同一套"无外链/无内联脚本"断言。

- [ ] **Step 2: 实现**

- 未登录只显示登录卡片，含"首次使用默认口令 147abc""登录后 5 天免密""改密后需重新登录"提示。
- 登录成功后才 `GET /api/admin/state` 并渲染；401 回登录视图。
- 管理视图：
  - 名单：单个添加/编辑/取消、批量粘贴、演示名单、分页 32/页、勾选与批量删除、锁定提示。
  - 赛事：名称（含"3月"自动月份）、月份选择、奇数人数半区、签池预览、统计、空签 chips。
  - 进度：开始（确认弹窗）、停止、重新开始（确认）、进度条、截止时间、操作记录。
  - "新建一期"确认文案说明归档到历史。
- 对阵视图：与参赛者相同的 32 场，复制签表、导出 CSV（直接下载 `/api/admin/export.csv`）。
- 历史视图：最多 3 条，展开查看签表、导出、删除、清空（二次确认）。
- 海报视图：12 格预览 + 单月替换。选图后用 canvas 居中裁切 1000×350、导出 JPEG 0.82，`PUT /api/admin/posters/:month`；显示进度与失败重试；"恢复默认"。
- 修改口令：当前 + 新 + 确认；成功后提示重新登录并跳回登录。
- 退出登录。
- 所有变更请求带 `X-JW-Request: 1` 与 `X-Expected-Version: <version>`；409 时提示"状态已变化"并刷新。
- 桌面双栏、手机单列；无横向滚动。

canvas 转换关键代码：

```js
async function toPoster(file) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.max(1000 / bitmap.width, 350 / bitmap.height);
  const sw = 1000 / scale, sh = 350 / scale;
  const sx = (bitmap.width - sw) / 2, sy = (bitmap.height - sh) / 2;
  const canvas = document.createElement('canvas');
  canvas.width = 1000; canvas.height = 350;
  canvas.getContext('2d').drawImage(bitmap, sx, sy, sw, sh, 0, 0, 1000, 350);
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.82));
}
```

- [ ] **Step 3: 验证**

Run: `node --test test/pages.test.js`
Expected: PASS。

- [ ] **Step 4: 手工验收（本地完整流程）**

1. 起服务，`/mgmt` 用 `147abc` 登录。
2. 载入演示名单 → 开始抽签。
3. 另开一个浏览器/手机访问 `/`，用"体验选手01 / 尾号0001"核对并抽签；刷新页面仍显示同一签位。
4. 管理员页看到进度增加、对阵与姓名匹配；参赛者页看到完整签表。
5. 换第二个身份核对 → 抽签 → 唯一签位；点"不是本人"回到未核对状态。
6. 停止 → 参赛者不能抽；重新开始 → 倒计时重置。
7. 新建一期 → 历史出现；重复 4 次 → 只剩 3 期；历史可查看/导出/删除。
8. 海报页替换当月图 → 参赛者页刷新后为新图。
9. 改密 → 被踢回登录，旧口令失效。

---

## Task 14: 性能预算与首屏自查

**Files:** Modify `test/pages.test.js`（新增预算测试）、`web/css/*`、`web/assets/logo.png`

- [ ] **Step 1: 写预算测试**

统计参赛者首屏所需字节：`participant.html + base.css + participant.css + api.js + board.js + participant.js + logo.png`（不含海报、字体）。断言：

```js
test('参赛者首屏 ≤250KB', () => {
  const files = ['web/participant.html','web/css/base.css','web/css/participant.css',
    'web/js/api.js','web/js/board.js','web/js/participant.js','web/assets/logo.png'];
  const bytes = files.reduce((a, f) => a + fs.statSync(f).size, 0);
  assert.ok(bytes <= 250 * 1024, `首屏 ${bytes} 字节`);
});
```

另断言：仓库内没有 `.woff2/.ttf` 字体；HTML/CSS 不引用字体文件；单张种子海报 ≤120KB。

- [ ] **Step 2: 实现/收敛**

- 删除任何字体文件与 `@font-face`。
- 合并重复 CSS 规则；避免大段未使用样式。
- Logo 已缩放到 236×176；若仍 >100KB，用 `sips -Z 176` 再压。
- 页面不预加载海报、不加载其他月份。

- [ ] **Step 3: 验证**

Run: `node --test test/pages.test.js`
Expected: PASS；打印实际首屏字节数。

Run: `curl -H 'Accept-Encoding: br' -sI http://127.0.0.1:16161/ | grep content-encoding` 在起服务后执行，确认文本压缩生效。

---

## Task 15: 全量测试 + 本地长时间检查

**Files:** `test/*`

- [ ] **Step 1: 跑全部测试**

Run: `node --test`
Expected: 全部 PASS。

- [ ] **Step 2: 并发与计时检查**

在 `test/api.test.js` 新增这些用例：

- 64 人同时抽签（并发 64 个 `fetch`）→ 64 个唯一签位。
- 同一人并发抽 5 次 → 5 个响应同一签位。
- 短窗口 300ms → 关闭所有客户端，等待 1.5s 后读状态 → 全部自动分配。
- 杀掉服务再启动 → 未到点继续倒计时；已过点立即补签。

- [ ] **Step 3: 数据恢复检查**

- 把 `state.json` 改坏一个字节 → 启动失败且文件未被覆盖；恢复备份后可启动。
- 删除 `auth.json` → 启动后 `147abc` 可登录。

- [ ] **Step 4: 验证**

Run: `node --test`
Expected: 全绿；`DATA_DIR=./data node server/index.js` 可正常启动。

---

## Task 16: Docker 与文档

**Files:** Create `Dockerfile`、`docker-compose.yml`、`README.md`；`package.json`

- [ ] **Step 1: 写 Dockerfile**

```dockerfile
FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production PORT=16161 DATA_DIR=/data TZ=Asia/Shanghai
COPY package.json ./
COPY server ./server
COPY web ./web
RUN mkdir -p /data && chown -R node:node /app /data
USER node
EXPOSE 16161
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:16161/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["node","server/index.js"]
```

- [ ] **Step 2: 写 compose 与 README**

compose 按设计 §17。README 覆盖：启动、端口、默认口令与修改、重置口令（含"运行中 `docker exec`"与"删 auth.json"）、数据卷备份/恢复、升级、局域网访问、可选 HTTPS 反代、单实例限制、本机开发方式、测试命令。

- [ ] **Step 3: 静态验证（本机无 Docker）**

Run: `node --check server/index.js && node --check server/api.js && node --check server/engine.js`
Expected: 无输出。

Run: `docker --version` → 若存在则 `docker build -t Snooker-Draw:1 .`；本机不存在则记录"待用户在有 Docker 的机器执行"。

Run: `PORT=8090 DATA_DIR=./data node server/index.js` + `curl -fsS http://127.0.0.1:8090/healthz`
Expected: `{"ok":true,...}`。

---

## Task 17: 归档旧文件 + 最终验收

**Files:** `legacy/`

- [ ] **Step 1: 归档（保持"签位设定工具"原地）**

```bash
mkdir -p legacy
mv 酒窝Snooker月赛抽签-管理员.html 酒窝Snooker月赛抽签-普通用户.html 酒窝Snooker月赛抽签程序-本地版.html legacy/
mv export local_server.py legacy/
```

不移动：`酒窝Snooker月赛签位设定工具.html`、`index.html`、`content.txt`。

- [ ] **Step 2: 全量回归**

Run: `node --test`
Expected: PASS。

Run: `DATA_DIR=./data node server/index.js` → 按 Task 13 手工清单再走一遍。
Expected: 通过。

- [ ] **Step 3: 交付给我复核**

列出：`node --test` 输出、首屏字节数、种子海报单张大小、本地运行截图/说明、待 Docker 验证项。

---

## 验收对照（对应设计 §19）

| 设计验收项 | 覆盖任务 |
|---|---|
| `/` 与 `/mgmt` 路由 | 7、12、13 |
| 初始口令/改密/重启保持 | 5、9、15 |
| 5 天免密、改密失效 | 5、9 |
| 两人不同手机抽签、刷新保持、无手机号 | 8、12 |
| 关闭页面后自动补签 | 4、8、15 |
| 4 期只剩 3 期历史 | 4、11 |
| 海报 12 张替换、只留一套 | 6、11、13 |
| 首屏 ≤250KB、无外部请求 | 1、14 |
| 容器重启数据保留 | 13、16（待 Docker 机器） |
| 全部测试通过 | 15 |
</content>
