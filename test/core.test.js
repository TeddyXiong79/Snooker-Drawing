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
      assert.equal(p.slots, 64);
      assert.equal(p.firstRound.name, '附加赛');
    }
  }
});

test('16–32 人：没有附加赛，尽力配对避免轮空，分布均衡', () => {
  for (let n = 16; n <= 32; n++) {
    const p = C.plan(n, 'upper');
    assert.equal(p.slots, 32, `n=${n}`);
    assert.equal(p.kept.length, n);
    assert.equal(new Set(p.kept).size, n);
    assert.ok(p.kept.every((v) => v >= 1 && v <= 32));
    assert.equal(p.empty.length, 32 - n, '轮空签位个数');
    assert.equal(p.matches.length, 16);
    // 场次：尽量排满 floor(n/2) 场；仅偶数人数且配对数为奇数时少排 1 场以平衡半区
    const games0 = Math.floor(n / 2);
    const expectedGames = n % 2 === 0 && games0 % 2 === 1 ? games0 - 1 : games0;
    assert.equal(p.games, expectedGames, `n=${n} 首轮比赛场次`);
    assert.equal(p.total, n - 1);
    // 打比赛的场次两人都在；其余有人但对手轮空的场次 = 单人轮空的人数
    assert.equal(p.matches.filter((m) => m.playing).length, expectedGames);
    const single = p.matches.filter((m) => !m.playing && p.kept.includes(m.a));
    assert.equal(single.length, n - expectedGames * 2, `n=${n} 单人轮空的人数`);
    assert.equal(p.matches.reduce((a, m) => a + (m.playing ? 2 : p.kept.includes(m.a) ? 1 : 0), 0), n, `n=${n} 人数守恒`);
    assert.equal(p.firstRound.name, '正赛');
    assert.equal(p.firstRound.detail, '32 进 16');
    // 上下半区的人数和比赛场次均衡（用户要求的均衡范围）；1/4 区在配对模型下尽力接近，
    // 但人数为偶数的 1/4 区无法在 20 这类人数下做到差 ≤1，因此不做硬性断言。
    assert.ok(Math.abs(p.upper.players - p.lower.players) <= 1, `半区人数 n=${n} ${p.upper.players}/${p.lower.players}`);
    assert.ok(Math.abs(p.upper.games - p.lower.games) <= 1, `半区场次 n=${n} ${p.upper.games}/${p.lower.games}`);
  }
  // 尽力配对：除必要的轮空者外全部两两配对；16 与 32 人无人轮空
  for (let n = 16; n <= 32; n++) {
    const p = C.plan(n, 'upper');
    assert.equal(p.matches.filter((m) => m.playing).length * 2 + (n - p.games * 2), n, `n=${n} 除轮空者外全部配对`);
  }
  assert.equal(C.plan(16, 'upper').games, 8);
  assert.equal(C.plan(32, 'upper').games, 16);
  assert.equal(C.plan(32, 'upper').empty.length, 0);
  // 奇数人数：多出的 1 人固定在上半区（在所有奇数人数下都成立）
  for (const n of [17, 19, 21, 23, 25, 27, 29, 31]) {
    const up = C.plan(n, 'upper');
    assert.equal(up.upper.players - up.lower.players, 1, `${n} 人上半区多 1 人 ${up.upper.players}/${up.lower.players}`);
    assert.ok(Math.abs(up.upper.games - up.lower.games) <= 1, `${n} 人上下半区场次均衡 ${up.upper.games}/${up.lower.games}`);
  }
  // 33–64 人仍保留奇数位模型，且奇数人数固定上半区多 1 人
  for (const n of [33, 35, 43, 51, 63]) {
    const up = C.plan(n, 'upper');
    assert.equal(up.upper.players - up.lower.players, 1, `${n} 人上半区多 1 人`);
    assert.equal(up.firstRound.name, '附加赛');
  }
  // 15 人及以下、65 人及以上不被接受
  assert.throws(() => C.plan(15), /16/);
  assert.throws(() => C.plan(65), /64/);
});

test('奇数人数的半区选项：64 签表兼容旧设置并保持均衡', () => {
  for (const n of [33, 35, 43, 51, 63]) {
    const up = C.plan(n, 'upper');
    const low = C.plan(n, 'lower');
    assert.equal(up.upper.players - up.lower.players, 1, `${n} 人选择上半区多 1 人`);
    assert.equal(low.lower.players - low.upper.players, 1, `${n} 人选择下半区多 1 人`);
    assert.ok(Math.abs(up.upper.games - up.lower.games) <= 1 && Math.abs(low.upper.games - low.lower.games) <= 1, `${n} 人上下半区场次均衡`);
    assert.deepEqual(low.kept.slice().sort((a, b) => a - b), up.kept.map((v) => (v <= up.slots / 2 ? v + up.slots / 2 : v - up.slots / 2)).sort((a, b) => a - b), `${n} 人两种设置互为镜像`);
    const quarterOf = (v) => Math.ceil(v / (up.slots / 4));
    const players = [1, 2, 3, 4].map((q) => up.kept.filter((v) => quarterOf(v) === q).length);
    assert.ok(Math.max(...players) - Math.min(...players) <= 1, `${n} 人四个 1/4 区人数均衡 ${players}`);
  }
  // 15 人及以下、65 人及以上不被接受
  assert.throws(() => C.plan(15), /16/);
  assert.throws(() => C.plan(65), /64/);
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

test('姓名和手机号都是必填项', () => {
  const s = C.fresh(1000);
  assert.throws(() => C.addRows(s, [{ name: '', phone: '13800000001' }]), /姓名未填写/);
  assert.throws(() => C.addRows(s, [{ name: '   ', phone: '13800000001' }]), /姓名未填写/);
  assert.throws(() => C.addRows(s, [{ name: '张三', phone: '' }]), /手机号未填写/);
  assert.equal(s.participants.length, 0, '校验不通过时不写入名单');
  C.addRows(s, [{ name: '张三', phone: '13800000001' }]);
  assert.equal(s.participants.length, 1);
  // 批量粘贴时只写了手机号、没有姓名的行会被拒绝，并指出是第几行
  const bulk = C.fresh(1000);
  const rows = C.parseBulk('张三 13800000001\n13800000002');
  assert.throws(() => C.addRows(bulk, rows), /第2行：姓名未填写/);
  // 旧数据里个别选手没有姓名时，仍然可以开始抽签
  const legacy = C.fresh(1000);
  legacy.participants.push(...Array.from({ length: 20 }, (_, i) => ({ name: '', phone: `1370000${String(1000 + i)}`, id: `x-p${i + 1}`, index: i + 1, slot: null, source: null, assignedAt: null })));
  assert.doesNotThrow(() => C.start(legacy, 2000));
});

test('截止自动补签并使用剩余有效签位', () => {
  const s = C.fresh(1000);
  C.addRows(s, Array.from({ length: 40 }, (_, i) => ({ name: `P${i + 1}`, phone: `1390000${String(1000 + i)}` })));
  C.start(s, 2000);
  C.draw(s, s.participants[0].id, 2001);
  assert.equal(C.settle(s, 2000 + C.DRAW_DURATION_MS), true);
  assert.equal(s.participants.filter((p) => p.slot !== null).length, 40);
  const kept = new Set(C.plan(40, 'upper').kept);
  assert.ok(s.participants.every((p) => kept.has(p.slot)));
});

test('月份按北京时间计算，不依赖进程时区', () => {
  const utcLateNight = Date.UTC(2026, 0, 31, 17, 30); // 北京时间 2 月 1 日 01:30
  assert.equal(C.monthNow(utcLateNight), 2);
  assert.equal(C.monthNow(Date.UTC(2026, 0, 31, 14, 30)), 1); // 北京时间 1 月 31 日 22:30
});

test('新赛事默认“成都Snooker赛事”、月份为空', () => {
  const s = C.fresh(1000);
  assert.equal(s.title, '成都Snooker赛事');
  assert.equal(s.month, 0);
  assert.ok(C.validState(s));
  // 月份为“空”时，monthFor 不按标题或创建时间推断
  assert.equal(C.monthFor(s), 0);
});

test('校验拒绝脏数据', () => {
  const s = C.fresh(1);
  C.addRows(s, [{ name: 'A', phone: '13800000001' }]);
  assert.ok(C.validState(s));
  const dirty = structuredClone(s);
  dirty.participants.push({ ...dirty.participants[0], id: 'p2', index: 2 });
  assert.equal(C.validState(dirty), false);
});

test('姓名核对只比较中文部分，字母不参与', () => {
  const people = [
    { name: '张三A', phone: '13800000001' },
    { name: '张三B', phone: '13800000002' },
    { name: 'Tony王', phone: '13800000003' },
    { name: 'Tony', phone: '13800000004' },
    { name: '李四', phone: '13800000005' },
    { name: '王五ａ', phone: '13800000006' },
    { name: '', phone: '13800000007' },
    { name: '陈明 B', phone: '13800000008' },
    { name: '周强 A+', phone: '13800000009' },
    { name: '吴刚 S++', phone: '13800000010' },
    { name: '赵六 A+', phone: '13800000011' },
    { name: '赵六 B', phone: '13800000012' },
  ].map((p, i) => ({ ...p, id: `p${i + 1}`, index: i + 1 }));
  const names = (query, secondary = '') => C.identify(people, query, secondary).map((p) => p.name);

  assert.deepEqual(names('陈明'), ['陈明 B'], '名字后面带空格和等级字母时，只输入中文姓名即可核对');
  assert.deepEqual(names('周强'), ['周强 A+'], '等级里的加号不参与比较');
  assert.deepEqual(names('吴刚'), ['吴刚 S++']);
  assert.deepEqual(names(' 陈明 '), ['陈明 B'], '输入前后多打空格不影响');
  assert.deepEqual(names('赵六'), ['赵六 A+', '赵六 B'], '中文相同、等级不同的两位选手算重复');
  assert.deepEqual(names('赵六', '0012'), ['赵六 B'], '补充尾号后可以区分');
  assert.deepEqual(names('张三'), ['张三A', '张三B'], '字母不同、中文相同的名字都算命中');
  assert.deepEqual(names('张三', '0002'), ['张三B'], '补充尾号后可以区分');
  assert.deepEqual(names('张三A', '0001'), ['张三A']);
  assert.deepEqual(names('王'), ['Tony王']);
  assert.deepEqual(names('王五'), ['王五ａ'], '全角字母同样不参与比较');
  assert.deepEqual(names('李四'), ['李四']);
  assert.deepEqual(names('Tony'), ['Tony'], '纯英文名字仍按完整名字匹配');
  assert.deepEqual(names('tony'), [], '纯英文名字区分大小写，与原来一致');
  assert.deepEqual(names('张'), [], '中文部分必须完全相同');
  assert.deepEqual(names('张三丰'), []);
  assert.deepEqual(names('0007'), [''], '空姓名的选手仍可以用尾号找到');
});

test('立即随机分配：进行中和已停止时都可执行，签位唯一且落在有效签池', () => {
  for (const paused of [false, true]) {
    const s = C.fresh(1000);
    C.addRows(s, Array.from({ length: 40 }, (_, i) => ({ name: `P${i + 1}`, phone: `1390000${String(1000 + i)}` })));
    C.start(s, 2000);
    const first = C.draw(s, s.participants[0].id, 2001);
    if (paused) C.pause(s, 2002);
    assert.equal(C.assignNow(s, 2003), 39);
    assert.equal(s.phase, 'finished');
    assert.equal(s.participants.filter((p) => p.slot !== null).length, 40);
    assert.equal(new Set(s.participants.map((p) => p.slot)).size, 40);
    const kept = new Set(C.plan(40, 'upper').kept);
    assert.ok(s.participants.every((p) => kept.has(p.slot)));
    assert.equal(s.participants[0].slot, first.slot, '已抽出的签位不变');
    assert.equal(s.participants[0].source, 'manual');
    assert.equal(s.participants.filter((p) => p.source === 'auto').length, 39);
    assert.equal(C.validState(s), true);
    assert.throws(() => C.assignNow(s, 2004), /已结束/);
  }
  const draft = C.fresh(1000);
  assert.throws(() => C.assignNow(draft, 1001), /尚未开始/);
});

test('球色：七种颜色之一，同一位选手在同一期里固定不变', () => {
  const event = 'e-1798000000000-123456';
  const seen = new Set();
  for (let i = 1; i <= 64; i++) {
    const personId = `${event}-p${i}`;
    const colour = C.ballFor(event, personId);
    assert.ok(C.BALL_COLOURS.includes(colour), `第${i}位得到未知颜色 ${colour}`);
    assert.equal(colour, C.ballFor(event, personId), '重复计算结果必须相同');
    seen.add(colour);
  }
  assert.equal(seen.size, 7, '64 人名单里七种颜色都会出现');
  const firstPersonAcrossEvents = new Set(Array.from({ length: 20 }, (_, i) => C.ballFor(`event-${i}`, 'p1')));
  assert.ok(firstPersonAcrossEvents.size > 1, '不同期赛事里同一位选手的颜色会变化');
});
