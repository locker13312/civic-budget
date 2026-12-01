// npm run load — навантажувальний тест (spec Завдання 5, AC-5.2):
//   5 прогонів сценарію k6 (load/scenario.js) проти `node src/server.js` із
//   зондом навантаження; після кожного прогону сервер перезапускається, а
//   голоси прогону видаляються, тож кожен прогін бачить ті самі дані.
// npm run profile — один прогін під `node --cpu-prof` і аналіз БД (AC-5.3):
//   топ запитів з pg_stat_statements, EXPLAIN (ANALYZE, BUFFERS) кожного з
//   параметрами, які бачив сервер, кількість рядків у таблицях.
// Звіт — load/out/<час>-<sha>/report.md і report.json.
//
// Аргументи: --runs N, --rate R (запитів/с, усі сценарії разом), --profile,
// --budget "<ендпойнт>=<мс>" (поріг p95, AC-5.8). Те саме в оточенні:
// LOAD_RUNS, LOAD_RATE, LOAD_BUDGET.
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync, openSync } from 'node:fs';
import { cpus, totalmem } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { connectDb } from '../src/platform/db/index.js';
import { createLogger, loadSettings } from '../src/platform/index.js';
import { assertLoadDatabase, loadData } from './load-seed.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const WARMUP_S = 15;
const MEASURE_S = 60;

export const ENDPOINTS = [
  'GET /cycles/:cycleId/projects',
  'GET /projects/:projectId',
  'POST /projects/:projectId/votes',
  'GET /cycles',
  'GET /cycles/:cycleId/results',
];

/**
 * @typedef {{ med: number, p95: number, p99: number, count: number, failed: number }} EndpointRun
 * @typedef {{
 *   endpoints: Record<string, EndpointRun>,
 *   rps: number,
 *   elu: { mean: number, max: number },
 *   memory: { rss: number, heapUsed: number },
 *   db: { app: number, postgres: number | null },
 *   thresholdsOk: boolean,
 * }} RunResult
 * @typedef {import('../src/web/probe.js').RequestRecord} RequestRecord
 */

/**
 * Медіана і розкид (min–max) значення по прогонах.
 *
 * @param {number[]} values
 * @returns {{ median: number, min: number, max: number }}
 */
export function spread(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median =
    sorted.length % 2 === 1
      ? /** @type {number} */ (sorted[mid])
      : /** @type {number} */ (sorted[mid - 1] + /** @type {number} */ (sorted[mid])) / 2;
  return {
    median,
    min: /** @type {number} */ (sorted[0]),
    max: /** @type {number} */ (sorted.at(-1)),
  };
}

/**
 * Перцентиль методом найближчого рангу.
 *
 * @param {number[]} values
 * @param {number} p від 0 до 100
 * @returns {number}
 */
export function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return /** @type {number} */ (sorted[rank - 1]);
}

/**
 * Частки модулів у запитах ендпойнта, повільніших за його p95 (правило
 * вибору модуля, spec Завдання 5). `voting` і `voting.db` — один модуль;
 * решта часу запиту — web (HTTP, валідація, серіалізація JSON).
 *
 * @param {RequestRecord[]} records записи фази виміру одного ендпойнта
 * @returns {{ p95: number, slow: number, modules: Record<string, { total: number, db: number, share: number }> }}
 */
export function moduleShares(records) {
  const p95 = percentile(
    records.map((r) => r.ms),
    95,
  );
  const slow = records.filter((r) => r.ms >= p95);
  const total = slow.reduce((sum, r) => sum + r.ms, 0);
  /** @type {Record<string, { total: number, db: number, share: number }>} */
  const modules = {};
  let inModules = 0;
  for (const record of slow) {
    for (const [key, ms] of Object.entries(record.timings)) {
      const [module, part] = /** @type {[string, string | undefined]} */ (key.split('.'));
      const entry = (modules[module] ??= { total: 0, db: 0, share: 0 });
      entry.total += ms;
      if (part === 'db') {
        entry.db += ms;
      }
      inModules += ms;
    }
  }
  modules.web = { total: Math.max(0, total - inModules), db: 0, share: 0 };
  for (const entry of Object.values(modules)) {
    entry.share = total > 0 ? entry.total / total : 0;
  }
  return { p95, slow: slow.length, modules };
}

/**
 * Найгірший ендпойнт — найбільша медіана p95 по прогонах.
 *
 * @param {RunResult[]} runs
 * @returns {string}
 */
export function worstEndpoint(runs) {
  return /** @type {string} */ (
    ENDPOINTS.map((name) => ({
      name,
      p95: spread(runs.map((r) => r.endpoints[name]?.p95 ?? 0)).median,
    })).sort((a, b) => b.p95 - a.p95)[0]?.name
  );
}

/**
 * @typedef {{
 *   metrics: Record<string, {
 *     values: Record<string, number>,
 *     thresholds?: Record<string, { ok: boolean }>,
 *   }>,
 * }} K6Summary
 */

/**
 * @param {K6Summary} summary handleSummary k6
 * @returns {{ endpoints: Record<string, EndpointRun>, rps: number, thresholdsOk: boolean }}
 */
export function fromK6(summary) {
  /** @type {Record<string, EndpointRun>} */
  const endpoints = {};
  for (const name of ENDPOINTS) {
    const duration =
      summary.metrics[`http_req_duration{name:${name},phase:measure}`]?.values;
    const failed = summary.metrics[`http_req_failed{name:${name},phase:measure}`]?.values;
    if (!duration) {
      continue;
    }
    endpoints[name] = {
      med: duration.med,
      p95: duration['p(95)'],
      p99: duration['p(99)'],
      count: duration.count,
      failed: failed?.rate ?? 0,
    };
  }
  const requests = summary.metrics['http_reqs{phase:measure}']?.values.count ?? 0;
  const thresholdsOk = Object.values(summary.metrics).every(
    (m) => !m.thresholds || Object.values(m.thresholds).every((t) => t.ok),
  );
  return { endpoints, rps: requests / MEASURE_S, thresholdsOk };
}

/**
 * @param {number} bytes
 * @returns {string}
 */
const mb = (bytes) => `${Math.round(bytes / 2 ** 20)} МБ`;
/**
 * @param {number} ms
 * @returns {string}
 */
const fmt = (ms) => (ms >= 100 ? ms.toFixed(0) : ms.toFixed(1));
/**
 * @param {{ median: number, min: number, max: number }} s
 * @returns {string}
 */
const ms3 = (s) => `${fmt(s.median)} (${fmt(s.min)}–${fmt(s.max)})`;
/**
 * @param {number} x
 * @returns {string}
 */
const pct = (x) => `${(x * 100).toFixed(1)}%`;

/**
 * Звіт markdown з результатів прогонів.
 *
 * @param {{
 *   meta: Record<string, string | number>,
 *   runs: RunResult[],
 *   shares: ReturnType<typeof moduleShares>,
 *   worst: string,
 *   profile?: { top: Array<{ query: string, calls: number, total: number, mean: number, rows: number, plan: string }>, tables: Array<{ table: string, rows: number }>, cpu: ReturnType<typeof cpuHotspots> },
 * }} input
 * @returns {string}
 */
export function renderReport({ meta, runs, shares, worst, profile }) {
  const lines = ['# Навантажувальний тест', ''];
  for (const [key, value] of Object.entries(meta)) {
    lines.push(`- ${key}: ${value}`);
  }
  lines.push(
    '',
    `## Ендпойнти (фаза виміру, ${runs.length} прогонів: медіана, у дужках min–max)`,
    '',
    '| Ендпойнт | Запитів | p50, мс | p95, мс | p99, мс | Помилки |',
    '|---|---|---|---|---|---|',
  );
  for (const name of ENDPOINTS) {
    /**
     * @param {(e: EndpointRun) => number} pick
     * @returns {ReturnType<typeof spread>}
     */
    const of = (pick) =>
      spread(runs.map((r) => (r.endpoints[name] ? pick(r.endpoints[name]) : 0)));
    lines.push(
      `| \`${name}\` | ${of((e) => e.count).median} | ${ms3(of((e) => e.med))} | ${ms3(of((e) => e.p95))} | ${ms3(of((e) => e.p99))} | ${pct(of((e) => e.failed).max)} |`,
    );
  }
  const rps = spread(runs.map((r) => r.rps));
  const elu = spread(runs.map((r) => r.elu.mean));
  const eluMax = spread(runs.map((r) => r.elu.max));
  const rss = spread(runs.map((r) => r.memory.rss));
  const heap = spread(runs.map((r) => r.memory.heapUsed));
  lines.push(
    '',
    '## Процес і БД',
    '',
    `- RPS (фактично): ${rps.median.toFixed(1)} (${rps.min.toFixed(1)}–${rps.max.toFixed(1)})`,
    `- CPU, event loop utilization (середнє за вимір): ${pct(elu.median)} (${pct(elu.min)}–${pct(elu.max)}); пік ${pct(eluMax.median)}`,
    `- RAM, пік RSS: ${mb(rss.median)} (${mb(rss.min)}–${mb(rss.max)}); пік heap: ${mb(heap.median)}`,
  );
  const dbRuns = runs.filter((r) => r.db.postgres !== null);
  if (dbRuns.length > 0) {
    const app = spread(dbRuns.map((r) => r.db.app));
    const pg = spread(dbRuns.map((r) => /** @type {number} */ (r.db.postgres)));
    const wait = spread(
      dbRuns.map((r) => r.db.app - /** @type {number} */ (r.db.postgres)),
    );
    lines.push(
      `- Час у сховищах (застосунок, сума за прогін): ${(app.median / 1000).toFixed(1)} с; виконання в PostgreSQL (pg_stat_statements): ${(pg.median / 1000).toFixed(1)} с`,
      `- Очікування з'єднання з пулу й мережі (різниця): ${(wait.median / 1000).toFixed(1)} с (${(wait.min / 1000).toFixed(1)}–${(wait.max / 1000).toFixed(1)})`,
    );
  }
  lines.push(
    '',
    `## Найгірший ендпойнт: \`${worst}\``,
    '',
    `Час модулів у ${shares.slow} запитах, не швидших за серверний p95 (${fmt(shares.p95)} мс), усі прогони разом:`,
    '',
    '| Модуль | Частка | Усього, мс | З них у сховищі, мс |',
    '|---|---|---|---|',
  );
  for (const [module, entry] of Object.entries(shares.modules).sort(
    (a, b) => b[1].total - a[1].total,
  )) {
    lines.push(
      `| ${module} | ${pct(entry.share)} | ${fmt(entry.total)} | ${fmt(entry.db)} |`,
    );
  }
  lines.push(
    '',
    'Порогі k6: ' +
      (runs.every((r) => r.thresholdsOk) ? 'усі пройдено' : '**перевищено**'),
  );
  if (profile) {
    lines.push('', '## Профіль: топ запитів за сумарним часом', '');
    for (const [i, q] of profile.top.entries()) {
      lines.push(
        `### ${i + 1}. ${q.calls} викликів, усього ${(q.total / 1000).toFixed(2)} с, у середньому ${fmt(q.mean)} мс, рядків ${q.rows}`,
        '',
        '```sql',
        q.query,
        '```',
        '',
        '```text',
        // масиви id у плані бувають на десятки тисяч символів
        q.plan
          .split('\n')
          .map((line) => (line.length > 200 ? `${line.slice(0, 200)}…` : line))
          .join('\n'),
        '```',
        '',
      );
    }
    if (profile.cpu.length > 0) {
      lines.push(
        '## Профіль CPU: функції з найбільшим власним часом',
        '',
        '| Функція | Файл | Власний час, мс | Частка |',
        '|---|---|---|---|',
      );
      for (const f of profile.cpu) {
        lines.push(`| \`${f.name}\` | ${f.file} | ${fmt(f.ms)} | ${pct(f.share)} |`);
      }
      lines.push('');
    }
    lines.push('## Кількість рядків', '', '| Таблиця | Рядків |', '|---|---|');
    for (const t of profile.tables) {
      lines.push(`| ${t.table} | ${t.rows} |`);
    }
  }
  return lines.join('\n') + '\n';
}

/**
 * @template T
 * @param {string} url
 * @returns {Promise<T>} тіло JSON; форму задає місце виклику
 */
const getJson = async (url) => {
  // keep-alive сокет, який сервер щойно закрив, — не помилка сервера: ще раз
  const response = await fetch(url).catch(() => fetch(url));
  if (!response.ok) {
    throw new Error(`${url} → ${response.status}`);
  }
  return response.json();
};

/**
 * @param {string[]} args
 * @returns {Promise<{ code: number | null, error?: Error }>}
 */
const runK6 = (args) =>
  new Promise((resolve) => {
    const child = spawn('k6', args, { stdio: ['ignore', 'inherit', 'inherit'] });
    child.once('error', (error) => resolve({ code: null, error }));
    child.once('exit', (code) => resolve({ code }));
  });

/**
 * @param {{ port: number, databaseUrl: string, logFile: string, cpuProfDir?: string }} options
 * @returns {Promise<{ base: string, stop(): Promise<void> }>}
 */
async function startServer({ port, databaseUrl, logFile, cpuProfDir }) {
  const log = openSync(logFile, 'a');
  const child = spawn(
    process.execPath,
    [
      ...(cpuProfDir ? ['--cpu-prof', `--cpu-prof-dir=${cpuProfDir}`] : []),
      'src/server.js',
    ],
    {
      cwd: ROOT,
      stdio: ['ignore', log, log],
      env: {
        ...process.env,
        CIVIC_DATABASE_URL: databaseUrl,
        PORT: String(port),
        HOST: '127.0.0.1',
        CIVIC_LOAD_PROBE: '1',
        CIVIC_SHUTDOWN_DELAY_MS: '0',
        SEED: '0',
      },
    },
  );
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 200; i += 1) {
    if (child.exitCode !== null) {
      throw new Error(`сервер завершився з кодом ${child.exitCode}; лог: ${logFile}`);
    }
    const ok = await fetch(`${base}/ready`).then(
      (r) => r.ok,
      () => false,
    );
    if (ok) {
      return {
        base,
        stop: async () => {
          const exited = new Promise((resolve) => child.once('exit', resolve));
          child.kill('SIGTERM');
          await exited;
        },
      };
    }
    await sleep(100);
  }
  child.kill('SIGKILL');
  throw new Error('сервер не став готовим за 20 с');
}

/**
 * @param {string[]} argv
 * @returns {{ profile: boolean, runs: number, rate: number, budget: { name: string, ms: number } | null }}
 */
function options(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      runs: { type: 'string' },
      rate: { type: 'string' },
      budget: { type: 'string' },
      profile: { type: 'boolean', default: false },
    },
  });
  const profile = values.profile;
  const budget = values.budget ?? process.env.LOAD_BUDGET;
  const [budgetName, budgetMs] = budget ? budget.split('=') : [];
  return {
    profile,
    runs: profile ? 1 : Number(values.runs ?? process.env.LOAD_RUNS ?? 5),
    rate: Number(values.rate ?? process.env.LOAD_RATE ?? 100),
    budget: budgetName && budgetMs ? { name: budgetName, ms: Number(budgetMs) } : null,
  };
}

async function main() {
  const opts = options(process.argv.slice(2));
  const logger = createLogger();
  const databaseUrl = loadSettings().databaseUrl;
  assertLoadDatabase(databaseUrl);
  const db = await connectDb({
    url: databaseUrl,
    logger,
    max: 2,
    statementTimeoutMs: 120_000,
  });
  const { sql } = db;

  const sha = spawnSync('git', ['rev-parse', '--short=12', 'HEAD'], {
    encoding: 'utf8',
  }).stdout.trim();
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const out = join(
    ROOT,
    'load',
    'out',
    `${stamp}-${opts.profile ? 'profile' : 'load'}-${sha}`,
  );
  mkdirSync(out, { recursive: true });

  const data = await loadData(sql);
  const dataFile = join(out, 'data.json');
  writeFileSync(dataFile, JSON.stringify(data, null, 2));

  let statements = true;
  await sql`create extension if not exists pg_stat_statements`.catch(() => {
    statements = false;
  });
  if (statements) {
    await sql`select 1 from pg_stat_statements limit 1`.catch(() => {
      statements = false;
    });
  }

  /** @type {RunResult[]} */
  const runs = [];
  /** @type {RequestRecord[]} */
  const records = [];
  /** @type {Array<{ text: string, params: unknown[] }>} */
  let sampled = [];
  let version = '';
  const port = 3900 + Math.floor(Math.random() * 90);

  // голоси прогону прибираються: кожен прогін бачить ті самі дані
  const removeRunVotes = async () => {
    await sql`
      delete from votes where cycle_id = ${data.votingCycle}
        and voter_id between ${data.freeVoters.first} and ${data.freeVoters.last}
    `;
    await sql`vacuum analyze votes`;
  };

  for (let run = 1; run <= opts.runs; run += 1) {
    await removeRunVotes();
    if (statements) {
      await sql`select pg_stat_statements_reset()`;
    }
    const server = await startServer({
      port,
      databaseUrl,
      logFile: join(out, `server-${run}.log`),
      cpuProfDir: opts.profile ? out : undefined,
    });
    try {
      version =
        /** @type {{ sha?: string }} */ (await getJson(`${server.base}/version`)).sha ??
        'невідомо';
      await getJson(`${server.base}/internal/load/stats`);
      /** @type {Array<{ at: number, elu: number, rss: number, heapUsed: number }>} */
      const samples = [];
      const started = Date.now();
      const sampler = setInterval(() => {
        /** @type {Promise<{ elu: number, rss: number, heapUsed: number }>} */ (
          getJson(`${server.base}/internal/load/stats`)
        ).then(
          (s) => samples.push({ at: (Date.now() - started) / 1000, ...s }),
          () => {},
        );
      }, 1000);
      const summaryFile = join(out, `k6-${run}.json`);
      // k6 асинхронно: під час прогону цей процес опитує /internal/load/stats
      const k6 = await runK6([
        'run',
        '--quiet',
        '-e',
        `BASE_URL=${server.base}`,
        '-e',
        `LOAD_DATA=${dataFile}`,
        '-e',
        `RATE=${opts.rate}`,
        '-e',
        `SUMMARY=${summaryFile}`,
        ...(opts.budget
          ? [
              '-e',
              `P95_BUDGET_NAME=${opts.budget.name}`,
              '-e',
              `P95_BUDGET_MS=${opts.budget.ms}`,
            ]
          : []),
        join(ROOT, 'load', 'scenario.js'),
      ]);
      clearInterval(sampler);
      if (k6.error) {
        throw new Error(`k6 не запустився: ${k6.error.message}`);
      }
      const k6Result = fromK6(JSON.parse(readFileSync(summaryFile, 'utf8')));
      const measured = samples.filter((s) => s.at > WARMUP_S);
      /** @type {RequestRecord[]} */
      const runRecords = /** @type {RequestRecord[]} */ (
        await getJson(`${server.base}/internal/load/requests`)
      );
      records.push(...runRecords.filter((r) => r.phase === 'measure'));
      if (opts.profile) {
        sampled = /** @type {typeof sampled} */ (
          await getJson(`${server.base}/internal/load/queries`)
        );
      }
      const appDb = runRecords.reduce(
        (sum, r) =>
          sum +
          Object.entries(r.timings)
            .filter(([key]) => key.endsWith('.db'))
            .reduce((s, [, ms]) => s + ms, 0),
        0,
      );
      let postgres = null;
      if (statements) {
        const [row] = await sql`
          select coalesce(sum(s.total_exec_time), 0)::float8 as total
          from pg_stat_statements s join pg_database d on d.oid = s.dbid
          where d.datname = current_database() and s.query not ilike '%pg_stat_statements%'
        `;
        postgres = row?.total ?? 0;
      }
      runs.push({
        ...k6Result,
        elu: {
          mean: measured.reduce((s, x) => s + x.elu, 0) / Math.max(1, measured.length),
          max: Math.max(0, ...measured.map((x) => x.elu)),
        },
        memory: {
          rss: Math.max(0, ...samples.map((x) => x.rss)),
          heapUsed: Math.max(0, ...samples.map((x) => x.heapUsed)),
        },
        db: { app: appDb, postgres },
      });
      logger.info({ run, rps: k6Result.rps.toFixed(1) }, 'прогін завершено');
    } finally {
      await server.stop();
      await removeRunVotes();
    }
  }

  const worst = worstEndpoint(runs);
  const shares = moduleShares(records.filter((r) => r.route === worst));

  let profile;
  if (opts.profile) {
    const prof = readdirSync(out).filter((f) => f.endsWith('.cpuprofile'));
    const cpuProfile = prof[0]
      ? cpuHotspots(JSON.parse(readFileSync(join(out, prof[0]), 'utf8')))
      : [];
    profile = { ...(await analyzeDb(db, sampled, statements)), cpu: cpuProfile };
  }
  const cpu = cpus();
  const [pg] = await sql`select current_setting('server_version') as v`;
  const [counts] = await sql`
    select (select count(*) from projects)::int as projects, (select count(*) from votes)::int as votes
  `;
  const meta = {
    'Коміт (/version)': `\`${version}\``,
    Режим: opts.profile
      ? 'профіль (node --cpu-prof, 1 прогін)'
      : `навантаження, ${opts.runs} прогонів`,
    'Частота (k6 constant-arrival-rate)': `${opts.rate} запитів/с: розігрів ${WARMUP_S} с, вимір ${MEASURE_S} с`,
    Мікс: '70% перегляд (1 список : 4 проєкти), 20% голоси, 10% результати (раунди : підсумки = 1 : 1)',
    Дані: `${counts?.projects} проєктів, ${counts?.votes} голосів`,
    Машина: `${cpu.length} × ${cpu[0]?.model ?? '?'}, RAM ${mb(totalmem())}, Node ${process.version}, PostgreSQL ${pg?.v}`,
    ...(opts.budget
      ? { 'Бюджет p95': `\`${opts.budget.name}\` < ${opts.budget.ms} мс` }
      : {}),
  };
  const report = renderReport({ meta, runs, shares, worst, profile });
  writeFileSync(join(out, 'report.md'), report);
  writeFileSync(
    join(out, 'report.json'),
    JSON.stringify({ meta, runs, worst, shares, profile }, null, 2),
  );
  if (opts.profile) {
    const prof = readdirSync(out).filter((f) => f.endsWith('.cpuprofile'));
    logger.info(
      { cpuProfile: prof.map((f) => join(out, f)) },
      'профіль CPU (speedscope)',
    );
  }
  await db.close();
  process.stdout.write(report);
  logger.info({ report: join(out, 'report.md') }, 'звіт записано');
  if (!runs.every((r) => r.thresholdsOk)) {
    process.exitCode = 1;
  }
}

/**
 * Власний (self) час функцій з .cpuprofile V8: семпли × інтервал, разом по
 * функції і файлу. (idle) і (program) — час простою і поза JS.
 *
 * @param {{
 *   nodes: Array<{ id: number, callFrame: { functionName: string, url: string, lineNumber: number }, hitCount?: number }>,
 *   startTime: number,
 *   endTime: number,
 *   samples: number[],
 * }} profile
 * @param {number} [limit]
 * @returns {Array<{ name: string, file: string, ms: number, share: number }>}
 */
export function cpuHotspots(profile, limit = 15) {
  const interval =
    (profile.endTime - profile.startTime) / 1000 / Math.max(1, profile.samples.length);
  /** @type {Map<string, { name: string, file: string, ms: number }>} */
  const byFunction = new Map();
  let busy = 0;
  for (const node of profile.nodes) {
    const ms = (node.hitCount ?? 0) * interval;
    if (ms === 0) {
      continue;
    }
    const { functionName, url, lineNumber } = node.callFrame;
    const name = functionName || '(анонімна)';
    const file = url
      ? `${url.replace(/^file:\/\/.*?\/(node_modules|src)\//, '$1/').replace(/^node:/, 'node:')}:${lineNumber + 1}`
      : '';
    const key = `${name}@${file}`;
    const entry = byFunction.get(key) ?? { name, file, ms: 0 };
    entry.ms += ms;
    byFunction.set(key, entry);
    if (name !== '(idle)') {
      busy += ms;
    }
  }
  return [...byFunction.values()]
    .filter((f) => f.name !== '(idle)')
    .sort((a, b) => b.ms - a.ms)
    .slice(0, limit)
    .map((f) => ({ ...f, share: busy > 0 ? f.ms / busy : 0 }));
}

/**
 * Топ запитів за сумарним часом з планами EXPLAIN (ANALYZE, BUFFERS) і
 * кількість рядків у таблицях. Запит, що змінює дані, аналізується в
 * транзакції, яку скасовано.
 *
 * @param {import('../src/platform/db/index.js').Db} db
 * @param {Array<{ text: string, params: unknown[] }>} sampled
 * @param {boolean} statements
 * @returns {Promise<{
 *   top: Array<{ query: string, calls: number, total: number, mean: number, rows: number, plan: string }>,
 *   tables: Array<{ table: string, rows: number }>,
 * }>}
 */
async function analyzeDb(db, sampled, statements) {
  const { sql } = db;
  const top = [];
  if (statements) {
    const rows = await sql`
      select s.query, s.calls::int, s.total_exec_time::float8 as total,
             s.mean_exec_time::float8 as mean, s.rows::int
      from pg_stat_statements s join pg_database d on d.oid = s.dbid
      where d.datname = current_database()
        and s.query !~* '^\\s*(begin|commit|rollback|set|select \\$1|select 1)'
        and s.query not ilike '%pg_stat_statements%'
        and s.query !~* '^\\s*(vacuum|analyze|create extension)'
        and s.query not ilike '%voter_id between%'
      order by s.total_exec_time desc limit 8
    `;
    const normalize = (/** @type {string} */ q) => q.replace(/\s+/g, ' ').trim();
    for (const row of rows) {
      const sample = sampled.find((s) => normalize(s.text) === normalize(row.query));
      let plan = 'параметрів цього запиту сервер не бачив, плану немає';
      if (sample) {
        plan = await sql
          .begin(async (tx) => {
            const lines = await tx.unsafe(
              `explain (analyze, buffers) ${sample.text}`,
              /** @type {import('postgres').ParameterOrJSON<never>[]} */ (sample.params),
            );
            throw { plan: lines.map((l) => l['QUERY PLAN']).join('\n') };
          })
          .catch((/** @type {{ plan?: string, message?: string }} */ e) =>
            e?.plan ? e.plan : `EXPLAIN не вдався: ${e?.message}`,
          );
      }
      top.push({
        query: normalize(row.query),
        calls: row.calls,
        total: row.total,
        mean: row.mean,
        rows: row.rows,
        plan,
      });
    }
  }
  const tables = [];
  for (const table of [
    'users',
    'cycles',
    'projects',
    'reviews',
    'votes',
    'outcomes',
    'progress_reports',
  ]) {
    const [row] = await sql.unsafe(`select count(*)::int as n from ${table}`);
    tables.push({ table, rows: row?.n ?? 0 });
  }
  return { top, tables };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main();
}
