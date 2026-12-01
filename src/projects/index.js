// заявки, модерація, статуси заявок. Правила й сервіс — окремий пакет
// @civic/projects (Завдання 5, adr/0015); тут адаптери до застосунку і
// сховища. Інші модулі імпортують заявки лише звідси (R2).
import { review as reviewRules, submit as submitRules } from '@civic/projects';

import { cycleRules } from './service.js';

export {
  DEFAULT_PAGE,
  Decision,
  MAX_PAGE,
  ProjectStatus,
  ReviewError,
  SubmissionError,
} from '@civic/projects';
export { createMemoryProjectsRepository } from './repository.memory.js';
export { createPgProjectsRepository } from './repository.pg.js';
export { createProjectsService } from './service.js';

/** @typedef {import('@civic/projects').Project} Project */
/** @typedef {import('@civic/projects').ProjectDraft} ProjectDraft */
/** @typedef {import('@civic/projects').Review} Review */
/** @typedef {import('@civic/projects').ProjectsService} ProjectsService */
/** @typedef {import('@civic/projects').ProjectsRepository} ProjectsRepository */
/** @typedef {import('@civic/projects').Idempotency} Idempotency */
/** @typedef {import('@civic/projects').ProjectWithAuthor} ProjectWithAuthor */
/** @typedef {import('@civic/projects').Page} Page */
/**
 * @template T
 * @typedef {import('@civic/projects').ProjectPage<T>} ProjectPage
 */

/**
 * Сценарій 1 з раундом застосунку (правила — у пакеті).
 *
 * @param {Omit<Parameters<typeof submitRules>[0], 'cycle'> & { cycle: import('../cycles/index.js').Cycle }} input
 * @returns {ProjectDraft}
 */
export function submit(input) {
  return submitRules({ ...input, cycle: cycleRules(input.cycle) });
}

/**
 * Сценарій 2 з раундом застосунку (правила — у пакеті).
 *
 * @param {Project} project
 * @param {Omit<Parameters<typeof reviewRules>[1], 'cycle'> & { cycle: import('../cycles/index.js').Cycle }} input
 * @returns {ReturnType<typeof reviewRules>}
 */
export function review(project, input) {
  return reviewRules(project, { ...input, cycle: cycleRules(input.cycle) });
}
