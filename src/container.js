// точка збирання (composition root): єдине місце, де вирішується, яке сховище
// і які ресурси отримують сервіси. Сервіси бачать залежності через awilix,
// а не через параметри кожної функції (adr/0008).
import { InjectionMode, asFunction, asValue, createContainer } from 'awilix';

import {
  createCyclesService,
  createMemoryCyclesRepository,
  createPgCyclesRepository,
} from './cycles/index.js';
import {
  createIdentityService,
  createMemoryIdentityRepository,
  createPgIdentityRepository,
} from './identity/index.js';
import { countUsers } from './platform/db/index.js';
import { createLogger, createReadiness, systemClock, timed } from './platform/index.js';
import {
  createMemoryProjectsRepository,
  createPgProjectsRepository,
  createProjectsService,
} from './projects/index.js';
import {
  createMemoryResultsRepository,
  createPgResultsRepository,
  createResultsService,
} from './results/index.js';
import {
  createMemoryVotingRepository,
  createPgVotingRepository,
  createVotingService,
} from './voting/index.js';
import { seedStaticData } from './seed.js';

/**
 * @typedef {'memory' | 'postgres'} Storage
 * @typedef {import('./web/app.js').Services & {
 *   clock: import('./platform/index.js').Clock,
 *   identityRepository: import('./identity/index.js').IdentityRepository,
 *   cyclesRepository: import('./cycles/index.js').CyclesRepository,
 *   projectsRepository: import('./projects/index.js').ProjectsRepository,
 *   votingRepository: import('./voting/index.js').VotingRepository,
 *   resultsRepository: import('./results/index.js').ResultsRepository,
 * }} Cradle
 */

/**
 * @param {{
 *   storage?: Storage,
 *   db?: import('./platform/db/index.js').Db,
 *   logger?: import('pino').Logger,
 *   clock?: import('./platform/index.js').Clock,
 *   timing?: boolean,
 * }} [options] для postgres потрібен db, уже підключений через connectDb;
 *   timing — рахувати час по модулях (зонд навантаження, spec Завдання 5)
 */
export function buildContainer({
  storage = 'memory',
  db,
  logger = createLogger(),
  clock = systemClock,
  timing = false,
} = {}) {
  const container = createContainer({ injectionMode: InjectionMode.PROXY, strict: true });
  /**
   * Фабрика модуля; із зондом її результат рахує свій час (platform/timing.js).
   *
   * @template {object} T
   * @param {string} key
   * @param {(cradle: Cradle & { db: import('./platform/db/index.js').Db }) => T} factory
   * @returns {import('awilix').Resolver<T>}
   */
  const part = (key, factory) =>
    asFunction(timing ? (cradle) => timed(key, factory(cradle)) : factory).singleton();

  container.register({
    logger: asValue(logger),
    clock: asValue(clock),
  });

  if (storage === 'memory') {
    container.register({
      identityRepository: part('identity.db', createMemoryIdentityRepository),
      cyclesRepository: part('cycles.db', createMemoryCyclesRepository),
      projectsRepository: part('projects.db', createMemoryProjectsRepository),
      votingRepository: part('voting.db', createMemoryVotingRepository),
      resultsRepository: part('results.db', createMemoryResultsRepository),
      readiness: asValue(createReadiness(async () => {})),
    });
  } else {
    if (!db) {
      throw new Error('для сховища postgres потрібен db з connectDb');
    }
    container.register({
      db: asValue(db),
      identityRepository: part('identity.db', createPgIdentityRepository),
      cyclesRepository: part('cycles.db', createPgCyclesRepository),
      projectsRepository: part('projects.db', createPgProjectsRepository),
      votingRepository: part('voting.db', createPgVotingRepository),
      resultsRepository: part('results.db', createPgResultsRepository),
      readiness: asValue(createReadiness(() => db.ping())),
    });
  }

  container.register({
    identityService: part('identity', createIdentityService),
    cyclesService: part('cycles', createCyclesService),
    projectsService: part('projects', createProjectsService),
    votingService: part('voting', createVotingService),
    resultsService: part('results', createResultsService),
  });

  return /** @type {import('awilix').AwilixContainer<Cradle>} */ (container);
}

/**
 * Статичні дані в PostgreSQL окремо від міграцій (spec Завдання 4): лише
 * якщо користувачів ще немає, тож повторний запуск нічого не дублює.
 *
 * @param {import('./platform/db/index.js').Db} db
 * @param {import('pino').Logger} logger
 * @returns {Promise<boolean>} чи записано дані
 */
export async function seedIfEmpty(db, logger) {
  const users = await countUsers(db);
  if (users > 0) {
    logger.info({ users }, 'статичні дані вже є, пропускаю');
    return false;
  }
  const { cycles } = await seedStaticData(
    buildContainer({ storage: 'postgres', db, logger }).cradle,
  );
  logger.info({ cycles: Object.keys(cycles).length }, 'статичні дані записано');
  return true;
}
