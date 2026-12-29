import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { boot, call, login } from './helpers.js';

const SEED = path.resolve('web/assets/seed-posters');
const JPEG = Buffer.from('ffd8ffe000104a46494600010100000100010000ffd9', 'hex');

test('管理员上传海报、校验、恢复默认、只保留一套', async () => {
  const { server, base, dataDir } = await boot({});
  try {
    const { cookie } = await login(base);
    const status = await call(base, '/api/admin/posters', { cookie });
    assert.equal(status.status, 200);
    const initial = await status.json();
    assert.equal(initial.months.length, 13);
    assert.equal(initial.months[12].month, 0, '“空”排在最后');

    const upload = await call(base, '/api/admin/posters/3', {
      method: 'PUT', cookie, body: JPEG, headers: { 'content-type': 'image/jpeg' },
    });
    assert.equal(upload.status, 200);
    const after = await (await call(base, '/api/poster/3')).arrayBuffer();
    assert.equal(Buffer.from(after).equals(JPEG), true);

    const notImage = await call(base, '/api/admin/posters/3', {
      method: 'PUT', cookie, body: Buffer.from('hello'), headers: { 'content-type': 'image/jpeg' },
    });
    assert.equal(notImage.status, 415);
    assert.equal((await notImage.json()).error.code, 'bad_image');

    const huge = await call(base, '/api/admin/posters/3', {
      method: 'PUT',
      cookie,
      body: Buffer.concat([JPEG, Buffer.alloc(1_500_000)]),
      headers: { 'content-type': 'image/jpeg' },
    });
    assert.equal(huge.status, 413);

    const noAuth = await call(base, '/api/admin/posters/3', {
      method: 'PUT', body: JPEG, headers: { 'content-type': 'image/jpeg' },
    });
    assert.equal(noAuth.status, 401);

    const noCsrf = await fetch(`${base}/api/admin/posters/3`, {
      method: 'PUT', body: JPEG, headers: { cookie, 'content-type': 'image/jpeg' },
    });
    assert.equal(noCsrf.status, 403);

    const reset = await call(base, '/api/admin/posters/reset', { method: 'POST', cookie });
    assert.equal(reset.status, 200);
    const restored = await (await call(base, '/api/poster/3')).arrayBuffer();
    assert.deepEqual(Buffer.from(restored), fs.readFileSync(path.join(SEED, '03.jpg')));

    const gens = fs.readdirSync(path.join(dataDir, 'posters')).filter((name) => name.startsWith('g-'));
    assert.equal(gens.length, 1);
  } finally {
    await server.close();
  }
});
