import { api, $, pad, phaseName, toast } from './api.js';
import { firstRoundName, halfText, renderBoard } from './board.js';

// 可以开始抽签的最少人数，与服务端一致。
const MIN_PLAYERS = 16;

// 斯诺克球的七种颜色，与服务端一致。
const BALL_COLOURS = ['red', 'yellow', 'green', 'brown', 'blue', 'pink', 'black'];
// 等待抽签时数字跳动的间隔，以及抽到签位后每一步的间隔（越来越慢，最后停在签位上）。
const ROLL_WAIT_MS = 80;
const ROLL_SLOW_DOWN = [60, 68, 78, 90, 104, 122, 144, 172, 208, 256, 320, 520];

const ui = { snapshot: null, etag: null, skew: 0, filter: 'all', lastMonth: null, lastPosterVersion: null, lastKey: null, due: false, busy: false, rollTimer: null, rolling: false, landing: false };

function serverNow() { return Date.now() + ui.skew; }

// 系统设置了「减少动态效果」时不播放数字跳动，直接显示结果。
function reducedMotion() {
  return Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
}

function message(text, ok = false) {
  const box = $('identify-message');
  box.textContent = text;
  box.className = 'message' + (ok ? ' ok' : '');
  box.hidden = !text;
}

function remainingSeconds() {
  const event = ui.snapshot.event;
  if (event.phase === 'draft') return 600;
  if (event.phase === 'paused') return null;
  if (event.phase === 'finished') return 0;
  return Math.max(0, Math.ceil((event.deadlineAt - serverNow()) / 1000));
}

function renderClock() {
  const clock = $('clock');
  if (!ui.snapshot) { clock.textContent = '--:--'; return; }
  const event = ui.snapshot.event;
  if (event.phase === 'draft') {
    clock.textContent = '10:00';
    clock.dataset.urgent = 'false';
    clock.setAttribute('aria-label', '倒计时 10 分钟，尚未开始');
    return;
  }
  if (event.phase === 'paused') {
    clock.textContent = '已停止';
    clock.dataset.urgent = 'false';
    clock.setAttribute('aria-label', '倒计时已停止');
    return;
  }
  if (event.phase === 'finished') {
    clock.textContent = '已结束';
    clock.dataset.urgent = 'false';
    clock.setAttribute('aria-label', '倒计时结束');
    return;
  }
  const seconds = remainingSeconds();
  clock.textContent = `${pad(Math.floor(seconds / 60))}:${pad(seconds % 60)}`;
  clock.dataset.urgent = String(seconds <= 60);
  clock.setAttribute('aria-label', `倒计时 ${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`);
  if (seconds === 0 && !ui.due) {
    ui.due = true;
    refresh(true);
  }
}

function renderPoster() {
  const month = ui.snapshot.event.month;
  const version = ui.snapshot.posterVersion || '0';
  const src = `/api/poster/${month}?v=${encodeURIComponent(version)}`;
  const img = $('month-poster');
  if (ui.lastMonth !== month || ui.lastPosterVersion !== version || img.getAttribute('src') !== src) {
    img.src = src;
    img.alt = month === 0 ? '酒窝Snooker 会员月赛海报' : `酒窝Snooker ${pad(month)} 月会员月赛海报`;
    ui.lastMonth = month;
    ui.lastPosterVersion = version;
  }
  $('season-label').textContent = month === 0 ? '会员赛' : `${pad(month)}月 · 会员赛`;
}

// 签表范围内的一个随机签号（32 签表为 1 到 32，64 签表为 1 到 64），不会与上一个相同。
function randomSlotExcept(previous) {
  const max = ui.snapshot && ui.snapshot.plan ? ui.snapshot.plan.slots : 64;
  let value = previous;
  while (value === previous || value > max) value = 1 + Math.floor(Math.random() * max);
  return value;
}

// 让白球上的数字换成指定内容，并播放一次弹入的小动画。
function flipRollingNumber(text) {
  const node = $('rolling-num');
  node.textContent = text;
  node.classList.remove('tick');
  void node.offsetHeight;
  node.classList.add('tick');
}

function stopRolling() {
  clearTimeout(ui.rollTimer);
  ui.rollTimer = null;
  ui.rolling = false;
}

// 取消正在进行的动画（切换身份、页面转到后台时）。
function cancelAnimation() {
  stopRolling();
  ui.landing = false;
}

// 抽签进行中、尚未抽到签位时，数字在白球上随机跳动。
// 这只是显示效果，签位由服务端决定，与这里显示过哪些数字无关。
function startRolling() {
  if (ui.rolling || ui.landing || reducedMotion() || document.hidden) return;
  ui.rolling = true;
  $('result-ball').className = 'ball-wrap rolling';
  let last = 0;
  const loop = () => {
    last = randomSlotExcept(last);
    flipRollingNumber(pad(last));
    ui.rollTimer = setTimeout(loop, ROLL_WAIT_MS);
  };
  loop();
}

// 显示抽到的签位：换成参赛者自己的彩色球。
function showFinalBall(slot, colour, animate) {
  const ball = $('result-ball');
  // 球已经显示着正确的内容时不再重复设置，以免打断正在播放的弹入动画。
  if (!animate && ball.className === `ball-wrap ${colour}` && $('result-slot').textContent === pad(slot)) return;
  ball.className = `ball-wrap ${colour}${animate ? ' reveal' : ''}`;
  $('result-slot').textContent = pad(slot);
  if (animate) setTimeout(() => ball.classList.remove('reveal'), 1000);
}

// 抽到签位后：数字继续随机跳动并逐渐放慢，最后停在签位上，再换成彩色球。
function landOn(slot, colour, key) {
  ui.landing = true;
  stopRolling();
  $('result-ball').className = 'ball-wrap rolling';
  $('result-title').textContent = '签位揭晓中';
  let last = 0;
  let index = 0;
  const proceed = () => {
    if (!ui.landing) return;
    const isLast = index === ROLL_SLOW_DOWN.length - 1;
    last = isLast ? slot : randomSlotExcept(last);
    flipRollingNumber(pad(last));
    index += 1;
    if (!isLast) {
      ui.rollTimer = setTimeout(proceed, ROLL_SLOW_DOWN[index - 1]);
      return;
    }
    ui.landing = false;
    ui.lastKey = key;
    showFinalBall(slot, colour, true);
    renderResultText(ui.snapshot.me);
  };
  ui.rollTimer = setTimeout(proceed, ROLL_SLOW_DOWN[0]);
}

// 签位确定后，卡片上的标题和右侧信息。
function renderResultText(me) {
  const slot = me.slot;
  $('result-title').textContent = '你的专属签位';
  $('result-source').textContent = me.source === 'auto' ? '系统自动分配' : '主动抽签';
  // 半区范围随签表大小变化：32 签表的上半区是 1—16，64 签表是 1—32。
  const halfSize = ui.snapshot.plan.slots / 2;
  const upper = slot <= halfSize;
  setInfo('result-range', upper ? '上半区' : '下半区', upper ? `01—${halfSize}` : `${halfSize + 1}—${ui.snapshot.plan.slots}`);
  const opponent = slot % 2 ? slot + 1 : slot - 1;
  const bye = ui.snapshot.plan.empty.includes(opponent);
  const round = ui.snapshot.plan.firstRound;
  setInfo('result-match', bye ? round.byeName : round.name, bye ? round.byeDetail : round.detail);
}

function renderResult() {
  const me = ui.snapshot.me;
  const card = $('result-card');
  if (!me) {
    cancelAnimation();
    card.hidden = true;
    return;
  }
  card.hidden = false;
  const ball = $('result-ball');
  const number = $('result-slot');
  const slot = me.slot;
  $('result-name').textContent = me.displayName;
  if (slot === null) {
    // 尚未抽到签位：抽签进行中时数字跳动，其他阶段显示空心的虚线圆。
    if (!ui.landing) {
      if (ui.snapshot.event.phase === 'running' && !reducedMotion()) {
        startRolling();
      } else {
        stopRolling();
        ball.className = 'ball-wrap pending';
        number.textContent = '—';
      }
    }
    const phase = ui.snapshot.event.phase;
    $('result-title').textContent = phase === 'draft' ? '等待管理员开始' : phase === 'paused' ? '抽签已暂停' : phase === 'finished' ? '尚未抽签' : '签位滚动中 · 尚未抽签';
    $('result-source').textContent = '';
    setInfo('result-range', '半区', '待抽签');
    setInfo('result-match', '比赛', '待抽签');
    return;
  }
  // 球的颜色由服务端分配并保持不变；遇到未知颜色时按红球显示。
  const colour = BALL_COLOURS.includes(me.ball) ? me.ball : 'red';
  const key = `${ui.snapshot.event.id}:${me.id}:${slot}`;
  // 放慢并定格的动画进行期间，不重复渲染，等动画结束。
  if (ui.landing) return;
  if (ui.lastKey !== key) {
    // 刚抽到签位。如果此前正在跳动，先播放放慢并定格的动画。
    if (ui.rolling && !reducedMotion() && !document.hidden) {
      landOn(slot, colour, key);
      return;
    }
    stopRolling();
    showFinalBall(slot, colour, true);
    ui.lastKey = key;
  } else {
    stopRolling();
    showFinalBall(slot, colour, false);
  }
  renderResultText(me);
}

// 圆球右侧的两项信息：上面是名称，下面是具体内容。
function setInfo(id, label, value) {
  const box = $(id);
  box.querySelector('.info-label').textContent = label;
  box.querySelector('.info-value').textContent = value;
}

function renderDrawButton() {
  if (!ui.snapshot) return;
  const me = ui.snapshot.me;
  const button = $('draw-button');
  const assigned = Boolean(me && me.slot !== null);
  const phase = ui.snapshot.event.phase;
  button.disabled = !me || assigned || phase !== 'running' || ui.busy;
  button.textContent = !me ? '核对身份后抽签'
    : assigned ? '签位已确定，不可重抽'
      : phase === 'draft' ? '等待管理员开始'
        : phase === 'paused' ? '已停止，等待重新开始'
          : phase === 'finished' ? '抽签已结束'
            : me.slot === null ? '开始抽签' : '签位已确定';
}

function render() {
  const s = ui.snapshot;
  if (!s) return;
  const event = s.event;
  const me = s.me;
  const phase = phaseName(event.phase) + (event.demo ? ' · 演示' : '');

  $('page-title').textContent = event.title;
  $('participant-event').textContent = event.title;
  document.title = `${event.title} · 参赛者抽签`;
  $('phase-badge').textContent = phase;
  $('phase-badge').className = 'badge' + (event.demo ? ' demo' : '');

  $('participant-status').textContent = event.phase === 'draft' ? '等待管理员开始'
    : event.phase === 'running' ? '正在抽签'
      : event.phase === 'paused' ? '管理员已停止抽签' : '抽签已完成';
  $('participant-progress').textContent = event.phase === 'draft' ? '未抽签者到时自动分配'
    : event.phase === 'paused' ? '等待重新开始 · 已抽结果保留 · 停止期间不补签'
      : `已完成 ${s.counts.drawn} / ${s.counts.total} 人`;

  renderPoster();
  renderClock();

  $('identify-form').hidden = Boolean(me);
  $('identity-box').hidden = !me;
  $('save-status').textContent = me ? '本机身份已记住' : '每人仅一签';
  if (me) {
    $('identity-name').textContent = `参赛者：${me.displayName}`;
    $('identity-phone').textContent = `手机号：${me.phoneMasked}`;
  }
  renderResult();
  renderDrawButton();

  $('contest-count').textContent = `已抽 ${s.counts.drawn} / ${s.counts.total} 人`;
  $('bracket-subtitle').textContent = s.plan.preview
    ? `尚未形成有效名单，录入 ${MIN_PLAYERS} 人后显示签池`
    : event.phase === 'draft' ? `签池预览 · ${s.plan.n} 人 · 尚未开始抽签`
      : `${phaseName(event.phase)} · 已抽 ${s.counts.drawn} / ${s.counts.total} 人`;

  const halfSize = s.plan.slots / 2;
  renderBoard(s.board, ui.filter, { upper: $('upper-matches'), lower: $('lower-matches') }, me ? me.slot : null, s.plan);
  $('upper-summary').textContent = `${halfText(s.plan, 'upper')} · 1—${halfSize} 号`;
  $('lower-summary').textContent = `${halfText(s.plan, 'lower')} · ${halfSize + 1}—${s.plan.slots} 号`;
  $('upper-range-badge').textContent = `1—${halfSize}`;
  $('lower-range-badge').textContent = `${halfSize + 1}—${s.plan.slots}`;
  $('half-link-upper').textContent = `上半区 1—${halfSize} ↓`;
  $('half-link-lower').textContent = `下半区 ${halfSize + 1}—${s.plan.slots} ↓`;
  $('filter-all').setAttribute('aria-pressed', String(ui.filter === 'all'));
  $('filter-games').setAttribute('aria-pressed', String(ui.filter === 'games'));
  $('filter-games').textContent = `只看${firstRoundName(s.plan)}`;
}

async function refresh(force = false) {
  if (!force && document.hidden) return;
  try {
    const headers = ui.etag ? { 'If-None-Match': ui.etag } : {};
    const response = await fetch('/api/state', { headers, cache: 'no-store' });
    const serverTime = Number(response.headers.get('X-Server-Time'));
    if (Number.isFinite(serverTime)) ui.skew = serverTime - Date.now();
    if (response.status === 304) { renderClock(); return; }
    if (!response.ok) throw new Error(`状态读取失败（${response.status}）`);
    ui.snapshot = await response.json();
    ui.etag = response.headers.get('etag');
    ui.due = false;
    render();
  } catch (_) {
    $('participant-status').textContent = '网络连接中断，正在重试…';
  }
}

$('identify-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (ui.busy) return;
  const query = $('identity-query').value.trim();
  const secondary = $('secondary-field').hidden ? '' : $('identity-secondary').value.trim();
  if (!query) {
    message('请输入姓名或手机号后 4 位');
    $('identity-query').focus();
    return;
  }
  ui.busy = true;
  message('正在核对…', true);
  try {
    await api('/api/identify', { method: 'POST', body: { query, secondary } });
    ui.etag = null;
    await refresh(true);
    if (ui.snapshot.me) {
      message('');
      $('secondary-field').hidden = true;
      $('identity-secondary').value = '';
      toast('身份已核对');
    } else {
      message('未找到匹配，请检查输入或联系管理员');
    }
  } catch (error) {
    if (error.code === 'duplicate') {
      $('secondary-field').hidden = false;
      $('identity-secondary').focus();
    }
    message(error.message);
  } finally {
    ui.busy = false;
    renderDrawButton();
  }
});

$('draw-button').addEventListener('click', async () => {
  if (ui.busy || !ui.snapshot || !ui.snapshot.me) return;
  ui.busy = true;
  renderDrawButton();
  try {
    const result = await api('/api/draw', { method: 'POST' });
    ui.etag = null;
    await refresh(true);
    toast(result.person.source === 'auto' ? '截止时间已到，已显示自动分配结果' : '你的签位已保存');
  } catch (error) {
    toast(error.message);
    if (error.status === 401) {
      ui.etag = null;
      await refresh(true);
    }
  } finally {
    ui.busy = false;
    renderDrawButton();
  }
});

$('clear-identity').addEventListener('click', async () => {
  try {
    await api('/api/identify/clear', { method: 'POST' });
    cancelAnimation();
    ui.etag = null;
    ui.lastKey = null;
    await refresh(true);
    $('identity-query').value = '';
    $('identity-secondary').value = '';
    $('secondary-field').hidden = true;
    message('');
    toast('已清除本机身份，可重新核对');
    $('identity-query').focus();
  } catch (error) {
    toast(error.message);
  }
});

$('identity-query').addEventListener('input', () => {
  if (!$('secondary-field').hidden && !$('identity-secondary').value) return;
  message('');
});

$('filter-all').addEventListener('click', () => { ui.filter = 'all'; render(); });
$('filter-games').addEventListener('click', () => { ui.filter = 'games'; render(); });

// 海报放大预览：点击顶部海报打开，点遮罩任意位置或按 Esc 关闭。
$('month-poster').addEventListener('click', () => {
  const img = $('month-poster');
  if (!img.src) return;
  $('poster-preview-img').src = img.src;
  $('poster-preview-img').alt = img.alt;
  $('poster-preview').hidden = false;
});
$('poster-preview').addEventListener('click', () => { $('poster-preview').hidden = true; });
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !$('poster-preview').hidden) $('poster-preview').hidden = true;
});

document.addEventListener('visibilitychange', () => {
  // 转到后台时停止数字跳动；返回页面后重新读取状态，尚未抽签则继续跳动，
  // 已经抽到签位则直接显示结果，不再补播动画。
  if (document.hidden) cancelAnimation();
  else refresh(true);
});
window.addEventListener('pageshow', () => refresh(true));

renderClock();
setInterval(renderClock, 250);
setInterval(() => refresh(false), 2000);
refresh(true);
