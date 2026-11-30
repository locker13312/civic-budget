# Аудит. Завдання 4: CI падає і блокує мердж

Аудит виконав AI за кроком P7 ([ai/prompts/04-cicd.md](../../ai/prompts/04-cicd.md)),
я перевіряю знахідки. Формат обрав я (4.8): один PR, де коміти по черзі
ламають і лагодять кожну обов'язкову перевірку. Це
[PR #9](https://github.com/locker13312/civic-budget/pull/9); він не
мерджиться, бо його мета — червоні прогони.

На кожному зламаному коміті записано три речі: червоний прогін, стан PR
у GitHub (`mergeable_state`) і відповідь API на спробу мерджа
(`PUT /pulls/9/merge`). Правила `main` на момент аудиту (`npm run
ci:protection`): лише через PR; `check (ubuntu-latest)`, `commits`,
`build` зелені на останньому коміті; гілка актуальна з `main`; адмін не
обходить; без force-push і видалення.

## Кроки

| # | Що зламано | Коміт | Червоний прогін | Що саме впало | Спроба мерджа |
|---|---|---|---|---|---|
| 1 | Стиль: зайві пробіли в імпорті `src/web/app.js` | `528751a` | [job](https://github.com/locker13312/civic-budget/actions/runs/46511821858/job/142176884532) | `check`: prettier, «Code style issues found» | 405: «2 of 3 required status checks have not succeeded: 1 failing» |
| 2 | Лінт: невикористана змінна в `buildApp` | `ed2227d` | [job](https://github.com/locker13312/civic-budget/actions/runs/46512024235/job/142177607065) | `check`: eslint `no-unused-vars` | 405: «Required status check "check (ubuntu-latest)" is failing» |
| 3 | Тест: `votes >= minVotes` → `>` у `results/domain.js` | `00e6d97` | [job](https://github.com/locker13312/civic-budget/actions/runs/46512272471/job/142178451986) | `check`: `[AC-3.7] межі підсумків` — «рівно min_votes голосів — фінансується» | 405: «Required status check "check (ubuntu-latest)" is failing» |
| 4 | Повідомлення коміту: `wip` (коміт з `--no-verify`, змінює лише коментар) | `fcdb30e` | [job](https://github.com/locker13312/civic-budget/actions/runs/46512624827/job/142179696482) | `commits`: `subject-empty`, `type-empty` | 405: «3 of 3 required status checks have not succeeded: 1 failing» |
| 5 | Dockerfile: базовий образ `node:22-alpinee` | `ef90a55` | [job](https://github.com/locker13312/civic-budget/actions/runs/46512823293/job/142180405948) | `build`: «node:22-alpinee: not found»; `check` і `commits` зелені | 405: «2 of 3 required status checks have not succeeded: 1 failing» |

На кожному кроці `mergeable_state = blocked`. Після кожного зламу
наступний коміт лагодить його (`audit: fix …`); останній коміт PR —
усі обов'язкові перевірки зелені (див. «Підсумок»).

Крок 3 — той самий мутант, що вижив в аудиті Завдання 3 (п. 1, межі
порогів). Тепер його ловить тест AC-3.7, а CI не дає змерджити.

Крок 4 не лагодиться наступним комітом: `commits` перевіряє всі коміти
PR, тож `wip` переписано (`git reset --soft`, новий коміт з
повідомленням `docs(web): …`, force-push у гілку PR). Коміт `fcdb30e` у
гілці більше немає, прогін лишився в Actions. У `main` force-push
заборонено.

## Що знайшов аудит

1. **Скрипт перевірки правил не працював поза звичайним `gh`.**
   `npm run ci:protection` визначав репозиторій через `gh repo view`
   (GraphQL), а проксі сесії AI пропускає лише REST. Виправлено: `gh api
   repos/{owner}/{repo}` (коміт `67a4bdc`). Записати правила через API
   сесія не може (проксі забороняє запис), тому правило створено в
   налаштуваннях GitHub, а скрипт лише перевіряє його.
2. **За замовчуванням GitHub вмикає «Require approvals: 1».** Для
   репозиторію з одним автором це блокувало б і зелені PR назавжди
   (власний PR схвалити не можна). У правилі 0 схвалень, як у
   `protectionRules()`. Але `ci:protection` такої розбіжності не бачив:
   з типовим правилом він показав би «✔». Виправлено: схвалення > 0 —
   тепер розбіжність, тест `[AC-4.2] правило зі схваленнями`.
3. **Необов'язкові перевірки не блокують.** `check (windows-latest)` і
   `mutation` червоні не заважали б мерджу (так вирішено в spec). На
   кроці 3 вони теж впали, але блокував саме `check (ubuntu-latest)`.

## Деплой (AC-4.8, AC-4.9)

Мердж PR #8 (`3d140b4`) → задача `deploy`
([job](https://github.com/locker13312/civic-budget/actions/runs/46511541244/job/142177481093)):
Render прийняв образ `ghcr.io/locker13312/civic-budget:3d140b4…` (HTTP
200); спроби 1–3 `/version` повертали попередній sha `1b613d933520`, на
спробі 4 — `3d140b4572b8`. Стейдж
<https://civic-budget.onrender.com>: `/ready` → `{"status":"ready"}`,
`/version` → `3d140b4572b8`, `/cycles` → 4 раунди. Лог старту на Render:
`schema/0001` → `data/0001` → «статичні дані записано» → «Server
listening» → «індекс побудовано».

## Підсумок

Останній коміт PR #9 (`2f097ae`, [прогін](https://github.com/locker13312/civic-budget/actions/runs/46513029807)):
`check (ubuntu-latest)`, `check (windows-latest)`, `commits`, `build`,
`mutation` — зелені, `mergeable_state = clean`. Тобто мердж блокують
саме зламані перевірки, а не щось інше. PR #9 закрито без мерджа: його
коміти `audit: …` у `main` не потрібні.

Кожна обов'язкова перевірка ловить свій клас помилки й блокує мердж
(AC-4.2, AC-4.3); деплой оновлює стейдж і перевіряє його за sha (AC-4.8,
AC-4.9).
