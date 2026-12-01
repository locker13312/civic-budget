// сценарій k6 (spec Завдання 5): пік останнього дня голосування. Запускає
// його scripts/load.js; напряму: k6 run -e BASE_URL=… -e LOAD_DATA=… -e RATE=…
//
// 70% перегляд: на кожен список проєктів раунду — чотири сторінки проєкту
//   (список — половина перша сторінка, половина випадкова далі);
// 20% голоси: кожен голос — новий виборець, що ще не голосував у раунді;
// 10% результати: список раундів і підсумки завершеного раунду.
// Стала частота запитів: 15 с розігріву (phase=warmup), 60 с виміру (measure).
import { check } from 'k6';
import exec from 'k6/execution';
import http from 'k6/http';

const data = JSON.parse(open(__ENV.LOAD_DATA));
const BASE = __ENV.BASE_URL;
const RATE = Number(__ENV.RATE ?? 100);
const WARMUP = __ENV.WARMUP ?? '15s';
const DURATION = __ENV.DURATION ?? '60s';
// бюджет p95 (мс) для найгіршого ендпойнта: перевищення робить прогін червоним
const BUDGET_NAME = __ENV.P95_BUDGET_NAME;
const BUDGET_MS = Number(__ENV.P95_BUDGET_MS ?? 0);

const NAMES = [
  'GET /cycles/:cycleId/projects',
  'GET /projects/:projectId',
  'POST /projects/:projectId/votes',
  'GET /cycles',
  'GET /cycles/:cycleId/results',
];

const MIX = { browse: 0.7, vote: 0.2, results: 0.1 };

/**
 * @param {string} fn
 * @param {number} share
 * @param {'warmup' | 'measure'} phase
 */
function scenario(fn, share, phase) {
  // частота в запитах на 10 с, щоб частки не округлювались до нуля
  const rate = Math.max(1, Math.round(RATE * share * 10));
  return {
    executor: 'constant-arrival-rate',
    exec: fn,
    rate,
    timeUnit: '10s',
    duration: phase === 'warmup' ? WARMUP : DURATION,
    startTime: phase === 'warmup' ? '0s' : WARMUP,
    preAllocatedVUs: Math.max(5, Math.ceil(RATE * share)),
    maxVUs: Math.max(50, Math.ceil(RATE * share * 10)),
    tags: { phase },
  };
}

const thresholds = {};
for (const name of NAMES) {
  // порожній поріг лише вмикає підметрику в підсумку k6
  thresholds[`http_req_duration{name:${name},phase:measure}`] = ['max>=0'];
  thresholds[`http_req_failed{name:${name},phase:measure}`] = ['rate>=0'];
}
if (BUDGET_NAME && BUDGET_MS > 0) {
  thresholds[`http_req_duration{name:${BUDGET_NAME},phase:measure}`] = [
    `p(95)<${BUDGET_MS}`,
  ];
}
thresholds['http_reqs{phase:measure}'] = ['count>=0'];

export const options = {
  scenarios: Object.fromEntries(
    ['warmup', 'measure'].flatMap((phase) =>
      Object.entries(MIX).map(([fn, share]) => [
        `${fn}_${phase}`,
        scenario(fn, share, phase),
      ]),
    ),
  ),
  thresholds,
  summaryTrendStats: ['min', 'med', 'avg', 'p(95)', 'p(99)', 'max', 'count'],
  discardResponseBodies: true,
};

const phase = () => exec.scenario.name.split('_')[1];

/**
 * @param {string} name
 * @param {Record<string, string>} [headers]
 */
const params = (name, headers = {}) => ({
  tags: { name },
  headers: { 'x-load-phase': phase(), ...headers },
});

const { first, last } = data.projects;
const randomProject = () => first + Math.floor(Math.random() * (last - first + 1));

// список: половина — перша сторінка, половина — випадкова далі (?after=id).
// До Завдання 5 сервер ігнорував параметр і віддавав увесь раунд
const listQuery = () => (Math.random() < 0.5 ? '' : `?after=${randomProject() - 1}`);

export function browse() {
  const res =
    exec.scenario.iterationInTest % 5 === 0
      ? http.get(
          `${BASE}/cycles/${data.votingCycle}/projects${listQuery()}`,
          params(NAMES[0]),
        )
      : http.get(`${BASE}/projects/${randomProject()}`, params(NAMES[1]));
  check(res, { 200: (r) => r.status === 200 });
}

export function vote() {
  // розігрів і вимір беруть різні половини виборців, що ще не голосували
  const { first: v0, last: v1 } = data.freeVoters;
  const half = Math.floor((v1 - v0 + 1) / 2);
  const voter =
    v0 + (phase() === 'measure' ? half : 0) + (exec.scenario.iterationInTest % half);
  const res = http.post(
    `${BASE}/projects/${randomProject()}/votes`,
    null,
    params(NAMES[2], { 'x-user-id': String(voter) }),
  );
  check(res, { 201: (r) => r.status === 201 });
}

export function results() {
  const res =
    exec.scenario.iterationInTest % 2 === 0
      ? http.get(`${BASE}/cycles`, params(NAMES[3]))
      : http.get(`${BASE}/cycles/${data.finishedCycle}/results`, params(NAMES[4]));
  check(res, { 200: (r) => r.status === 200 });
}

export function handleSummary(summary) {
  return { [__ENV.SUMMARY]: JSON.stringify(summary) };
}
