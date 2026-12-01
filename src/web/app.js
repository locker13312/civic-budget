import Fastify, { LogController } from 'fastify';

import { currentContext } from '../platform/index.js';
import { registerRequestContext, requestId } from './context.js';
import { registerErrorHandling } from './errors.js';
import { registerLoadProbe } from './probe.js';
import { cyclesRoutes } from './routes/cycles.js';
import { projectsRoutes } from './routes/projects.js';
import { systemRoutes } from './routes/system.js';

/**
 * Сервіси, які роути отримують з DI-контейнера (src/container.js).
 *
 * @typedef {{
 *   identityService: import('../identity/index.js').IdentityService,
 *   cyclesService: import('../cycles/index.js').CyclesService,
 *   projectsService: import('../projects/index.js').ProjectsService,
 *   votingService: import('../voting/index.js').VotingService,
 *   resultsService: import('../results/index.js').ResultsService,
 *   readiness: import('../platform/index.js').Readiness,
 *   logger: import('pino').Logger,
 * }} Services
 */

/**
 * Збирає HTTP-застосунок; listen викликає server.js.
 *
 * @param {Services} services
 * @param {{ probe?: import('./probe.js').LoadProbe }} [options] probe — зонд
 *   навантаження (spec Завдання 5), лише за CIVIC_LOAD_PROBE=1
 * @returns {import('fastify').FastifyInstance}
 */
export function buildApp(services, { probe } = {}) {
  const app = Fastify({
    loggerInstance: /** @type {import('fastify').FastifyBaseLogger} */ (services.logger),
    genReqId: requestId,
    // рядок про запит пишемо самі в onResponse, з bpId і користувачем
    logController: new LogController({ disableRequestLogging: true }),
  });

  registerRequestContext(app, services.identityService, { timed: Boolean(probe) });
  registerErrorHandling(app);
  if (probe) {
    registerLoadProbe(app, probe);
  }

  // рядок про кожен запит пише логер з контексту, тож у ньому є bpId і користувач
  app.addHook('onResponse', async (request, reply) => {
    services.logger.info(
      {
        method: request.method,
        url: request.url,
        statusCode: reply.statusCode,
        ms: Math.round(reply.elapsedTime),
        // скільки запитів до БД коштував запит: N+1 видно в лозі (аудит, п. 1)
        queries: currentContext()?.queries ?? 0,
      },
      'запит виконано',
    );
  });

  // під час зупинки keep-alive з'єднання не лишаються відкритими: інакше
  // запит, що доробився після close(), тримав би сокет і процес не виходив
  // би (знайшов тест blue-green, AC-4.7)
  app.addHook('onSend', async (_request, reply) => {
    if (services.readiness.draining) {
      reply.header('connection', 'close');
    }
  });

  systemRoutes(app, services);
  cyclesRoutes(app, services);
  projectsRoutes(app, services);

  return app;
}
