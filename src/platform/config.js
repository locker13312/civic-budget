import { existsSync } from 'node:fs';

/**
 * @typedef {object} Settings
 * @property {string} databaseUrl
 * @property {string | undefined} gitSha
 * @property {string} host
 * @property {number} port
 * @property {boolean} seed записати статичні дані на старті (лише стейдж)
 * @property {number} shutdownDelayMs скільки після SIGTERM `/ready` дає 503 до закриття
 * @property {boolean} loadProbe зонд навантаження: час по модулях і /internal/load (лише виміри)
 */

/**
 * Налаштування з оточення.
 *
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Settings}
 */
export function loadSettings(env = process.env) {
  if (env === process.env) {
    loadDotEnv();
  }
  return Object.freeze({
    // 55432, а не 5432–5434: не конфліктує з PostgreSQL, уже встановленим локально
    databaseUrl:
      env.CIVIC_DATABASE_URL ?? 'postgres://civic:civic@127.0.0.1:55432/civic_budget',
    gitSha: env.GIT_SHA || undefined,
    // лише локально: на Windows 0.0.0.0 викликає запит брандмауера
    host: env.HOST ?? '127.0.0.1',
    port: Number(env.PORT ?? 3000),
    seed: env.SEED === '1',
    shutdownDelayMs: Number(env.CIVIC_SHUTDOWN_DELAY_MS ?? 5000),
    loadProbe: env.CIVIC_LOAD_PROBE === '1',
  });
}

let dotEnvLoaded = false;

// .env поруч з package.json (не комітиться): напр. CIVIC_DATABASE_URL
function loadDotEnv() {
  if (dotEnvLoaded) {
    return;
  }
  dotEnvLoaded = true;
  if (existsSync('.env')) {
    process.loadEnvFile('.env');
  }
}
