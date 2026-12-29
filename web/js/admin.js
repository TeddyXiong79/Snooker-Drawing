import { $, api, el, pad, phaseName, toast } from './api.js';
import { boardText, firstRoundName, halfText, renderBoard } from './board.js';

// 可以开始抽签的最少人数，与服务端一致。
const MIN_PLAYERS = 16;

const ui = {
  state: null,
  version: 0,
  skew: 0,
  loggedIn: false,
  tab: 'admin',
  filter: 'all',
  page: 1,
  editingId: null,
  selected: new Set(),
  busy: false,
  postersSig: null,
  confirmResolve: null,
};

const PAGE_SIZE = 32;

function fmtTime(ts) {
  if (!ts) return '—';
  return new Date(ts).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
}

function message(id, text, ok = false) {
  const box = $(id);
  box.textContent = text;
  box.className = 'message' + (ok ? ' ok' : '');
  box.hidden = !text;
}

function setState(data) {
  if (!data) return;
  const changed = ui.state && ui.state.event.id !== data.event.id;
  ui.state = data;
  ui.version = data.version;
  ui.skew = data.now - Date.now();
  if (changed) {
    ui.selected.clear();
    ui.editingId = null;
    ui.page = 1;
  }
  if (ui.editingId && !data.event.participants.some((p) => p.id === ui.editingId)) ui.editingId = null;
}

async function loadState(force = false) {
  if (!force && (!ui.loggedIn || document.hidden || ui.busy)) return;
  try {
    const data = await api('/api/admin/state');
    const previous = ui.state;
    const changed = !previous || data.version !== previous.version
      || data.posters.generation !== previous.posters.generation;
    if (!changed && ui.loggedIn) {
      // 数据没变时只校准时钟，不重绘名单，避免打断正在进行的勾选和输入。
      ui.skew = data.now - Date.now();
      renderClock();
      return;
    }
    setState(data);
    if (!ui.loggedIn) showApp();
    render();
  } catch (error) {
    // 只有"本来已登录、现在失效"才提示过期；首次打开时的未登录是正常状态。
    if (error.status === 401 && ui.loggedIn) showLogin('登录已过期，请重新输入口令');
  }
}

function showLogin(text = '') {
  ui.loggedIn = false;
  $('app-view').hidden = true;
  $('login-view').hidden = false;
  $('login-state').textContent = '未登录';
  $('login-password').value = '';
  message('login-message', text);
  $('login-password').focus();
}

function showApp() {
  ui.loggedIn = true;
  $('login-view').hidden = true;
  $('app-view').hidden = false;
  $('login-state').textContent = '已登录';
}

async function send(path, { method = 'POST', body, withVersion = true } = {}) {
  if (ui.busy) throw new Error('正在处理上一项操作，请稍候');
  ui.busy = true;
  try {
    const headers = withVersion ? { 'X-Expected-Version': String(ui.version) } : {};
    const data = await api(path, { method, body, headers });
    if (data && data.state) setState(data.state);
    else await loadState(true);
    return data;
  } catch (error) {
    if (error.status === 401) showLogin('登录已过期，请重新输入口令');
    if (error.code === 'stale') {
      await loadState(true);
      toast('状态已变化，已刷新，请重新操作');
    }
    throw error;
  } finally {
    ui.busy = false;
    render();
  }
}

function renderTabs() {
  const tabs = { admin: 'tab-admin', board: 'tab-board', history: 'tab-history', posters: 'tab-posters' };
  for (const [name, id] of Object.entries(tabs)) {
    const button = $(id);
    const selected = ui.tab === name;
    button.setAttribute('aria-selected', String(selected));
    button.tabIndex = selected ? 0 : -1;
    const panel = $(`${name}-panel`);
    if (panel) panel.hidden = !selected;
  }
}

function setTab(tab, focus = false) {
  if (!['admin', 'board', 'history', 'posters'].includes(tab)) tab = 'admin';
  ui.tab = tab;
  renderTabs();
  if (focus) $(`tab-${tab}`).focus();
  if (tab === 'board') renderBoardPanel();
  if (tab === 'history') renderHistory();
  if (tab === 'posters') renderPosters();
}

function currentPageIds() {
  if (!ui.state) return [];
  return ui.state.event.participants.slice((ui.page - 1) * PAGE_SIZE, ui.page * PAGE_SIZE).map((p) => p.id);
}

function renderSelection() {
  if (!ui.state) return;
  const pageIds = currentPageIds();
  const canEdit = ui.state.event.phase === 'draft' && !ui.busy;
  const count = ui.selected.size;
  $('selection-count').textContent = `已选 ${count} 人`;
  $('delete-selected').disabled = !canEdit || count === 0;
  $('delete-selected').textContent = count ? `删除所选（${count}）` : '删除所选';
  const selectAll = $('select-all-roster');
  const all = pageIds.length > 0 && pageIds.every((id) => ui.selected.has(id));
  const some = pageIds.some((id) => ui.selected.has(id));
  selectAll.disabled = !canEdit || pageIds.length === 0;
  selectAll.checked = all;
  selectAll.indeterminate = some && !all;
  for (const row of $('roster-list').children) {
    const id = row.dataset.personId;
    if (!id) continue;
    row.classList.toggle('selected', ui.selected.has(id));
    const box = row.querySelector('.row-check');
    if (box) box.checked = ui.selected.has(id);
  }
}

function rosterRow(person) {
  const event = ui.state.event;
  const locked = event.phase !== 'draft';
  const row = el('div', 'roster-row' + (ui.selected.has(person.id) ? ' selected' : ''));
  row.dataset.personId = person.id;

  const check = document.createElement('input');
  check.type = 'checkbox';
  check.className = 'row-check';
  check.checked = ui.selected.has(person.id);
  check.disabled = locked || ui.busy;
  check.setAttribute('aria-label', `选择${person.name || `选手${person.index}`}`);
  check.addEventListener('change', () => {
    if (check.checked) ui.selected.add(person.id);
    else ui.selected.delete(person.id);
    renderSelection();
  });
  row.append(check);

  const main = el('div', 'person-main');
  main.append(el('strong', '', person.name || `选手${pad(person.index)}`), el('small', '', `${pad(person.index)} · ${person.phone}`));
  row.append(main);

  const actions = el('div', 'person-actions');
  if (locked) {
    const badge = el('span', 'mini-badge' + (person.slot !== null ? ' done' : ''), person.slot !== null ? `${pad(person.slot)}号签` : '待抽签');
    actions.append(badge);
  } else {
    const edit = el('button', 'icon-btn', '改');
    edit.type = 'button';
    edit.setAttribute('aria-label', `修改${person.name || `选手${person.index}`}`);
    edit.addEventListener('click', () => startEdit(person));
    const remove = el('button', 'icon-btn', '删');
    remove.type = 'button';
    remove.setAttribute('aria-label', `删除${person.name || `选手${person.index}`}`);
    remove.addEventListener('click', () => removePerson(person));
    actions.append(edit, remove);
  }
  row.append(actions);
  return row;
}

function canEditRoster() {
  return ui.state.event.phase === 'draft' && !ui.busy;
}

function renderRoster() {
  const total = ui.state.event.participants.length;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  ui.page = Math.min(Math.max(1, ui.page), pages);
  $('roster-badge').textContent = `${total} / 64人`;
  $('roster-count').textContent = `已录入 ${total} 人`;
  $('roster-lock-note').hidden = ui.state.event.phase === 'draft';
  $('entry-name').disabled = !canEditRoster();
  $('entry-phone').disabled = !canEditRoster();
  $('add-person').disabled = !canEditRoster();
  $('bulk-input').disabled = !canEditRoster();
  $('bulk-add').disabled = !canEditRoster();
  $('cancel-edit').hidden = !ui.editingId;

  const list = $('roster-list');
  list.replaceChildren();
  const people = ui.state.event.participants.slice((ui.page - 1) * PAGE_SIZE, ui.page * PAGE_SIZE);
  $('demo-load').hidden = total > 0 || ui.state.event.phase !== 'draft';
  $('roster-pagination').hidden = total === 0;
  $('roster-prev').disabled = ui.page <= 1;
  $('roster-next').disabled = ui.page >= pages;
  $('roster-page-info').textContent = `第 ${ui.page}/${pages} 页 · ${total ? (ui.page - 1) * PAGE_SIZE + 1 : 0}—${Math.min(ui.page * PAGE_SIZE, total)} 人`;
  if (!total) {
    const empty = el('div', 'empty-state');
    empty.append(el('strong', '', '等待第一位选手'), el('p', 'helper', '先录入名单，或载入 42 人演示体验完整流程。'));
    list.append(empty);
    renderSelection();
    return;
  }
  people.forEach((person) => list.append(rosterRow(person)));
  renderSelection();
}

function renderPlan() {
  const state = ui.state;
  const p = state.plan;
  const total = state.event.participants.length;
  const real = !p.preview;
  // 人数达到最低要求后才显示签池；在此之前不显示任何示意内容。
  $('plan-caption').textContent = real
    ? `根据本期 ${total} 人名单生成 · ${state.event.phase === 'draft' ? '尚未锁定' : '签池已锁定'}`
    : total ? `已录入 ${total} 人，录入 ${MIN_PLAYERS} 人后显示签池` : `尚未录入名单，录入 ${MIN_PLAYERS} 人后显示签池`;
  const round = firstRoundName(p);
  const halfSize = p.slots / 2;
  $('stat-n').textContent = total;
  $('stat-games').textContent = real ? p.games : '—';
  $('stat-bye').textContent = real ? p.empty.length : '—';
  $('stat-total').textContent = real ? p.total : '—';
  // 33—64 人时首轮为附加赛，轮空者直接等待正赛；16—32 人没有附加赛，保持首轮叫法。
  const inPlayoffs = real && p.slots === 64;
  $('stat-games-label').textContent = inPlayoffs ? '附加赛' : '首轮比赛';
  $('stat-bye-label').textContent = inPlayoffs ? '正赛等待' : '首轮轮空';
  $('upper-info').textContent = real ? `${p.upper.players} 人 · ${p.upper.games} 场比赛（轮空场次：${p.upper.empty.length}）` : '—';
  $('lower-info').textContent = real ? `${p.lower.players} 人 · ${p.lower.games} 场比赛（轮空场次：${p.lower.empty.length}）` : '—';
  $('upper-range').textContent = `上半区 · 1—${halfSize}`;
  $('lower-range').textContent = `下半区 · ${halfSize + 1}—${p.slots}`;
  $('empty-heading').hidden = !real;
  $('empty-chips').hidden = !real;
  $('empty-heading').textContent = p.empty.length ? `需要取出的空签位（${p.empty.length} 个）` : `${p.slots} 个签位全部保留，无需取出`;
  $('empty-chips').replaceChildren(...(real ? p.empty : []).map((v) => el('span', 'chip', pad(v))));
  $('kept-panel').hidden = !real;
  $('kept-summary').textContent = `有效签池（${p.kept.length} 个签位）`;
  $('kept-list').textContent = real ? p.kept.join('、') : '';
  const start = $('start-draw');
  start.disabled = total < MIN_PLAYERS || state.event.phase !== 'draft' || ui.busy || ui.editingId !== null;
  start.textContent = state.event.phase !== 'draft' ? '名单与签池已锁定'
    : ui.editingId ? '请先保存或取消名单修改'
      : total < MIN_PLAYERS ? `录入 ${MIN_PLAYERS}—64 人后开始` : '确认签池 · 开始抽签';
  $('start-hint').textContent = state.event.phase === 'draft'
    ? '开始后锁定名单和签池，统一倒计时 10 分钟。'
    : state.event.phase === 'paused' ? '已停止抽签；到右侧「抽签进度」重新开始，重新计时 10 分钟。'
      : `本轮截止 ${fmtTime(state.event.deadlineAt)}（服务端时间）`;
}

function remaining() {
  const event = ui.state.event;
  if (event.phase === 'draft') return 600;
  if (event.phase === 'paused') return null;
  if (event.phase === 'finished') return 0;
  return Math.max(0, Math.ceil((event.deadlineAt - (Date.now() + ui.skew)) / 1000));
}

function renderClock() {
  if (!ui.state) return;
  const clock = $('admin-clock');
  const event = ui.state.event;
  if (event.phase === 'draft') { clock.textContent = '10:00'; clock.dataset.urgent = 'false'; return; }
  if (event.phase === 'paused') { clock.textContent = '已停止'; clock.dataset.urgent = 'false'; return; }
  if (event.phase === 'finished') { clock.textContent = '已结束'; clock.dataset.urgent = 'false'; return; }
  const seconds = remaining();
  clock.textContent = `${pad(Math.floor(seconds / 60))}:${pad(seconds % 60)}`;
  clock.dataset.urgent = String(seconds <= 60);
}

function renderProgress() {
  const state = ui.state;
  const total = state.counts.total;
  const done = state.counts.drawn;
  const auto = state.counts.auto;
  const event = state.event;
  $('progress-count').textContent = `${done} / ${total}`;
  $('admin-progress-fill').style.width = total ? `${done / total * 100}%` : '0%';
  $('admin-status').textContent = event.phase === 'draft' ? '等待开始'
    : event.phase === 'running' ? '正在抽签'
      : event.phase === 'paused' ? '管理员已停止抽签' : '抽签已完成';
  $('admin-deadline').textContent = event.phase === 'draft' ? '由管理员统一开启 10 分钟抽签窗口'
    : event.phase === 'paused' ? `停止于 ${fmtTime(event.pausedAt)} · 重新开始后计时 10 分钟`
      : event.phase === 'finished' ? `结束于 ${fmtTime(event.finishedAt)}`
        : `截止 ${fmtTime(event.deadlineAt)}（服务端时间）`;
  $('progress-note').textContent = event.phase === 'draft' ? '开始后，参赛者输入姓名或手机尾号抽签。'
    : `主动抽签 ${done - auto} 人 · 自动分配 ${auto} 人 · 待抽 ${total - done} 人`;
  const controls = ['running', 'paused'].includes(event.phase);
  $('draw-controls').hidden = !controls;
  $('pause-draw').hidden = event.phase !== 'running';
  $('resume-draw').hidden = event.phase !== 'paused';
  $('pause-draw').disabled = ui.busy;
  $('resume-draw').disabled = ui.busy;
  $('assign-now').hidden = !controls || done >= total;
  $('assign-now').disabled = ui.busy;
  // 按钮分两行：第一行是操作名，第二行是待抽签人数。
  $('assign-now').innerHTML = `立即随机分配签位<span class="btn-sub">（${total - done} 人未抽签）</span>`;
  $('pause-hint').hidden = !controls;
  $('audit-list').replaceChildren(...state.event.logs.slice().reverse().map((item) => {
    const li = el('li');
    li.append(el('time', '', fmtTime(item.at)), el('span', '', item.text));
    return li;
  }));
  renderClock();
}

function renderBoardPanel() {
  const state = ui.state;
  $('board-event-title').textContent = state.event.title;
  $('board-subtitle').textContent = state.plan.preview
    ? `尚未形成有效名单，录入 ${MIN_PLAYERS} 人后显示签池`
    : `${phaseName(state.event.phase)}${state.event.demo ? ' · 演示' : ''} · 已抽 ${state.counts.drawn} / ${state.counts.total} 人`;
  $('admin-contest-count').textContent = `已抽 ${state.counts.drawn} / ${state.counts.total} 人`;
  const halfSize = state.plan.slots / 2;
  renderBoard(state.board, ui.filter, { upper: $('upper-matches'), lower: $('lower-matches') }, null, state.plan);
  $('upper-summary').textContent = `${halfText(state.plan, 'upper')} · 1—${halfSize} 号`;
  $('lower-summary').textContent = `${halfText(state.plan, 'lower')} · ${halfSize + 1}—${state.plan.slots} 号`;
  $('upper-range-badge').textContent = `1—${halfSize}`;
  $('lower-range-badge').textContent = `${halfSize + 1}—${state.plan.slots}`;
  $('filter-all').setAttribute('aria-pressed', String(ui.filter === 'all'));
  $('filter-games').setAttribute('aria-pressed', String(ui.filter === 'games'));
  $('filter-games').textContent = `只看${firstRoundName(state.plan)}`;
}

function renderHistory() {
  if (!ui.state) return;
  const list = $('history-list');
  list.replaceChildren();
  const history = ui.state.history;
  $('clear-history').disabled = history.length === 0 || ui.busy;
  if (!history.length) {
    list.append(el('div', 'empty-history', '还没有历史赛事。点击「新建一期」后，当前一期会归档到这里，最多保留 12 期。'));
    return;
  }
  history.forEach((item) => {
    const row = el('div', 'history-item');
    const main = el('div', 'history-main');
    main.append(el('strong', '', item.title), el('small', '', `${item.participants} 人 · 已抽 ${item.drawn} 人 · 归档 ${fmtTime(item.archivedAt)}`));
    const actions = el('div', 'history-actions');
    const view = el('button', 'btn small outline', '查看');
    view.type = 'button';
    view.addEventListener('click', () => openHistory(item.id));
    const csv = el('a', 'btn small', '导出 CSV');
    csv.href = `/api/admin/history/${encodeURIComponent(item.id)}/export.csv`;
    const del = el('button', 'btn small danger', '删除');
    del.type = 'button';
    del.addEventListener('click', () => deleteHistory(item));
    actions.append(view, csv, del);
    row.append(main, actions);
    list.append(row);
  });
}

function renderPosters() {
  const state = ui.state;
  if (!state || !state.posters) return;
  const signature = `${state.posters.generation}:${state.posters.updatedAt}`;
  if (ui.postersSig === signature) return;
  ui.postersSig = signature;
  const grid = $('poster-grid');
  grid.replaceChildren();
  const monthName = (month) => (month === 0 ? '空' : `${pad(month)} 月`);
  for (const entry of state.posters.months) {
    const card = el('div', 'poster-card');
    const img = document.createElement('img');
    img.src = `/api/poster/${entry.month}?t=${state.posters.updatedAt}`;
    img.alt = `${monthName(entry.month)}海报`;
    img.loading = 'lazy';
    img.title = '点击放大预览';
    img.addEventListener('click', () => openPosterPreview(img.src, img.alt));
    card.append(img);
    const meta = el('div', 'poster-meta');
    const label = el('div');
    label.append(el('strong', '', monthName(entry.month)), el('small', '', `${Math.round(entry.bytes / 1024)} KB`));
    const pick = el('div', 'poster-pick');
    const file = document.createElement('input');
    file.type = 'file';
    file.accept = 'image/png,image/jpeg,image/webp';
    file.setAttribute('aria-label', `更换${monthName(entry.month)}海报`);
    file.addEventListener('change', () => uploadPoster(entry.month, file));
    const button = el('label', 'btn small outline', '更换');
    pick.append(file, button);
    meta.append(label, pick);
    card.append(meta);
    grid.append(card);
  }
}

// 海报放大预览：点遮罩或按 Esc 关闭。
function openPosterPreview(src, alt) {
  $('poster-preview-img').src = src;
  $('poster-preview-img').alt = alt;
  $('poster-preview').hidden = false;
}

function closePosterPreview() {
  $('poster-preview').hidden = true;
  $('poster-preview-img').src = '';
}

$('poster-preview').addEventListener('click', (event) => {
  if (event.target === $('poster-preview')) closePosterPreview();
});
$('poster-preview-close').addEventListener('click', closePosterPreview);

function render() {
  if (!ui.state) return;
  const state = ui.state;
  const event = state.event;
  $('admin-page-title').textContent = event.title;
  document.title = `${event.title} · 管理后台`;
  $('admin-phase-badge').textContent = phaseName(event.phase) + (event.demo ? ' · 演示' : '');
  $('admin-phase-badge').className = 'badge' + (event.demo ? ' demo' : '');
  $('phase-badge').textContent = phaseName(event.phase) + (event.demo ? ' · 演示' : '');
  $('phase-badge').className = 'badge' + (event.demo ? ' demo' : '');

  if (document.activeElement !== $('event-title')) $('event-title').value = event.title;
  $('event-title').disabled = event.phase !== 'draft' || ui.busy;
  $('event-month').value = String(event.month);
  $('event-month').disabled = event.phase !== 'draft' || ui.busy;
  $('demo-load').disabled = ui.busy;

  renderRoster();
  renderPlan();
  renderProgress();
  renderBoardPanel();
  renderHistory();
  renderPosters();
  renderTabs();
  renderClock();
}

function resetEntry() {
  ui.editingId = null;
  $('entry-name').value = '';
  $('entry-phone').value = '';
  $('add-person').textContent = '添加参赛者';
  $('cancel-edit').hidden = true;
  render();
}

function startEdit(person) {
  ui.editingId = person.id;
  $('entry-name').value = person.name;
  $('entry-phone').value = person.phone;
  $('add-person').textContent = '保存修改';
  $('cancel-edit').hidden = false;
  renderPlan();
  $('entry-name').focus();
}

async function removePerson(person) {
  if (!(await confirmAction('移除参赛者', `从本期名单移除「${person.name || `选手${pad(person.index)}`}」？

删除后不能一键恢复，人数与空签位会重新计算。`, '确认移除', true))) return;
  try {
    await send(`/api/admin/participants/${encodeURIComponent(person.id)}`, { method: 'DELETE' });
    if (ui.editingId === person.id) resetEntry();
    ui.selected.delete(person.id);
    toast('已移除');
  } catch (error) {
    if (error.code !== 'stale') toast(error.message);
  }
}

async function deleteSelected() {
  const ids = [...ui.selected];
  if (!ids.length) return;
  if (!(await confirmAction(`删除 ${ids.length} 人`, '将从本期名单删除所选参赛者。删除后不能一键恢复，人数与空签位会重新计算。', '确认删除', true))) return;
  try {
    await send('/api/admin/participants/delete', { body: { ids } });
    ui.selected.clear();
    toast(`已删除 ${ids.length} 人，签池已更新`);
  } catch (error) {
    if (error.code !== 'stale') toast(error.message);
  }
}

async function uploadPoster(month, input) {
  const file = input.files && input.files[0];
  if (!file) return;
  message('poster-message', `正在处理 ${pad(month)} 月海报…`, true);
  try {
    const blob = await toPoster(file);
    if (blob.size > 1_500_000) throw new Error('压缩后仍超过 1.5MB，请换一张尺寸更小的图片');
    const data = await api(`/api/admin/posters/${month}`, {
      method: 'PUT',
      body: blob,
      raw: true,
      headers: { 'Content-Type': blob.type },
    });
    ui.state.posters = data.posters;
    ui.postersSig = null;
    message('poster-message', `${pad(month)} 月海报已更新，参赛者页立即生效。`, true);
    toast('海报已更新');
    renderPosters();
  } catch (error) {
    message('poster-message', error.message);
  } finally {
    input.value = '';
  }
}

const webpSupported = document.createElement('canvas').toDataURL('image/webp').startsWith('data:image/webp');

async function toPoster(file) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.max(1000 / bitmap.width, 350 / bitmap.height);
  const sw = 1000 / scale;
  const sh = 350 / scale;
  const sx = (bitmap.width - sw) / 2;
  const sy = (bitmap.height - sh) / 2;
  const canvas = document.createElement('canvas');
  canvas.width = 1000;
  canvas.height = 350;
  canvas.getContext('2d').drawImage(bitmap, sx, sy, sw, sh, 0, 0, 1000, 350);
  const type = webpSupported ? 'image/webp' : 'image/jpeg';
  return new Promise((resolve) => canvas.toBlob(resolve, type, 0.82));
}

function confirmAction(title, text, ok = '确认', danger = false) {
  $('confirm-title').textContent = title;
  $('confirm-text').textContent = text;
  $('confirm-ok').textContent = ok;
  $('confirm-ok').className = 'btn ' + (danger ? 'danger' : 'primary');
  $('confirm-modal').hidden = false;
  $('confirm-cancel').focus();
  return new Promise((resolve) => { ui.confirmResolve = resolve; });
}

function closeConfirm(value) {
  $('confirm-modal').hidden = true;
  const resolve = ui.confirmResolve;
  ui.confirmResolve = null;
  if (resolve) resolve(value);
}

async function openHistory(id) {
  try {
    const data = await api(`/api/admin/history/${encodeURIComponent(id)}`);
    $('history-title').textContent = data.event.title;
    $('history-subtitle').textContent = `${phaseName(data.event.phase)} · 已抽 ${data.counts.drawn} / ${data.counts.total} 人 · 名单与签位只读`;
    renderBoard(data.board, 'all', { upper: $('history-upper'), lower: $('history-lower') }, null, data.plan);
    $('history-upper-summary').textContent = halfText(data.plan, 'upper');
    $('history-lower-summary').textContent = halfText(data.plan, 'lower');
    $('history-modal').hidden = false;
    $('history-close').focus();
  } catch (error) {
    toast(error.message);
  }
}

async function deleteHistory(item) {
  if (!(await confirmAction('删除这一期历史', `「${item.title}」将从本机历史中永久删除，无法恢复。`, '确认删除', true))) return;
  try {
    await send(`/api/admin/history/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
    toast('历史已删除');
  } catch (error) {
    if (error.code !== 'stale') toast(error.message);
  }
}

async function copyResults() {
  const text = boardText({ event: ui.state.event, board: ui.state.board, counts: ui.state.counts });
  try {
    await navigator.clipboard.writeText(text);
    toast('签表已复制，不含手机号');
  } catch (_) {
    $('copy-text').value = text;
    $('copy-modal').hidden = false;
    $('copy-text').focus();
    $('copy-text').select();
  }
}

$('login-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const password = $('login-password').value;
  if (!password) { message('login-message', '请输入管理员口令'); return; }
  try {
    await api('/api/admin/login', { method: 'POST', body: { password } });
    message('login-message', '');
    showApp();
    await loadState(true);
    $('login-password').value = '';
  } catch (error) {
    message('login-message', error.message);
  }
});

$('logout').addEventListener('click', async () => {
  try { await api('/api/admin/logout', { method: 'POST' }); } catch (_) { /* ignore */ }
  showLogin('已退出登录');
});

$('entry-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!canEditRoster()) return;
  const row = { name: $('entry-name').value, phone: $('entry-phone').value };
  try {
    // 姓名和手机号都是必填项，先在页面上检查，提示更及时。
    if (!$('entry-name').value.trim()) { message('entry-message', '请填写参赛者姓名'); $('entry-name').focus(); return; }
    if (!$('entry-phone').value.trim()) { message('entry-message', '请填写手机号码'); $('entry-phone').focus(); return; }
    if (ui.editingId) await send(`/api/admin/participants/${encodeURIComponent(ui.editingId)}`, { method: 'PUT', body: row });
    else await send('/api/admin/participants', { body: row });
    const editing = Boolean(ui.editingId);
    resetEntry();
    message('entry-message', editing ? '修改已保存。' : '添加成功。', true);
    $('entry-name').focus();
  } catch (error) {
    if (error.code !== 'stale') message('entry-message', error.message);
  }
});

$('cancel-edit').addEventListener('click', () => { resetEntry(); message('entry-message', ''); });

$('bulk-add').addEventListener('click', async () => {
  try {
    await send('/api/admin/participants/bulk', { body: { text: $('bulk-input').value } });
    $('bulk-input').value = '';
    ui.page = 1;
    renderRoster();
    message('bulk-message', '已添加成功。', true);
  } catch (error) {
    if (error.code !== 'stale') message('bulk-message', error.message);
  }
});

$('demo-load').addEventListener('click', async () => {
  if (!(await confirmAction('载入演示名单', '将添加 42 位虚构选手（手机号 10000000001—10000000042），用于体验完整流程。确认载入？', '载入演示'))) return;
  try {
    await send('/api/admin/participants/demo', { body: {} });
    toast('已载入 42 人演示名单，可用尾号 0001 体验抽签');
  } catch (error) {
    if (error.code !== 'stale') toast(error.message);
  }
});

$('select-all-roster').addEventListener('change', () => {
  const pageIds = currentPageIds();
  if ($('select-all-roster').checked) pageIds.forEach((id) => ui.selected.add(id));
  else pageIds.forEach((id) => ui.selected.delete(id));
  renderSelection();
});

$('delete-selected').addEventListener('click', deleteSelected);

$('roster-prev').addEventListener('click', () => { if (ui.page > 1) { ui.page -= 1; renderRoster(); } });
$('roster-next').addEventListener('click', () => { ui.page += 1; renderRoster(); });

$('event-title').addEventListener('change', async () => {
  try { await send('/api/admin/event', { method: 'PUT', body: { title: $('event-title').value } }); }
  catch (error) { if (error.code !== 'stale') toast(error.message); render(); }
});
$('event-month').addEventListener('change', async () => {
  try { await send('/api/admin/event', { method: 'PUT', body: { month: Number($('event-month').value) } }); }
  catch (error) { if (error.code !== 'stale') toast(error.message); render(); }
});

$('start-draw').addEventListener('click', async () => {
  const state = ui.state;
  const p = state.plan;
  if (!(await confirmAction('确认开始抽签', `本期 ${state.counts.total} 人，保留 ${p.kept.length} 个有效签位。
上半区 ${p.upper.players} 人 / ${p.upper.games} 场；下半区 ${p.lower.players} 人 / ${p.lower.games} 场。

开始后不能修改名单与签池；统一倒计时 10 分钟。`, '开始 10 分钟抽签'))) return;
  try { await send('/api/admin/draw/start', { body: {} }); toast('抽签已开始'); }
  catch (error) { if (error.code !== 'stale') toast(error.message); }
});

$('pause-draw').addEventListener('click', async () => {
  try {
    await send('/api/admin/draw/pause', { body: {} });
    toast('已停止抽签，已抽结果保留');
  } catch (error) { if (error.code !== 'stale') toast(error.message); }
});

$('resume-draw').addEventListener('click', async () => {
  if (!(await confirmAction('重新开始抽签', '已抽签位保持不变，仅剩余选手继续抽签。\n确认后重新倒计时完整 10 分钟，到时为未获签者自动分配。', '重新开始 · 10 分钟'))) return;
  try { await send('/api/admin/draw/resume', { body: {} }); toast('已重新开始，倒计时 10:00'); }
  catch (error) { if (error.code !== 'stale') toast(error.message); }
});

$('assign-now').addEventListener('click', async () => {
  const remaining = ui.state.counts.total - ui.state.counts.drawn;
  if (!(await confirmAction('立即随机分配签位', `将为剩余 ${remaining} 位未抽签的选手随机分配签位，本期抽签随即结束。\n已抽出的签位保持不变，分配结果不能撤销。`, '立即分配'))) return;
  try {
    const data = await send('/api/admin/draw/assign', { body: {} });
    toast(`已为 ${data.assigned} 位选手分配签位，本期抽签结束`);
  } catch (error) { if (error.code !== 'stale') toast(error.message); }
});

$('event-new').addEventListener('click', async () => {
  if (!(await confirmAction('新建一期', '当前名单与结果会归档到历史赛事（最多保留 12 期），然后新建空白一期。\n尚在进行的抽签将停止，本地后台不会继续运行。确认新建？', '归档并新建'))) return;
  try {
    await send('/api/admin/event/new', { body: {} });
    ui.selected.clear();
    resetEntry();
    setTab('admin');
    toast('已新建一期，原记录已归档');
  } catch (error) { if (error.code !== 'stale') toast(error.message); }
});

$('clear-history').addEventListener('click', async () => {
  if (!(await confirmAction('清空历史', '全部历史赛事（最多 12 期）将永久删除，无法恢复。当前一期不受影响。', '确认清空', true))) return;
  try { await send('/api/admin/history', { method: 'DELETE' }); toast('历史已清空'); }
  catch (error) { if (error.code !== 'stale') toast(error.message); }
});

$('filter-all').addEventListener('click', () => { ui.filter = 'all'; renderBoardPanel(); });
$('filter-games').addEventListener('click', () => { ui.filter = 'games'; renderBoardPanel(); });
$('copy-results').addEventListener('click', copyResults);

$('poster-reset').addEventListener('click', async () => {
  if (!(await confirmAction('恢复默认海报', '将把 12 个月海报全部恢复为内置默认图，当前上传的海报会被替换。', '恢复默认', true))) return;
  try {
    const data = await api('/api/admin/posters/reset', { method: 'POST' });
    ui.state.posters = data.posters;
    ui.postersSig = null;
    message('poster-message', '已恢复默认 12 张海报。', true);
    renderPosters();
  } catch (error) { message('poster-message', error.message); }
});

$('password-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const current = $('password-current').value;
  const next = $('password-next').value;
  const repeat = $('password-repeat').value;
  if (next !== repeat) { message('password-message', '两次输入的新口令不一致'); return; }
  if (next.length < 6 || next.length > 11) { message('password-message', '新口令长度必须为 6—11 位'); return; }
  if (!/\d/.test(next) || !/[A-Za-z]/.test(next)) { message('password-message', '新口令必须同时包含数字和字母'); return; }
  try {
    await api('/api/admin/password', { method: 'POST', body: { current, next } });
    $('password-current').value = '';
    $('password-next').value = '';
    $('password-repeat').value = '';
    showLogin('口令已修改，请使用新口令重新登录。');
  } catch (error) {
    message('password-message', error.message);
  }
});

$('confirm-cancel').addEventListener('click', () => closeConfirm(false));
$('confirm-ok').addEventListener('click', () => closeConfirm(true));
$('history-close').addEventListener('click', () => { $('history-modal').hidden = true; });
$('copy-close').addEventListener('click', () => { $('copy-modal').hidden = true; });

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    if (!$('confirm-modal').hidden) closeConfirm(false);
    if (!$('history-modal').hidden) $('history-modal').hidden = true;
    if (!$('copy-modal').hidden) $('copy-modal').hidden = true;
    if (!$('poster-preview').hidden) closePosterPreview();
  }
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  const focused = document.activeElement;
  if (!focused || focused.getAttribute('role') !== 'tab') return;
  event.preventDefault();
  const tabs = ['admin', 'board', 'history', 'posters'];
  const index = tabs.indexOf(ui.tab);
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
    : (index + (event.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length;
  setTab(tabs[next], true);
});

for (const tab of ['admin', 'board', 'history', 'posters']) {
  $(`tab-${tab}`).addEventListener('click', () => setTab(tab));
}
$('preview-board').addEventListener('click', () => setTab('board', true));
$('participant-entry').href = '/';

document.addEventListener('visibilitychange', () => { if (!document.hidden) loadState(); });
window.addEventListener('pageshow', () => loadState());
setInterval(() => { if (ui.loggedIn && !document.hidden && !ui.busy) loadState(); }, 2000);
setInterval(renderClock, 500);
renderTabs();
loadState(true);
