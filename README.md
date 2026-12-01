# civic-budget

[English version](README.en.md)

Громадський бюджет міста: мешканці подають проєкти на кошти громади,
модератори міськради їх перевіряють, мешканці голосують, а система обирає
переможців у межах бюджету кожної категорії і показує хід реалізації.

Навчальний проєкт з курсу «Розробка на JS» на весь семестр (Литвиненко
Ілля, ІК-43). Кожне завдання нарощує ту саму кодову базу.

## Чому ця ідея

Предметна область має справжні правила, які легко зламати: фази раунду,
ліміти вартості, «один голос на проєкт», підбір переможців у межах бюджету.
Тож тут є що специфікувати, тестувати і захищати. Громадський бюджет
працює в Києві, Львові, Вінниці, тому правила беруться з реальної практики.

## Швидкий старт

Потрібні Node.js 22+ і `git`. CI перевіряє проєкт на Linux і Windows.

```bash
npm ci                 # залежності + git-хуки
npm run start:static   # прототип: API на статичних даних, БД не потрібна
npm run db:up          # PostgreSQL 16 у Docker на 127.0.0.1:55432
npm run db:seed        # схема і статичні дані в PostgreSQL
npm start              # API на PostgreSQL: http://127.0.0.1:3000/cycles
npm run check          # усі перевірки: формат, лінтер, межі, типи, залежності, документи, тести, збірка
```

Без запущеного PostgreSQL тести БД локально пропускаються, у CI вони
обов'язкові. Інша адреса БД задається в `.env` (не комітиться):
`CIVIC_DATABASE_URL=postgres://civic:civic@127.0.0.1:55432/civic_budget`,
для тестів `CIVIC_TEST_DATABASE_URL=…/postgres`.

### API

Користувача передає заголовок `X-User-Id` (у статичних даних: 1 адмін, 2
модератор, 3–7 і 9 мешканці, 8 неверифікований). Повний список маршрутів і
помилок: [spec Завдання 2](tasks/02-prototype-db/spec.md).

```bash
curl 'http://127.0.0.1:3000/cycles/3/projects?limit=50'   # сторінка; next → ?after=<id>
curl -X POST -H 'x-user-id: 9' http://127.0.0.1:3000/projects/5/votes
curl -X POST -H 'x-user-id: 1' http://127.0.0.1:3000/cycles/4/tally
```

На Windows: встановіть [Node.js LTS](https://nodejs.org) і [Git for
Windows](https://git-scm.com/download/win); команди запускайте з **Git Bash**.
Переноси рядків задає `.gitattributes`, тож налаштовувати `core.autocrlf`
не треба.

Тести за рівнями: `npm run test:unit`, `npm run test:integration` (потрібен
PostgreSQL, `npm run db:up`), `npm run test:e2e`. Покриття з порогами:
`npm run coverage`. Мутаційне тестування (Stryker, ~4 хв): `npm run mutation`,
HTML-звіт у `reports/mutation/index.html`.

## Стейдж і CI/CD

Стейдж: **https://civic-budget.onrender.com** (Render Free + Neon, Frankfurt).
Після 15 хв без запитів засинає, перший запит ~50 с.

```bash
curl https://civic-budget.onrender.com/version   # sha задеплоєного коміту
STAGE_URL=https://civic-budget.onrender.com npm run stage:check
```

Кожен PR: `check` (Linux, Windows), `commits` (conventional commits),
`build` (образ Docker і контейнер проти PostgreSQL), `mutation`. Мердж у
`main` лише через PR із зеленими `check (ubuntu-latest)`, `commits`,
`build` (`npm run ci:protection` перевіряє правила). Після мерджа задача
`deploy` пушить образ у GHCR, викликає deploy hook Render і чекає, поки
`/version` стейджу поверне sha коміту. Деталі: [spec Завдання
4](tasks/04-cicd/spec.md), ADR [0011](adr/0011-staging-render-neon-ghcr-image.md)–[0013](adr/0013-migrations-in-steps.md).

Образ локально: `docker build -t civic-budget .`, потім `CIVIC_IMAGE=civic-budget
npm run test:container`. Міграції: `migrations/schema/` і `migrations/data/` до
старту, `migrations/indexes/` фоном після старту; статичні дані лише за `SEED=1`.

## Навантаження і продуктивність

Навантажувальний тест — ручна задача `load` у GitHub Actions (Actions →
load → Run workflow): PostgreSQL з `pg_stat_statements`, 50 тис. проєктів і
1 млн голосів, k6 з міксом піку голосування, 5 прогонів і профіль; звіт —
артефакт прогону. Локально (потрібні PostgreSQL і [k6](https://k6.io)):

```bash
createdb civic_load   # seed очищає базу, тому лише база з «load» у назві
export CIVIC_DATABASE_URL=postgres://civic:civic@127.0.0.1:55432/civic_load
npm run load:seed     # 50 тис. проєктів, 1 млн голосів
npm run load -- --rate 15 --runs 5
npm run profile       # + node --cpu-prof, топ pg_stat_statements з EXPLAIN ANALYZE
```

Звіти — у `load/out/`. Модуль заявок за вимірами винесено в пакет
[`@civic/projects`](packages/projects) (TypeScript, порти через
конструктор). Деталі: [spec Завдання 5](tasks/05-performance/spec.md),
аудит [tasks/05-performance/audit.md](tasks/05-performance/audit.md), ADR
[0014](adr/0014-load-testing-k6-probe-ci.md), [0015](adr/0015-projects-package-ports.md).

## Де що лежить

| Шлях | Що там |
|---|---|
| [spec.md](spec.md) | специфікація системи: модулі, дані (ER), сценарії, правила меж |
| [standards/](standards/) | власні стандарти: формат spec, ADR, DoD, перелік перевірок, стиль коду |
| [adr/](adr/) | архітектурні рішення (MADR) |
| `migrations/` | `schema/`, `data/`, `indexes/`: файли `NNNN_*.sql`, окремі кроки старту |
| `src/` | код; тека на кожен модуль зі spec.md, публічний API модуля це його `index.js` |
| `packages/projects/` | винесений модуль заявок `@civic/projects` (TypeScript → `dist` і `.d.ts`); адаптери — у `src/projects` |
| `load/` | сценарій k6; звіти прогонів — `load/out/` (не комітяться) |
| `test/` | тести за рівнями: `unit/`, інтеграційні `api/`, `db/`, `hooks/`, `smoke/`, наскрізні `e2e/`, образ `container/` |
| `.githooks/` | pre-commit, commit-msg (commitlint) і pre-push |
| `Dockerfile` | образ для стейджу й проду; міграції на старті |
| `tasks/NN-*/` | здачі: spec інкременту, аудит, звіти запуску, DEFENSE |
| [ai/](ai/) | слід роботи з AI: промпти і рішення |

## Здачі

| Завдання | DEFENSE |
|---|---|
| 1. Фундамент | [tasks/01-foundation/DEFENSE.md](tasks/01-foundation/DEFENSE.md) |
| 2. Прототип → БД | DEFENSE у Classroom; аудит: [tasks/02-prototype-db/audit.md](tasks/02-prototype-db/audit.md) |
| 3. Тестування | DEFENSE у Classroom; аудит: [tasks/03-testing/audit.md](tasks/03-testing/audit.md), невбиті мутанти: [mutation-survivors.md](tasks/03-testing/reports/mutation-survivors.md) |
| 4. CI/CD | DEFENSE у Classroom; аудит «CI падає»: [tasks/04-cicd/audit.md](tasks/04-cicd/audit.md) |
| 5. Продуктивність | DEFENSE у Classroom; аудит вузьких місць: [tasks/05-performance/audit.md](tasks/05-performance/audit.md), звіти: [reports/](tasks/05-performance/reports) |
