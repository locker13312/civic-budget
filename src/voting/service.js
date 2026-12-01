import { requireUser } from '../identity/index.js';
import { castVote } from './domain.js';

/**
 * @typedef {import('./domain.js').Vote} Vote
 * @typedef {import('./domain.js').VoteCounts} VoteCounts
 * @typedef {{
 *   castVote(
 *     intent: { voterId: number, cycleId: number },
 *     decide: (voterVotes: ReadonlyArray<Vote>) => Vote,
 *   ): Promise<Vote>,
 *   byVoter(voterId: number, cycleId: number): Promise<Vote[]>,
 *   countsForCycle(cycleId: number): Promise<VoteCounts>,
 *   countsForProjects(cycleId: number, projectIds: ReadonlyArray<number>): Promise<VoteCounts>,
 * }} VotingRepository
 */

/**
 * @param {{
 *   votingRepository: VotingRepository,
 *   projectsService: import('../projects/index.js').ProjectsService,
 *   cyclesService: import('../cycles/index.js').CyclesService,
 *   clock: import('../platform/index.js').Clock,
 *   logger: import('pino').Logger,
 * }} deps
 */
export function createVotingService({
  votingRepository,
  projectsService,
  cyclesService,
  clock,
  logger,
}) {
  return {
    /**
     * Сценарій 3. Перевірку правил і вставку репозиторій виконує атомарно:
     * decide отримує голоси виборця, прочитані в тій самій транзакції.
     *
     * @param {number} projectId
     * @returns {Promise<Vote>}
     */
    async cast(projectId) {
      const voter = requireUser('resident');
      const project = await projectsService.get(projectId);
      const cycle = await cyclesService.get(project.cycleId);
      const now = clock.now();
      const vote = await votingRepository.castVote(
        { voterId: voter.id, cycleId: cycle.id },
        (voterVotes) => castVote({ voter, project, cycle, voterVotes, now }),
      );
      logger.info({ projectId }, 'голос прийнято');
      return vote;
    },

    /**
     * @param {number} cycleId
     * @returns {Promise<Vote[]>}
     */
    async myVotes(cycleId) {
      const voter = requireUser();
      await cyclesService.get(cycleId);
      return votingRepository.byVoter(voter.id, cycleId);
    },

    /**
     * Зараховані голоси раунду; правило зарахування живе лише в voting.
     *
     * @param {number} cycleId
     * @returns {Promise<VoteCounts>}
     */
    async countsForCycle(cycleId) {
      return votingRepository.countsForCycle(cycleId);
    },

    /**
     * Сторінка заявок раунду з автором і поточною кількістю голосів; голоси
     * рахуються лише для заявок сторінки (аудит Завдання 5).
     *
     * @param {number} cycleId
     * @param {Partial<import('../projects/index.js').Page>} [page]
     * @returns {Promise<import('../projects/index.js').ProjectPage<
     *   import('../projects/index.js').ProjectWithAuthor & { votes: number }>>}
     */
    async pageWithCounts(cycleId, page) {
      const { items, next } = await projectsService.pageByCycle(cycleId, page);
      const counts = await votingRepository.countsForProjects(
        cycleId,
        items.map((project) => project.id),
      );
      return {
        items: items.map((project) => ({
          ...project,
          votes: counts.get(project.id) ?? 0,
        })),
        next,
      };
    },
  };
}

/** @typedef {ReturnType<typeof createVotingService>} VotingService */
