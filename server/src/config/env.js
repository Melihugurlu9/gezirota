import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { SYSTEM_LIMITS } from '@gezirota/shared/businessRules';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootEnvPath = path.resolve(__dirname, '../../../.env');

// Root .env dosyasını yükle (mevcut ortam değişkenlerini ezmez)
dotenv.config({ path: rootEnvPath });

// NFR-16: Varsayılan süreç saat dilimi Europe/Istanbul
if (!process.env.TZ) {
  process.env.TZ = SYSTEM_LIMITS.TIMEZONE;
}

function parseBool(value, fallback) {
  if (value === undefined || value === '') return fallback;
  return String(value).toLowerCase() === 'true' || value === '1';
}

function parseIntBounded(value, fallback, min) {
  const parsed = Number.parseInt(value, 10);
  if (Number.isNaN(parsed)) return fallback;
  return parsed < min ? min : parsed;
}

export const env = Object.freeze({
  nodeEnv: process.env.NODE_ENV || 'development',
  isProduction: process.env.NODE_ENV === 'production',
  isTest: process.env.NODE_ENV === 'test',
  port: parseIntBounded(process.env.PORT, 3001, 1),
  clientOrigin: process.env.CLIENT_ORIGIN || 'http://localhost:5173',
  timezone: process.env.TZ || SYSTEM_LIMITS.TIMEZONE,

  databaseUrl:
    process.env.NODE_ENV === 'test' && process.env.TEST_DATABASE_URL
      ? process.env.TEST_DATABASE_URL
      : process.env.DATABASE_URL || '',

  sessionCookieName: process.env.SESSION_COOKIE_NAME || 'gezirota_sid',
  sessionCookieSecure: parseBool(
    process.env.SESSION_COOKIE_SECURE,
    process.env.NODE_ENV === 'production',
  ),

  // NFR-04: bcrypt maliyeti en az 10 olmalıdır
  bcryptRounds: parseIntBounded(
    process.env.BCRYPT_ROUNDS,
    SYSTEM_LIMITS.BCRYPT_MIN_ROUNDS,
    SYSTEM_LIMITS.BCRYPT_MIN_ROUNDS,
  ),

  // Dış servis ayarları (yalnızca sunucuda, NFR-07)
  orsApiBaseUrl: process.env.ORS_API_BASE_URL || 'https://api.heigit.org',
  orsApiKey: process.env.ORS_API_KEY || '',
  mockExternalServices: parseBool(process.env.MOCK_EXTERNAL_SERVICES, false),

  // Özellik bayrakları
  features: Object.freeze({
    transit: parseBool(process.env.ENABLE_TRANSIT, true),
    discover: parseBool(process.env.ENABLE_DISCOVER, true),
    chat: parseBool(process.env.ENABLE_CHAT, true),
  }),

  // Test edilebilirlik: MOCK_NOW (NFR-17)
  mockNow: process.env.MOCK_NOW || '',
});
