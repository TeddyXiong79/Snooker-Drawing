// Pure draw rules, shared by the server and the tests.
// No DOM, no storage: every function takes and returns plain data.

export const DRAW_DURATION_MS = 10 * 60 * 1000;

export const PRIORITY = Object.freeze([
  2, 34, 18, 50, 10, 42, 30, 62, 22, 54, 6, 38, 14, 46, 26, 58,
  4, 36, 20, 52, 12, 44, 32, 64, 24, 56, 8, 40, 16, 48, 28, 60,
]);

function fail(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

// 参赛人数下限。16—32 人使用 32 个签位的签表，33—64 人使用 64 个签位的签表。
export const MIN_PLAYERS = 16;

// 使用 32 个签位时，配对槽位（每个槽位是一对相邻签位）的选取顺序。
// 槽位 1 占签位 1—2，槽位 2 占签位 3—4，以此类推。这个顺序按"上半区/下半区交替、
// 各半区内按 1/4 区轮转"排列：无论选用前几个槽位，上下半区的场次差都不超过 1。
// 配对模型下每个 1/4 区的人数必为偶数，某些人数（如 20 人）的 1/4 区人数差会到 2，
// 这是"尽力配对"与"1/4 区均衡"不能同时满足时的取舍——以上下半区均衡优先。
const SLOT_PRIORITY_32 = Object.freeze(PRIORITY.filter((v) => v <= 32).map((v) => v / 2));
// 上、下半区各自的槽位顺序（32 签表共 16 个槽位，上半区是槽位 1—8，下半区是槽位 9—16）。
const SLOT_ORDER_32 = Object.freeze({
  upper: Object.freeze(SLOT_PRIORITY_32.filter((s) => s <= 8)),
  lower: Object.freeze(SLOT_PRIORITY_32.filter((s) => s > 8)),
});

// 某个参赛人数对应的签表大小。
export function bracketSize(n) {
  return n <= 32 ? 32 : 64;
}

export function plan(n, side = 'upper') {
  if (!Number.isInteger(n) || n < MIN_PLAYERS || n > 64) throw fail('bad_count', `人数必须是 ${MIN_PLAYERS}–64 之间的整数`);
  if (side !== 'upper' && side !== 'lower') throw fail('bad_side', '半区设置不正确');
  const slots = bracketSize(n);
  const halfSize = slots / 2;
  const all = Array.from({ length: slots }, (_, i) => i + 1);

  let kept;
  let empty;
  let matches;
  let games;

  if (slots === 32) {
    // 16—32 人：没有附加赛，尽力配对避免轮空——先排满 floor(n/2) 场，再把无法配对的人
    // 作为单人轮空位放进人数较少的半区，使上下半区的人数与场次差都不超过 1。
    // 唯一的例外：偶数人数而配对数为奇数（如 18 人 9 场）无法平分到两个半区，
    // 此时少排 1 场、改用 2 个单人轮空位。
    const upperOrder = SLOT_ORDER_32.upper;
    const lowerOrder = SLOT_ORDER_32.lower;
    const games0 = Math.floor(n / 2);
    games = n % 2 === 0 && games0 % 2 === 1 ? games0 - 1 : games0;
    const singles = n - games * 2; // 单人轮空的人数：0、1 或 2
    const gamesUp = side === 'upper' ? Math.ceil(games / 2) : Math.floor(games / 2);
    const gamesLo = games - gamesUp;
    // 单人轮空位放进人数较少的半区；人数相同时对半分
    let singlesUp;
    let singlesLo;
    if (gamesUp * 2 > gamesLo * 2) {
      singlesLo = Math.ceil(singles / 2);
      singlesUp = singles - singlesLo;
    } else {
      singlesUp = Math.ceil(singles / 2);
      singlesLo = singles - singlesUp;
    }
    const pairSlots = new Set([...upperOrder.slice(0, gamesUp), ...lowerOrder.slice(0, gamesLo)]);
    const singleSlots = new Set([
      ...upperOrder.slice(gamesUp, gamesUp + singlesUp),
      ...lowerOrder.slice(gamesLo, gamesLo + singlesLo),
    ]);
    const active = new Set();
    for (const slot of pairSlots) {
      active.add(slot * 2 - 1);
      active.add(slot * 2);
    }
    for (const slot of singleSlots) active.add(slot * 2 - 1);
    kept = all.filter((v) => active.has(v));
    empty = all.filter((v) => !active.has(v));
    matches = Array.from({ length: slots / 2 }, (_, i) => {
      const a = i * 2 + 1;
      const b = a + 1;
      return { a, b, playing: pairSlots.has(i + 1), half: a <= halfSize ? 'upper' : 'lower', number: i + 1 };
    });
  } else {
    // 33—64 人：64 个签位。奇数位全部保留，再按均衡顺序补入偶数位。
    const base = slots / 2;
    const inUpper = (v) => v <= halfSize;
    let extra = PRIORITY.slice(0, n - base);
    const upperExtra = extra.filter(inUpper).length;
    const lowerExtra = extra.length - upperExtra;
    // 偶数人数时上下半区本来就相等。奇数人数时多出 1 人，让这 1 人落在管理员选择的那一半区
    //（新的赛事固定选上半区；这里按传入设置计算，是为了兼容以前保存过"下半区"的历史赛事）：
    // 如果按默认顺序它落在另一半区，就把补入的偶数位整体镜像到对面（镜像后各区仍然均衡）。
    const flip = (side === 'upper' && lowerExtra > upperExtra) || (side === 'lower' && upperExtra > lowerExtra);
    if (flip) extra = extra.map((v) => (inUpper(v) ? v + halfSize : v - halfSize));
    const active = new Set(Array.from({ length: base }, (_, i) => i * 2 + 1).concat(extra));
    kept = all.filter((v) => active.has(v));
    empty = all.filter((v) => !active.has(v));
    matches = Array.from({ length: slots / 2 }, (_, i) => {
      const a = i * 2 + 1;
      const b = a + 1;
      return { a, b, playing: active.has(b), half: a <= halfSize ? 'upper' : 'lower', number: i + 1 };
    });
    games = n - base;
  }

  const half = (which) => ({
    players: kept.filter((v) => (which === 'upper' ? v <= halfSize : v > halfSize)).length,
    games: matches.filter((m) => m.half === which && m.playing).length,
    empty: empty.filter((v) => (which === 'upper' ? v <= halfSize : v > halfSize)),
  });
  // 首轮的名称：64 签表的首轮是附加赛（64 进 32）；32 签表没有附加赛，首轮就是正赛（32 进 16）。
  const firstRound = slots === 64
    ? { name: '附加赛', detail: '64 进 32', byeName: '正赛', byeDetail: '32 进 16' }
    : { name: '正赛', detail: '32 进 16', byeName: '轮空', byeDetail: '直接进入 16 强' };
  return { n, side, slots, kept, empty, matches, games, total: n - 1, upper: half('upper'), lower: half('lower'), firstRound };
}

export function normalizePhone(raw) {
  return String(raw || '')
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 65248))
    .replace(/[\s()-]/g, '')
    .replace(/^(?:\+86|0086)/, '');
}

// requireName 为 false 时只校验手机号：用于开始抽签时复核已保存的名单，
// 以免旧数据里个别没有姓名的选手导致无法开始。
export function normalizeRows(rows, existing = [], { requireName = true } = {}) {
  if (!Array.isArray(rows) || !rows.length) throw fail('empty_rows', '请填写要添加的参赛者');
  if (rows.length + existing.length > 64) throw fail('too_many', '最多 64 人，本次添加会超过人数上限');
  // 记住每个手机号最早出现在哪一行、是谁，重复时能直接指出冲突对象。
  const seen = new Map(existing.map((p) => [p.phone, p.name]));
  return rows.map((row, i) => {
    const phone = normalizePhone(row.phone);
    if (!phone) throw fail('phone_empty', `第${i + 1}行：手机号未填写`);
    if (!/^\d{11}$/.test(phone)) throw fail('phone_bad', `第${i + 1}行：请填写 11 位手机号`);
    if (seen.has(phone)) {
      const other = seen.get(phone);
      const who = other ? `「${other}」` : '已录入的参赛者';
      throw fail('phone_dup', `第${i + 1}行：手机号 ${phone} 与${who}重复，请核对名单`);
    }
    const name = String(row.name || '').trim().slice(0, 40);
    if (requireName && !name) throw fail('name_empty', `第${i + 1}行：姓名未填写`);
    seen.set(phone, name);
    return { name, phone };
  });
}

export function parseBulk(text) {
  const rows = String(text)
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((line) => {
      const match = line.match(/^(.*?)\s*[,，;；\t ]+([+\d０-９][\d０-９ ()+-]*)$/);
      return match ? { name: match[1].trim(), phone: match[2] } : { name: '', phone: line };
    });
  if (!rows.length) throw fail('empty_rows', '请先粘贴名单');
  return rows;
}

export function randomInt(max) {
  if (!Number.isInteger(max) || max < 1) throw fail('no_slots', '没有剩余签位');
  if (!globalThis.crypto || typeof globalThis.crypto.getRandomValues !== 'function') {
    throw fail('no_crypto', '当前环境不支持安全随机数');
  }
  const limit = Math.floor(4294967296 / max) * max;
  const data = new Uint32Array(1);
  do {
    globalThis.crypto.getRandomValues(data);
  } while (data[0] >= limit);
  return data[0] % max;
}

export function shuffle(items, rng = randomInt) {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = rng(i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export function monthFromTitle(title) {
  const match = String(title).match(/(?:^|[^\d])(0?[1-9]|1[0-2])\s*月/);
  return match ? Number(match[1]) : null;
}

export function monthFor(state) {
  if (state.month === 0) return 0; // 显式选择的“空”：不按月份推断
  if (state.month >= 1 && state.month <= 12) return state.month;
  return monthFromTitle(state.title) || monthNow(state.createdAt ?? Date.now());
}

// 月份一律按北京时间计算，容器时区设错也不会在月初跨错月份。
const SHANGHAI_MONTH = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Shanghai', month: 'numeric' });

export function monthNow(now = Date.now()) {
  return Number(SHANGHAI_MONTH.format(now));
}

export function fresh(now = Date.now()) {
  // 新赛事默认不关联月份（“空”海报），标题使用俱乐部默认名。
  return {
    schema: 2,
    id: `e-${now}-${randomInt(1e9)}`,
    title: '成都Snooker赛事',
    month: 0,
    phase: 'draft',
    side: 'upper',
    demo: false,
    createdAt: now,
    startAt: null,
    windowStartAt: null,
    pausedAt: null,
    deadlineAt: null,
    finishedAt: null,
    participants: [],
    logs: [],
  };
}

export function displayName(person) {
  return person.name || `选手${String(person.index).padStart(2, '0')}`;
}

export function log(state, text, now) {
  state.logs.push({ at: now, text });
  if (state.logs.length > 1000) state.logs.splice(0, state.logs.length - 1000);
}

export function addRows(state, rows, now = Date.now()) {
  if (state.phase !== 'draft') throw fail('roster_locked', '抽签已开始，名单已锁定');
  const normalized = normalizeRows(rows, state.participants);
  const startIndex = Math.max(0, ...state.participants.map((p) => p.index)) + 1;
  normalized.forEach((row, offset) => {
    const index = startIndex + offset;
    state.participants.push({ ...row, id: `${state.id}-p${index}`, index, slot: null, source: null, assignedAt: null });
  });
  log(state, `添加${normalized.length}位参赛者（仅校验手机号）`, now);
}

export function editRow(state, id, row, now = Date.now()) {
  if (state.phase !== 'draft') throw fail('roster_locked', '抽签已开始，名单已锁定');
  const person = state.participants.find((p) => p.id === id);
  if (!person) throw fail('not_found', '该参赛者已不存在');
  const normalized = normalizeRows([row], state.participants.filter((p) => p.id !== id))[0];
  Object.assign(person, normalized);
  log(state, '修改参赛者资料', now);
}

export function removeRows(state, ids, now = Date.now()) {
  if (state.phase !== 'draft') throw fail('roster_locked', '抽签开始后名单已锁定，停止期间也不能删除');
  const selected = new Set(ids);
  if (!selected.size) throw fail('empty_selection', '请先勾选需要删除的参赛者');
  if ([...selected].some((id) => !state.participants.some((p) => p.id === id))) {
    throw fail('stale_selection', '名单已变化，请重新勾选确认');
  }
  state.participants = state.participants.filter((p) => !selected.has(p.id));
  log(state, `删除${selected.size}位未开始抽签的参赛者`, now);
  return selected.size;
}

export function start(state, now = Date.now(), durationMs = DRAW_DURATION_MS) {
  if (state.phase !== 'draft') throw fail('already_started', '本期抽签已经开始');
  plan(state.participants.length, state.side);
  normalizeRows(state.participants, [], { requireName: false });
  state.phase = 'running';
  state.startAt = now;
  state.windowStartAt = now;
  state.pausedAt = null;
  state.deadlineAt = now + durationMs;
  state.finishedAt = null;
  log(state, `开始抽签：${state.participants.length}人，名单和签池已锁定`, now);
}

export function available(state) {
  const occupied = new Set(state.participants.filter((p) => p.slot !== null).map((p) => p.slot));
  return plan(state.participants.length, state.side).kept.filter((v) => !occupied.has(v));
}

function finalizeIfFull(state, now) {
  if (state.phase === 'running' && state.participants.every((p) => p.slot !== null)) {
    state.phase = 'finished';
    state.finishedAt = now;
    log(state, '全部签位已确定，抽签结束', now);
  }
}

export function settle(state, now = Date.now(), rng = randomInt) {
  if (state.phase !== 'running' || now < state.deadlineAt) return false;
  const remainingPeople = state.participants.filter((p) => p.slot === null);
  const slots = shuffle(available(state), rng);
  if (remainingPeople.length !== slots.length) throw fail('inconsistent', '名单与签位数量不一致，已停止分配');
  remainingPeople.forEach((p, i) => {
    p.slot = slots[i];
    p.source = 'auto';
    p.assignedAt = now;
  });
  log(state, `截止补签：为${remainingPeople.length}位未获签选手随机分配`, now);
  finalizeIfFull(state, now);
  return true;
}

export function draw(state, personId, now = Date.now(), rng = randomInt) {
  settle(state, now, rng);
  const person = state.participants.find((p) => p.id === personId);
  if (!person) throw fail('not_found', '未找到该参赛者');
  if (person.slot !== null) return person;
  if (state.phase !== 'running') {
    throw fail(
      state.phase === 'draft' ? 'not_started' : state.phase === 'paused' ? 'paused' : 'finished',
      state.phase === 'draft' ? '请等待管理员开始抽签' : state.phase === 'paused' ? '管理员已停止抽签，请等待重新开始' : '抽签已结束',
    );
  }
  const pool = available(state);
  person.slot = pool[rng(pool.length)];
  person.source = 'manual';
  person.assignedAt = now;
  log(state, `${displayName(person)}主动抽到${person.slot}号签`, now);
  finalizeIfFull(state, now);
  return person;
}

export function pause(state, now = Date.now()) {
  settle(state, now);
  if (state.phase === 'finished' || state.phase === 'paused') return false;
  if (state.phase !== 'running') throw fail('not_started', '尚未开始抽签，无需停止');
  state.phase = 'paused';
  state.pausedAt = now;
  log(state, '管理员停止抽签，保留已抽结果，暂停自动补签', now);
  return true;
}

export function resume(state, now = Date.now(), durationMs = DRAW_DURATION_MS) {
  if (state.phase !== 'paused') throw fail('not_paused', '只有已停止的抽签可以重新开始');
  state.phase = 'running';
  state.pausedAt = null;
  state.windowStartAt = now;
  state.deadlineAt = now + durationMs;
  log(state, '管理员重新开始抽签，重新计时10分钟，已抽结果保持不变', now);
}

// 管理员不等倒计时结束，立刻为所有未获签选手随机分配剩余签位；效果等同于到点补签。
// 抽签进行中或已停止时都可以执行，执行后本期抽签结束。
export function assignNow(state, now = Date.now(), rng = randomInt) {
  if (state.phase !== 'running' && state.phase !== 'paused') {
    throw fail(state.phase === 'draft' ? 'not_started' : 'finished', state.phase === 'draft' ? '尚未开始抽签' : '抽签已结束');
  }
  const remainingPeople = state.participants.filter((p) => p.slot === null);
  const slots = shuffle(available(state), rng);
  if (remainingPeople.length !== slots.length) throw fail('inconsistent', '名单与签位数量不一致，已停止分配');
  remainingPeople.forEach((p, i) => {
    p.slot = slots[i];
    p.source = 'auto';
    p.assignedAt = now;
  });
  state.phase = 'finished';
  state.finishedAt = now;
  log(state, `管理员立即分配：为${remainingPeople.length}位未获签选手随机分配`, now);
  return remainingPeople.length;
}

export function identify(people, query, secondary = '') {
  const q = String(query || '').trim();
  const second = String(secondary || '').trim();
  if (!q) return [];
  const match = (p, value) => sameName(p.name, value) || (/^\d{4}$/.test(value) && p.phone.endsWith(value));
  return people
    .filter((p) => match(p, q))
    .filter((p) => !second || (
      (sameName(p.name, q) && /^\d{4}$/.test(second) && p.phone.endsWith(second))
      || (/^\d{4}$/.test(q) && p.phone.endsWith(q) && sameName(p.name, second))
    ));
}

// 姓名核对只比较名字里的中文：字母、数字、空格和符号都不参与比较。
// 俱乐部名单里名字后面常带让分等级，例如「张三 B」「李四 A+」「王五 S++」，
// 参赛者只需要输入「张三」「李四」「王五」即可核对。
// 纯英文名字没有中文可比，仍按完整名字原样匹配。
const NOT_CHINESE = /[^\p{Script=Han}]/gu;

export function nameKey(value) {
  return String(value ?? '').replace(NOT_CHINESE, '');
}

export function sameName(name, value) {
  if (!name || !value) return false;
  if (name === value) return true;
  const key = nameKey(name);
  return key.length > 0 && key === nameKey(value);
}

// 参赛者签位卡上显示的斯诺克球颜色，共七种。
export const BALL_COLOURS = Object.freeze(['red', 'yellow', 'green', 'brown', 'blue', 'pink', 'black']);

// 球色由赛事编号和选手编号计算得出：同一位选手在同一期里颜色固定不变，
// 刷新页面、更换手机都不会变，因此不需要额外保存。
export function ballFor(eventId, personId) {
  const text = `${eventId}:${personId}`;
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return BALL_COLOURS[hash % BALL_COLOURS.length];
}

const finite = (v) => Number.isFinite(v);

export function validState(s) {
  if (!s || s.schema !== 2 || typeof s.id !== 'string' || typeof s.title !== 'string') return false;
  if (!['draft', 'running', 'paused', 'finished'].includes(s.phase)) return false;
  if (s.side !== 'upper' && s.side !== 'lower') return false;
  if (typeof s.demo !== 'boolean') return false;
  if (!Number.isInteger(s.month) || s.month < 0 || s.month > 12) return false;
  if (typeof s.createdAt !== 'number' || !finite(s.createdAt)) return false;
  if (!Array.isArray(s.participants) || s.participants.length > 64) return false;
  if (!Array.isArray(s.logs)) return false;
  if (!s.logs.every((x) => x && typeof x.text === 'string' && finite(x.at))) return false;

  const phones = new Set();
  const ids = new Set();
  const indexes = new Set();
  const slots = new Set();
  for (const p of s.participants) {
    if (!p || typeof p.id !== 'string' || typeof p.name !== 'string' || !p.id) return false;
    if (p.name.length > 40) return false;
    if (typeof p.phone !== 'string' || !/^\d{11}$/.test(p.phone)) return false;
    if (!Number.isInteger(p.index) || p.index < 1) return false;
    if (phones.has(p.phone) || ids.has(p.id) || indexes.has(p.index)) return false;
    phones.add(p.phone); ids.add(p.id); indexes.add(p.index);
    if (p.slot === null) {
      if (p.source !== null || p.assignedAt !== null) return false;
    } else {
      if (!Number.isInteger(p.slot) || p.slot < 1 || p.slot > 64 || slots.has(p.slot)) return false;
      if (!['manual', 'auto'].includes(p.source) || !finite(p.assignedAt)) return false;
      slots.add(p.slot);
    }
  }

  const timeNull = s.startAt === null && s.windowStartAt === null && s.pausedAt === null
    && s.deadlineAt === null && s.finishedAt === null;
  if (s.phase === 'draft') {
    return slots.size === 0 && timeNull && s.participants.length <= 64;
  }

  if (s.participants.length < MIN_PLAYERS) return false;
  if (!finite(s.startAt) || !finite(s.windowStartAt) || !finite(s.deadlineAt)) return false;
  if (s.deadlineAt <= s.startAt || s.windowStartAt < s.startAt) return false;
  const kept = new Set(plan(s.participants.length, s.side).kept);
  if ([...slots].some((v) => !kept.has(v))) return false;

  if (s.phase === 'running') {
    if (s.pausedAt !== null || s.finishedAt !== null) return false;
    return slots.size < s.participants.length;
  }
  if (s.phase === 'paused') {
    if (!finite(s.pausedAt) || s.pausedAt < s.startAt || s.pausedAt > s.deadlineAt) return false;
    if (s.finishedAt !== null) return false;
    return slots.size < s.participants.length;
  }
  if (!finite(s.finishedAt) || s.finishedAt < s.startAt) return false;
  return slots.size === s.participants.length;
}
