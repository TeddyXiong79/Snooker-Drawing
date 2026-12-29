# 酒窝 Snooker 月赛抽签系统 · 容器版设计

日期：2026-12-27
状态：待确认
范围：把现有三份独立 HTML 抽签程序改造成一个可容器化部署、服务端持有状态、手机可直接访问的 Web 服务。

## 1. 背景与目标

现有程序把名单、签位、计时、历史全部存在浏览器 `localStorage` 里，只能在同一台设备的同一浏览器内使用。参赛者用自己的手机打开「普通用户」页面时读不到任何数据。容器化对外提供服务后，必须改为服务端持有唯一状态。

目标：

1. 一个容器、一个端口，可在任何装有 Docker 的机器上运行；防火墙映射端口后，局域网内手机可直接访问。
2. 默认路径 `/` 打开参赛者页面；`/mgmt` 才能进入管理员登录与管理后台。
3. 管理员使用初始口令登录，支持自行修改；会话 5 天内免密，改密后强制重新登录。
4. 参赛者手机端可核对身份、抽签、查看自己的签位和完整首轮对阵公示；只显示姓名/编号，不暴露手机号。
5. 抽签规则、签池均衡、随机公平性沿用现有已验证实现，仅迁移到服务端执行。
6. 首屏体积从 5.2MB 降到 250KB 以内，按需加载当月海报。
7. 服务端只保留当前赛事 + 最近 12 期历史，历史只读。
8. 单测 + 接口测试覆盖关键路径；部署形态为单容器 + 数据卷。

## 2. 非目标

- 多副本 / 高可用 / 分布式部署。设计为单实例，数据目录只能被一个容器写入。
- 真正的身份认证（短信、微信、密码）。参赛者身份仍是"姓名或手机尾号 4 位 + 本机 cookie"的弱核对。
- 32 强之后的完整赛程管理、比分录入、对阵晋级。仍然只处理首轮 64 签位。
- 参赛者自助改名单、改姓名。
- 海报历史版本。只保留当前一套 12 张。
- 旧版独立 HTML 的继续维护、旧 localStorage 数据迁移。
- 容器内终止 TLS。需要 HTTPS 时由外层反向代理负责。

## 3. 已确认的决策

| 项 | 决定 |
|---|---|
| 参赛者可见范围 | 抽签 + 自己的签位 + 完整首轮对阵公示（无手机号） |
| 旧文件 | 三份新系统 HTML 与 `export/` 移入 `legacy/`；`酒窝Snooker月赛签位设定工具.html` 保持原地不动，不在本次范围 |
| 访问网络 | 局域网 HTTP。默认不要求 TLS；预留 `COOKIE_SECURE` 开关供以后接反代 |
| 参赛者身份记忆 | 核对后发签名 cookie，刷新免重复输入，提供"不是本人"清除 |
| 历史 | 最多 12 期（2026-12-28 由 3 期调整为 12 期），只读，可查看 / 导出 / 删除，不支持切回继续抽 |
| 重置 | 取消"重置全部信息"；改为"新建一期"（归档当前）与"清空历史" |
| 自动补签 | 开始后 10 分钟窗口；到点仍未抽的由服务端自动分配剩余签位 |
| 字体 | 去掉 2MB 内嵌衬线字体，改用系统衬线栈 |
| 海报 | 移出 HTML，按当月按需加载；后台可上传替换 12 张，只保留一套 |
| 忘记密码 | `docker exec` 重置命令，或删除 `/data/auth.json` 后重启；重置为初始口令 |
| 管理员会话 | 登录后 5 天免密；改密后所有会话立即失效并要求重新登录 |
| 旧规划工具 | `酒窝Snooker月赛签位设定工具.html`、`index.html`、`content.txt` 不参与本次改造 |

## 4. 架构总览

```
浏览器（参赛者手机 / 管理员电脑）
        │ HTTP（同源，无第三方依赖）
        ▼
┌─────────────────────────────────────────────┐
│ 容器：单进程 Node 22                          │
│                                             │
│  index.js   HTTP 服务、路由、静态资源、压缩    │
│  api.js     JSON 接口、错误格式、限流          │
│  auth.js    scrypt 口令、签名 cookie、会话     │
│  engine.js  状态机、串行队列、原子落盘、定时器  │
│  posters.js 海报 generation / manifest       │
│  draw-core.js  签池、随机、校验（服务端+测试） │
└───────────────┬─────────────────────────────┘
                │ 挂载卷
                ▼
        /data（唯一持久化位置）
```

前端：`web/participant.html`、`web/admin.html` 两个页面，共享 CSS 与少量公共 JS；页面不含内联脚本，遵守 CSP。数据通过 JSON 接口获取，不把状态写回浏览器（只有身份 cookie）。

## 5. 目录结构

```
snooker-draw/
├─ server/
│  ├─ index.js        # http server、路由、静态服务、br/gzip、启动与优雅退出
│  ├─ api.js          # 接口处理、请求体限制、限流、错误响应
│  ├─ engine.js       # 内存状态、串行变更队列、原子持久化、截止定时器
│  ├─ auth.js         # scrypt、cookie 签名、会话校验、登录限流
│  ├─ posters.js      # generation 目录、manifest、magic bytes 校验
│  └─ draw-core.js    # 规则纯函数，Node ESM 与浏览器共用
├─ web/
│  ├─ participant.html
│  ├─ admin.html
│  ├─ css/base.css participant.css admin.css
│  ├─ js/api.js participant.js admin.js
│  └─ assets/logo.png seed-posters/01.jpg … 12.jpg
├─ test/
│  ├─ core.test.js
│  ├─ engine.test.js
│  ├─ api.test.js
│  └─ auth.test.js
├─ tools/convert-posters.sh   # 维护者用，把 PNG 海报转成 JPEG 种子（macOS sips）
├─ docs/specs/…（本文档）
├─ Dockerfile
├─ docker-compose.yml
├─ package.json（无运行时依赖）
├─ README.md
└─ legacy/            # 旧三份 HTML + export/ + local_server.py
```

## 6. 数据与持久化

`/data` 是唯一可写目录，容器内以非 root 用户运行，卷权限在 README 说明。

```
/data/state.json        {current, history}：当前赛事 + 最多 12 期历史（单文件，整体原子写入）
/data/auth.json         管理员口令哈希、参数、authVersion
/data/secret            会话签名密钥（首次启动生成，0600）
/data/posters/manifest.json
/data/posters/<generation>/01.jpg … 12.jpg
/data/backups/          归档/清空前自动备份，保留最近 10 份
/data/.lock             单实例锁（pid）
```

`state.json` 把当前赛事和历史放在同一文件里，避免"归档成功但新建失败"这类跨文件半成品：

```json
{"schema": 2, "current": {…赛事对象…}, "history": [{…, "archivedAt": 0}]}
```

赛事对象：

```json
{
  "schema": 2,
  "id": "e-202603-<rand>",
  "title": "酒窝Snooker3月月赛",
  "month": 3,
  "phase": "draft | running | paused | finished",
  "side": "upper | lower",
  "demo": false,
  "createdAt": 0,
  "startAt": null,
  "windowStartAt": null,
  "pausedAt": null,
  "deadlineAt": null,
  "finishedAt": null,
  "participants": [
    {"id":"p1","index":1,"name":"","phone":"13800000000","slot":null,"source":null,"assignedAt":null}
  ],
  "logs": [{"at":0,"text":"…"}]
}
```

写入规则：

1. 所有变更由串行队列处理：在 `{current, history}` 的克隆上变更 → 全量校验 → 原子落盘 `state.json` → 成功后替换内存状态 → version + 1。当前赛事与历史的变更在同一次写入内完成。
2. 原子落盘：写 `state.json.tmp` → `fsync` → `rename` → `fsync` 目录。任一步失败即放弃本次变更，内存状态不变，接口返回错误。
3. 启动时若 `state.json` / `auth.json` 无法解析或校验失败：**拒绝启动并保留原文件**，日志给出明确提示；不自动修复、不覆盖。
4. 归档、淘汰历史、清空历史前，先复制 `state.json` 到 `/data/backups/state-<时间戳>.json`，仅保留最近 10 份。
5. `.lock` 存在且对应进程仍存活时拒绝启动；进程已不存在视为陈旧锁并清理；容器重启后的陈旧锁按 README 说明清理。

## 7. 规则核心（沿用现有实现）

`draw-core.js` 直接迁移现有已验证逻辑，不改变行为：

- `plan(n, side)`：33–64 人；保留全部奇数位；按 `PRIORITY` 顺序补 `n-32` 个偶数位；其余偶数位为轮空；1—32 上半区、33—64 下半区；奇数人数按 `side` 决定多出 1 人的半区。
- `randomInt` / `shuffle`：`crypto.getRandomValues` + 拒绝采样，Fisher–Yates。
- `draw`：从剩余有效签池随机取一个；同一人已有签位时幂等返回原签位。
- `settle`：截止时刻为未获签者分配剩余签位，来源标记 `auto`。
- `identify`：姓名精确匹配或手机尾号 4 位；冲突时要求补充另一项。
- `validState`：全量校验（手机号唯一且 11 位、index/slot 唯一、slot 必在有效签池、阶段与时间字段一致等）。
- `monthFromTitle` / `monthFor`：标题含"N月"时自动切换月份海报。

服务端执行、测试复用同一份文件，避免两套算法漂移。

## 8. 接口

约定：JSON 请求（海报上传除外）；所有 JSON 响应包含 `version`；变更接口返回最新状态或版本。错误统一为：

```json
{"error":{"code":"roster_locked","message":"抽签已开始，名单已锁定。"}}
```

### 8.1 公开接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/state` | 参赛者视角快照：赛事信息、阶段、服务端时间、截止时间、人数统计、签池预览、64 位首轮签表（只含姓名/空位/待抽）、当前身份（若 cookie 有效）。支持 `If-None-Match`，未变化返回 304 |
| POST | `/api/identify` | `{query, secondary}`；成功返回 `{id, displayName, phoneMasked, slot, source}` 并设置参赛者 cookie；冲突返回 409 + `duplicate`，未找到 404 |
| POST | `/api/identify/clear` | 清除参赛者 cookie（"不是本人"） |
| POST | `/api/draw` | 用 cookie 身份抽签；未登录 401；未开始 409 `not_started`；已停止 409 `paused`；已结束返回已有结果；同一人重复调用幂等 |
| GET | `/api/poster/:month` | 当月海报（1–12），按 manifest 读取，带 ETag |
| GET | `/healthz` | `{ok, version, phase}`，供容器健康检查 |

公开快照与海报**不含任何手机号**。

`/api/state` 的缓存语义：响应 `Cache-Control: private, no-cache`；`ETag` 由 `version` 与当前身份标识（personId、slot）共同生成，避免同一台手机切换身份后命中旧缓存。`/api/poster/:month` 的 ETag 由 generation 与文件元信息生成。

### 8.2 管理员接口（全部要求管理员 cookie）

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/admin/login` | `{password}`；成功设置 5 天 cookie |
| POST | `/api/admin/logout` | 清除 cookie |
| POST | `/api/admin/password` | `{current, new}`；改密后 authVersion + 1，清 cookie，要求重新登录 |
| GET | `/api/admin/state` | 管理视角快照：名单（含完整手机号）、操作记录、历史摘要、海报状态 |
| POST | `/api/admin/participants` | `{name, phone}` 添加 |
| PUT | `/api/admin/participants/:id` | 修改 |
| DELETE | `/api/admin/participants/:id` | 删除 |
| POST | `/api/admin/participants/bulk` | `{text}` 批量粘贴，整批校验失败不导入 |
| POST | `/api/admin/participants/delete` | `{ids}` 批量删除 |
| POST | `/api/admin/participants/demo` | 载入 42 人虚构演示名单 |
| PUT | `/api/admin/event` | `{title?, month?, side?}`，仅 draft 可改 |
| POST | `/api/admin/draw/start` | 校验人数与名单，锁定，开 10 分钟窗口 |
| POST | `/api/admin/draw/pause` | 暂停；保留已抽结果，暂停期间不补签 |
| POST | `/api/admin/draw/resume` | 重新计时 10 分钟，已抽结果不变 |
| POST | `/api/admin/draw/assign` | 立即为未获签者随机分配剩余签位并结束本期；进行中或已停止时可用 |
| POST | `/api/admin/event/new` | 归档当前（有名单才归档）并新建空白赛事 |
| GET | `/api/admin/history` | 历史摘要（最多 12 条） |
| GET | `/api/admin/history/:id` | 某期完整签表 |
| DELETE | `/api/admin/history/:id` | 删除某期 |
| DELETE | `/api/admin/history` | 清空历史 |
| GET | `/api/admin/export.csv` | 当前签表 CSV，不含手机号，防公式注入 |
| GET | `/api/admin/history/:id/export.csv` | 历史签表 CSV |
| GET | `/api/admin/posters` | 12 个月海报状态：尺寸、更新时间、来源 |
| PUT | `/api/admin/posters/:month` | 原始图片字节上传，`Content-Type` 为 image/jpeg、image/webp 或 image/png |
| POST | `/api/admin/posters/reset` | 恢复镜像内置的默认 12 张 |

管理员变更请求携带 `expectedVersion`；与当前版本不符返回 409 `stale`，前端提示刷新。多个管理员同时操作时，只有先到的一次生效。

## 9. 认证与会话

- 口令：scrypt（N=16384, r=8, p=1, keylen=64，16 字节随机盐），常量时间比较。`/data/auth.json` 只存哈希、盐、参数、版本、更新时间。镜像、代码、日志中都没有明文口令。新口令长度 8–128 字符，且不得与当前口令相同。
- 初始口令：环境变量 `ADMIN_INITIAL_PASSWORD`，未设置时用 `147abc`。只在该数据卷还没有 `auth.json` 时写入；之后环境变量不再覆盖。
- 会话 cookie：`jw_admin`，HttpOnly、SameSite=Lax、Path=/，`Max-Age` 5 天；内容为 `{role, iat, authVersion}` + HMAC-SHA256 签名，密钥来自 `/data/secret`（重启后会话仍有效）。
- 服务端校验：签名有效、未超 5 天、authVersion 与当前一致。改密使 authVersion + 1，所有设备立即失效。
- 登录限流：同一 IP 10 分钟内最多 5 次失败，超限 429 + `Retry-After`，成功即清零。限流状态在内存，重启清零。
- 重置口令：`docker exec <容器> node server/index.js reset-admin`（写回初始口令并递增 authVersion），或停止容器后删除 `/data/auth.json` 再启动。服务端检测 `auth.json` mtime 变化后重载版本，重置期间无需停机。
- 若以后接 TLS 反代：设置 `COOKIE_SECURE=1` 即启用 Secure；程序本身不处理证书。

## 10. 参赛者身份

- 核对接口接受姓名（完整匹配）或手机尾号 4 位；多人命中时要求补另一项（姓名 + 尾号组合）。
- 姓名比较只看中文部分（2026-12-28 调整）：字母、数字、空格和符号都不参与比较，因此名单里带让分等级的名字（如「张三 B」「李四 A+」）只需输入中文姓名；纯英文名字没有中文可比，仍按完整名字原样匹配。中文相同的不同选手会判为重复，需要补充尾号区分。
- 核对成功后设置 `jw_player` cookie：`{eventId, personId, iat}` 签名，HttpOnly、SameSite=Lax，7 天；赛事切换后 eventId 不匹配自动失效。
- 刷新页面直接显示自己的签位；"不是本人"调用清除接口。
- 抽签接口只认 cookie 里的 personId，不接受前端传 id；同一人重复点击返回同一结果。
- 已知限制（沿用现状，不扩大）：两人尾号相同且姓名都留空时无法唯一核对，界面提示联系管理员；身份不是认证，知情者可代抽，抽中即锁定，影响有限。
- 限流：核对接口每 IP 100 次/分钟；超限 429。抽签重复调用不重复分配。俱乐部内所有手机通常共用一个出口 IP，因此限额按"整场同时核对"（64 人 × 每人 1–2 次）设定，而不是按单个用户；它只用于阻挡批量枚举，不能当作身份认证。

## 11. 计时与自动补签

- 服务端是唯一时钟。`start` 设置 `windowStartAt = deadlineAt - 10min`；`resume` 以当前时刻重置 10 分钟；`pause` 冻结补签。
- 每秒检查：`phase === running && now >= deadlineAt` → 在串行队列内补签、校验、落盘、version + 1。
- 无需任何客户端在线；所有页面关闭也照常结算。
- 服务重启：读取 `current.json`；若仍在 running 且已过截止时间，启动后立即补签并落盘；未到点则继续倒数。
- 前端倒计时使用服务端返回的 `now` 校正本地时钟偏差；每 2 秒轮询一次状态，抽签/管理操作后立即刷新。
- 名单全部抽完时立即结束（不等到截止时间）。

## 12. 历史赛事（最多 12 期）

- "新建一期"：若当前有名单，先备份，再把当前赛事写入 `history` 数组并新建空白赛事；两者在同一次 `state.json` 写入内完成。历史超过 3 条时删除最旧的一条。
- 历史只读：管理后台可查看完整签表、导出 CSV、单条删除、全部清空。
- 空名单的当前赛事不归档。
- 历史保存完整赛事对象（含手机号，仅管理员接口可读）；公开接口永不返回历史。

## 13. 海报子系统

- 存储：`/data/posters/manifest.json` + 一个 generation 目录，固定 12 个文件名（`01`–`12`）。manifest 记录当前 generation、每月的文件名/扩展名、更新时间。任意时刻只存在一套完整海报。
- 默认海报：镜像内置 12 张 JPEG（构建前用 `tools/convert-posters.sh` 从现有 PNG 转出，单张目标 40–70KB）。首次启动且无 manifest 时复制为一个 seed generation。
- 上传：
  1. 管理后台"海报"页展示 12 个月槽位、缩略图、尺寸、更新时间。
  2. 选择图片后，浏览器用 canvas 居中裁切并缩放到 1000×350，导出 JPEG/WebP（质量 0.82），再以原始字节 PUT 到对应月份。
  3. 服务端限制单张 ≤1.5MB，按文件头判断 JPEG/WebP/PNG，不信任 Content-Type 与文件名；非管理员 401。
  4. 写入新 generation（复制其余 11 张 + 新图）→ 原子更新 manifest → 删除旧 generation。失败则保留旧 manifest 与旧图。
  5. 整套更新即逐月提交；允许只更新某个月。界面逐月显示成功/失败，可重试。
- 读取：参赛者与管理员都只请求当前月份的 `/api/poster/:month`；`ETag` 由 generation + 文件元信息生成，`Cache-Control: no-cache`，换图后立即生效。
- 不保留旧海报；`reset` 恢复默认 12 张。

## 14. 前端

### 参赛者页（`/`）

- 手机优先的单列布局：品牌头部 → 当月海报（按需加载）→ 赛事名称与阶段 → 服务端倒计时 → 身份核对表单 → 签位结果卡（球号样式，抽中动画，减少动画偏好时关闭）→ 首轮对阵公示 → 赛制说明。
- 对阵公示：上半区/下半区切换，全部/实赛筛选；每场显示两个签位号与姓名（未抽为"待抽签"，空位为"轮空"），随轮询更新。
- "不是本人"清除本机身份；空姓名选手提示用尾号。
- 不显示任何手机号；公示区不显示报名名单全表。

### 管理页（`/mgmt`）

- 未登录：只有口令输入框（含首次使用提示、登录失败提示、5 天免密说明），页面不含任何数据。
- 登录后四个视图：
  1. **管理**：名单录入（单个/批量/演示）、分页、编辑、删除、赛事名称/月份/半区设置、签池预览、开始/停止/重新开始、进度与操作记录。
  2. **对阵公示**：与参赛者相同的签表，另可复制文本、导出 CSV。
  3. **历史赛事**：最多 12 期，查看/导出/删除，清空历史。
  4. **海报**：12 个月替换、恢复默认、修改口令、退出登录。
- 桌面双栏、手机单列；沿用现有绿色与球号视觉语言。
- 使用系统衬线字体栈（Songti SC / STSong / Source Han Serif / serif），正文系统无衬线；不加载任何字体文件。

## 15. 性能与缓存

| 资源 | 目标 |
|---|---|
| 首屏 HTML + CSS + JS | ≤120KB 未压缩，≤40KB gzip/br |
| Logo | ≤100KB（显示尺寸 2 倍），带版本号长缓存 |
| 当月海报 | 40–70KB，仅当前月份请求 |
| 字体 | 0（系统字体） |
| 首屏总量 | ≤250KB，无外部域名请求 |
| 状态轮询 | 2 秒一次，带 ETag；未变化返回 304（约 200 字节） |
| 静态资源 | `?v=<版本>` + `Cache-Control: immutable, max-age=31536000`；HTML `no-cache` |
| 文本压缩 | 服务端按 `Accept-Encoding` 返回 br/gzip，结果按路径+mtime 缓存 |

## 16. 安全

- CSP：`default-src 'self'; img-src 'self' blob: data:; script-src 'self'; style-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`。页面无内联脚本/样式。
- 所有用户输入通过 `textContent` 渲染；CSV 对 `= + - @` 开头单元格加前导单引号。
- 变更接口要求 `X-JW-Request: 1` 头，并校验 `Origin`（存在时必须与 Host 同源）；配合 SameSite=Lax 防 CSRF。
- JSON 请求体 ≤64KB；海报 ≤1.5MB；拒绝非 JSON 变更请求。
- 静态资源白名单，禁止路径穿越；不提供目录列表。
- 日志只记录方法、路径、状态、耗时；不打印口令、手机号、cookie。
- 容器非 root、只读根文件系统（`/data` 卷可写），`/healthz` 不泄漏敏感信息。
- 公开接口与 CSV 永不含手机号；管理员名单接口才返回完整手机号。

## 17. 部署

`Dockerfile`：基于 `node:22-alpine`，复制 `server/`、`web/`、`package.json`；`USER node`；`EXPOSE 16161`；`ENTRYPOINT ["node","server/index.js"]`；`HEALTHCHECK` 调 `/healthz`。运行期零 npm 依赖。

`docker-compose.yml` 示例：

```yaml
services:
  jiuwo:
    image: jiuwo/snooker-draw:1
    ports: ["16161:16161"]
    environment:
      PORT: "16161"
      DATA_DIR: "/data"
      ADMIN_INITIAL_PASSWORD: "147abc"
      TZ: "Asia/Shanghai"
    volumes: ["jiuwo-data:/data"]
    restart: unless-stopped
```

环境变量：

| 变量 | 默认 | 说明 |
|---|---|---|
| `PORT` | 16161 | 监听端口（容器内 0.0.0.0） |
| `DATA_DIR` | /data | 数据卷路径 |
| `ADMIN_INITIAL_PASSWORD` | 147abc | 仅在无 auth.json 时生效 |
| `COOKIE_SECURE` | 0 | 接 HTTPS 反代时设 1 |
| `DRAW_DURATION_MS` | 600000 | 抽签窗口；仅供测试缩短，生产不要改 |
| `TZ` | Asia/Shanghai | 日志与"当前月" |

运维文档（README）包含：首次启动、修改/重置口令、数据卷备份与恢复（打包 `/data`）、升级镜像、端口映射、局域网访问、以后接 HTTPS 反代的做法、单实例限制。

## 18. 测试

全部使用 `node --test`，零第三方依赖；测试用临时 `DATA_DIR` 与随机端口。

- `core.test.js`：33–64 全人数签池（有效签数、空签数、32 个晋级者、上下半区与四个 1/4 区差 ≤1）；随机覆盖；截止补签；幂等抽签；校验函数对损坏数据返回 false。
- `engine.test.js`：串行变更与版本号；落盘失败时状态不变；重启后过期的 running 自动结算；历史归档与淘汰到 3 条；空名单不归档；备份保留上限。
- `api.test.js`：完整流程（录入 42 人 → 开始 → 两个"设备"分别核对和抽签 → 重复抽签返回同一签位 → 截止自动补签）；未登录访问管理接口 401；`/api/state` 与 CSV 不含手机号；冲突尾号返回 409；`expectedVersion` 过期返回 409；海报上传 magic bytes 校验与整套替换；ETag/304。
- `auth.test.js`：初始口令、改密后旧口令失效、authVersion 使会话失效、5 天有效期（测试用短 TTL）、登录限流。
- 容器验收（需在有 Docker 的环境执行）：`docker build`、`docker compose up`、`/healthz`、重启后数据与改过的口令仍在、卷备份恢复。

本开发机没有 Docker，容器脚本只能静态检查 + 本地 `node server/index.js` 运行验证；最终镜像构建由用户在装有 Docker 的机器上执行。

## 19. 验收清单

1. 手机访问 `http://<host>:16161/` 得到参赛者页面；访问 `/mgmt` 只有登录框。
2. 初始口令 `147abc` 可登录；改密后旧口令失效、新口令可用；重启容器后新口令仍有效。
3. 管理员登录后关闭浏览器再打开，5 天内免密；改密后所有会话立即失效并要求重新登录。
4. 两个不同手机完成"核对 → 抽签 → 看到自己的签位"；刷新后不用重新核对；看到完整首轮对阵，且页面/接口中无手机号。
5. 关闭所有页面，10 分钟后重新打开：未抽签者已被服务端自动分配，签位唯一且落在有效签池。
6. 连续新建 13 期，历史赛事只剩最近 12 期；历史可查看/导出/删除；"新建一期"不丢当前结果。
7. 上传 12 张新海报后，参赛者页当月海报立即更新；`/data/posters` 下仍只有一套 12 张；可恢复默认。
8. 首屏开发工具实测 ≤250KB，无任何外部域名请求。
9. 容器重启后当前赛事、历史、口令、海报全部保留；`/healthz` 正常。
10. `node --test` 全部通过。
</content>
