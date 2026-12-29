// Extract the 12 monthly posters and the logo from the legacy single-file app.
// Run once from the repository root: node tools/extract-assets.mjs
import fs from 'node:fs';
import path from 'node:path';

const SOURCE = 'legacy/酒窝Snooker月赛抽签程序-本地版.html';
const OUT_POSTERS = 'web/assets/seed-posters';

const text = fs.readFileSync(SOURCE, 'utf8');

const postersMatch = text.match(/<script id="month-posters"[^>]*>([\s\S]*?)<\/script>/);
if (!postersMatch) throw new Error('month-posters script not found in ' + SOURCE);
const posters = JSON.parse(postersMatch[1]);

fs.mkdirSync(OUT_POSTERS, { recursive: true });
for (const [month, uri] of Object.entries(posters)) {
  const mime = uri.slice(5, uri.indexOf(';'));
  const ext = mime === 'image/jpeg' ? 'jpg' : 'png';
  const name = String(month).padStart(2, '0') + '.' + ext;
  fs.writeFileSync(path.join(OUT_POSTERS, name), Buffer.from(uri.split(',')[1], 'base64'));
}

const logoMatch = text.match(/class="brand-logo" src="data:image\/(png|jpeg);base64,([^"]+)"/);
if (!logoMatch) throw new Error('brand logo not found in ' + SOURCE);
fs.mkdirSync('web/assets', { recursive: true });
fs.writeFileSync('web/assets/logo-source.' + (logoMatch[1] === 'jpeg' ? 'jpg' : 'png'), Buffer.from(logoMatch[2], 'base64'));

console.log('extracted 12 posters and logo');
