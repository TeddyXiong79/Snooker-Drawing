import { el, pad } from './api.js';

function slotBox(entry, meSlot, vacant) {
  const box = el('div', 'slot-box' + (vacant ? ' vacant' : '') + (meSlot !== null && meSlot === entry.slot ? ' mine' : ''));
  box.append(el('span', 'slot-num', `${pad(entry.slot)}号`));
  box.append(el('span', 'slot-name', entry.bye ? '轮空' : entry.name || '待抽签'));
  return box;
}

// 首轮的名称：33—64 人时首轮是附加赛；17—32 人时没有附加赛，首轮就是正赛。
export function firstRoundName(plan) {
  return plan && plan.firstRound ? plan.firstRound.name : '附加赛';
}

export function renderHalf(container, board, half, filter, meSlot = null, plan = null) {
  container.replaceChildren();
  const halfSize = board.length / 2; // 半区的签位数：32 签表为 16，64 签表为 32
  const pairsPerHalf = halfSize / 2;
  const offset = half === 'upper' ? 0 : halfSize;
  const round = firstRoundName(plan);
  let shown = 0;
  for (let i = 0; i < pairsPerHalf; i += 1) {
    const a = board[offset + i * 2];
    const b = board[offset + i * 2 + 1];
    const playing = !b.bye;
    if (filter === 'games' && !playing) continue;
    const number = (half === 'upper' ? 0 : pairsPerHalf) + i + 1;
    const card = el('article', 'match-card' + (playing ? '' : ' bye'));
    card.dataset.pair = `${a.slot}-${b.slot}`;
    const top = el('div', 'match-top');
    top.append(el('span', '', `第${number}场`), el('span', 'match-tag', playing ? round : '首轮轮空'));
    const duel = el('div', 'duel');
    duel.append(slotBox(a, meSlot, false), el('div', 'vs', 'VS'), slotBox(b, meSlot, b.bye));
    card.append(top, duel);
    container.append(card);
    shown += 1;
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
