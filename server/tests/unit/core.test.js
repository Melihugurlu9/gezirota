import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { now, setClock, advanceClock, resetClock } from '../../src/utils/clock.js';
import { generateSessionToken, hashSessionToken } from '../../src/services/sessionService.js';

describe('Sunucu Birim Testleri (Clock ve Oturum Token)', () => {
  it('NFR-17: Sistem saati taklit edilebilir ve ileri sarılabilir', () => {
    setClock('2026-12-12T09:00:00+03:00');
    const t0 = now().getTime();
    advanceClock(15 * 60 * 1000);
    assert.equal(now().getTime() - t0, 15 * 60 * 1000);
    resetClock();
  });

  it('Oturum tokenları rastgele ve SHA-256 özeti 64 karakter hex biçimindedir', () => {
    const t1 = generateSessionToken();
    const t2 = generateSessionToken();
    assert.notEqual(t1, t2);
    assert.ok(t1.length >= 32);
    const h1 = hashSessionToken(t1);
    assert.equal(h1.length, 64);
    assert.equal(hashSessionToken(t1), h1);
  });
});
