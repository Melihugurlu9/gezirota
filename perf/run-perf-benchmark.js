/**
 * GeziRota Node.js Yük ve Performans Ölçüm Betiği (NFR-01, NFR-02, NFR-03)
 *
 * Ölçülen hedefler:
 *  1) 20 eş zamanlı kullanıcı altında FR-07 mekan listeleme: p95 <= 2000 ms
 *  2) 20 eş zamanlı kullanıcı altında FR-15 otomatik rota oluşturma: p95 <= 3000 ms
 *  3) Tek kullanıcıda >= 30 tekrarda FR-17 plan düzenleme: p95 <= 2000 ms
 *  4) Tek kullanıcıda >= 30 tekrarda FR-33 yeniden planlama: p95 <= 2000 ms
 */

import http from 'node:http';
import { performance } from 'node:perf_hooks';
import bcrypt from 'bcryptjs';

process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.MOCK_EXTERNAL_SERVICES = 'true';
process.env.SEED_ADMIN_PASSWORD = process.env.SEED_ADMIN_PASSWORD || 'AdminSeed2026';
process.env.SEED_DEMO_PASSWORD = process.env.SEED_DEMO_PASSWORD || 'DemoSeed2026';

const { createApp } = await import('../server/src/app.js');
const { getPool, closePool, query } = await import('../server/src/db/pool.js');
const { runMigrations } = await import('../server/src/db/migrate.js');
const { runSeed } = await import('../server/src/db/seed.js');
const { toIstanbulDateKey } = await import('@gezirota/shared/locale');

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.max(0, Math.min(sorted.length - 1, idx))];
}

function summarize(name, samples, limitMs) {
  const sorted = [...samples].sort((a, b) => a - b);
  const p50 = percentile(sorted, 50);
  const p95 = percentile(sorted, 95);
  const p99 = percentile(sorted, 99);
  const max = sorted[sorted.length - 1] ?? 0;
  const min = sorted[0] ?? 0;
  const passed = p95 <= limitMs;
  return {
    name,
    count: sorted.length,
    min: Number(min.toFixed(1)),
    p50: Number(p50.toFixed(1)),
    p95: Number(p95.toFixed(1)),
    p99: Number(p99.toFixed(1)),
    max: Number(max.toFixed(1)),
    limitMs,
    passed,
  };
}

async function apiFetch(baseUrl, path, { method = 'GET', body, cookie } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (cookie) headers.Cookie = cookie;
  const t0 = performance.now();
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  const ms = performance.now() - t0;
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, json, ms };
}

async function main() {
  await runMigrations(getPool());
  await query(
    `INSERT INTO transport_speed_settings (transport_mode, speed_kmh, fixed_minutes)
     VALUES ('walking', 4.50, 0), ('cycling', 14.00, 0), ('driving', 25.00, 10), ('transit', 15.00, 10)
     ON CONFLICT (transport_mode) DO NOTHING`,
  );
  await runSeed(getPool());

  const app = createApp();
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const perfRunTag = Date.now();
  const perfEmails = [];

  try {
    const pass = process.env.SEED_DEMO_PASSWORD;
    const hash = await bcrypt.hash(pass, 10);

    // 20 eş zamanlı kullanıcı + bağımsız gezi hazırla
    const contexts = [];
    const todayIso = toIstanbulDateKey(new Date());
    const tomorrowIso = new Date(Date.now() + 86400000).toISOString().slice(0, 10);

    const venuesRes = await query(
      `SELECT id FROM venues WHERE city = 'İstanbul' AND status = 'active' ORDER BY id ASC LIMIT 6`,
    );
    const venueIds = venuesRes.rows.map((r) => Number(r.id));
    if (venueIds.length < 4) {
      throw new Error('Performans testi için İstanbul mekanları bulunamadı.');
    }

    for (let i = 0; i < 20; i += 1) {
      const email = `perf_${perfRunTag}_${i}@gezirota.local`;
      perfEmails.push(email);
      await query(
        `INSERT INTO users (full_name, email, password_hash, role)
         VALUES ($1, $2, $3, 'traveler')`,
        [`Perf Kullanıcı ${i}`, email, hash],
      );
      const login = await apiFetch(baseUrl, '/api/auth/login', {
        method: 'POST',
        body: { email, password: pass },
      });
      if (login.status !== 200) throw new Error(`Login failed: ${login.status}`);
      const cookie = login.headers.get('set-cookie').split(';')[0];

      const tripCreate = await apiFetch(baseUrl, '/api/trips', {
        method: 'POST',
        cookie,
        body: {
          name: `Perf Gezi ${i}`,
          city: 'İstanbul',
          startDate: tomorrowIso,
          endDate: tomorrowIso,
          dailyStartTime: '09:00',
          dailyEndTime: '20:00',
          transportMode: 'walking',
          ownerAgeGroup: '18-64',
        },
      });
      if (tripCreate.status !== 201) throw new Error(`Trip create failed: ${tripCreate.status}`);
      const tripId = tripCreate.json.trip.id;

      for (const vid of venueIds) {
        await apiFetch(baseUrl, `/api/trips/${tripId}/list`, {
          method: 'POST',
          cookie,
          body: { venueId: vid },
        });
      }
      contexts.push({ cookie, tripId });
    }

    // 1. FR-07: 20 eş zamanlı kullanıcı × 5 istek (100 örnek)
    const fr07Samples = [];
    for (let round = 0; round < 5; round += 1) {
      const batch = await Promise.all(
        contexts.map((ctx) =>
          apiFetch(baseUrl, '/api/venues?city=%C4%B0stanbul&sort=rating', { cookie: ctx.cookie }),
        ),
      );
      for (const r of batch) {
        if (r.status !== 200) throw new Error(`FR-07 status ${r.status}`);
        fr07Samples.push(r.ms);
      }
    }

    // 2. FR-15: 20 eş zamanlı kullanıcı × 2 tekrar (40 örnek)
    const fr15Samples = [];
    for (let round = 0; round < 2; round += 1) {
      const batch = await Promise.all(
        contexts.map((ctx) =>
          apiFetch(baseUrl, `/api/trips/${ctx.tripId}/route`, {
            method: 'POST',
            cookie: ctx.cookie,
            body: { confirmOverwrite: true },
          }),
        ),
      );
      for (const r of batch) {
        if (r.status !== 200) throw new Error(`FR-15 status ${r.status}`);
        fr15Samples.push(r.ms);
      }
    }

    // 3. FR-17: Tek kullanıcı × 35 tekrar plan düzenleme (reorder)
    const primary = contexts[0];
    const fr17Samples = [];
    for (let iter = 0; iter < 35; iter += 1) {
      const r = await apiFetch(baseUrl, `/api/trips/${primary.tripId}/plan/edit`, {
        method: 'POST',
        cookie: primary.cookie,
        body: { type: 'reorder', dayIndex: 1, fromIndex: 0, toIndex: 1 },
      });
      if (r.status !== 200) throw new Error(`FR-17 status ${r.status}`);
      fr17Samples.push(r.ms);
    }

    // 4. FR-33: Tek kullanıcı × 35 tekrar gecikme/atlama yeniden planlama
    await apiFetch(baseUrl, `/api/trips/${primary.tripId}/approve`, {
      method: 'POST',
      cookie: primary.cookie,
      body: { confirmUnplaced: true },
    });
    await query(
      `UPDATE trips SET status = 'in_progress', start_date = $1, end_date = $1 WHERE id = $2`,
      [todayIso, primary.tripId],
    );
    await query(`UPDATE trip_days SET trip_date = $1 WHERE trip_id = $2`, [todayIso, primary.tripId]);

    const fr33Samples = [];
    for (let iter = 0; iter < 35; iter += 1) {
      const todayRes = await apiFetch(baseUrl, `/api/trips/${primary.tripId}/today`, {
        cookie: primary.cookie,
      });
      if (todayRes.status !== 200) throw new Error(`FR-33 today status ${todayRes.status}`);
      const firstPending = todayRes.json.events.find(
        (e) => e.eventType === 'visit' && e.visitStatus === 'pending',
      );
      if (!firstPending) throw new Error('FR-33 pending visit bulunamadı');

      const rSkip = await apiFetch(baseUrl, `/api/trips/${primary.tripId}/tracking`, {
        method: 'POST',
        cookie: primary.cookie,
        body: { action: 'skip', eventId: firstPending.id },
      });
      if (rSkip.status !== 200) throw new Error(`FR-33 skip status ${rSkip.status}`);
      fr33Samples.push(rSkip.ms);

      const rUndo = await apiFetch(baseUrl, `/api/trips/${primary.tripId}/tracking`, {
        method: 'POST',
        cookie: primary.cookie,
        body: { action: 'undo' },
      });
      if (rUndo.status !== 200) throw new Error(`FR-33 undo status ${rUndo.status}`);
    }

    const report = [
      summarize('FR-07 Mekan Listeleme (20 es zamanli)', fr07Samples, 2000),
      summarize('FR-15 Otomatik Rota (20 es zamanli)', fr15Samples, 3000),
      summarize('FR-17 Plan Duzenleme (1 kullanici, 35x)', fr17Samples, 2000),
      summarize('FR-33 Yeniden Planlama (1 kullanici, 35x)', fr33Samples, 2000),
    ];

    console.log('\nGeziRota Performans Olcum Raporu (NFR-01 - NFR-03)');
    console.table(report);

    const allPassed = report.every((r) => r.passed);
    if (!allPassed) {
      console.error('Performans hedeflerinden en az biri p95 sinirini asti!');
      process.exitCode = 1;
    }
  } finally {
    if (perfEmails.length > 0) {
      await query(
        `DELETE FROM trips WHERE owner_id IN (SELECT id FROM users WHERE email = ANY($1::text[]))`,
        [perfEmails],
      );
      await query('DELETE FROM users WHERE email = ANY($1::text[])', [perfEmails]);
    }
    await new Promise((resolve) => server.close(resolve));
    await closePool();
  }
}

main().catch((err) => {
  console.error('Performans testi hatasi:', err);
  process.exit(1);
});
