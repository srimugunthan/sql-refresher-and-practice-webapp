# SQL Performance & Query Optimization: A Hands-On Tutorial

Every PostgreSQL example here was run on **PostgreSQL 19.0** (PGlite 0.6.1) against the sample database in `seed/seed_postgres.sql`, and the outputs shown are real. BigQuery examples (marked **BigQuery**) were **not run**: they follow the GoogleSQL reference and were syntax-checked with SQLGlot. In result tables, `NULL` means SQL NULL.

Section 2 builds two generated tables, `perf_customers` (3,000 rows) and `perf_orders` (30,000 rows), which the rest of the chapter uses. Run the sections in order.

<!-- sequential -->

`EXPLAIN ANALYZE` is shown with `TIMING OFF` and `SUMMARY OFF`, because timings differ on every run and every machine. Row counts, loops and plan shapes are what you learn to read first. When you tune a real query, leave timing on.

**Contents**

1. The mental model
2. Test tables
3. Reading `EXPLAIN`
4. `EXPLAIN ANALYZE` and `BUFFERS`
5. Join algorithms: nested loop, hash, merge
6. Statistics and `ANALYZE`
7. Extended statistics
8. Planner settings: `work_mem`, costs, and `enable_*`
9. Sargable predicates
10. Pagination: `OFFSET` vs keyset
11. BigQuery: reading the cost of a query
12. Common mistakes
13. Exercises
14. Cheat sheet

---

## 1. The mental model

SQL says **what** you want. The **planner** decides **how** to get it. It considers many possible plans (which index, which join order, which join algorithm) and picks the one with the lowest **estimated cost**.

```
SQL text → parser → rewriter (views) → planner ──→ plan tree → executor → rows
                                          ↑
                         statistics (pg_statistic) + settings (costs, work_mem)
```

The estimates come from **statistics** about each column, such as the number of distinct values, the most common values and a histogram. Most bad plans have one cause: **a wrong row estimate** somewhere in the tree. The planner thinks a step returns 10 rows when it returns 100,000, and picks a nested loop that runs 100,000 times.

The tuning loop:

1. `EXPLAIN ANALYZE` the slow query.
2. Find the node where **estimated rows** and **actual rows** diverge, or where most of the time goes.
3. Fix the cause: missing index, stale or missing statistics, non-sargable predicate, too little `work_mem`, or a query that does more work than needed.

BigQuery has no user-visible planner choices or indexes. Performance there is about **bytes scanned** and **data shuffled** (section 11).

---

## 2. Test tables

`perf_customers` has a **city** that determines the **country** (three cities per country), which section 7 uses. `perf_orders` has 10 orders per customer over 500 days.

```sql
CREATE TABLE perf_customers AS
SELECT id,
       (ARRAY['UK','India','Japan','Nigeria','Spain'])[id % 5 + 1] AS country,
       (ARRAY[ARRAY['London','Leeds','Bristol'], ARRAY['Mumbai','Delhi','Pune'], ARRAY['Tokyo','Osaka','Kyoto'],
              ARRAY['Lagos','Abuja','Kano'], ARRAY['Madrid','Seville','Bilbao']])[id % 5 + 1][(id / 5) % 3 + 1] AS city,
       'customer ' || id AS name
FROM generate_series(1, 3000) AS id;
ALTER TABLE perf_customers ADD PRIMARY KEY (id);

CREATE TABLE perf_orders AS
SELECT g AS id,
       (g * 7919) % 3000 + 1 AS customer_id,
       DATE '2023-01-01' + g / 60 AS order_date,
       CASE WHEN g % 100 = 0 THEN 'pending' ELSE 'delivered' END AS status,
       ((g * 37) % 50000) / 100.0 AS amount
FROM generate_series(1, 30000) AS g;
ALTER TABLE perf_orders ADD PRIMARY KEY (id);
CREATE INDEX perf_orders_customer_idx ON perf_orders (customer_id);
CREATE INDEX perf_orders_date_idx ON perf_orders (order_date);

ANALYZE perf_customers, perf_orders;

SELECT (SELECT count(*) FROM perf_customers) AS customers, (SELECT count(*) FROM perf_orders) AS orders;
```
```
 customers | orders
-----------+--------
      3000 |  30000
(1 row)
```

The tables are kept at 30,000 rows or fewer for a reason: up to that size `ANALYZE` reads every row, so the statistics (and the estimates in this chapter) are the same on every run. On bigger tables `ANALYZE` reads a random sample of 30,000 rows (with the default `default_statistics_target` of 100), and estimates vary slightly between runs.

---

## 3. Reading `EXPLAIN`

`EXPLAIN` shows the plan **without running** the query:

```sql
EXPLAIN SELECT * FROM perf_orders WHERE customer_id = 42;
```
```
                                       QUERY PLAN
----------------------------------------------------------------------------------------
 Bitmap Heap Scan on perf_orders  (cost=4.37..38.56 rows=10 width=27)
   Recheck Cond: (customer_id = 42)
   ->  Bitmap Index Scan on perf_orders_customer_idx  (cost=0.00..4.36 rows=10 width=0)
         Index Cond: (customer_id = 42)
(4 rows)
```

Each node shows `(cost=startup..total rows=N width=W)`:

| Field | Meaning |
|---|---|
| `cost=a..b` | estimated cost, in arbitrary units (by default 1.0 = one sequential page read). `a` is the cost before the first row comes out, `b` the cost to return all rows |
| `rows` | **estimated** number of rows this node returns |
| `width` | estimated average row size in bytes |

A plan is a **tree**: read it from the most indented node outwards. Each `->` node feeds rows to its parent. Here the Bitmap Index Scan finds the row locations in the index, and the Bitmap Heap Scan fetches those rows from the table.

A more complex plan:

```sql
EXPLAIN
SELECT c.country, count(*) AS orders, sum(o.amount) AS revenue
FROM perf_orders AS o JOIN perf_customers AS c ON c.id = o.customer_id
WHERE o.order_date >= DATE '2024-04-01'
GROUP BY c.country
ORDER BY revenue DESC;
```
```
                                                   QUERY PLAN
-----------------------------------------------------------------------------------------------------------------
 Sort  (cost=213.51..213.52 rows=5 width=45)
   Sort Key: (sum(o.amount)) DESC
   ->  HashAggregate  (cost=213.39..213.45 rows=5 width=45)
         Group Key: c.country
         ->  Hash Join  (cost=99.79..193.14 rows=2700 width=11)
               Hash Cond: (o.customer_id = c.id)
               ->  Index Scan using perf_orders_date_idx on perf_orders o  (cost=0.29..86.54 rows=2700 width=10)
                     Index Cond: (order_date >= '2024-04-01'::date)
               ->  Hash  (cost=62.00..62.00 rows=3000 width=9)
                     ->  Seq Scan on perf_customers c  (cost=0.00..62.00 rows=3000 width=9)
(10 rows)
```

Bottom-up: scan the April-onwards orders using the date index, scan the customers, hash-join them, aggregate per country, and sort the five groups. The top node's total cost is the cost of the whole query.

`EXPLAIN` has options: `VERBOSE` (output columns of each node), `COSTS OFF` (shorter plans, as in chapter 16), `SETTINGS` (non-default planner settings), `FORMAT JSON` (for tools such as plan visualisers), and `GENERIC_PLAN` (for a query with `$1` parameters).

---

## 4. `EXPLAIN ANALYZE` and `BUFFERS`

`EXPLAIN ANALYZE` **runs** the query and adds what actually happened to each node:

```sql
EXPLAIN (ANALYZE, TIMING OFF, SUMMARY OFF)
SELECT * FROM perf_orders WHERE customer_id = 42;
```
```
                                                     QUERY PLAN
--------------------------------------------------------------------------------------------------------------------
 Bitmap Heap Scan on perf_orders  (cost=4.37..38.56 rows=10 width=27) (actual rows=10.00 loops=1)
   Recheck Cond: (customer_id = 42)
   Heap Blocks: exact=10
   Buffers: shared hit=12
   ->  Bitmap Index Scan on perf_orders_customer_idx  (cost=0.00..4.36 rows=10 width=0) (actual rows=10.00 loops=1)
         Index Cond: (customer_id = 42)
         Index Searches: 1
         Buffers: shared hit=2
(8 rows)
```

`actual rows=10.00 loops=1` matches the estimate of 10 rows, so the planner knew what it was doing. With `TIMING ON` (the default) each node would also show `actual time=start..end` in milliseconds, and the summary would add planning and execution time.

Two details that trip people up:

- **`loops`**: a node inside a nested loop runs once per outer row. `actual rows` is the **average per loop**, so the node's total is `rows × loops`.
- **`EXPLAIN ANALYZE` executes the statement.** For `INSERT`/`UPDATE`/`DELETE`, wrap it in a transaction and roll back:

```sql
BEGIN;
EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF, SUMMARY OFF) DELETE FROM perf_orders WHERE status = 'pending';
ROLLBACK;
SELECT count(*) AS pending_still_there FROM perf_orders WHERE status = 'pending';
```
```
                         QUERY PLAN
------------------------------------------------------------
 Delete on perf_orders (actual rows=0.00 loops=1)
   Buffers: shared hit=556
   ->  Seq Scan on perf_orders (actual rows=300.00 loops=1)
         Filter: (status = 'pending'::text)
         Rows Removed by Filter: 29700
         Buffers: shared hit=256
 Planning:
   Buffers: shared hit=3
(8 rows)

ROLLBACK

 pending_still_there
---------------------
                 300
(1 row)
```

### 4.1 `BUFFERS`

`BUFFERS` reports how many 8 kB pages each node touched: `shared hit` (found in PostgreSQL's cache), `read` (fetched from the operating system or disk), `dirtied`/`written`, and `temp` (spilled to temporary files). Since PostgreSQL 18, `EXPLAIN ANALYZE` includes it by default. Page counts are the best **machine-independent** measure of the work a query does:

```sql
EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF, SUMMARY OFF, BUFFERS)
SELECT count(*) FROM perf_orders WHERE customer_id = 42;

EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF, SUMMARY OFF, BUFFERS)
SELECT count(*) FROM perf_orders WHERE amount = 123.45;
```
```
                                      QUERY PLAN
---------------------------------------------------------------------------------------
 Aggregate (actual rows=1.00 loops=1)
   Buffers: shared hit=12
   ->  Bitmap Heap Scan on perf_orders (actual rows=10.00 loops=1)
         Recheck Cond: (customer_id = 42)
         Heap Blocks: exact=10
         Buffers: shared hit=12
         ->  Bitmap Index Scan on perf_orders_customer_idx (actual rows=10.00 loops=1)
               Index Cond: (customer_id = 42)
               Index Searches: 1
               Buffers: shared hit=2
(10 rows)

                        QUERY PLAN
----------------------------------------------------------
 Aggregate (actual rows=1.00 loops=1)
   Buffers: shared hit=256
   ->  Seq Scan on perf_orders (actual rows=1.00 loops=1)
         Filter: (amount = 123.45)
         Rows Removed by Filter: 29999
         Buffers: shared hit=256
(6 rows)
```

The index lookup touches a handful of pages. The search on `amount`, which has no index, reads every page of the table and discards most rows (`Rows Removed by Filter`).

---

## 5. Join algorithms: nested loop, hash, merge

PostgreSQL has three ways to join two inputs:

| Algorithm | How it works | Good when | Needs |
|---|---|---|---|
| **Nested loop** | for each outer row, look up matching inner rows | the outer side is small and the inner side has an index on the join key | nothing (works for any condition, including `<` and `LIKE`) |
| **Hash join** | build a hash table on the smaller input, then probe it with each row of the other | large inputs, equality join, no useful order | `=` condition; the hash table should fit in `work_mem` |
| **Merge join** | walk two inputs sorted on the join key, side by side | both inputs already sorted (by indexes) or must be sorted anyway | `=` condition; sorted inputs |

A selective filter on the outer side gives a **nested loop** with index lookups:

```sql
EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF, SUMMARY OFF, BUFFERS OFF)
SELECT c.name, o.order_date, o.amount
FROM perf_customers AS c JOIN perf_orders AS o ON o.customer_id = c.id
WHERE c.id IN (7, 8, 9);
```
```
                                        QUERY PLAN
-------------------------------------------------------------------------------------------
 Nested Loop (actual rows=30.00 loops=1)
   ->  Index Scan using perf_customers_pkey on perf_customers c (actual rows=3.00 loops=1)
         Index Cond: (id = ANY ('{7,8,9}'::integer[]))
         Index Searches: 1
   ->  Bitmap Heap Scan on perf_orders o (actual rows=10.00 loops=3)
         Recheck Cond: (c.id = customer_id)
         Heap Blocks: exact=30
         ->  Bitmap Index Scan on perf_orders_customer_idx (actual rows=10.00 loops=3)
               Index Cond: (customer_id = c.id)
               Index Searches: 3
(10 rows)
```

The inner index scan ran `loops=3`, once per customer, returning 10 rows each time.

Joining everything gives a **hash join**:

```sql
EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF, SUMMARY OFF, BUFFERS OFF)
SELECT c.country, sum(o.amount)
FROM perf_customers AS c JOIN perf_orders AS o ON o.customer_id = c.id
GROUP BY c.country;
```
```
                                  QUERY PLAN
------------------------------------------------------------------------------
 Finalize HashAggregate (actual rows=5.00 loops=1)
   Group Key: c.country
   Batches: 1  Memory Usage: 152kB
   ->  Hash Join (actual rows=3000.00 loops=1)
         Hash Cond: (o.customer_id = c.id)
         ->  Partial HashAggregate (actual rows=3000.00 loops=1)
               Group Key: o.customer_id
               Batches: 1  Memory Usage: 961kB
               ->  Seq Scan on perf_orders o (actual rows=30000.00 loops=1)
         ->  Hash (actual rows=3000.00 loops=1)
               Buckets: 4096  Batches: 1  Memory Usage: 120kB
               ->  Seq Scan on perf_customers c (actual rows=3000.00 loops=1)
(12 rows)
```

The hash table was built on `perf_customers`, the smaller side. `Buckets`, `Batches` and `Memory Usage` show its size; `Batches: 1` means it fit in `work_mem`.

Notice the `Partial HashAggregate` **below** the join: PostgreSQL 19 can **aggregate before joining** (eager aggregation). It summed the 30,000 orders into 3,000 per-customer subtotals first, joined those to the customers, and then finished the aggregation per country (`Finalize HashAggregate`). Older versions join all 30,000 rows and aggregate afterwards.

A **merge join** appears when both inputs come sorted on the join key. Here hash joins are switched off to make the planner show its next choice. `enable_*` settings are **diagnostic tools**, not a fix for production queries:

```sql
SET enable_hashjoin = off;
EXPLAIN (COSTS OFF)
SELECT c.country, sum(o.amount)
FROM perf_customers AS c JOIN perf_orders AS o ON o.customer_id = c.id
GROUP BY c.country;
RESET enable_hashjoin;
```
```
                              QUERY PLAN
----------------------------------------------------------------------
 Finalize HashAggregate
   Group Key: c.country
   ->  Merge Join
         Merge Cond: (c.id = o.customer_id)
         ->  Index Scan using perf_customers_pkey on perf_customers c
         ->  Sort
               Sort Key: o.customer_id
               ->  Partial HashAggregate
                     Group Key: o.customer_id
                     ->  Seq Scan on perf_orders o
(10 rows)
```

The customers come sorted from the primary-key index, while the per-customer order subtotals must be sorted on `customer_id` first (the `Sort` node).

---

## 6. Statistics and `ANALYZE`

`ANALYZE` collects per-column statistics into `pg_statistic`. The readable view is `pg_stats`:

```sql
SELECT attname, n_distinct, correlation
FROM pg_stats WHERE tablename = 'perf_orders' ORDER BY attname;

SELECT most_common_vals, most_common_freqs
FROM pg_stats WHERE tablename = 'perf_orders' AND attname = 'status';
```
```
   attname   | n_distinct |  correlation
-------------+------------+---------------
 amount      |         -1 |   0.022880808
 customer_id |       3000 | 0.00017001112
 id          |         -1 |             1
 order_date  |        501 |             1
 status      |          2 |     0.9802989
(5 rows)

  most_common_vals   | most_common_freqs
---------------------+-------------------
 {delivered,pending} | {0.99,0.01}
(1 row)
```

- `n_distinct`: a positive number is the number of distinct values. A negative number is a fraction of the row count (`-1` means every value is unique), used when the count grows with the table.
- `most_common_vals` / `most_common_freqs`: the most frequent values and their frequencies. The planner knows that `pending` is 1% of rows.
- `histogram_bounds`: for the values not in the most-common list, equal-population buckets used to estimate ranges.
- `correlation`: how closely the physical row order follows the column's sort order, from -1 to 1. `order_date` rises with the insert order, so it is 1, which makes index range scans on it cheap (and BRIN possible, chapter 16).

The estimate for a rare status comes straight from those numbers:

```sql
EXPLAIN SELECT * FROM perf_orders WHERE status = 'pending';
```
```
                           QUERY PLAN
----------------------------------------------------------------
 Seq Scan on perf_orders  (cost=0.00..631.00 rows=300 width=27)
   Filter: (status = 'pending'::text)
(2 rows)
```

### 6.1 Stale statistics

Autovacuum runs `ANALYZE` automatically after enough rows change, but a bulk load followed immediately by a query sees **stale** statistics. Below, 20,000 cancelled orders are added and the query runs before any `ANALYZE`:

```sql
INSERT INTO perf_orders
SELECT 30000 + g, (g * 13) % 3000 + 1, DATE '2024-05-15', 'cancelled', 10
FROM generate_series(1, 20000) AS g;

EXPLAIN (ANALYZE, TIMING OFF, SUMMARY OFF, BUFFERS OFF)
SELECT count(*) FROM perf_orders WHERE status = 'cancelled';
```
```
INSERT 0 20000

                                            QUERY PLAN
--------------------------------------------------------------------------------------------------
 Aggregate  (cost=993.34..993.35 rows=1 width=8) (actual rows=1.00 loops=1)
   ->  Seq Scan on perf_orders  (cost=0.00..993.34 rows=1 width=0) (actual rows=20000.00 loops=1)
         Filter: (status = 'cancelled'::text)
         Rows Removed by Filter: 30000
(4 rows)
```

The planner had never seen `cancelled`, so it estimated 1 row for 20,000 real ones. After `ANALYZE` the estimate is right. (The table now has 50,000 rows, more than the 30,000 that `ANALYZE` reads by default. Raising `default_statistics_target` to 200 for this one `ANALYZE` makes it read every row, so the estimate shown is reproducible.)

```sql
SET default_statistics_target = 200;
ANALYZE perf_orders;
RESET default_statistics_target;

EXPLAIN (ANALYZE, TIMING OFF, SUMMARY OFF, BUFFERS OFF)
SELECT count(*) FROM perf_orders WHERE status = 'cancelled';

DELETE FROM perf_orders WHERE id > 30000;
ANALYZE perf_orders;
```
```
                                              QUERY PLAN
-------------------------------------------------------------------------------------------------------
 Aggregate  (cost=1078.00..1078.01 rows=1 width=8) (actual rows=1.00 loops=1)
   ->  Seq Scan on perf_orders  (cost=0.00..1028.00 rows=20000 width=0) (actual rows=20000.00 loops=1)
         Filter: (status = 'cancelled'::text)
         Rows Removed by Filter: 30000
(4 rows)

DELETE 20000
```

Run `ANALYZE` after bulk loads and large deletes, especially in ETL jobs that query the table straight away. (The `DELETE` and the second `ANALYZE` put the table back for the rest of the chapter.)

For columns with skewed or many distinct values, more detailed statistics help: `ALTER TABLE t ALTER COLUMN c SET STATISTICS 1000;` then `ANALYZE t;`.

---

## 7. Extended statistics

By default the planner assumes that conditions on different columns are **independent** and multiplies their selectivities. That is wrong for correlated columns. In `perf_customers` every London customer is in the UK, but the planner multiplies 1/15 (London) by 1/5 (UK):

```sql
EXPLAIN (ANALYZE, TIMING OFF, SUMMARY OFF, BUFFERS OFF)
SELECT * FROM perf_customers WHERE city = 'London' AND country = 'UK';
```
```
                                          QUERY PLAN
----------------------------------------------------------------------------------------------
 Seq Scan on perf_customers  (cost=0.00..77.00 rows=40 width=28) (actual rows=200.00 loops=1)
   Filter: ((city = 'London'::text) AND (country = 'UK'::text))
   Rows Removed by Filter: 2800
(3 rows)
```

The estimate is 40 rows, while the real answer is 200: a 5× underestimate, which in a bigger query can lead to a nested loop running far more often than planned. **Extended statistics** teach the planner about the dependency:

```sql
CREATE STATISTICS perf_customers_city_country (dependencies, ndistinct, mcv)
  ON city, country FROM perf_customers;
ANALYZE perf_customers;

EXPLAIN (ANALYZE, TIMING OFF, SUMMARY OFF, BUFFERS OFF)
SELECT * FROM perf_customers WHERE city = 'London' AND country = 'UK';
```
```
                                          QUERY PLAN
-----------------------------------------------------------------------------------------------
 Seq Scan on perf_customers  (cost=0.00..77.00 rows=200 width=28) (actual rows=200.00 loops=1)
   Filter: ((city = 'London'::text) AND (country = 'UK'::text))
   Rows Removed by Filter: 2800
(3 rows)
```

| Kind | Fixes |
|---|---|
| `dependencies` | estimates for `a = x AND b = y` when `a` determines `b` |
| `ndistinct` | estimates for `GROUP BY a, b` (number of distinct combinations) |
| `mcv` | most common **combinations** of values, the most precise for a few columns |

Extended statistics are also possible on expressions: `CREATE STATISTICS s ON (date_trunc('month', order_date)) FROM perf_orders;`.

---

## 8. Planner settings: `work_mem`, costs, and `enable_*`

### 8.1 `work_mem`

`work_mem` is the memory **each** sort or hash operation may use before spilling to temporary files. With very little memory, a sort of 30,000 rows spills to disk:

```sql
SET work_mem = '64kB';
EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF, SUMMARY OFF, BUFFERS OFF)
SELECT * FROM perf_orders ORDER BY amount;

SET work_mem = '16MB';
EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF, SUMMARY OFF, BUFFERS OFF)
SELECT * FROM perf_orders ORDER BY amount;
RESET work_mem;
```
```
                          QUERY PLAN
--------------------------------------------------------------
 Sort (actual rows=30000.00 loops=1)
   Sort Key: amount
   Sort Method: external merge  Disk: 1184kB
   ->  Seq Scan on perf_orders (actual rows=30000.00 loops=1)
(4 rows)

                          QUERY PLAN
--------------------------------------------------------------
 Sort (actual rows=30000.00 loops=1)
   Sort Key: amount
   Sort Method: quicksort  Memory: 2175kB
   ->  Seq Scan on perf_orders (actual rows=30000.00 loops=1)
(4 rows)
```

`external merge Disk` means the sort spilled, and `quicksort Memory` means it fit. A spilled sort or a hash join with `Batches` greater than 1 is a sign that `work_mem` is too small **for that query**. Raise it for the session or the transaction (`SET LOCAL work_mem = '256MB'`) rather than globally: one complex query can run many sorts and hashes at once, in every connection.

### 8.2 Cost settings

| Setting | Default | Meaning |
|---|---|---|
| `seq_page_cost` | 1.0 | cost of reading a page sequentially |
| `random_page_cost` | 4.0 | cost of reading a page at a random position; lower it (about 1.1) on SSDs |
| `cpu_tuple_cost` | 0.01 | cost of processing one row |
| `effective_cache_size` | 4GB | how much data the planner assumes is cached (OS + PostgreSQL); higher favours index scans |

```sql
SHOW random_page_cost;
SHOW effective_cache_size;
```
```
 random_page_cost
------------------
 4
(1 row)

 effective_cache_size
----------------------
 4GB
(1 row)
```

### 8.3 `enable_*` switches

`enable_seqscan`, `enable_indexscan`, `enable_bitmapscan`, `enable_hashjoin`, `enable_mergejoin`, `enable_nestloop`, `enable_sort` and others **discourage** a plan type (they add a huge cost, so it is still used when there is no alternative). Use them to answer "what would the planner do otherwise, and is that faster?", as in section 5. Then fix the real cause, usually an estimate.

---

## 9. Sargable predicates

A predicate is **sargable** (Search ARGument ABLE) when an index can be used to evaluate it: the indexed column stands **alone** on one side of the comparison. Wrapping the column in a function or an expression hides it from the index.

| Non-sargable | Sargable rewrite |
|---|---|
| `WHERE extract(year FROM order_date) = 2024` | `WHERE order_date >= '2024-01-01' AND order_date < '2025-01-01'` |
| `WHERE order_date + 30 > DATE '2024-05-01'` | `WHERE order_date > DATE '2024-05-01' - 30` |
| `WHERE customer_id::text = '42'` | `WHERE customer_id = 42` |
| `WHERE lower(email) = 'x'` with an index on `email` | expression index on `lower(email)` (chapter 16), or store normalised data |
| `WHERE coalesce(discount, 0) = 0` | `WHERE discount = 0 OR discount IS NULL` |
| `WHERE name LIKE '%son'` | trigram index (chapter 20), or a reversed-string expression index |

```sql
EXPLAIN (COSTS OFF) SELECT count(*) FROM perf_orders WHERE extract(year FROM order_date) = 2024 AND extract(month FROM order_date) = 3;
EXPLAIN (COSTS OFF) SELECT count(*) FROM perf_orders WHERE order_date >= DATE '2024-03-01' AND order_date < DATE '2024-04-01';
```
```
                                                       QUERY PLAN
-------------------------------------------------------------------------------------------------------------------------
 Aggregate
   ->  Seq Scan on perf_orders
         Filter: ((EXTRACT(year FROM order_date) = '2024'::numeric) AND (EXTRACT(month FROM order_date) = '3'::numeric))
(3 rows)

                                           QUERY PLAN
------------------------------------------------------------------------------------------------
 Aggregate
   ->  Index Only Scan using perf_orders_date_idx on perf_orders
         Index Cond: ((order_date >= '2024-03-01'::date) AND (order_date < '2024-04-01'::date))
(3 rows)
```

The first form reads the whole table and evaluates `extract` on every row. The second becomes an index range scan. A half-open range (`>= start AND < next_start`) is also the correct way to cover whole days and months for timestamps, where `BETWEEN '2024-03-01' AND '2024-03-31'` would miss everything after midnight on the 31st.

The same applies to arithmetic on the column, and to casts on the column:

```sql
EXPLAIN (COSTS OFF) SELECT * FROM perf_orders WHERE id + 1 = 501;
EXPLAIN (COSTS OFF) SELECT * FROM perf_orders WHERE id = 501 - 1;
EXPLAIN (COSTS OFF) SELECT * FROM perf_orders WHERE id::text = '500';
```
```
         QUERY PLAN
----------------------------
 Seq Scan on perf_orders
   Filter: ((id + 1) = 501)
(2 rows)

                    QUERY PLAN
--------------------------------------------------
 Index Scan using perf_orders_pkey on perf_orders
   Index Cond: (id = 500)
(2 rows)

              QUERY PLAN
--------------------------------------
 Seq Scan on perf_orders
   Filter: ((id)::text = '500'::text)
(2 rows)
```

---

## 10. Pagination: `OFFSET` vs keyset

`LIMIT n OFFSET k` is the obvious way to page through results, but the database must still produce and throw away the first `k` rows. Deep pages get slower and slower:

```sql
EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF, SUMMARY OFF, BUFFERS OFF)
SELECT id, order_date, amount FROM perf_orders ORDER BY id LIMIT 10 OFFSET 25000;
```
```
                                      QUERY PLAN
---------------------------------------------------------------------------------------
 Limit (actual rows=10.00 loops=1)
   ->  Index Scan using perf_orders_pkey on perf_orders (actual rows=25010.00 loops=1)
         Index Searches: 1
(3 rows)
```

The index scan returned 25,010 rows so that the `Limit` could discard 25,000.

**Keyset pagination** (also called the seek method) remembers the last key of the previous page and starts after it:

```sql
EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF, SUMMARY OFF, BUFFERS OFF)
SELECT id, order_date, amount FROM perf_orders WHERE id > 25000 ORDER BY id LIMIT 10;
```
```
                                     QUERY PLAN
------------------------------------------------------------------------------------
 Limit (actual rows=10.00 loops=1)
   ->  Index Scan using perf_orders_pkey on perf_orders (actual rows=10.00 loops=1)
         Index Cond: (id > 25000)
         Index Searches: 1
(4 rows)
```

Only 10 rows were read, however deep the page. For a sort on a non-unique column, add a unique tie-breaker and compare **row values**, which a composite index can serve directly:

```sql
CREATE INDEX perf_orders_date_id_idx ON perf_orders (order_date, id);
DROP INDEX perf_orders_date_idx;   -- now redundant: (order_date, id) serves every order_date query (chapter 16)

-- the previous page ended with order_date = 2024-03-01, id = 25510
EXPLAIN (COSTS OFF)
SELECT id, order_date, amount FROM perf_orders
WHERE (order_date, id) > (DATE '2024-03-01', 25510)
ORDER BY order_date, id
LIMIT 10;
```
```
                                 QUERY PLAN
----------------------------------------------------------------------------
 Limit
   ->  Index Scan using perf_orders_date_id_idx on perf_orders
         Index Cond: (ROW(order_date, id) > ROW('2024-03-01'::date, 25510))
(3 rows)
```

| | `OFFSET` | Keyset |
|---|---|---|
| Cost of page *k* | grows with *k* | constant |
| Rows inserted or deleted between page loads | rows shift: duplicates or gaps | stable |
| Jump to page 57 | yes | no (only next / previous) |
| Needs | nothing | a unique, indexed sort key |

---

## 11. BigQuery: reading the cost of a query

**BigQuery.** There are no indexes and no plan choices to influence directly. A query's cost and speed depend on **how many bytes it reads** and **how much data it shuffles** between workers. The tools:

- **Dry run** (`bq query --dry_run` or the console's validator): reports the bytes a query **would** process, without running it.
- **Execution details** of a finished job: stages, records read and written per stage, time spent waiting, reading, computing and writing, and whether data spilled.
- **`INFORMATION_SCHEMA.JOBS`**: bytes processed and slot time for every job, to find the expensive queries.

```bigquery
SELECT job_id, user_email, total_bytes_processed / POW(1024, 3) AS gib_processed,
       total_slot_ms / 1000 AS slot_seconds, LEFT(query, 80) AS query_start
FROM `region-us`.INFORMATION_SCHEMA.JOBS
WHERE creation_time >= TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL 1 DAY)
  AND job_type = 'QUERY'
ORDER BY total_bytes_processed DESC
LIMIT 10;
```

The main levers:

| Lever | Why |
|---|---|
| Select only the columns you need (no `SELECT *`) | storage is columnar: you pay per column read; `LIMIT` does **not** reduce bytes scanned |
| Filter on the partition column | prunes partitions (chapter 16) |
| Filter or aggregate on clustering columns | skips blocks |
| Filter early, before joins | less data to shuffle |
| Put the largest table first in a join, then smaller ones | the smaller side can be broadcast to every worker |
| Use approximate aggregates when exact is not needed | `APPROX_COUNT_DISTINCT` is much cheaper than `COUNT(DISTINCT)` |
| Materialise repeated intermediate results | a CTE referenced twice may be computed twice |

```bigquery
-- one column, one month of partitions, approximate distinct count
SELECT APPROX_COUNT_DISTINCT(user_id) AS active_users
FROM shop.events_part
WHERE DATE(event_time) BETWEEN '2024-05-01' AND '2024-05-31';
```

The pagination advice of section 10 also applies: `LIMIT ... OFFSET` on a big result re-runs the query each time. Page through the job's results instead, or use keyset filters.

---

## 12. Common mistakes

| # | Mistake | What happens | Fix |
|---|---|---|---|
| 1 | Tuning from `EXPLAIN` without `ANALYZE` | estimates only; misses the real problem | `EXPLAIN (ANALYZE, BUFFERS)` |
| 2 | `EXPLAIN ANALYZE` on a `DELETE` in production | the rows are deleted | `BEGIN; EXPLAIN ANALYZE ...; ROLLBACK;` |
| 3 | Reading `actual rows` without `loops` | underestimating a node's work | total = rows × loops |
| 4 | Ignoring estimate vs actual differences | the real cause of the bad plan is missed | find the first node where they diverge |
| 5 | Querying right after a bulk load | stale statistics, bad plans | `ANALYZE` after loading |
| 6 | Correlated columns in `WHERE` | underestimates | `CREATE STATISTICS ... (dependencies, mcv)` |
| 7 | Functions or casts on indexed columns | index not used | sargable rewrite or expression index |
| 8 | Setting `work_mem` very high globally | memory exhaustion under load | raise it per session or per query |
| 9 | Leaving `enable_* = off` in production | hides the real problem; breaks other queries | fix estimates or indexes |
| 10 | Deep `OFFSET` pagination | linear slowdown | keyset pagination |
| 11 | `SELECT *` with `LIMIT 10` in BigQuery to "preview" | scans every column fully | table preview, or select columns |

---

## 13. Exercises

1. **Read a plan.** Run `EXPLAIN` for the revenue-per-country query in section 3 with `WHERE o.order_date >= '2023-01-15'`. What changed, and why?
2. **Loops.** Write a query whose `EXPLAIN ANALYZE` shows an inner node with `loops` greater than 100. What is the total number of rows that node produced?
3. **Buffers.** Compare the buffers used by `count(*)` on the whole of `perf_orders` with `count(*) WHERE id < 100`.
4. **Joins.** Join `perf_customers` to `perf_orders` for customers in Kyoto. Which join algorithm is chosen? Turn it off with `enable_*` and compare the buffers of the alternative.
5. **Statistics.** Find `n_distinct` and the histogram bounds of `perf_orders.order_date` in `pg_stats`. Explain the estimate for `WHERE order_date = '2024-01-01'`.
6. **Extended statistics.** Show the `GROUP BY city, country` row estimate on `perf_customers` before and after `CREATE STATISTICS ... (ndistinct)`.
7. **work_mem.** Find the smallest `work_mem` (in steps of 64 kB) for which `SELECT * FROM perf_orders ORDER BY amount` sorts in memory.
8. **Sargable.** Rewrite `WHERE date_trunc('month', order_date) = '2024-02-01'` and `WHERE amount * 100 > 40000` to use indexes (create the index for `amount`). Show both plans.
9. **Keyset.** Page through orders sorted by `amount DESC, id DESC`, 5 at a time, for three pages with keyset pagination. What index do you need?
10. **BigQuery.** Rewrite `SELECT * FROM shop.events WHERE EXTRACT(MONTH FROM event_time) = 5 LIMIT 100` for a table partitioned by `DATE(event_time)`, to scan as little data as possible.

---

## 14. Cheat sheet

```
EXPLAIN        EXPLAIN [(ANALYZE, BUFFERS, VERBOSE, SETTINGS, COSTS OFF, TIMING OFF, SUMMARY OFF, FORMAT JSON)] query
               cost=startup..total  rows=estimate  width=bytes   actual rows (per loop) × loops
               read innermost first; find the first node where estimate ≠ actual
               DML: BEGIN; EXPLAIN ANALYZE ..; ROLLBACK;
BUFFERS        shared hit (cache) / read (disk) / dirtied / written; temp = spill   (default with ANALYZE since PG18)
SCANS          Seq Scan | Index Scan | Index Only Scan | Bitmap Index Scan + Bitmap Heap Scan
JOINS          Nested Loop (small outer + inner index; any condition) | Hash Join (big, =) | Merge Join (sorted, =)
STATS          ANALYZE t;   pg_stats (n_distinct, most_common_vals/freqs, histogram_bounds, correlation)
               ALTER TABLE t ALTER COLUMN c SET STATISTICS 1000;
               CREATE STATISTICS s (dependencies, ndistinct, mcv) ON a, b FROM t;
SETTINGS       work_mem (per sort/hash): "external merge Disk" / Batches > 1 → raise per query (SET LOCAL)
               random_page_cost (≈1.1 on SSD), effective_cache_size; enable_* = off for diagnosis only
SARGABLE       column alone on one side: range instead of extract/date_trunc; no casts or arithmetic on the column
               half-open ranges: >= start AND < next_start
PAGINATION     keyset: WHERE (sort_col, id) > (:last_sort, :last_id) ORDER BY sort_col, id LIMIT n  + index (sort_col, id)
BIGQUERY       dry run (bytes), execution details (stages, shuffle, spill), INFORMATION_SCHEMA.JOBS
               select few columns; filter partitions; cluster; APPROX_COUNT_DISTINCT; LIMIT doesn't cut bytes
```

---

### Sources

- PostgreSQL 19 documentation: Using `EXPLAIN`, `EXPLAIN`, Statistics Used by the Planner (single-column and extended statistics), `ANALYZE`, `CREATE STATISTICS`, `pg_stats`, Query Planning configuration (planner method configuration, planner cost constants), Resource Consumption (`work_mem`), Row Constructor Comparison, `LIMIT` and `OFFSET`.
- BigQuery documentation: Introduction to optimizing query performance, Query plan and timeline, Estimate and control costs (dry run), `INFORMATION_SCHEMA.JOBS`, Approximate aggregate functions.
- All PostgreSQL outputs and error messages above were produced by running the examples on PostgreSQL 19.0 (PGlite 0.6.1).
