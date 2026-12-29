import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

for (let m = 1; m <= 12; m++) {
  const file = `web/assets/seed-posters/${String(m).padStart(2, '0')}.jpg`;
  test(`poster ${m} is a compact JPEG`, () => {
    const st = fs.statSync(file);
    assert.ok(st.size > 10_000 && st.size <= 120_000, `${file} is ${st.size} bytes`);
    const head = [...fs.readFileSync(file).subarray(0, 3)];
    assert.deepEqual(head, [0xff, 0xd8, 0xff]);
  });
}

test('logo is compact PNG', () => {
  const st = fs.statSync('web/assets/logo.png');
  assert.ok(st.size <= 100_000, `logo is ${st.size} bytes`);
  const head = fs.readFileSync('web/assets/logo.png').subarray(0, 8);
  assert.equal(head.toString('hex'), '89504e470d0a1a0a');
});
