# SQL Indexing & Physical Design: A Hands-On Tutorial

Every PostgreSQL example here was run on **PostgreSQL 19.0** (PGlite 0.6.1) against the sample database in `seed/seed_postgres.sql`, and the outputs shown are real. BigQuery examples (marked **BigQuery**) were **not run**: they follow the GoogleSQL reference and were syntax-checked with SQLGlot. In result tables, `NULL` means SQL NULL.

The sample tables have only a handful of rows, and for tables that small PostgreSQL correctly prefers to read the whole table. So section 2 builds a 100,000-row table, `big_orders`, which the later sections use. Run the sections in order.

<!-- sequential -->

Plans are shown with `EXPLAIN (COSTS OFF)` so that you can focus on the plan shape. Chapter 17 covers reading costs, row estimates and `EXPLAIN ANALYZE` in detail.

**Contents**

1. The mental model
2. A table big enough to need indexes
3. B-tree indexes
4. Composite indexes and the leftmost-prefix rule
5. B-tree skip scan
6. Partial indexes
7. Expression indexes
8. Covering indexes and index-only scans
9. Unique indexes
10. Other index types: Hash, GIN, GiST, SP-GiST, BRIN
11. The cost of indexes
12. Declarative partitioning
13. BigQuery: partitioning, clustering, search indexes
14. Common mistakes
15. Exercises
16. Cheat sheet

---

## 1. The mental model

A table is a **heap**: rows in no particular order. To find `customer_id = 42` without help, PostgreSQL must read **every row** (a *sequential scan*).

An **index** is a separate, sorted structure that maps key values to row locations, like the index at the back of a book. A B-tree index finds a key in a few page reads, whatever the table size.

```
heap (unordered)             B-tree index on customer_id
page 0: (7, ..) (42, ..)     1 → (page 3, row 2)
page 1: (3, ..) (42, ..)     3 → (page 1, row 0)
page 2: ...                  7 → (page 0, row 0)
                             42 → (page 0, row 1), (page 1, row 1)
```

Indexes are a **trade-off**:

| You gain | You pay |
|---|---|
| fast lookups, range scans, sorted reads, uniqueness checks | disk space |
| fast joins on indexed keys | slower `INSERT`/`UPDATE`/`DELETE` (every index is updated too) |
| | more work for `VACUUM` |

The planner decides **whether** to use an index. An index helps when a query reads a **small fraction** of the rows. To read most of a table, a sequential scan is faster, because it reads pages in order and does not jump between index and heap.

BigQuery has **no traditional indexes**: it scans columns in parallel and saves work with **partitioning** and **clustering** instead (section 13).

---

## 2. A table big enough to need indexes

`big_orders` is generated deterministically with `generate_series`, so every run produces the same data:

- 100,000 orders for 5,000 customers.
- Dates rise with `id` (about 200 orders per day over 500 days), like a real append-only table.
- 1% of orders are `pending`, 4% `cancelled` and the rest `delivered`.

```sql
CREATE TABLE big_orders AS
SELECT g AS id,
       (g * 7919) % 5000 + 1 AS customer_id,
       DATE '2023-01-01' + g / 200 AS order_date,
       CASE WHEN g % 100 = 0 THEN 'pending' WHEN g % 25 = 0 THEN 'cancelled' ELSE 'delivered' END AS status,
       ((g * 37) % 100000) / 100.0 AS amount,
       'user' || ((g * 7919) % 5000 + 1) || '@Example.com' AS email
FROM generate_series(1, 100000) AS g;

ALTER TABLE big_orders ADD PRIMARY KEY (id);
ANALYZE big_orders;

SELECT count(*) AS orders, count(DISTINCT customer_id) AS customers,
       min(order_date) AS first_day, max(order_date) AS last_day
FROM big_orders;
```
```
 orders | customers | first_day  |  last_day
--------+-----------+------------+------------
 100000 |      5000 | 2023-01-01 | 2024-05-15
(1 row)
```

`ANALYZE` gathers the statistics the planner uses to estimate how many rows each condition matches (chapter 17). Adding a `PRIMARY KEY` creates a unique B-tree index, `big_orders_pkey`, automatically.

---

## 3. B-tree indexes

**B-tree** is the default index type. It supports `=`, `<`, `<=`, `>`, `>=`, `BETWEEN`, `IN`, `IS NULL`, and prefix `LIKE 'abc%'` (with the `C` collation or a `text_pattern_ops` index). It also returns rows **already sorted**, so it can satisfy `ORDER BY` and `min`/`max` without sorting.

Without an index on `customer_id`, finding one customer's orders reads the whole table:

```sql
EXPLAIN (COSTS OFF) SELECT * FROM big_orders WHERE customer_id = 42;
```
```
          QUERY PLAN
------------------------------
 Seq Scan on big_orders
   Filter: (customer_id = 42)
(2 rows)
```

```sql
CREATE INDEX big_orders_customer_idx ON big_orders (customer_id);

EXPLAIN (COSTS OFF) SELECT * FROM big_orders WHERE customer_id = 42;
```
```
                     QUERY PLAN
----------------------------------------------------
 Bitmap Heap Scan on big_orders
   Recheck Cond: (customer_id = 42)
   ->  Bitmap Index Scan on big_orders_customer_idx
         Index Cond: (customer_id = 42)
(4 rows)
```

The three ways PostgreSQL reads through an index:

| Plan node | How it works | Chosen when |
|---|---|---|
| **Index Scan** | walk the index, fetch each matching heap row in index order | very few rows, or the order is needed |
| **Bitmap Index Scan + Bitmap Heap Scan** | collect all matching row locations, sort them by page, then read each page once | a moderate number of rows spread across many pages |
| **Index Only Scan** | answer from the index alone, without visiting the heap | every needed column is in the index (section 8) |

The primary key gives a plain Index Scan for a single row, and an ordered read for `ORDER BY ... LIMIT`:

```sql
EXPLAIN (COSTS OFF) SELECT * FROM big_orders WHERE id = 12345;
EXPLAIN (COSTS OFF) SELECT * FROM big_orders ORDER BY id DESC LIMIT 5;
```
```
                   QUERY PLAN
------------------------------------------------
 Index Scan using big_orders_pkey on big_orders
   Index Cond: (id = 12345)
(2 rows)

                          QUERY PLAN
---------------------------------------------------------------
 Limit
   ->  Index Scan Backward using big_orders_pkey on big_orders
(2 rows)
```

A query that matches most rows still uses a sequential scan, which is the right choice:

```sql
EXPLAIN (COSTS OFF) SELECT * FROM big_orders WHERE customer_id > 10;
```
```
          QUERY PLAN
------------------------------
 Seq Scan on big_orders
   Filter: (customer_id > 10)
(2 rows)
```

---

## 4. Composite indexes and the leftmost-prefix rule

A **composite** (multicolumn) index sorts by the first column, then by the second within equal first values, and so on, like a phone book sorted by (last name, first name).

```sql
CREATE INDEX big_orders_cust_date_idx ON big_orders (customer_id, order_date);

EXPLAIN (COSTS OFF)
SELECT * FROM big_orders WHERE customer_id = 42 AND order_date >= DATE '2024-01-01';
```
```
                                   QUERY PLAN
---------------------------------------------------------------------------------
 Bitmap Heap Scan on big_orders
   Recheck Cond: ((customer_id = 42) AND (order_date >= '2024-01-01'::date))
   ->  Bitmap Index Scan on big_orders_cust_date_idx
         Index Cond: ((customer_id = 42) AND (order_date >= '2024-01-01'::date))
(4 rows)
```

Both conditions appear in the `Index Cond`: the index narrows the search on both columns. (A bitmap scan was chosen over a plain index scan because the matching rows are spread over many pages.) The rule of thumb for column order:

1. Columns compared with **`=`** first.
2. Then **one range** column (`<`, `>`, `BETWEEN`) or the `ORDER BY` column.
3. A condition on a later column can narrow the search only if every earlier column is constrained, except with a skip scan (next section).

The composite index also serves "customer 42's latest orders" with no sort, because within `customer_id = 42` the entries are ordered by date:

```sql
EXPLAIN (COSTS OFF)
SELECT id, order_date FROM big_orders WHERE customer_id = 42 ORDER BY order_date DESC LIMIT 3;
```
```
                               QUERY PLAN
------------------------------------------------------------------------
 Limit
   ->  Index Scan Backward using big_orders_cust_date_idx on big_orders
         Index Cond: (customer_id = 42)
(3 rows)
```

With the composite index in place, the single-column index on `customer_id` is **redundant**: the composite index serves every query the single-column one did (its leftmost prefix). Drop it and the plans still work:

```sql
DROP INDEX big_orders_customer_idx;
EXPLAIN (COSTS OFF) SELECT * FROM big_orders WHERE customer_id = 42;
```
```
                     QUERY PLAN
-----------------------------------------------------
 Bitmap Heap Scan on big_orders
   Recheck Cond: (customer_id = 42)
   ->  Bitmap Index Scan on big_orders_cust_date_idx
         Index Cond: (customer_id = 42)
(4 rows)
```

---

## 5. B-tree skip scan

Before PostgreSQL 18, a B-tree index on `(a, b)` was of little use for a condition on `b` alone. Since PostgreSQL 18, a **skip scan** can use it when the leading column has **few distinct values**: it does one small search of `b` for each distinct `a`.

`status` has only three values, so an index on `(status, order_date)` can answer a query on `order_date` alone:

```sql
CREATE INDEX big_orders_status_date_idx ON big_orders (status, order_date);

EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF, SUMMARY OFF, BUFFERS OFF)
SELECT count(*) FROM big_orders WHERE order_date = DATE '2024-03-01';
```
```
                                            QUERY PLAN
---------------------------------------------------------------------------------------------------
 Aggregate (actual rows=1.00 loops=1)
   ->  Index Only Scan using big_orders_status_date_idx on big_orders (actual rows=200.00 loops=1)
         Index Cond: (order_date = '2024-03-01'::date)
         Heap Fetches: 200
         Index Searches: 7
(5 rows)
```

The `Index Cond` is on `order_date` alone, yet the index on `(status, order_date)` is used. `Index Searches: 7` is the skip scan at work: instead of reading all 100,000 index entries, it made 7 small descents into the index, jumping from one `status` value to the next (a few searches per distinct value, including the probes that find where the next value starts). `EXPLAIN ANALYZE` reports index searches since PostgreSQL 18.

`Heap Fetches: 200` means each matching row's visibility was still checked in the table, because the table has not been vacuumed yet (section 8). With a leading column of thousands of distinct values, a skip scan would need thousands of searches, the planner would not choose it, and the condition would need its own index.

---

## 6. Partial indexes

A **partial index** covers only the rows that match a `WHERE` clause. It is small and cheap to maintain, and it is ideal when queries always look for a rare value, such as the 1% of orders that are pending:

```sql
CREATE INDEX big_orders_pending_idx ON big_orders (order_date) WHERE status = 'pending';

EXPLAIN (COSTS OFF)
SELECT id, order_date FROM big_orders WHERE status = 'pending' AND order_date < DATE '2023-02-01';
```
```
                      QUERY PLAN
-------------------------------------------------------
 Index Scan using big_orders_pending_idx on big_orders
   Index Cond: (order_date < '2023-02-01'::date)
(2 rows)
```

The planner uses a partial index only when the query's `WHERE` clause **implies** the index's predicate. Here `status = 'pending'` matches it exactly. A query for `status = 'cancelled'` cannot use it.

Compare its size with the full index on the same columns:

```sql
SELECT indexrelname AS index, pg_size_pretty(pg_relation_size(indexrelid)) AS size
FROM pg_stat_user_indexes
WHERE relname = 'big_orders'
ORDER BY pg_relation_size(indexrelid) DESC;
```
```
           index            |  size
----------------------------+---------
 big_orders_pkey            | 2208 kB
 big_orders_cust_date_idx   | 2208 kB
 big_orders_status_date_idx | 752 kB
 big_orders_pending_idx     | 40 kB
(4 rows)
```

The partial index holds 1,000 entries instead of 100,000: 40 kB against 2208 kB for a full B-tree. (`big_orders_status_date_idx` is smaller than the others because B-tree **deduplication** stores each repeated key once, and it has only about 1,500 distinct `(status, order_date)` pairs.)

---

## 7. Expression indexes

An index on a **column** cannot be used when the query wraps the column in a function. Case-insensitive email lookup is the classic example:

```sql
EXPLAIN (COSTS OFF) SELECT id FROM big_orders WHERE lower(email) = 'user42@example.com';
```
```
                      QUERY PLAN
-------------------------------------------------------
 Seq Scan on big_orders
   Filter: (lower(email) = 'user42@example.com'::text)
(2 rows)
```

An **expression index** stores the computed value. The query must use the **same expression**:

```sql
CREATE INDEX big_orders_email_lower_idx ON big_orders (lower(email));
ANALYZE big_orders;

EXPLAIN (COSTS OFF) SELECT id FROM big_orders WHERE lower(email) = 'user42@example.com';
```
```
                           QUERY PLAN
-----------------------------------------------------------------
 Bitmap Heap Scan on big_orders
   Recheck Cond: (lower(email) = 'user42@example.com'::text)
   ->  Bitmap Index Scan on big_orders_email_lower_idx
         Index Cond: (lower(email) = 'user42@example.com'::text)
(4 rows)
```

The function must be `IMMUTABLE` (same input, same output, always). That is why an index on `order_date::text` or on `now()`-relative expressions is not allowed. The `ANALYZE` after creating the index gathers statistics on the expression too, so the planner can estimate it. Other common expression indexes: `date_trunc('month', ts)`, `(props ->> 'device')` on `jsonb`, and `coalesce(col, 0)`.

---

## 8. Covering indexes and index-only scans

An **index-only scan** answers a query from the index without visiting the table. It needs every column the query uses to be in the index, and the table's **visibility map** to be up to date (which `VACUUM` maintains).

`INCLUDE` adds **payload** columns to a B-tree index: they are stored in the leaf entries but are not part of the search key.

```sql
CREATE INDEX big_orders_cust_cover_idx ON big_orders (customer_id) INCLUDE (amount);
VACUUM big_orders;

EXPLAIN (COSTS OFF) SELECT customer_id, sum(amount) FROM big_orders WHERE customer_id BETWEEN 100 AND 110 GROUP BY customer_id;
```
```
                             QUERY PLAN
---------------------------------------------------------------------
 GroupAggregate
   Group Key: customer_id
   ->  Index Only Scan using big_orders_cust_cover_idx on big_orders
         Index Cond: ((customer_id >= 100) AND (customer_id <= 110))
(4 rows)
```

`Heap Fetches: 0` (shown by `EXPLAIN ANALYZE`) would confirm that no table pages were read. Covering indexes are powerful for hot queries, but every included column makes the index bigger. Do not include everything.

`INCLUDE` columns cannot be used in the search condition and do not take part in uniqueness, which is useful for a unique key with extra payload: `UNIQUE (id) INCLUDE (name)`.

---

## 9. Unique indexes

A **unique index** rejects duplicate keys. `PRIMARY KEY` and `UNIQUE` constraints create one automatically. You can also create one directly, for example to enforce uniqueness on an expression or on a subset of rows.

Each customer may have at most one pending order (a **partial unique index**). Customer 6 already has pending order 109:

```sql error
CREATE UNIQUE INDEX one_pending_per_customer ON orders (customer_id) WHERE status = 'pending';

INSERT INTO orders (order_id, customer_id, order_date, status)
VALUES (200, 6, DATE '2024-08-01', 'pending');
```
```
ERROR:  duplicate key value violates unique constraint "one_pending_per_customer"
DETAIL:  Key (customer_id)=(6) already exists.
```

Case-insensitive uniqueness with an expression (Asha's email is `asha@example.com`):

```sql error
CREATE UNIQUE INDEX customers_email_ci ON customers (lower(email));
INSERT INTO customers (customer_id, name, email, country, signup_date)
VALUES (99, 'Dup', 'ASHA@EXAMPLE.COM', 'UK', DATE '2024-06-01');
```
```
ERROR:  duplicate key value violates unique constraint "customers_email_ci"
DETAIL:  Key (lower(email))=(asha@example.com) already exists.
```

By default `NULL`s are **distinct** in a unique index, so many rows may have `NULL` (Diana's email is `NULL`, and so could others'). `NULLS NOT DISTINCT` allows at most one:

```sql error
CREATE TEMP TABLE coupons (code text);
CREATE UNIQUE INDEX coupons_code_idx ON coupons (code) NULLS NOT DISTINCT;
INSERT INTO coupons VALUES ('A'), (NULL);
INSERT INTO coupons VALUES (NULL);
```
```
INSERT 0 2

ERROR:  duplicate key value violates unique constraint "coupons_code_idx"
DETAIL:  Key (code)=(null) already exists.
```

---

## 10. Other index types: Hash, GIN, GiST, SP-GiST, BRIN

| Type | Good for | Operators |
|---|---|---|
| **B-tree** | almost everything scalar | `=`, `<`, `>`, `BETWEEN`, `IN`, sorting |
| **Hash** | equality only on long values | `=` |
| **GIN** | values that **contain** many items: arrays, `jsonb`, full-text `tsvector`, trigrams | `@>`, `<@`, `&&`, `?`, `@@`, `%` |
| **GiST** | geometric data, ranges, nearest-neighbour, exclusion constraints | `&&`, `@>`, `<->`, `-|-` |
| **SP-GiST** | space-partitioned data: points, IP addresses, text prefixes | `<<`, `>>`, `^@` |
| **BRIN** | huge tables whose values follow the physical order (time series) | `=`, `<`, `>` on ranges of pages |

### 10.1 Hash

```sql
CREATE INDEX big_orders_email_hash ON big_orders USING hash (email);
EXPLAIN (COSTS OFF) SELECT count(*) FROM big_orders WHERE email = 'user42@Example.com';
```
```
                           QUERY PLAN
----------------------------------------------------------------
 Aggregate
   ->  Bitmap Heap Scan on big_orders
         Recheck Cond: (email = 'user42@Example.com'::text)
         ->  Bitmap Index Scan on big_orders_email_hash
               Index Cond: (email = 'user42@Example.com'::text)
(5 rows)
```

A hash index supports only `=`, cannot be unique or multicolumn, and does not give sorted output. A B-tree usually does the same job, so reach for hash only for long keys where the B-tree would be much larger.

### 10.2 GIN for arrays and `jsonb`

A **GIN** (Generalized Inverted Index) stores, for every element, the list of rows containing it, like a search engine. The `events` sample table has `jsonb` properties. It is tiny, so `enable_seqscan` is switched off **for this demonstration only**, to show that the index is usable:

```sql
CREATE INDEX events_props_gin ON events USING gin (props);

SET enable_seqscan = off;
EXPLAIN (COSTS OFF) SELECT event_id FROM events WHERE props @> '{"device": "mobile"}';
SELECT count(*) AS mobile_events FROM events WHERE props @> '{"device": "mobile"}';
RESET enable_seqscan;
```
```
                          QUERY PLAN
--------------------------------------------------------------
 Bitmap Heap Scan on events
   Recheck Cond: (props @> '{"device": "mobile"}'::jsonb)
   ->  Bitmap Index Scan on events_props_gin
         Index Cond: (props @> '{"device": "mobile"}'::jsonb)
(4 rows)

 mobile_events
---------------
             6
(1 row)
```

The default `jsonb_ops` operator class supports `@>`, `?`, `?|`, `?&` and the jsonpath operators. `jsonb_path_ops` is smaller and faster but supports only `@>` and jsonpath. GIN on `text[]` serves `tags @> ARRAY['x']` and `tags && ARRAY['x','y']`. Chapter 20 uses GIN for full-text search and trigram matching.

### 10.3 GiST for ranges

A **GiST** index serves "overlaps" and "contains" queries on ranges and geometry, and backs exclusion constraints (chapter 11).

```sql
CREATE TEMP TABLE bookings (room int, during tstzrange);
INSERT INTO bookings
SELECT g % 50, tstzrange(TIMESTAMPTZ '2024-01-01' + g * interval '1 hour', TIMESTAMPTZ '2024-01-01' + g * interval '1 hour' + interval '90 minutes')
FROM generate_series(1, 20000) AS g;
CREATE INDEX bookings_during_gist ON bookings USING gist (during);
ANALYZE bookings;

EXPLAIN (COSTS OFF)
SELECT count(*) FROM bookings WHERE during && tstzrange('2024-03-01 10:00+00', '2024-03-01 12:00+00');
```
```
INSERT 0 20000

                                               QUERY PLAN
--------------------------------------------------------------------------------------------------------
 Aggregate
   ->  Bitmap Heap Scan on bookings
         Recheck Cond: (during && '["2024-03-01 10:00:00+00","2024-03-01 12:00:00+00")'::tstzrange)
         ->  Bitmap Index Scan on bookings_during_gist
               Index Cond: (during && '["2024-03-01 10:00:00+00","2024-03-01 12:00:00+00")'::tstzrange)
(5 rows)
```

### 10.4 SP-GiST for text prefixes

**SP-GiST** partitions the key space (a trie for text, a quadtree for points). With the `^@` "starts with" operator:

```sql
CREATE INDEX big_orders_email_spgist ON big_orders USING spgist (email);
EXPLAIN (COSTS OFF) SELECT count(*) FROM big_orders WHERE email ^@ 'user499';
```
```
                            QUERY PLAN
-------------------------------------------------------------------
 Aggregate
   ->  Index Only Scan using big_orders_email_spgist on big_orders
         Index Cond: (email ^@ 'user499'::text)
(3 rows)
```

### 10.5 BRIN for naturally ordered data

A **BRIN** (Block Range INdex) stores only the **minimum and maximum** value for each range of pages (128 pages by default). It is tiny, and it works when the column's values follow the physical row order, as `order_date` does in `big_orders` (rows were inserted in date order):

```sql
CREATE INDEX big_orders_date_brin ON big_orders USING brin (order_date);
DROP INDEX big_orders_status_date_idx;
DROP INDEX big_orders_pending_idx;

EXPLAIN (COSTS OFF) SELECT count(*) FROM big_orders WHERE order_date BETWEEN DATE '2024-02-01' AND DATE '2024-02-07';

SELECT pg_size_pretty(pg_relation_size('big_orders_date_brin')) AS brin_size,
       pg_size_pretty(pg_relation_size('big_orders_pkey')) AS btree_pk_size;
```
```
                                              QUERY PLAN
-------------------------------------------------------------------------------------------------------
 Aggregate
   ->  Bitmap Heap Scan on big_orders
         Recheck Cond: ((order_date >= '2024-02-01'::date) AND (order_date <= '2024-02-07'::date))
         ->  Bitmap Index Scan on big_orders_date_brin
               Index Cond: ((order_date >= '2024-02-01'::date) AND (order_date <= '2024-02-07'::date))
(5 rows)

 brin_size | btree_pk_size
-----------+---------------
 24 kB     | 2208 kB
(1 row)
```

BRIN is **lossy**: it returns whole page ranges, and the `Recheck Cond` filters the rows. On a column whose values are scattered randomly across the table, every page range would cover every value and BRIN would be useless.

---

## 11. The cost of indexes

Every index slows down writes and takes space. PostgreSQL tracks how often each index is used, which helps to find unused ones. Plain `EXPLAIN` does not execute the query, so none of the plans above counted. Run three real queries, then look at the counters (`pg_stat_force_next_flush()` makes the counts visible immediately instead of after the usual short delay):

```sql
SELECT count(*) FROM big_orders WHERE customer_id = 42;
SELECT count(*) FROM big_orders WHERE id BETWEEN 100 AND 200;
SELECT count(*) FROM big_orders WHERE lower(email) = 'user7@example.com';
SELECT pg_stat_force_next_flush();

SELECT indexrelname AS index, idx_scan AS times_used,
       pg_size_pretty(pg_relation_size(indexrelid)) AS size
FROM pg_stat_user_indexes
WHERE relname = 'big_orders'
ORDER BY indexrelname;
```
```
 count
-------
    20
(1 row)

 count
-------
   101
(1 row)

 count
-------
    20
(1 row)

 pg_stat_force_next_flush
--------------------------

(1 row)

           index            | times_used |  size
----------------------------+------------+---------
 big_orders_cust_cover_idx  |          0 | 3104 kB
 big_orders_cust_date_idx   |          1 | 2208 kB
 big_orders_date_brin       |          0 | 24 kB
 big_orders_email_hash      |          0 | 4112 kB
 big_orders_email_lower_idx |          1 | 872 kB
 big_orders_email_spgist    |          0 | 4080 kB
 big_orders_pkey            |          3 | 2208 kB
(7 rows)
```

Indexes still at 0 after a representative period are candidates for dropping. Note also the sizes: the hash index on `email` is far bigger than the B-tree on `lower(email)`, because B-tree deduplication stores each of the 5,000 distinct emails once, while a hash index stores one entry per row.

(These counters start at zero when the statistics are reset. On a real server, look at them after a representative period of traffic, and check every replica before dropping an index, since replicas keep their own counters.)

A measure of the write cost: the same 20,000-row insert, with and without the seven indexes. Timings vary between machines and runs, so this block is shown but not run:

```sql norun
CREATE TABLE bare (LIKE big_orders);
\timing on
INSERT INTO bare       SELECT id + 200000, customer_id, order_date, status, amount, email FROM big_orders LIMIT 20000;
INSERT INTO big_orders SELECT id + 200000, customer_id, order_date, status, amount, email FROM big_orders LIMIT 20000;
```

Expect the indexed insert to be several times slower. Create indexes for the queries you actually run, and drop the ones that `idx_scan` shows are never used.

Building an index on a busy table: `CREATE INDEX` blocks writes to the table until it finishes. `CREATE INDEX CONCURRENTLY` does not, at the cost of a slower build that cannot run inside a transaction block (chapter 15).

---

## 12. Declarative partitioning

**Partitioning** splits one logical table into several physical tables (**partitions**). Queries go to the parent, and PostgreSQL routes rows and **prunes** partitions that cannot match. The benefits are mostly operational:

- **Partition pruning**: a query for March reads only March's partition.
- **Cheap data retention**: dropping or detaching an old partition is instant, while `DELETE` of millions of rows is slow and leaves dead rows behind.
- **Smaller indexes per partition**.

The three strategies:

| Strategy | Partition key | Typical use |
|---|---|---|
| `RANGE` | ranges of values: `FROM (a) TO (b)`, upper bound exclusive | dates and times |
| `LIST` | explicit values: `IN ('UK', 'IE')` | region, tenant, category |
| `HASH` | `MODULUS n, REMAINDER r` | spreading rows evenly |

### 12.1 Range partitioning

```sql
CREATE TABLE sales (
  sale_id   bigint,
  sale_date date NOT NULL,
  amount    numeric(10,2),
  PRIMARY KEY (sale_id, sale_date)
) PARTITION BY RANGE (sale_date);

CREATE TABLE sales_2024_q1 PARTITION OF sales FOR VALUES FROM ('2024-01-01') TO ('2024-04-01');
CREATE TABLE sales_2024_q2 PARTITION OF sales FOR VALUES FROM ('2024-04-01') TO ('2024-07-01');
CREATE TABLE sales_default PARTITION OF sales DEFAULT;

INSERT INTO sales VALUES (1, '2024-02-10', 100), (2, '2024-05-05', 250), (3, '2024-05-20', 75), (4, '2025-01-01', 10);

SELECT tableoid::regclass AS partition, sale_id, sale_date FROM sales ORDER BY sale_id;
```
```
INSERT 0 4

   partition   | sale_id | sale_date
---------------+---------+------------
 sales_2024_q1 |       1 | 2024-02-10
 sales_2024_q2 |       2 | 2024-05-05
 sales_2024_q2 |       3 | 2024-05-20
 sales_default |       4 | 2025-01-01
(4 rows)
```

Each row went to the partition whose range contains its date. The 2025 row went to the `DEFAULT` partition, which catches anything no other partition accepts (without a default partition, that insert would fail).

A primary key or unique constraint on a partitioned table **must include the partition key**, because each partition enforces uniqueness only for its own rows. That is why the key is `(sale_id, sale_date)`.

**Partition pruning** in action:

```sql
EXPLAIN (COSTS OFF) SELECT sum(amount) FROM sales WHERE sale_date >= '2024-05-01' AND sale_date < '2024-06-01';
```
```
                                             QUERY PLAN
----------------------------------------------------------------------------------------------------
 Aggregate
   ->  Bitmap Heap Scan on sales_2024_q2 sales
         Recheck Cond: ((sale_date >= '2024-05-01'::date) AND (sale_date < '2024-06-01'::date))
         ->  Bitmap Index Scan on sales_2024_q2_pkey
               Index Cond: ((sale_date >= '2024-05-01'::date) AND (sale_date < '2024-06-01'::date))
(5 rows)
```

Only `sales_2024_q2` is scanned. Pruning needs a condition on the partition key that the planner (or the executor, for parameters) can compare with the partition bounds. A condition like `extract(month FROM sale_date) = 5` cannot prune.

### 12.2 Retention: detach and drop

```sql
ALTER TABLE sales DETACH PARTITION sales_2024_q1;
SELECT count(*) AS rows_in_sales FROM sales;
SELECT count(*) AS rows_in_detached FROM sales_2024_q1;
DROP TABLE sales_2024_q1;
```
```
 rows_in_sales
---------------
             3
(1 row)

 rows_in_detached
------------------
                1
(1 row)
```

The detached partition becomes an ordinary table, which you can archive or drop.

### 12.3 List and hash partitioning

```sql
CREATE TABLE customer_events (customer_id int, country text, event text)
PARTITION BY LIST (country);
CREATE TABLE customer_events_uk PARTITION OF customer_events FOR VALUES IN ('UK', 'IE');
CREATE TABLE customer_events_other PARTITION OF customer_events DEFAULT;

CREATE TABLE sessions (session_id int, user_id int) PARTITION BY HASH (session_id);
CREATE TABLE sessions_p0 PARTITION OF sessions FOR VALUES WITH (MODULUS 4, REMAINDER 0);
CREATE TABLE sessions_p1 PARTITION OF sessions FOR VALUES WITH (MODULUS 4, REMAINDER 1);
CREATE TABLE sessions_p2 PARTITION OF sessions FOR VALUES WITH (MODULUS 4, REMAINDER 2);
CREATE TABLE sessions_p3 PARTITION OF sessions FOR VALUES WITH (MODULUS 4, REMAINDER 3);
INSERT INTO sessions SELECT g, g % 100 FROM generate_series(1, 10000) AS g;

SELECT tableoid::regclass AS partition, count(*) FROM sessions GROUP BY 1 ORDER BY 1;
```
```
INSERT 0 10000

  partition  | count
-------------+-------
 sessions_p0 |  2489
 sessions_p1 |  2527
 sessions_p2 |  2530
 sessions_p3 |  2454
(4 rows)
```

Hash partitioning spreads rows roughly evenly, but it only prunes for equality on the key. Partitions can themselves be partitioned (sub-partitioning), and an index created on the parent is created on every partition automatically.

Do not over-partition. Thousands of partitions slow down planning, and a table of a few million rows rarely needs partitioning at all. Partition for **retention** and **pruning on a column every big query filters on**, usually time.

---

## 13. BigQuery: partitioning, clustering, search indexes

**BigQuery.** Storage is columnar and every query scans whole columns in parallel, so there are no B-tree indexes. You pay (in time and, on-demand, in money) for the bytes scanned, and two table options reduce them:

- **Partitioning** splits the table by a `DATE`/`TIMESTAMP` column, ingestion time, or an integer range. Queries that filter on the partition column read only the matching partitions.
- **Clustering** sorts the data within each partition by up to four columns. Filters and aggregations on those columns skip blocks that cannot match.

```bigquery
CREATE TABLE shop.orders_part
PARTITION BY order_date
CLUSTER BY customer_id, status
OPTIONS (require_partition_filter = TRUE, partition_expiration_days = 730)
AS SELECT * FROM shop.orders;

-- reads only the partitions for June 2024, and only the blocks for customer 42
SELECT order_id, status
FROM shop.orders_part
WHERE order_date BETWEEN '2024-06-01' AND '2024-06-30'
  AND customer_id = 42;
```

`require_partition_filter = TRUE` rejects queries that would scan every partition. `partition_expiration_days` drops old partitions automatically (the BigQuery version of detach-and-drop).

Monthly or integer-range partitioning:

```bigquery
CREATE TABLE shop.events_part
PARTITION BY DATE_TRUNC(DATE(event_time), MONTH)
CLUSTER BY user_id
AS SELECT * FROM shop.events;

CREATE TABLE shop.customers_part
PARTITION BY RANGE_BUCKET(customer_id, GENERATE_ARRAY(0, 1000000, 10000))
AS SELECT * FROM shop.customers;
```

BigQuery does have two kinds of index, for special workloads:

```bigquery
CREATE SEARCH INDEX customers_search_idx ON shop.customers (ALL COLUMNS);

SELECT * FROM shop.customers WHERE SEARCH(customers, 'london');
```

```bigquery
-- sqlglot: skip (SQLGlot does not parse CREATE VECTOR INDEX)
CREATE VECTOR INDEX products_embedding_idx ON shop.product_embeddings (embedding)
OPTIONS (index_type = 'IVF', distance_type = 'COSINE');
```

**Search indexes** speed up `SEARCH()` and some equality and `IN` filters on strings. **Vector indexes** speed up `VECTOR_SEARCH()` for embeddings. Both are maintained by BigQuery in the background.

| PostgreSQL | BigQuery equivalent |
|---|---|
| B-tree on a filter column | clustering on that column |
| range partitioning by date | `PARTITION BY` a date column |
| dropping old partitions | `partition_expiration_days` |
| `EXPLAIN` | query plan and "bytes processed" in the job details; the dry run estimate |
| GIN full-text index | search index + `SEARCH()` |
| pgvector HNSW / IVFFlat | vector index + `VECTOR_SEARCH()` |

---

## 14. Common mistakes

| # | Mistake | What happens | Fix |
|---|---|---|---|
| 1 | Indexing every column "just in case" | slow writes, wasted space, few of them used | index for real queries; check `idx_scan` |
| 2 | Composite index in the wrong order | conditions on a later column cannot narrow the search | equality columns first, then one range or sort column |
| 3 | Single-column index on a prefix of a composite index | redundant | drop the single-column one |
| 4 | Function on an indexed column (`lower(email)`, `date(ts)`) | index not used | expression index, or rewrite (chapter 17) |
| 5 | Expecting an index for a query that reads most rows | sequential scan anyway | it is correct; filter more, or aggregate in advance |
| 6 | Forgetting `ANALYZE` after a bulk load | bad estimates, bad plans | `ANALYZE table` |
| 7 | BRIN on a column not correlated with row order | index matches every page range | B-tree, or `CLUSTER` the table first |
| 8 | `CREATE INDEX` on a busy production table | writes blocked during the build | `CREATE INDEX CONCURRENTLY` |
| 9 | Unique constraint on a partitioned table without the partition key | error | include the partition key |
| 10 | Partitioning a small table | slower planning, no benefit | partition for retention and pruning only |
| 11 | BigQuery query without a filter on the partition column | full scan, full cost | filter on it; `require_partition_filter` |

---

## 15. Exercises

Use `big_orders` from section 2.

1. **Plan reading.** Show the plan for `WHERE amount > 999` before and after creating an index on `amount`. Then try `amount > 10`. Explain the difference.
2. **Composite order.** Which single index best serves both `WHERE status = 'pending' ORDER BY order_date DESC LIMIT 10` and `WHERE status = 'pending' AND order_date = '2024-01-05'`? Create it and show both plans.
3. **Leftmost prefix.** With an index on `(customer_id, order_date)` only, show the plan for `WHERE order_date = '2024-01-05'`. Why does skip scan not help here?
4. **Partial index.** Create a partial index for cancelled orders by customer. Write one query that uses it and one similar query that cannot.
5. **Expression index.** Write a query for orders in March 2024 using `date_trunc('month', order_date)`, make it use an index, then rewrite it as a range on `order_date` that uses a plain index.
6. **Covering index.** Make `SELECT order_date, count(*) FROM big_orders WHERE order_date >= '2024-05-01' GROUP BY 1` use an index-only scan.
7. **Unique.** Enforce that `products.name` is unique ignoring case and surrounding spaces.
8. **GIN.** Create a GIN index on `products.tags` and show (with `enable_seqscan` off) that `tags && ARRAY['sale','new']` uses it.
9. **Partitioning.** Create `big_orders_p` partitioned by month on `order_date`, with a default partition. Copy `big_orders` into it, count the rows per partition, and show pruning for one month.
10. **BigQuery.** Write the DDL for an `events` table partitioned by day of `event_time`, clustered by `user_id` and `event_type`, that rejects queries without a partition filter.

---

## 16. Cheat sheet

```
CREATE         CREATE [UNIQUE] INDEX [CONCURRENTLY] name ON t [USING method] (col [DESC] [NULLS LAST], ..)
               [INCLUDE (cols)] [NULLS NOT DISTINCT] [WHERE predicate]
DROP           DROP INDEX [CONCURRENTLY] name
METHODS        btree (default: = < > BETWEEN IN sort)   hash (=)   gin (arrays, jsonb, tsvector, trgm)
               gist (ranges, geometry, kNN, exclusion)    spgist (points, inet, text prefix ^@)
               brin (min/max per page range; naturally ordered huge tables)
COMPOSITE      (eq_col, eq_col, range_or_sort_col)   leftmost prefix; skip scan (PG18+) if leading col has few values
PARTIAL        ... WHERE status = 'pending'          query must imply the predicate
EXPRESSION     ... (lower(email))                    query must use the same expression; IMMUTABLE only
COVERING       ... (k) INCLUDE (payload)             Index Only Scan; needs VACUUM'd visibility map
PLANS          Seq Scan | Index Scan | Bitmap Index Scan + Bitmap Heap Scan | Index Only Scan
USAGE          pg_stat_user_indexes.idx_scan        pg_relation_size(index)
PARTITIONING   CREATE TABLE t (..) PARTITION BY RANGE (d) | LIST (c) | HASH (k)
               CREATE TABLE p PARTITION OF t FOR VALUES FROM (a) TO (b) | IN (..) | WITH (MODULUS m, REMAINDER r) | DEFAULT
               ALTER TABLE t DETACH PARTITION p / ATTACH PARTITION p FOR VALUES ..
               PK/UNIQUE must include partition key; prune with plain conditions on the key
BIGQUERY       PARTITION BY date_col | DATE_TRUNC(ts, MONTH) | RANGE_BUCKET(i, GENERATE_ARRAY(..))
               CLUSTER BY c1, c2 (up to 4)   OPTIONS (require_partition_filter = TRUE, partition_expiration_days = n)
               CREATE SEARCH INDEX .. (ALL COLUMNS) + SEARCH();  CREATE VECTOR INDEX + VECTOR_SEARCH()
```

---

### Sources

- PostgreSQL 19 documentation: Indexes (introduction, index types, multicolumn indexes, indexes and `ORDER BY`, combining multiple indexes, unique indexes, indexes on expressions, partial indexes, index-only scans and covering indexes, examining index usage), `CREATE INDEX`, B-Tree (skip scan), GIN, GiST, SP-GiST, BRIN, Hash indexes, Table Partitioning (declarative partitioning, partition pruning), `pg_stat_user_indexes`.
- BigQuery documentation: Introduction to partitioned tables, Introduction to clustered tables, `CREATE TABLE` (`PARTITION BY`, `CLUSTER BY`, table options), Search indexes and the `SEARCH` function, Vector indexes and `VECTOR_SEARCH`.
- All PostgreSQL outputs and error messages above were produced by running the examples on PostgreSQL 19.0 (PGlite 0.6.1).
