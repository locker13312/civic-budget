// seed навантаження на справжній БД (AC-5.1): той самий код, що в
// `npm run load:seed`, але в зменшеному масштабі
import assert from 'node:assert/strict';
import { after, describe, test } from 'node:test';

import { connectDb } from '../../src/platform/db/index.js';
import { createLogger } from '../../src/platform/index.js';
import {
  VOTES_PER_VOTER,
  loadData,
  loadPlan,
  seedLoad,
} from '../../scripts/load-seed.js';
import { createTestDatabase } from '../support/pg.js';

const silent = createLogger({ level: 'silent' });
const probe = await createTestDatabase();
await probe?.drop();
const skip = probe ? false : 'PostgreSQL недоступний';

/** @param {import('postgres').Sql} sql */
const snapshot = async (sql) => {
  const [row] = await sql`
    select
      (select count(*) from projects)::int as projects,
      (select count(*) from votes)::int as votes,
      (select count(*) from outcomes)::int as outcomes,
      (select md5(string_agg(voter_id || ':' || project_id, ',' order by voter_id, project_id))
         from votes) as votes_hash,
      (select max(n) from (select count(*)::int as n from votes v
         group by v.voter_id, v.cycle_id) x) as max_per_voter,
      (select min(c.max_votes) from cycles c) as max_votes
  `;
  return row;
};

describe('[AC-5.1] seed навантаження', { skip }, () => {
  /** @type {Array<() => Promise<void>>} */
  const cleanup = [];
  after(async () => {
    for (const fn of cleanup.reverse()) {
      await fn();
    }
  });

  /**
   * @param {import('../../scripts/load-seed.js').LoadPlan} plan
   */
  const seeded = async (plan) => {
    const database =
      /** @type {NonNullable<Awaited<ReturnType<typeof createTestDatabase>>>} */ (
        await createTestDatabase()
      );
    const db = await connectDb({ url: database.url, logger: silent, max: 2 });
    cleanup.push(database.drop, db.close);
    await seedLoad(db, silent, plan);
    return db;
  };

  test('створює дані плану, детерміновано і без порушення max_votes', async () => {
    const plan = loadPlan(0.01);
    const db = await seeded(plan);

    const first = await snapshot(db.sql);
    const { voting, finished, review } = plan.projects;
    assert.equal(first?.projects, voting + finished + review);
    assert.equal(
      first?.votes,
      (plan.activeVoters + plan.finishedVoters) * VOTES_PER_VOTER,
    );
    assert.equal(first?.outcomes, finished);
    assert.ok(first?.max_per_voter <= first?.max_votes);

    // повторний seed очищає базу і дає ті самі голоси
    await seedLoad(db, silent, plan);
    assert.deepEqual(await snapshot(db.sql), first);

    const data = await loadData(db.sql);
    assert.equal(data.projects.last - data.projects.first + 1, voting);
    assert.equal(
      data.freeVoters.last - data.freeVoters.first + 1,
      plan.voters - plan.activeVoters,
    );
  });

  test('підсумки раунду з 12 тис. заявок: більше, ніж параметрів у запиті PostgreSQL', async () => {
    const db = await seeded({
      authors: 20,
      voters: 200,
      activeVoters: 100,
      finishedVoters: 100,
      projects: { voting: 50, finished: 12_000, review: 10 },
    });
    const [row] = await db.sql`select count(*)::int as n from outcomes`;
    assert.equal(row?.n, 12_000);
  });
});
