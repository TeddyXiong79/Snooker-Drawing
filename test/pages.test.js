import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const PAGES = {
  'web/participant.html': [
    'page-title', 'participant-event', 'month-poster', 'season-label', 'clock', 'phase-badge',
    'participant-status', 'participant-progress', 'identify-form', 'identity-query', 'identity-secondary',
    'secondary-field', 'identify-message', 'identity-box', 'identity-name', 'identity-phone', 'clear-identity',
    'result-card', 'result-title', 'result-source', 'result-slot', 'result-ball', 'rolling-num', 'result-name', 'result-range',
    'result-match', 'draw-button', 'contest-count', 'bracket-subtitle', 'upper-matches', 'lower-matches',
    'upper-summary', 'lower-summary', 'filter-all', 'filter-games', 'toast',
    'half-link-upper', 'half-link-lower', 'upper-range-badge', 'lower-range-badge',
  ],
  'web/admin.html': [
    'login-view', 'login-form', 'login-password', 'login-message', 'app-view', 'login-state',
    'admin-page-title', 'admin-phase-badge', 'participant-entry', 'logout',
    'tab-admin', 'tab-board', 'tab-history', 'tab-posters',
    'admin-panel', 'board-panel', 'history-panel', 'posters-panel',
    'roster-badge', 'event-title', 'event-month', 'entry-form', 'entry-name', 'entry-phone', 'add-person',
    'cancel-edit', 'entry-message', 'bulk-fold', 'bulk-input', 'bulk-add', 'bulk-message', 'roster-count',
    'demo-load', 'select-all-roster', 'selection-count', 'delete-selected', 'roster-lock-note', 'roster-list',
    'roster-pagination', 'roster-prev', 'roster-next', 'roster-page-info', 'event-new',
    'plan-caption', 'phase-badge', 'stat-n', 'stat-games', 'stat-bye', 'stat-total', 'plan-note',
    'upper-info', 'lower-info', 'upper-range', 'lower-range', 'empty-heading', 'empty-chips', 'kept-summary', 'kept-list', 'kept-panel',
    'assign-now', 'start-draw', 'start-hint', 'preview-board', 'progress-count', 'admin-status', 'admin-deadline',
    'admin-clock', 'admin-progress-fill', 'progress-note', 'draw-controls', 'pause-draw', 'resume-draw',
    'pause-hint', 'audit-list', 'board-event-title', 'board-subtitle', 'copy-results', 'download-results',
    'admin-contest-count', 'upper-matches', 'lower-matches', 'upper-summary', 'lower-summary',
    'upper-range-badge', 'lower-range-badge',
    'filter-all', 'filter-games', 'history-list', 'clear-history', 'poster-grid', 'poster-reset',
    'poster-message', 'password-form', 'password-current', 'password-next', 'password-repeat',
    'password-message', 'toast', 'confirm-modal', 'confirm-title', 'confirm-text', 'confirm-cancel',
    'confirm-ok', 'history-modal', 'history-title', 'history-subtitle', 'history-close', 'history-upper',
    'history-lower', 'history-upper-summary', 'history-lower-summary', 'copy-modal', 'copy-text', 'copy-close',
  ],
};

for (const [file, ids] of Object.entries(PAGES)) {
  test(`${file} 结构完整、自包含、无内联脚本`, () => {
    const html = fs.readFileSync(file, 'utf8');
    assert.ok(!/https?:\/\//.test(html), 'must not reference external URLs');
    assert.equal([...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>/g)].length, 0, 'no inline scripts');
    assert.match(html, /<script type="module" src="\/js\/[^"]+"><\/script>/);
    assert.match(html, /<meta name="viewport" content="width=device-width/);
    assert.ok(!/\sstyle="[^"]*"/.test(html), 'no inline styles (CSP)');
    for (const id of ids) {
      assert.match(html, new RegExp(`id="${id}"`), `${file} missing #${id}`);
    }
  });
}

test('样式使用系统衬线字体，不加载字体文件', () => {
  const css = fs.readFileSync('web/css/base.css', 'utf8');
  assert.match(css, /Songti SC/);
  assert.ok(!/@font-face/.test(css));
  const files = [];
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = `${dir}/${name.name}`;
      if (name.isDirectory()) walk(full);
      else files.push(full);
    }
  };
  walk('web');
  assert.ok(!files.some((f) => /\.(woff|woff2|ttf|otf)$/i.test(f)), 'no font binaries');
});

test('脚本引用的显式 ID 都存在于页面', () => {
  const jsIds = (js, html) => {
    const text = fs.readFileSync(js, 'utf8');
    const page = fs.readFileSync(html, 'utf8');
    const ids = new Set([...text.matchAll(/\$\('([a-z0-9-]+)'\)/g)].map((m) => m[1]));
    for (const id of ids) {
      assert.match(page, new RegExp(`id="${id}"`), `${js} -> #${id} missing in ${html}`);
    }
  };
  jsIds('web/js/participant.js', 'web/participant.html');
  jsIds('web/js/admin.js', 'web/admin.html');
});

test('参赛者首屏 ≤250KB（不含海报）', () => {
  const files = [
    'web/participant.html', 'web/css/base.css', 'web/css/participant.css',
    'web/js/api.js', 'web/js/board.js', 'web/js/participant.js', 'web/assets/logo.png', 'web/assets/draw-stick.png',
  ];
  const total = files.reduce((sum, file) => sum + fs.statSync(file).size, 0);
  assert.ok(total <= 250 * 1024, `首屏 ${total} 字节`);
});

test('页面引用的静态文件都存在', () => {
  for (const [file] of Object.entries(PAGES)) {
    const html = fs.readFileSync(file, 'utf8');
    for (const match of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
      const target = match[1];
      if (target.startsWith('/api/') || target.startsWith('#') || target === '/') continue;
      const path = target.startsWith('/assets/') ? `web/assets/${target.slice(8)}`
        : target.startsWith('/css/') ? `web/css/${target.slice(5)}`
          : target.startsWith('/js/') ? `web/js/${target.slice(4)}` : null;
      if (!path) continue;
      assert.ok(fs.existsSync(path.split('?')[0]), `${file} -> ${target} missing`);
    }
  }
});
