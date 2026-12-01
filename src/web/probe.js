// зонд навантаження (spec Завдання 5): вмикається лише CIVIC_LOAD_PROBE=1,
// на стейджі й проді цих маршрутів немає. Дає раннеру навантаження те, чого
// не видно ззовні процесу: час по модулях кожного запиту, завантаження
// event loop (CPU проти очікування), пам'ять і зразки SQL з параметрами для
// EXPLAIN ANALYZE.
import { performance } from 'node:perf_hooks';

import { currentContext } from '../platform/index.js';

/**
 * @typedef {{
 *   route: string,
 *   phase: string,
 *   status: number,
 *   ms: number,
 *   timings: Record<string, number>,
 * }} RequestRecord
 * @typedef {{ queries(): Array<{ text: string, params: unknown[] }> }} LoadProbe
 */

/**
 * @param {import('fastify').FastifyInstance} app
 * @param {LoadProbe} probe
 */
export function registerLoadProbe(app, probe) {
  /** @type {RequestRecord[]} */
  let records = [];
  let elu = performance.eventLoopUtilization();

  app.addHook('onResponse', async (request, reply) => {
    const route = request.routeOptions.url;
    if (!route || route.startsWith('/internal/')) {
      return;
    }
    const phase = request.headers['x-load-phase'];
    records.push({
      route: `${request.method} ${route}`,
      phase: typeof phase === 'string' ? phase : '',
      status: reply.statusCode,
      ms: reply.elapsedTime,
      timings: currentContext()?.timings ?? {},
    });
  });

  // частка часу, коли event loop був зайнятий (CPU), з попереднього виклику
  app.get('/internal/load/stats', async () => {
    const now = performance.eventLoopUtilization();
    const delta = performance.eventLoopUtilization(now, elu);
    elu = now;
    const memory = process.memoryUsage();
    return {
      elu: delta.utilization,
      rss: memory.rss,
      heapUsed: memory.heapUsed,
      heapTotal: memory.heapTotal,
    };
  });

  // записи про запити з останнього виклику; раннер забирає їх після прогону
  app.get('/internal/load/requests', async () => {
    const drained = records;
    records = [];
    return drained;
  });

  app.get('/internal/load/queries', async () => probe.queries());
}
