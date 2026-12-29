import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boot, call, login, cookieOf } from './helpers.js';

test('登录、12 天 cookie、权限与退出', async () => {
  const { server, base } = await boot({});
  try {
    const ok = await login(base);
    assert.equal(ok.res.status, 200);
    const raw = ok.res.headers.getSetCookie()[0];
    assert.match(raw, /HttpOnly/i);
    assert.match(raw, /SameSite=Lax/i);
    assert.match(raw, /Max-Age=1036800/i);

    const state = await call(base, '/api/admin/state', { cookie: ok.cookie });
    assert.equal(state.status, 200);
    const payload = await state.json();
    assert.equal(payload.event.phase, 'draft');
    assert.ok(Array.isArray(payload.history));

    const forged = await call(base, '/api/admin/state', { cookie: 'jw_admin=abc.def' });
    assert.equal(forged.status, 401);

    const logout = await call(base, '/api/admin/logout', { method: 'POST', cookie: ok.cookie });
    assert.equal(logout.status, 200);
    const after = await call(base, '/api/admin/state', { cookie: cookieOf(logout, 'jw_admin') });
    assert.equal(after.status, 401);
  } finally {
    await server.close();
  }
});

test('错误口令限流，5 次后 429', async () => {
  const { server, base } = await boot({});
  try {
    for (let i = 0; i < 5; i++) {
      const res = await call(base, '/api/admin/login', { method: 'POST', jsonBody: { password: 'nope' } });
      assert.equal(res.status, 401, `attempt ${i + 1}`);
    }
    const blocked = await call(base, '/api/admin/login', { method: 'POST', jsonBody: { password: '147abc' } });
    assert.equal(blocked.status, 429);
    assert.ok(blocked.headers.get('retry-after'));
  } finally {
    await server.close();
  }
});

test('修改口令后旧会话失效，必须重新登录', async () => {
  const { server, base } = await boot({});
  try {
    const first = await login(base);
    assert.equal(first.res.status, 200);
    const change = await call(base, '/api/admin/password', {
      method: 'POST',
      cookie: first.cookie,
      jsonBody: { current: '147abc', next: 'Jiuwo2026' },
    });
    assert.equal(change.status, 200);
    assert.equal((await change.json()).mustRelogin, true);
    assert.equal((await call(base, '/api/admin/state', { cookie: first.cookie })).status, 401);

    const oldPassword = await login(base, '147abc');
    assert.equal(oldPassword.res.status, 401);
    const newPassword = await login(base, 'Jiuwo2026');
    assert.equal(newPassword.res.status, 200);
    assert.ok(newPassword.cookie);
  } finally {
    await server.close();
  }
});

test('新口令长度与重复校验', async () => {
  const { server, base } = await boot({});
  try {
    const session = await login(base);
    const short = await call(base, '/api/admin/password', {
      method: 'POST', cookie: session.cookie, jsonBody: { current: '147abc', next: '12345' },
    });
    assert.equal(short.status, 400);
    const same = await call(base, '/api/admin/password', {
      method: 'POST', cookie: session.cookie, jsonBody: { current: '147abc', next: '147abc' },
    });
    assert.equal(same.status, 400);
    const wrong = await call(base, '/api/admin/password', {
      method: 'POST', cookie: session.cookie, jsonBody: { current: 'bad', next: 'Jiuwo2026' },
    });
    assert.equal(wrong.status, 401);
  } finally {
    await server.close();
  }
});
