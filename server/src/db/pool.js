import pg from 'pg';
import { env } from '../config/env.js';

const { Pool } = pg;

let poolInstance = null;

export function createPool(connectionString = env.databaseUrl) {
  if (!connectionString) {
    throw new Error(
      'DATABASE_URL ortam değişkeni tanımlı değil. Lütfen .env.example dosyasını .env olarak kopyalayıp doldurun.',
    );
  }

  const pool = new Pool({
    connectionString,
    max: 20, // A4: En fazla 20 eş zamanlı kullanıcı
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000,
    // NFR-16: Veritabanı oturum saat dilimi Europe/Istanbul
    options: '-c timezone=Europe/Istanbul',
  });

  return pool;
}

export function getPool() {
  if (!poolInstance) {
    poolInstance = createPool();
  }
  return poolInstance;
}

export function setPool(pool) {
  poolInstance = pool;
}

export async function query(text, params = []) {
  return getPool().query(text, params);
}

/**
 * NFR-15: Birden fazla kaydı değiştiren işlemler ya tamamen ya hiç uygulanır.
 */
export async function withTransaction(fn) {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function closePool() {
  if (poolInstance) {
    const current = poolInstance;
    poolInstance = null;
    await current.end();
  }
}
