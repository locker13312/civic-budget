// сервіс заявок: сценарії 1 і 2, читання заявок і списки раунду сторінками.
// Усі залежності — порти з конструктора; модуль не знає ні про PostgreSQL,
// ні про DI-контейнер, ні про HTTP.
import { createHash } from 'node:crypto';

import { review, submit } from './domain.js';
import { ProjectNotFoundError, ProjectsError } from './errors.js';
import type { Idempotency, Page, ProjectsDeps } from './ports.js';
import type {
  Category,
  Decision,
  Project,
  ProjectPage,
  ProjectWithAuthor,
  Review,
} from './types.js';

export const DEFAULT_PAGE = 50;
export const MAX_PAGE = 200;

export interface ProjectsService {
  get(id: number): Promise<Project>;
  /** Заявки одним запитом (для списків, без N+1). */
  getMany(ids: readonly number[]): Promise<Map<number, Project>>;
  /** Заявка разом з рішенням модератора. */
  details(id: number): Promise<{ project: Project; review: Review | null }>;
  /** Усі заявки раунду в будь-якому статусі, без авторів (для підсумків). */
  inCycle(cycleId: number): Promise<Project[]>;
  /** Сторінка заявок раунду з іменем автора (аудит Завдання 5). */
  pageByCycle(
    cycleId: number,
    page?: Partial<Page>,
  ): Promise<ProjectPage<ProjectWithAuthor>>;
  /** Сценарій 1. Повтор з тим самим Idempotency-Key повертає ту саму заявку. */
  submit(
    cycleId: number,
    input: { category: Category; title: string; cost: number },
    idempotencyKey: string | null,
  ): Promise<{ project: Project; replayed: boolean }>;
  /** Сценарій 2. Статус і Review змінюються разом (транзакція в репозиторії). */
  review(
    projectId: number,
    input: { decision: Decision; reason: string },
  ): Promise<Review>;
}

/**
 * Відбиток тіла запиту для Idempotency-Key: той самий ключ з іншим тілом —
 * помилка клієнта, а не повтор.
 */
function fingerprint(payload: unknown): string {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

export function createProjectsService({
  projectsRepository,
  cycles,
  identity,
  clock,
  logger,
}: ProjectsDeps): ProjectsService {
  const get = async (id: number): Promise<Project> => {
    const project = await projectsRepository.findById(id);
    if (!project) {
      throw new ProjectNotFoundError(id);
    }
    return project;
  };

  return {
    get,

    async getMany(ids) {
      const projects = await projectsRepository.findByIds([...new Set(ids)]);
      return new Map(projects.map((project) => [project.id, project]));
    },

    async details(id) {
      const project = await get(id);
      return { project, review: await projectsRepository.reviewOf(id) };
    },

    async inCycle(cycleId) {
      return projectsRepository.listByCycle(cycleId);
    },

    async pageByCycle(cycleId, { limit = DEFAULT_PAGE, after = null } = {}) {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_PAGE) {
        throw new ProjectsError(`limit має бути від 1 до ${MAX_PAGE}`);
      }
      await cycles.get(cycleId);
      // на одну більше: так видно, чи є наступна сторінка
      const rows = await projectsRepository.pageByCycle(cycleId, {
        limit: limit + 1,
        after,
      });
      const items = rows.slice(0, limit);
      // автори лише цієї сторінки, одним запитом
      const names = await identity.namesOf(items.map((p) => p.authorId));
      return {
        items: items.map((project) => ({
          ...project,
          author: { id: project.authorId, fullName: names.get(project.authorId) ?? '' },
        })),
        next: rows.length > limit ? (items.at(-1)?.id ?? null) : null,
      };
    },

    async submit(cycleId, input, idempotencyKey) {
      const author = identity.currentUser('resident');
      const cycle = await cycles.get(cycleId);
      const draft = submit({ cycle, author, ...input, now: clock.now() });
      const idempotency: Idempotency = {
        idempotencyKey,
        requestHash: fingerprint({ cycleId, ...input }),
      };
      const result = await projectsRepository.insertSubmission(draft, idempotency);
      logger.info(
        { projectId: result.project.id, replayed: result.replayed },
        'заявку подано',
      );
      return result;
    },

    async review(projectId, input) {
      const moderator = identity.currentUser('moderator');
      const project = await get(projectId);
      const cycle = await cycles.get(project.cycleId);
      const decided = review(project, { cycle, moderator, ...input, now: clock.now() });
      await projectsRepository.saveReview(decided.project, decided.review);
      logger.info({ projectId, decision: input.decision }, 'рішення модератора');
      return decided.review;
    },
  };
}
