# Навантажувальний тест

- Коміт (/version): `cc306138ecb9`
- Режим: профіль (node --cpu-prof, 1 прогін)
- Частота (k6 constant-arrival-rate): 15 запитів/с: розігрів 15 с, вимір 60 с
- Мікс: 70% перегляд (1 список : 4 проєкти), 20% голоси, 10% результати (раунди : підсумки = 1 : 1)
- Дані: 50000 проєктів, 1000000 голосів
- Машина: 4 × INTEL(R) XEON(R) PLATINUM 8573C, RAM 15982 МБ, Node v22.23.5, PostgreSQL 16.16 (Debian 16.16-1.pgdg13+1)

## Ендпойнти (фаза виміру, 1 прогонів: медіана, у дужках min–max)

| Ендпойнт | Запитів | p50, мс | p95, мс | p99, мс | Помилки |
|---|---|---|---|---|---|
| `GET /cycles/:cycleId/projects` | 126 | 3.6 (3.6–3.6) | 39.0 (39.0–39.0) | 41.9 (41.9–41.9) | 0.0% |
| `GET /projects/:projectId` | 504 | 1.7 (1.7–1.7) | 20.8 (20.8–20.8) | 36.1 (36.1–36.1) | 0.0% |
| `POST /projects/:projectId/votes` | 181 | 4.5 (4.5–4.5) | 110 (110–110) | 141 (141–141) | 0.0% |
| `GET /cycles` | 46 | 2.2 (2.2–2.2) | 2.7 (2.7–2.7) | 3.3 (3.3–3.3) | 0.0% |
| `GET /cycles/:cycleId/results` | 45 | 117 (117–117) | 140 (140–140) | 144 (144–144) | 0.0% |

## Процес і БД

- RPS (фактично): 15.0 (15.0–15.0)
- CPU, event loop utilization (середнє за вимір): 94.9% (94.9%–94.9%); пік 96.1%
- RAM, пік RSS: 194 МБ (194 МБ–194 МБ); пік heap: 68 МБ
- Час у сховищах (застосунок, сума за прогін): 10.0 с; виконання в PostgreSQL (pg_stat_statements): 2.4 с
- Очікування з'єднання з пулу й мережі (різниця): 7.7 с (7.7–7.7)

## Найгірший ендпойнт: `GET /cycles/:cycleId/results`

Час модулів у 3 запитах, не швидших за серверний p95 (139 мс), усі прогони разом:

| Модуль | Частка | Усього, мс | З них у сховищі, мс |
|---|---|---|---|
| projects | 52.0% | 221 | 207 |
| results | 24.9% | 105 | 96.5 |
| web | 22.0% | 93.4 | 0.0 |
| cycles | 1.1% | 4.7 | 4.6 |

Порогі k6: усі пройдено

## Профіль: топ запитів за сумарним часом

### 1. 56 викликів, усього 1.50 с, у середньому 26.9 мс, рядків 840000

```sql
select "id","cycle_id","author_id","category","title","cost","status","submitted_at" from projects where id = any($1::int[])
```

```text
Seq Scan on projects  (cost=37.50..1454.50 rows=15000 width=63) (actual time=2.459..4.824 rows=15000 loops=1)
  Filter: (id = ANY ('{30002,30012,30003,30016,30005,30020,30007,30028,30009,30032,30010,30036,30011,30044,30014,30048,30018,30052,30019,30060,30021,30064,30023,30068,30025,30080,30027,30084,30030,300…
  Rows Removed by Filter: 35000
  Buffers: shared hit=667
Planning:
  Buffers: shared hit=94
Planning Time: 3.886 ms
Execution Time: 5.367 ms
```

### 2. 56 викликів, усього 0.69 с, у середньому 12.3 мс, рядків 840000

```sql
select * from outcomes where cycle_id = $1 order by rank, project_id
```

```text
Incremental Sort  (cost=0.36..1240.91 rows=15000 width=25) (actual time=0.034..3.970 rows=15000 loops=1)
  Sort Key: rank, project_id
  Presorted Key: rank
  Full-sort Groups: 469  Sort Method: quicksort  Average Memory: 26kB  Peak Memory: 26kB
  Buffers: shared hit=7599
  ->  Index Scan using outcomes_cycle_idx on outcomes  (cost=0.29..697.16 rows=15000 width=25) (actual time=0.016..2.287 rows=15000 loops=1)
        Index Cond: (cycle_id = 2)
        Buffers: shared hit=7599
Planning:
  Buffers: shared hit=49
Planning Time: 0.145 ms
Execution Time: 4.496 ms
```

### 3. 226 викликів, усього 0.04 с, у середньому 0.2 мс, рядків 226

```sql
insert into votes (voter_id, project_id, cycle_id, cast_at) values ($1, $2, $3, $4)
```

```text
Insert on votes  (cost=0.00..0.01 rows=0 width=0) (actual time=0.099..0.100 rows=0 loops=1)
  Buffers: shared hit=21
  ->  Result  (cost=0.00..0.01 rows=1 width=20) (actual time=0.002..0.002 rows=1 loops=1)
Planning Time: 0.014 ms
Trigger for constraint votes_voter_id_fkey: time=0.235 calls=1
Trigger for constraint votes_project_id_fkey: time=0.084 calls=1
Trigger for constraint votes_cycle_id_fkey: time=0.100 calls=1
Execution Time: 0.548 ms
```

### 4. 158 викликів, усього 0.03 с, у середньому 0.2 мс, рядків 7900

```sql
select project_id, count(*)::int as votes from votes where cycle_id = $1 and project_id = any($2::int[]) group by project_id
```

```text
HashAggregate  (cost=245.34..253.69 rows=668 width=8) (actual time=0.223..0.230 rows=50 loops=1)
  Group Key: project_id
  Batches: 1  Memory Usage: 49kB
  Buffers: shared hit=154
  ->  Index Only Scan using votes_cycle_idx on votes  (cost=0.42..241.98 rows=673 width=4) (actual time=0.021..0.124 rows=1000 loops=1)
        Index Cond: ((cycle_id = 1) AND (project_id = ANY ('{1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45,46,47,48,49,5…
        Heap Fetches: 0
        Buffers: shared hit=154
Planning:
  Buffers: shared hit=17
Planning Time: 0.115 ms
Execution Time: 0.263 ms
```

### 5. 856 викликів, усього 0.03 с, у середньому 0.0 мс, рядків 856

```sql
select "id","cycle_id","author_id","category","title","cost","status","submitted_at" from projects where id = $1
```

```text
Index Scan using projects_pkey on projects  (cost=0.29..8.31 rows=1 width=63) (actual time=0.007..0.008 rows=1 loops=1)
  Index Cond: (id = 23465)
  Buffers: shared hit=3
Planning Time: 0.039 ms
Execution Time: 0.040 ms
```

### 6. 630 викликів, усього 0.01 с, у середньому 0.0 мс, рядків 630

```sql
select * from reviews where project_id = $1
```

```text
Index Scan using reviews_project_id_key on reviews  (cost=0.29..8.31 rows=1 width=29) (actual time=0.005..0.005 rows=1 loops=1)
  Index Cond: (project_id = 642)
  Buffers: shared hit=3
Planning:
  Buffers: shared hit=46
Planning Time: 0.084 ms
Execution Time: 0.019 ms
```

### 7. 158 викликів, усього 0.01 с, у середньому 0.1 мс, рядків 7900

```sql
select id, full_name, role, verified_at from users where id = any($1::int[])
```

```text
Index Scan using users_pkey on users  (cost=0.42..217.88 rows=50 width=44) (actual time=0.011..0.053 rows=50 loops=1)
  Index Cond: (id = ANY ('{4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45,46,47,48,49,50,51,52,53}'::integer[]))
  Buffers: shared hit=151
Planning:
  Buffers: shared hit=9
Planning Time: 0.042 ms
Execution Time: 0.073 ms
```

### 8. 498 викликів, усього 0.01 с, у середньому 0.0 мс, рядків 1228

```sql
select cycle_id, category, budget, max_cost from category_limits where cycle_id = any($1::int[]) order by cycle_id, category desc
```

```text
Sort  (cost=1.08..1.08 rows=2 width=26) (actual time=0.023..0.023 rows=2 loops=1)
  Sort Key: cycle_id, category DESC
  Sort Method: quicksort  Memory: 25kB
  Buffers: shared hit=4
  ->  Seq Scan on category_limits  (cost=0.00..1.07 rows=2 width=26) (actual time=0.004..0.005 rows=2 loops=1)
        Filter: (cycle_id = ANY ('{1}'::integer[]))
        Rows Removed by Filter: 4
        Buffers: shared hit=1
Planning:
  Buffers: shared hit=44
Planning Time: 0.118 ms
Execution Time: 0.042 ms
```

## Профіль CPU: функції з найбільшим власним часом

| Функція | Файл | Власний час, мс | Частка |
|---|---|---|---|
| `serialize` | node_modules/fastify/lib/reply.js:1085 | 1352 | 16.5% |
| `DataRow` | node_modules/postgres/src/connection.js:492 | 740 | 9.0% |
| `utf8Slice` |  | 719 | 8.8% |
| `(garbage collector)` |  | 549 | 6.7% |
| `parse` | node_modules/postgres/src/types.js:32 | 531 | 6.5% |
| `slice` | node:buffer:640 | 465 | 5.7% |
| `handle` | node_modules/postgres/src/connection.js:461 | 355 | 4.3% |
| `writev` |  | 284 | 3.5% |
| `parse` | node_modules/postgres/src/types.js:14 | 191 | 2.3% |
| `(program)` |  | 162 | 2.0% |
| `getMany` | file:///home/runner/work/civic-budget/civic-budget/packages/projects/dist/service.js:26 | 128 | 1.6% |
| `Query` | node_modules/postgres/src/query.js:7 | 112 | 1.4% |
| `(анонімна)` | src/results/service.js:73 | 105 | 1.3% |
| `(анонімна)` |  | 99.7 | 1.2% |
| `writevGeneric` | node:internal/stream_base_commons:121 | 99.7 | 1.2% |

## Кількість рядків

| Таблиця | Рядків |
|---|---|
| users | 210002 |
| cycles | 3 |
| projects | 50000 |
| reviews | 45000 |
| votes | 1000000 |
| outcomes | 15000 |
| progress_reports | 0 |
