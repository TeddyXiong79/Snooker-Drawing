import { el, pad } from './api.js';

function slotBox(entry, meSlot, vacant) {
  const box = el('div', 'slot-box' + (vacant ? ' vacant' : '') + (meSlot !== null && meSlot === entry.slot ? ' mine' : ''));
  box.append(el('span', 'slot-num', `${pad(entry.slot)}号`));
  // “待抽签”固定在左侧；已确定签位的参赛者名字居中并放大一号显示。
  const assigned = Boolean(entry.name);
  const state = entry.bye ? '' : assigned ? ' assigned' : ' pending-text';
  box.append(el('span', 'slot-name' + state, entry.bye ? '轮空' : entry.name || '待抽签'));
  return box;
}

// 首轮的名称：33—64 人时首轮是附加赛；17—32 人时没有附加赛，首轮就是正赛。
export function firstRoundName(plan) {
  return plan && plan.firstRound ? plan.firstRound.name : '附加赛';
}

function matchCard(a, b, number, meSlot, round) {
  const playing = !b.bye;
  const card = el('article', 'match-card' + (playing ? '' : ' bye'));
  card.dataset.pair = `${a.slot}-${b.slot}`;
  const top = el('div', 'match-top');
  top.append(el('span', '', `第${number}场`), el('span', 'match-tag', playing ? round : '首轮轮空'));
  const duel = el('div', 'duel');
  duel.append(slotBox(a, meSlot, false), el('div', 'vs', 'VS'), slotBox(b, meSlot, b.bye));
  card.append(top, duel);
  return card;
}

export function renderHalf(container, board, half, filter, meSlot = null, plan = null) {
  container.replaceChildren();
  // 标记签表大小，供样式区分“正赛”卡片（16—32 人）与“附加赛”卡片（33—64 人）的配色
  container.classList.toggle('bracket-32', Boolean(plan && plan.slots === 32));
  const halfSize = board.length / 2; // 半区的签位数：32 签表为 16，64 签表为 32
  const pairsPerHalf = halfSize / 2;
  const offset = half === 'upper' ? 0 : halfSize;
  const round = firstRoundName(plan);
  // “只看附加赛”：全部是实际比赛，卡片等宽对齐、不显示场间 VS
  if (filter === 'games') {
    container.classList.add('match-list-flat');
    let shown = 0;
    for (let i = 0; i < pairsPerHalf; i += 1) {
      const a = board[offset + i * 2];
      const b = board[offset + i * 2 + 1];
      if (!b.bye) {
        const number = (half === 'upper' ? 0 : pairsPerHalf) + i + 1;
        container.append(matchCard(a, b, number, meSlot, round));
        shown += 1;
      }
    }
    if (!shown) container.append(el('p', 'helper', '本半区首轮没有实际比赛。'));
    return shown;
  }
  container.classList.remove('match-list-flat');

  // “全部对阵”：两场一行排布；两场之间的玫瑰红 VS 表示两场胜者将再次对决
  const items = [];
  for (let i = 0; i < pairsPerHalf; i += 1) {
    const a = board[offset + i * 2];
    const b = board[offset + i * 2 + 1];
    const playing = !b.bye;
    if (filter === 'games' && !playing) continue;
    const number = (half === 'upper' ? 0 : pairsPerHalf) + i + 1;
    items.push({ a, b, playing, number });
  }
  let shown = 0;
  for (let i = 0; i < items.length; i += 2) {
    const row = el('div', 'match-row');
    row.append(matchCard(items[i].a, items[i].b, items[i].number, meSlot, round));
    if (items[i + 1]) {
      const vs = el('div', 'row-vs', 'VS');
      vs.title = '两场胜者将再次对决';
      row.append(vs);
      row.append(matchCard(items[i + 1].a, items[i + 1].b, items[i + 1].number, meSlot, round));
      shown += 2;
    } else {
      shown += 1;
    }
    container.append(row);
  }
  if (!shown) container.append(el('p', 'helper', '本半区首轮没有实际比赛。'));
  return shown;
}

export function renderBoard(board, filter, containers, meSlot = null, plan = null) {
  renderHalf(containers.upper, board, 'upper', filter, meSlot, plan);
  renderHalf(containers.lower, board, 'lower', filter, meSlot, plan);
}

export function halfText(plan, half) {
  const info = plan[half];
  return `${info.players}人 · ${info.games}场${firstRoundName(plan)} · ${info.empty.length}人轮空`;
}

export function boardText(snapshot) {
  const rows = ['签号\t半区\t姓名\t来源'];
  for (const entry of snapshot.board) {
    const name = entry.bye ? '轮空' : entry.name || '待抽签';
    const source = entry.bye ? '空签' : entry.name ? '已抽签' : '尚未分配';
    rows.push(`${entry.slot}\t${entry.half === 'upper' ? '上半区' : '下半区'}\t${name}\t${source}`);
  }
  return [snapshot.event.title, `已抽 ${snapshot.counts.drawn} / ${snapshot.counts.total} 人`, ...rows].join('\n');
}
