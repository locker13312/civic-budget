# Навантажувальний тест

- Коміт (/version): `76f6f3437c0e`
- Режим: профіль (node --cpu-prof, 1 прогін)
- Частота (k6 constant-arrival-rate): 15 запитів/с: розігрів 15 с, вимір 60 с
- Мікс: 70% перегляд (1 список : 4 проєкти), 20% голоси, 10% результати (раунди : підсумки = 1 : 1)
- Дані: 50000 проєктів, 1000000 голосів
- Машина: 4 × AMD EPYC 7763 64-Core Processor, RAM 15983 МБ, Node v22.23.5, PostgreSQL 16.16 (Debian 16.16-1.pgdg13+1)

## Ендпойнти (фаза виміру, 1 прогонів: медіана, у дужках min–max)

| Ендпойнт | Запитів | p50, мс | p95, мс | p99, мс | Помилки |
|---|---|---|---|---|---|
| `GET /cycles/:cycleId/projects` | 127 | 287 (287–287) | 414 (414–414) | 444 (444–444) | 0.0% |
| `GET /projects/:projectId` | 504 | 8.6 (8.6–8.6) | 120 (120–120) | 198 (198–198) | 0.0% |
| `POST /projects/:projectId/votes` | 181 | 47.7 (47.7–47.7) | 278 (278–278) | 312 (312–312) | 0.0% |
| `GET /cycles` | 46 | 2.4 (2.4–2.4) | 81.7 (81.7–81.7) | 88.4 (88.4–88.4) | 0.0% |
| `GET /cycles/:cycleId/results` | 45 | 213 (213–213) | 301 (301–301) | 306 (306–306) | 0.0% |

## Процес і БД

- RPS (фактично): 15.1 (15.1–15.1)
- CPU, event loop utilization (середнє за вимір): 93.8% (93.8%–93.8%); пік 96.3%
- RAM, пік RSS: 305 МБ (305 МБ–305 МБ); пік heap: 162 МБ
- Час у сховищах (застосунок, сума за прогін): 57.9 с; виконання в PostgreSQL (pg_stat_statements): 22.6 с
- Очікування з'єднання з пулу й мережі (різниця): 35.3 с (35.3–35.3)

## Найгірший ендпойнт: `GET /cycles/:cycleId/projects`

Час модулів у 7 запитах, не швидших за серверний p95 (414 мс), усі прогони разом:

| Модуль | Частка | Усього, мс | З них у сховищі, мс |
|---|---|---|---|
| projects | 33.8% | 1022 | 946 |
| identity | 25.0% | 757 | 735 |
| web | 22.2% | 672 | 0.0 |
| voting | 18.7% | 565 | 539 |
| cycles | 0.3% | 9.9 | 9.9 |

Порогі k6: усі пройдено

## Профіль: топ запитів за сумарним часом

### 1. 159 викликів, усього 10.17 с, у середньому 63.9 мс, рядків 4770000

```sql
select project_id, count(*)::int as votes from votes where cycle_id = $1 group by project_id
```

```text
GroupAggregate  (cost=0.42..17093.03 rows=43788 width=8) (actual time=0.031..82.953 rows=30000 loops=1)
  Group Key: project_id
  Buffers: shared hit=709
  ->  Index Only Scan using votes_cycle_idx on votes  (cost=0.42..13546.35 rows=599867 width=4) (actual time=0.024..38.625 rows=600000 loops=1)
        Index Cond: (cycle_id = 1)
        Heap Fetches: 228
        Buffers: shared hit=709
Planning:
  Buffers: shared hit=26
Planning Time: 0.126 ms
Execution Time: 84.057 ms
```

### 2. 159 викликів, усього 5.81 с, у середньому 36.5 мс, рядків 4770000

```sql
select "id","cycle_id","author_id","category","title","cost","status","submitted_at" from projects where cycle_id = $1 order by id
```

```text
Index Scan using projects_pkey on projects  (cost=0.29..2101.29 rows=30113 width=63) (actual time=0.013..7.382 rows=30000 loops=1)
  Filter: (cycle_id = 1)
  Rows Removed by Filter: 20000
  Buffers: shared hit=805
Planning:
  Buffers: shared hit=88
Planning Time: 0.233 ms
Execution Time: 8.477 ms
```

### 3. 159 викликів, усього 3.98 с, у середньому 25.0 мс, рядків 1590000

```sql
select id, full_name, role, verified_at from users where id = any($1::int[])
```

```text
Seq Scan on users  (cost=25.00..5551.03 rows=10000 width=44) (actual time=0.293..16.639 rows=10000 loops=1)
  Filter: (id = ANY ('{4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45,46,47,48,49,50,51,52,53,54,55,56,57,58,59,60,61,62,63,64,…
  Rows Removed by Filter: 200002
  Buffers: shared hit=2376
Planning:
  Buffers: shared hit=44
Planning Time: 3.001 ms
Execution Time: 17.046 ms
```

### 4. 56 викликів, усього 1.64 с, у середньому 29.3 мс, рядків 840000

```sql
select "id","cycle_id","author_id","category","title","cost","status","submitted_at" from projects where id = any($1::int[])
```

```text
Seq Scan on projects  (cost=37.50..1454.50 rows=15000 width=63) (actual time=2.805..5.546 rows=15000 loops=1)
  Filter: (id = ANY ('{30002,30012,30003,30016,30005,30020,30007,30028,30009,30032,30010,30036,30011,30044,30014,30048,30018,30052,30019,30060,30021,30064,30023,30068,30025,30080,30027,30084,30030,300…
  Rows Removed by Filter: 35000
  Buffers: shared hit=667
Planning Time: 3.196 ms
Execution Time: 6.101 ms
```

### 5. 56 викликів, усього 0.88 с, у середньому 15.8 мс, рядків 840000

```sql
select * from outcomes where cycle_id = $1 order by rank, project_id
```

```text
Incremental Sort  (cost=0.36..1240.91 rows=15000 width=25) (actual time=0.036..4.024 rows=15000 loops=1)
  Sort Key: rank, project_id
  Presorted Key: rank
  Full-sort Groups: 469  Sort Method: quicksort  Average Memory: 26kB  Peak Memory: 26kB
  Buffers: shared hit=7599
  ->  Index Scan using outcomes_cycle_idx on outcomes  (cost=0.29..697.16 rows=15000 width=25) (actual time=0.020..2.334 rows=15000 loops=1)
        Index Cond: (cycle_id = 2)
        Buffers: shared hit=7599
Planning:
  Buffers: shared hit=49
Planning Time: 0.137 ms
Execution Time: 4.587 ms
```

### 6. 226 викликів, усього 0.04 с, у середньому 0.2 мс, рядків 226

```sql
insert into votes (voter_id, project_id, cycle_id, cast_at) values ($1, $2, $3, $4)
```

```text
Insert on votes  (cost=0.00..0.01 rows=0 width=0) (actual time=0.054..0.054 rows=0 loops=1)
  Buffers: shared hit=12
  ->  Result  (cost=0.00..0.01 rows=1 width=20) (actual time=0.001..0.001 rows=1 loops=1)
Planning Time: 0.010 ms
Trigger for constraint votes_voter_id_fkey: time=0.142 calls=1
Trigger for constraint votes_project_id_fkey: time=0.114 calls=1
Trigger for constraint votes_cycle_id_fkey: time=0.176 calls=1
Execution Time: 0.513 ms
```

### 7. 856 викликів, усього 0.02 с, у середньому 0.0 мс, рядків 856

```sql
select "id","cycle_id","author_id","category","title","cost","status","submitted_at" from projects where id = $1
```

```text
Index Scan using projects_pkey on projects  (cost=0.29..8.31 rows=1 width=63) (actual time=0.006..0.006 rows=1 loops=1)
  Index Cond: (id = 2151)
  Buffers: shared hit=3
Planning Time: 0.033 ms
Execution Time: 0.033 ms
```

### 8. 630 викликів, усього 0.01 с, у середньому 0.0 мс, рядків 630

```sql
select * from reviews where project_id = $1
```

```text
Index Scan using reviews_project_id_key on reviews  (cost=0.29..8.31 rows=1 width=29) (actual time=0.006..0.006 rows=1 loops=1)
  Index Cond: (project_id = 25027)
  Buffers: shared hit=3
Planning:
  Buffers: shared hit=46
Planning Time: 0.107 ms
Execution Time: 0.029 ms
```

## Профіль CPU: функції з найбільшим власним часом

| Функція | Файл | Власний час, мс | Частка |
|---|---|---|---|
| `serialize` | node_modules/fastify/lib/reply.js:1085 | 10668 | 22.3% |
| `utf8Slice` |  | 5525 | 11.5% |
| `DataRow` | node_modules/postgres/src/connection.js:492 | 4601 | 9.6% |
| `(garbage collector)` |  | 3451 | 7.2% |
| `slice` | node:buffer:640 | 3387 | 7.1% |
| `parse` | node_modules/postgres/src/types.js:32 | 3176 | 6.6% |
| `writev` |  | 2225 | 4.6% |
| `handle` | node_modules/postgres/src/connection.js:461 | 1683 | 3.5% |
| `parse` | node_modules/postgres/src/types.js:14 | 1191 | 2.5% |
| `writevGeneric` | node:internal/stream_base_commons:121 | 976 | 2.0% |
| `(анонімна)` |  | 932 | 1.9% |
| `FastBuffer` | node:internal/buffer:956 | 884 | 1.8% |
| `(анонімна)` | src/projects/service.js:95 | 839 | 1.8% |
| `subarray` | node:buffer:1181 | 714 | 1.5% |
| `data` | node_modules/postgres/src/connection.js:301 | 695 | 1.5% |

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
