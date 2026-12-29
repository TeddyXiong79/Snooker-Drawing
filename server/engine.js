import fs from 'node:fs';
import path from 'node:path';
import { backupFile, readJson, writeJsonAtomic } from './persistence.js';
import * as C from './draw-core.js';

// 历史赛事最多保留的期数，超出后自动淘汰最旧的一期。
export const HISTORY_LIMIT = 12;

export class StaleVersionError extends Error {
  constructor() {
    super('状态已变化，请刷新后重试');
    this.code = 'stale';
    this.status = 409;
  }
}

export class StateError extends Error {
  constructor(message) {
    super(message);
    this.code = 'invalid';
    this.status = 500;
  }
}

export function createEngine({ dataDir, durationMs = C.DRAW_DURATION_MS, now = () => Date.now() }) {
  const stateFile = path.join(dataDir, 'state.json');
  const backupDir = path.join(dataDir, 'backups');
  let data = { schema: 2, current: null, history: [] };
  let revision = 0;

  function assumeValid(loaded) {
    return Boolean(loaded && loaded.schema === 2 && loaded.current && C.validState(loaded.current)
      && Array.isArray(loaded.history) && loaded.history.every((h) => C.validState(h)));
  }

  function boot() {
    fs.mkdirSync(dataDir, { recursive: true });
    if (fs.existsSync(stateFile)) {
      let loaded;
      try {
        loaded = readJson(stateFile);
      } catch (_) {
        throw new Error('state.json 无法解析。为避免覆盖，已停止启动；请恢复备份或人工检查该文件。');
      }
      if (!assumeValid(loaded)) {
        throw new Error('state.json 校验未通过。为避免覆盖，已停止启动；请恢复备份或人工检查该文件。');
      }
      data = loaded;
      let dirty = false;
      const trimmed = data.history.slice().sort((a, b) => (b.archivedAt || 0) - (a.archivedAt || 0)).slice(0, HISTORY_LIMIT);
      if (trimmed.length !== data.history.length) { data.history = trimmed; dirty = true; }
      if (data.current.phase === 'running' && now() >= data.current.deadlineAt) {
        C.settle(data.current, now());
        dirty = true;
      }
      if (dirty) writeJsonAtomic(stateFile, data);
    } else {
      data = { schema: 2, current: C.fresh(now()), history: [] };
      writeJsonAtomic(stateFile, data);
    }
    revision = 0;
    return structuredClone(data);
  }

  function run(operation, { expectedVersion } = {}) {
    if (expectedVersion !== undefined && expectedVersion !== revision) throw new StaleVersionError();
    const next = structuredClone(data);
    const ctx = {
      now,
      durationMs,
      backup: () => {
        if (fs.existsSync(stateFile)) backupFile(stateFile, backupDir, 'state');
      },
    };
    const result = operation(next.current, next.history, ctx);
    if (!C.validState(next.current)) throw new StateError('数据校验未通过，操作未保存');
    if (next.history.some((h) => !C.validState(h))) throw new StateError('历史数据校验未通过，操作未保存');
    next.history = next.history.slice().sort((a, b) => (b.archivedAt || 0) - (a.archivedAt || 0)).slice(0, HISTORY_LIMIT);
    writeJsonAtomic(stateFile, next);
    data = next;
    revision += 1;
    return result;
  }

  function read() {
    return structuredClone(data.current);
  }

  function historySummaries() {
    return data.history.map((h) => ({
      id: h.id,
      title: h.title,
      month: h.month,
      phase: h.phase,
      participants: h.participants.length,
      drawn: h.participants.filter((p) => p.slot !== null).length,
      finishedAt: h.finishedAt,
      archivedAt: h.archivedAt ?? null,
    }));
  }

  function sharedFor(current) {
    const count = current.participants.length;
    const real = count >= C.MIN_PLAYERS;
    // 人数不足时用最低人数的签表作为示意，不再使用 42 人的示意。
    const p = C.plan(real ? count : C.MIN_PLAYERS, current.side);
    const halfSize = p.slots / 2;
    const bySlot = new Map();
    for (const person of current.participants) if (person.slot !== null) bySlot.set(person.slot, person);
    const board = Array.from({ length: p.slots }, (_, i) => {
      const slot = i + 1;
      const person = bySlot.get(slot);
      const bye = p.empty.includes(slot);
      return {
        slot,
        half: slot <= halfSize ? 'upper' : 'lower',
        name: person ? C.displayName(person) : null,
        bye,
        pending: !person && !bye,
      };
    });
    return {
      plan: {
        n: p.n,
        preview: !real,
        slots: p.slots,
        firstRound: p.firstRound,
        kept: p.kept,
        empty: p.empty,
        games: p.games,
        total: p.total,
        upper: p.upper,
        lower: p.lower,
      },
      counts: {
        total: current.participants.length,
        drawn: current.participants.filter((x) => x.slot !== null).length,
        auto: current.participants.filter((x) => x.source === 'auto').length,
      },
      board,
    };
  }

  function shared() {
    return { version: revision, now: now(), ...sharedFor(data.current) };
  }

  function describe(event) {
    return { event: structuredClone(event), ...sharedFor(event) };
  }

  function publicEvent(current) {
    return {
      id: current.id,
      title: current.title,
      month: current.month,
      phase: current.phase,
      side: current.side,
      demo: current.demo,
      startAt: current.startAt,
      windowStartAt: current.windowStartAt,
      pausedAt: current.pausedAt,
      deadlineAt: current.deadlineAt,
      finishedAt: current.finishedAt,
    };
  }

  function snapshot(scope, { identity = null } = {}) {
    const base = shared();
    if (scope === 'admin') {
      return {
        ...base,
        event: structuredClone(data.current),
        history: historySummaries(),
      };
    }
    const person = identity ? data.current.participants.find((p) => p.id === identity) : null;
    return {
      ...base,
      event: publicEvent(data.current),
      me: person ? {
        id: person.id,
        displayName: C.displayName(person),
        phoneMasked: `${person.phone.slice(0, 3)}****${person.phone.slice(-4)}`,
        slot: person.slot,
        source: person.source,
        assignedAt: person.assignedAt,
        // 抽到签位后才显示彩色的斯诺克球；未抽签时为 null。
        ball: person.slot !== null ? C.ballFor(data.current.id, person.id) : null,
      } : null,
    };
  }

  function tick(at = now()) {
    if (data.current.phase !== 'running' || at < data.current.deadlineAt) return false;
    run((state) => C.settle(state, at));
    return true;
  }

  function identify(query, secondary = '') {
    return C.identify(data.current.participants, query, secondary).map((p) => structuredClone(p));
  }

  function draw(personId, at = now()) {
    return structuredClone(run((state) => C.draw(state, personId, at)));
  }

  function historyEvent(id) {
    const found = data.history.find((h) => h.id === id);
    return found ? structuredClone(found) : null;
  }

  return {
    boot,
    run,
    read,
    snapshot,
    tick,
    identify,
    draw,
    describe,
    historyEvent,
    get version() { return revision; },
    get eventId() { return data.current.id; },
    get history() { return historySummaries(); },
    get durationMs() { return durationMs; },
  };
}
