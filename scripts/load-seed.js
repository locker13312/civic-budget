// npm run load:seed — дані для навантажувального тесту (spec Завдання 5):
// 50 тис. проєктів і 1 млн голосів. Генеруються в PostgreSQL через
// generate_series детерміновано: однакові числа на кожному прогоні.
// Окремо від SEED=1 стейджу і лише в базу з «load» у назві: seed спершу
// очищає всі таблиці.
import { fileURLToPath } from 'node:url';

import { buildContainer } from '../src/container.js';
import { buildIndexes, connectDb, migrate } from '../src/platform/db/index.js';
import { createLogger, loadSettings, runInContext } from '../src/platform/index.js';

export const VOTES_PER_VOTER = 5;

/**
 * Скільки чого створити. scale < 1 — для тесту, той самий розподіл.
 *
 * @param {number} [scale]
 * @returns {{
 *   authors: number,
 *   voters: number,
 *   activeVoters: number,
 *   finishedVoters: number,
 *   projects: { voting: number, finished: number, review: number },
 * }}
 */
export function loadPlan(scale = 1) {
  /**
   * @param {number} n
   * @returns {number}
   */
  const s = (n) => Math.max(VOTES_PER_VOTER, Math.round(n * scale));
  return {
    authors: s(10_000),
    // перші activeVoters голосують в активному раунді, перші finishedVoters —
    // у завершеному; решта ще не голосувала: це виборці сценарію «голос»
    voters: s(200_000),
    activeVoters: s(120_000),
    finishedVoters: s(80_000),
    projects: { voting: s(30_000), finished: s(15_000), review: s(5_000) },
  };
}

/** @typedef {ReturnType<typeof loadPlan>} LoadPlan */
/**
 * @typedef {{
 *   votingCycle: number,
 *   finishedCycle: number,
 *   projects: { first: number, last: number },
 *   freeVoters: { first: number, last: number },
 * }} LoadData
 */

export const TITLES = {
  voting: 'Навантаження: голосування',
  finished: 'Навантаження: завершено',
  review: 'Навантаження: модерація',
};

/**
 * Очищає базу і записує дані плану; підсумки завершеного раунду рахує сам
 * застосунок (results.tally), як адміністратор.
 *
 * @param {import('../src/platform/db/index.js').Db} db
 * @param {import('pino').Logger} logger
 * @param {LoadPlan} plan
 */
export async function seedLoad(db, logger, plan) {
  const { sql } = db;
  await sql`
    truncate users, cycles, category_limits, projects, reviews, votes, outcomes,
      progress_reports restart identity cascade
  `;
  await sql`
    insert into users (full_name, role, tax_id_hash, verified_at) values
      ('Адміністратор навантаження', 'admin', 'load-admin', now() - interval '200 days'),
      ('Модератор навантаження', 'moderator', 'load-moderator', now() - interval '200 days')
  `;
  await sql`
    insert into users (full_name, role, tax_id_hash, verified_at)
    select 'Автор ' || i, 'resident', 'load-author-' || i, now() - interval '200 days'
    from generate_series(1, ${plan.authors}::int) as i
  `;
  await sql`
    insert into users (full_name, role, tax_id_hash, verified_at)
    select 'Виборець ' || i, 'resident', 'load-voter-' || i, now() - interval '200 days'
    from generate_series(1, ${plan.voters}::int) as i
  `;

  // дні від now(): подання з/до, голосування з/до (як у статичних даних)
  const voting = await cycle(sql, TITLES.voting, [-60, -30, -5, 10], 5, 1);
  const finished = await cycle(sql, TITLES.finished, [-120, -90, -60, -30], 5, 20);
  const review = await cycle(sql, TITLES.review, [-40, -3, 4, 20], 5, 1);

  await projects(sql, voting, plan.projects.voting, plan.authors, 'approved');
  await projects(sql, finished, plan.projects.finished, plan.authors, 'approved');
  await projects(sql, review, plan.projects.review, plan.authors, 'submitted');
  await sql`
    insert into reviews (project_id, moderator_id, decision, decided_at)
    select p.id, 2, 'approve', p.submitted_at + interval '1 day'
    from projects p where p.status = 'approved'
  `;

  await votes(sql, voting, plan.activeVoters, plan.authors);
  await votes(sql, finished, plan.finishedVoters, plan.authors);
  await sql`analyze`;

  const { resultsService } = buildContainer({ storage: 'postgres', db, logger }).cradle;
  await runInContext({ bpId: 'load-seed', initiator: { id: 1, role: 'admin' } }, () =>
    resultsService.tally(finished),
  );
  await sql`analyze`;
  return { voting, finished, review };
}

/**
 * @param {import('postgres').Sql} sql
 * @param {string} title
 * @param {[number, number, number, number]} days
 * @param {number} maxVotes
 * @param {number} minVotes
 * @returns {Promise<number>} id раунду
 */
async function cycle(sql, title, [subFrom, subTo, voteFrom, voteTo], maxVotes, minVotes) {
  const at = (/** @type {number} */ days) => sql`now() + ${days}::int * interval '1 day'`;
  const [row] = await sql`
    insert into cycles (title, submission_from, submission_to, voting_from, voting_to,
                        max_votes, min_votes)
    values (${title}, ${at(subFrom)}, ${at(subTo)}, ${at(voteFrom)}, ${at(voteTo)},
            ${maxVotes}, ${minVotes})
    returning id
  `;
  const id = /** @type {number} */ (row?.id);
  // гроші в копійках, як у статичних даних
  await sql`
    insert into category_limits (cycle_id, category, budget, max_cost) values
      (${id}, 'small', 2000000000, 40000000),
      (${id}, 'large', 6000000000, 150000000)
  `;
  return id;
}

/**
 * Кожна четверта заявка — велика; вартість і автор — детерміновані від номера.
 *
 * @param {import('postgres').Sql} sql
 * @param {number} cycleId
 * @param {number} count
 * @param {number} authors
 * @param {'approved' | 'submitted'} status
 */
async function projects(sql, cycleId, count, authors, status) {
  await sql`
    insert into projects (cycle_id, author_id, category, title, cost, status, submitted_at)
    select ${cycleId}, 3 + (i % ${authors}::int),
      case when i % 4 = 0 then 'large' else 'small' end,
      'Проєкт ' || ${cycleId}::int || '-' || i,
      case when i % 4 = 0 then (500000 + (i::bigint * 7919) % 1000000) * 100
           else (10000 + (i::bigint * 104729) % 390000) * 100 end,
      ${status},
      c.submission_from + interval '1 day'
    from generate_series(1, ${count}::int) as i, cycles c
    where c.id = ${cycleId}
  `;
}

/**
 * Виборець v віддає VOTES_PER_VOTER голосів за різні проєкти раунду: номери
 * (v·7919 + k·⌊n/5⌋) mod n для k = 0..4 різні, бо k·⌊n/5⌋ < n.
 *
 * @param {import('postgres').Sql} sql
 * @param {number} cycleId
 * @param {number} voterCount
 * @param {number} authors
 */
async function votes(sql, cycleId, voterCount, authors) {
  await sql`
    with p as (
      select min(id) as first, count(*)::int as n from projects where cycle_id = ${cycleId}
    )
    insert into votes (voter_id, project_id, cycle_id, cast_at)
    select 2 + ${authors}::int + v,
      p.first + ((v::bigint * 7919 + k * (p.n / 5)) % p.n)::int,
      ${cycleId},
      c.voting_from + ((v * 5 + k) % 432000) * interval '1 second'
    from p, cycles c, generate_series(1, ${voterCount}::int) as v,
      generate_series(0, ${VOTES_PER_VOTER - 1}::int) as k
    where c.id = ${cycleId}
  `;
}

/**
 * Що потрібно сценарію k6: раунди, проєкти активного раунду і виборці, що ще
 * не голосували в ньому.
 *
 * @param {import('postgres').Sql} sql
 * @returns {Promise<LoadData>}
 */
export async function loadData(sql) {
  const cycles =
    await sql`select id, title from cycles where title = any(${Object.values(TITLES)}::text[])`;
  /**
   * @param {string} title
   * @returns {number}
   */
  const idOf = (title) => cycles.find((c) => c.title === title)?.id;
  const voting = idOf(TITLES.voting);
  const [projects] = await sql`
    select min(id)::int as first, max(id)::int as last from projects where cycle_id = ${voting}
  `;
  const [voters] = await sql`
    select min(u.id)::int as first, max(u.id)::int as last from users u
    where u.tax_id_hash like 'load-voter-%'
      and not exists (select 1 from votes v where v.voter_id = u.id and v.cycle_id = ${voting})
  `;
  return {
    votingCycle: voting,
    finishedCycle: idOf(TITLES.finished),
    projects: { first: projects?.first, last: projects?.last },
    freeVoters: { first: voters?.first, last: voters?.last },
  };
}

/**
 * Seed очищає всі таблиці, тож лише база навантаження.
 *
 * @param {string} url
 */
export function assertLoadDatabase(url) {
  const name = new URL(url).pathname.slice(1);
  if (!name.includes('load')) {
    throw new Error(
      `load:seed очищає базу; очікую базу з «load» у назві, а не «${name}»`,
    );
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const logger = createLogger();
  const url = loadSettings().databaseUrl;
  assertLoadDatabase(url);
  const db = await connectDb({ url, logger, max: 2, statementTimeoutMs: 600_000 });
  try {
    await migrate(db, logger, 'schema');
    await migrate(db, logger, 'data');
    await buildIndexes(db, logger);
    const started = Date.now();
    const plan = loadPlan();
    await seedLoad(db, logger, plan);
    const [counts] = await db.sql`
      select (select count(*) from projects)::int as projects,
             (select count(*) from votes)::int as votes,
             (select count(*) from users)::int as users
    `;
    logger.info(
      { ...counts, seconds: Math.round((Date.now() - started) / 1000) },
      'дані навантаження записано',
    );
  } finally {
    await db.close();
  }
}
