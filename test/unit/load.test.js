// навантажувальний тест (spec Завдання 5): звіт, час по модулях, зонд,
// задача load у CI. Самі виміри — `npm run load` і `npm run profile`.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';

import { parse } from 'yaml';

import { buildContainer } from '../../src/container.js';
import {
  createLogger,
  currentContext,
  runInContext,
  timed,
} from '../../src/platform/index.js';
import { seedStaticData } from '../../src/seed.js';
import { buildApp } from '../../src/web/index.js';
import {
  assertLoadDatabase,
  loadPlan,
  VOTES_PER_VOTER,
} from '../../scripts/load-seed.js';
import {
  ENDPOINTS,
  cpuHotspots,
  fromK6,
  moduleShares,
  percentile,
  renderReport,
  spread,
  worstEndpoint,
} from '../../scripts/load.js';

const read = (/** @type {string} */ path) =>
  readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

describe('[AC-5.1] план даних навантаження', () => {
  test('50 тис. проєктів і 1 млн голосів, без порушення max_votes', () => {
    const plan = loadPlan();
    const { voting, finished, review } = plan.projects;

    assert.equal(voting + finished + review, 50_000);
    assert.equal((plan.activeVoters + plan.finishedVoters) * VOTES_PER_VOTER, 1_000_000);
    // кожен виборець голосує VOTES_PER_VOTER разів у раунді з max_votes = 5
    assert.ok(VOTES_PER_VOTER <= 5);
    // лишаються виборці, що ще не голосували в активному раунді
    assert.ok(plan.voters - plan.activeVoters >= 50_000);
  });

  test('seed очищає базу, тож лише база з «load» у назві', () => {
    assert.doesNotThrow(() => assertLoadDatabase('postgres://u:p@h:1/civic_load'));
    assert.throws(
      () => assertLoadDatabase('postgres://u:p@h:1/civic_budget'),
      /очікую базу з «load»/,
    );
  });
});

/** @param {number} p95 */
const k6Summary = (p95) => ({
  metrics: {
    ...Object.fromEntries(
      ENDPOINTS.flatMap((name, i) => [
        [
          `http_req_duration{name:${name},phase:measure}`,
          {
            values: { med: 1 + i, 'p(95)': p95 + i, 'p(99)': p95 * 2, count: 60 },
            thresholds: { 'max>=0': { ok: true } },
          },
        ],
        [`http_req_failed{name:${name},phase:measure}`, { values: { rate: 0 } }],
      ]),
    ),
    'http_reqs{phase:measure}': { values: { count: 600 } },
  },
});

describe('[AC-5.2] звіт npm run load', () => {
  test('медіана і розкид по прогонах; перцентиль найближчого рангу', () => {
    assert.deepEqual(spread([30, 10, 20, 50, 40]), { median: 30, min: 10, max: 50 });
    assert.deepEqual(spread([1, 3]), { median: 2, min: 1, max: 3 });
    assert.equal(percentile([5, 1, 4, 2, 3], 95), 5);
    assert.equal(
      percentile(
        Array.from({ length: 100 }, (_, i) => i + 1),
        95,
      ),
      95,
    );
  });

  test('підсумок k6: p50/p95/p99 кожного ендпойнта, RPS, пороги', () => {
    const run = fromK6(k6Summary(100));

    assert.deepEqual(run.endpoints['GET /cycles'], {
      med: 4,
      p95: 103,
      p99: 200,
      count: 60,
      failed: 0,
    });
    assert.equal(run.rps, 10);
    assert.equal(run.thresholdsOk, true);

    const over = k6Summary(100);
    const name = `http_req_duration{name:${ENDPOINTS[0]},phase:measure}`;
    /** @type {import('../../scripts/load.js').K6Summary} */ (over).metrics[
      name
    ].thresholds = { 'p(95)<50': { ok: false } };
    assert.equal(fromK6(over).thresholdsOk, false);
  });

  test('звіт містить /version, умови прогону, перцентилі з розкидом, CPU і RAM', () => {
    const runs = [100, 120, 110].map((p95) => ({
      ...fromK6(k6Summary(p95)),
      elu: { mean: 0.4, max: 0.8 },
      memory: { rss: 300 * 2 ** 20, heapUsed: 150 * 2 ** 20 },
      db: { app: 20_000, postgres: 8_000 },
    }));
    const worst = worstEndpoint(runs);
    const report = renderReport({
      meta: { 'Коміт (/version)': '`abcdef123456`', Частота: '10 запитів/с' },
      runs,
      worst,
      shares: moduleShares([
        { route: worst, phase: 'measure', status: 200, ms: 10, timings: { voting: 4 } },
      ]),
    });

    assert.equal(worst, ENDPOINTS.at(-1));
    assert.match(report, /Коміт \(\/version\): `abcdef123456`/);
    assert.match(
      report,
      /\| `GET \/cycles` \| 60 \| 4\.0 \(4\.0–4\.0\) \| 113 \(103–123\) \|/,
    );
    assert.match(report, /event loop utilization.*40\.0%/);
    assert.match(report, /пік RSS: 300 МБ/);
    assert.match(report, /Очікування з'єднання з пулу.*12\.0 с/);
  });
});

describe('[AC-5.3] час по модулях і профіль', () => {
  test('власний час модуля: вкладений виклик іншого модуля не рахується двічі', async () => {
    const tick = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));
    const inner = timed('projects', {
      async get() {
        await tick(40);
        return 1;
      },
    });
    const outer = timed('voting', {
      async list() {
        await tick(20);
        return inner.get();
      },
    });

    const timings = await runInContext({ bpId: 't', timed: true }, async () => {
      await outer.list();
      return /** @type {Record<string, number>} */ (currentContext()?.timings);
    });

    assert.ok(timings.projects >= 35 && timings.projects < 80, String(timings.projects));
    assert.ok(timings.voting >= 15 && timings.voting < 40, String(timings.voting));
  });

  test('без зонда обгортки немає: контекст без timings', async () => {
    const target = { get: () => 1 };
    const result = runInContext({ bpId: 't' }, () => timed('x', target).get());
    assert.equal(result, 1);
  });

  test('частки модулів у запитах, не швидших за p95; решта — web', () => {
    const fast = Array.from({ length: 19 }, () => ({
      route: 'GET /x',
      phase: 'measure',
      status: 200,
      ms: 10,
      timings: { voting: 5 },
    }));
    const slow = {
      route: 'GET /x',
      phase: 'measure',
      status: 200,
      ms: 100,
      timings: { voting: 10, 'voting.db': 30, projects: 20 },
    };
    const shares = moduleShares([...fast, slow]);

    assert.equal(shares.p95, 10);
    assert.equal(shares.slow, 20);
    const total = 19 * 10 + 100;
    assert.equal(shares.modules.voting?.total, 19 * 5 + 40);
    assert.equal(shares.modules.voting?.db, 30);
    assert.equal(shares.modules.web?.total, total - (19 * 5 + 40) - 20);
    assert.equal(shares.modules.projects?.share, 20 / total);
  });

  test('профіль CPU: власний час функцій без простою, частка від зайнятого', () => {
    const frame = (/** @type {string} */ functionName, url = '', lineNumber = 0) => ({
      functionName,
      url,
      lineNumber,
    });
    const hot = cpuHotspots({
      startTime: 0,
      endTime: 4000,
      samples: [1, 2, 3, 4],
      nodes: [
        { id: 1, callFrame: frame('(idle)'), hitCount: 1 },
        {
          id: 2,
          callFrame: frame(
            'serialize',
            'file:///app/node_modules/fastify/lib/reply.js',
            9,
          ),
          hitCount: 2,
        },
        {
          id: 3,
          callFrame: frame('', 'file:///app/src/voting/service.js', 4),
          hitCount: 1,
        },
      ],
    });

    assert.deepEqual(hot, [
      {
        name: 'serialize',
        file: 'node_modules/fastify/lib/reply.js:10',
        ms: 2,
        share: 2 / 3,
      },
      { name: '(анонімна)', file: 'src/voting/service.js:5', ms: 1, share: 1 / 3 },
    ]);
  });

  test("зонд: записи запитів з часом модулів, ELU і пам'ять, зразки SQL", async () => {
    const logger = createLogger({ level: 'silent' });
    const container = buildContainer({ storage: 'memory', logger, timing: true });
    const data = await seedStaticData(container.cradle);
    const app = buildApp(container.cradle, {
      probe: { queries: () => [{ text: 'select 1', params: [] }] },
    });

    const list = await app.inject({
      url: `/cycles/${data.cycles.voting.id}/projects`,
      headers: { 'x-load-phase': 'measure' },
    });
    assert.equal(list.statusCode, 200);

    const records = (await app.inject({ url: '/internal/load/requests' })).json();
    assert.equal(records.length, 1);
    assert.equal(records[0].route, 'GET /cycles/:cycleId/projects');
    assert.equal(records[0].phase, 'measure');
    assert.ok('voting' in records[0].timings && 'projects.db' in records[0].timings);
    // забрані записи не повертаються вдруге
    assert.deepEqual((await app.inject({ url: '/internal/load/requests' })).json(), []);

    const stats = (await app.inject({ url: '/internal/load/stats' })).json();
    assert.ok(stats.elu >= 0 && stats.elu <= 1 && stats.rss > 0);
    assert.deepEqual((await app.inject({ url: '/internal/load/queries' })).json(), [
      { text: 'select 1', params: [] },
    ]);
    await app.close();
  });

  test('без зонда маршрутів /internal/load немає', async () => {
    const container = buildContainer({ logger: createLogger({ level: 'silent' }) });
    const app = buildApp(container.cradle);
    assert.equal((await app.inject({ url: '/internal/load/stats' })).statusCode, 404);
    await app.close();
  });
});

describe('[AC-5.4] задача load у CI', () => {
  const workflow = parse(read('.github/workflows/load.yml'));
  const job = workflow.jobs.load;
  const run = job.steps
    .map((/** @type {{ run?: string }} */ s) => s.run ?? '')
    .join('\n');

  test('лише вручну, окремо від перевірок PR', () => {
    assert.deepEqual(Object.keys(workflow.on), ['workflow_dispatch']);
    const check = parse(read('.github/workflows/check.yml'));
    assert.ok(!('load' in check.jobs));
  });

  test('PostgreSQL з pg_stat_statements, seed, 5 прогонів і профіль', () => {
    assert.match(run, /shared_preload_libraries=pg_stat_statements/);
    assert.ok(run.indexOf('npm run load:seed') < run.indexOf('npm run load\n'));
    assert.match(run, /npm run profile/);
    assert.equal(workflow.on.workflow_dispatch.inputs.runs.default, '5');
    // параметри форми — через оточення, а не підстановкою в shell
    assert.doesNotMatch(run, /\$\{\{\s*inputs\./);
    assert.equal(job.env.LOAD_RUNS, '${{ inputs.runs }}');
  });

  test('звіт — артефакт прогону, навіть якщо поріг перевищено', () => {
    const upload = job.steps.find((/** @type {{ uses?: string }} */ s) =>
      s.uses?.startsWith('actions/upload-artifact'),
    );
    assert.equal(upload.with.path, 'load/out/');
    assert.equal(upload.if, '${{ !cancelled() }}');
  });
});

describe('[AC-5.8] поріг p95 знайденого вузького місця', () => {
  const workflow = parse(read('.github/workflows/load.yml'));

  test('задача load за замовчуванням перевіряє поріг p95 списку заявок раунду', () => {
    const budget = workflow.on.workflow_dispatch.inputs.budget.default;
    assert.equal(budget, 'GET /cycles/:cycleId/projects=52');
    assert.ok(ENDPOINTS.includes(budget.split('=')[0]));
    assert.equal(workflow.jobs.load.env.LOAD_BUDGET, '${{ inputs.budget }}');
  });

  test('перевищений поріг k6 — червоний прогін', () => {
    const summary = k6Summary(60);
    const name = `http_req_duration{name:${ENDPOINTS[0]},phase:measure}`;
    /** @type {import('../../scripts/load.js').K6Summary} */ (summary).metrics[
      name
    ].thresholds = { 'p(95)<52': { ok: false } };
    assert.equal(fromK6(summary).thresholdsOk, false);
  });
});
