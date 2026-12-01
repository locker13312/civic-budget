// адаптер: підключає модуль заявок @civic/projects до застосунку. Сам модуль
// знає лише свої порти (packages/projects/src/ports.ts); тут вони
// реалізуються через сервіси раундів і користувачів, контекст запиту,
// годинник і логер (adr/0015). Репозиторії — repository.pg.js і
// repository.memory.js поруч.
import { createProjectsService as createCore } from '@civic/projects';

import { limitFor, phaseAt } from '../cycles/index.js';
import { requireUser } from '../identity/index.js';

/**
 * @typedef {import('@civic/projects').Project} Project
 * @typedef {import('@civic/projects').ProjectDraft} ProjectDraft
 * @typedef {import('@civic/projects').Review} Review
 * @typedef {import('@civic/projects').ProjectsRepository} ProjectsRepository
 * @typedef {import('@civic/projects').Idempotency} Idempotency
 * @typedef {import('@civic/projects').ProjectWithAuthor} ProjectWithAuthor
 * @typedef {import('@civic/projects').ProjectsService} ProjectsService
 */

/**
 * Правила раунду, потрібні заявкам (порт CycleRules).
 *
 * @param {import('../cycles/index.js').Cycle} cycle
 * @returns {import('@civic/projects').CycleRules}
 */
export function cycleRules(cycle) {
  return {
    id: cycle.id,
    phaseAt: (moment) => phaseAt(cycle, moment),
    maxCost: (category) => limitFor(cycle, category).maxCost,
  };
}

/**
 * @param {{
 *   projectsRepository: ProjectsRepository,
 *   cyclesService: import('../cycles/index.js').CyclesService,
 *   identityService: import('../identity/index.js').IdentityService,
 *   clock: import('../platform/index.js').Clock,
 *   logger: import('pino').Logger,
 * }} deps
 * @returns {ProjectsService}
 */
export function createProjectsService({
  projectsRepository,
  cyclesService,
  identityService,
  clock,
  logger,
}) {
  return createCore({
    projectsRepository,
    cycles: { get: async (cycleId) => cycleRules(await cyclesService.get(cycleId)) },
    identity: {
      currentUser: (...roles) => requireUser(...roles),
      namesOf: async (ids) => {
        const users = await identityService.findByIds(ids);
        return new Map([...users].map(([id, user]) => [id, user.fullName]));
      },
    },
    clock,
    logger,
  });
}
