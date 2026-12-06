# SQL Data Manipulation (DML): A Hands-On Tutorial

Every PostgreSQL example here was run on **PostgreSQL 19.0** (PGlite 0.6.1) against the sample database in `seed/seed_postgres.sql`, and the outputs shown are real. BigQuery examples (marked **BigQuery**) were **not run**: they follow the GoogleSQL reference and were syntax-checked with SQLGlot. In result tables, `NULL` means SQL NULL.

**Contents**

1. The mental model
2. `INSERT`
3. `UPDATE`
4. `DELETE`
5. `UPDATE ... FROM` and `DELETE ... USING`
6. `RETURNING`, including `OLD` and `NEW`
7. `INSERT ... ON CONFLICT` (upsert)
8. `MERGE`
9. Idempotent loads and deduplication
10. Common mistakes
11. Exercises
12. Cheat sheet

---

## 1. The mental model

DML changes **rows**. Every DML statement has the same three steps:

```
 1. find the target rows        (WHERE / join condition / conflict / MERGE ON)
 2. compute the new values      (SET expressions, VALUES, SELECT)
 3. apply all changes at once   (statement-level atomicity: all rows or none)
```

Two habits prevent most disasters:

- **Run the `WHERE` as a `SELECT` first.** `SELECT count(*) FROM t WHERE ...` tells you how many rows the `UPDATE` / `DELETE` will touch.
- **Use a transaction** for anything you cannot easily undo (`BEGIN; ...; check; COMMIT;` or `ROLLBACK;`, chapter 15).

The examples in this chapter change scratch copies of the seed tables: `p` for products and `c` for customers. Each section starts by recreating them, so every section can be run on its own and rerun as often as you like:

```sql
-- fresh scratch copies for this section
DROP TABLE IF EXISTS p, c;
CREATE TEMP TABLE p AS SELECT * FROM products;  ALTER TABLE p ADD PRIMARY KEY (product_id);
CREATE TEMP TABLE c AS SELECT * FROM customers; ALTER TABLE c ADD PRIMARY KEY (customer_id);
SELECT count(*) AS products, (SELECT count(*) FROM c) AS customers FROM p;
```
```
NOTICE:  table "p" does not exist, skipping

NOTICE:  table "c" does not exist, skipping

 products | customers
----------+-----------
        8 |         8
(1 row)
```

---

## 2. `INSERT`

Always list the columns. It documents intent, and it survives columns being added or reordered:

```sql
-- fresh scratch copies for this section
DROP TABLE IF EXISTS p, c;
CREATE TEMP TABLE p AS SELECT * FROM products;  ALTER TABLE p ADD PRIMARY KEY (product_id);
CREATE TEMP TABLE c AS SELECT * FROM customers; ALTER TABLE c ADD PRIMARY KEY (customer_id);
INSERT INTO p (product_id, name, category, price)
VALUES (9, 'Monitor 27', 'Electronics', 279.00),
       (10, 'Bookend', 'Home', 12.50);
SELECT product_id, name, price, tags FROM p WHERE product_id >= 9;
```
```
INSERT 0 2

 product_id |    name    | price  | tags
------------+------------+--------+------
          9 | Monitor 27 | 279.00 | NULL
         10 | Bookend    |  12.50 | NULL
(2 rows)
```

Columns you leave out get their default, or NULL (`tags` here). `INSERT ... SELECT` copies rows from a query:

```sql
CREATE TEMP TABLE uk_customers (LIKE customers);
INSERT INTO uk_customers SELECT * FROM customers WHERE country = 'UK';
SELECT customer_id, name FROM uk_customers ORDER BY customer_id;
```
```
INSERT 0 3

 customer_id |     name
-------------+--------------
           2 | Ben Carter
           6 | Fatima Khan
           7 | George Smith
(3 rows)
```

An insert is all-or-nothing. If one row violates a constraint, none of the rows are inserted:

```sql error
INSERT INTO p (product_id, name, category, price) VALUES (11, 'Ok', 'Home', 1), (1, 'Duplicate id', 'Home', 1);
```
```
ERROR:  duplicate key value violates unique constraint "p_pkey"
DETAIL:  Key (product_id)=(1) already exists.
```

```sql
SELECT count(*) AS rows_with_id_11 FROM p WHERE product_id = 11;
```
```
 rows_with_id_11
-----------------
               0
(1 row)
```

BigQuery uses the same `INSERT INTO t (cols) VALUES ...` and `INSERT ... SELECT`. Each DML statement in BigQuery is a **job** with overhead, so insert in batches rather than one row per statement (Part 2: streaming and loading).

---

## 3. `UPDATE`

```sql
-- fresh scratch copies for this section
DROP TABLE IF EXISTS p, c;
CREATE TEMP TABLE p AS SELECT * FROM products;  ALTER TABLE p ADD PRIMARY KEY (product_id);
CREATE TEMP TABLE c AS SELECT * FROM customers; ALTER TABLE c ADD PRIMARY KEY (customer_id);
UPDATE p SET price = price * 1.10 WHERE category = 'Stationery';
SELECT name, price FROM p WHERE category = 'Stationery' ORDER BY name;
```
```
UPDATE 2

     name      | price
---------------+-------
 Gel Pens (10) |  9.02
 Notebook A5   |  5.23
(2 rows)
```

Set several columns at once, and use expressions or `CASE` to compute different values per row:

```sql
UPDATE p
SET price = CASE WHEN price >= 100 THEN price * 0.9 ELSE price END,
    tags  = coalesce(tags, '{}') || ARRAY['sale']
WHERE category = 'Home';
SELECT name, price, tags FROM p WHERE category = 'Home' ORDER BY product_id;
```
```
UPDATE 3

     name      | price  |       tags
---------------+--------+------------------
 Desk Lamp     |  32.00 | {lighting,sale}
 Office Chair  | 170.99 | {furniture,sale}
 Standing Desk | 449.10 | {sale}
(3 rows)
```

All `SET` expressions see the **old** values of the row, so swapping two columns works without a temporary variable:

```sql
CREATE TEMP TABLE pair (a int, b int);
INSERT INTO pair VALUES (1, 2);
UPDATE pair SET a = b, b = a;
SELECT * FROM pair;
```
```
INSERT 0 1

UPDATE 1

 a | b
---+---
 2 | 1
(1 row)
```

An `UPDATE` **without `WHERE`** changes every row. BigQuery insists on a `WHERE` clause in `UPDATE` and `DELETE`, and you write `WHERE TRUE` to really mean all rows:

```bigquery
UPDATE shop.products SET price = price * 1.10 WHERE category = 'Stationery';
UPDATE shop.products SET tags = ARRAY_CONCAT(tags, ['catalog-2024']) WHERE TRUE;
```

---

## 4. `DELETE`

```sql
-- fresh scratch copies for this section
DROP TABLE IF EXISTS p, c;
CREATE TEMP TABLE p AS SELECT * FROM products;  ALTER TABLE p ADD PRIMARY KEY (product_id);
CREATE TEMP TABLE c AS SELECT * FROM customers; ALTER TABLE c ADD PRIMARY KEY (customer_id);
DELETE FROM c WHERE email IS NULL;
SELECT count(*) AS remaining FROM c;
```
```
DELETE 1

 remaining
-----------
         7
(1 row)
```

| | `DELETE FROM t` | `TRUNCATE t` |
|---|---|---|
| Rows | those matching `WHERE` | all |
| Speed | row by row | instant |
| Triggers | fires row triggers | no row triggers |
| Space | freed later by `VACUUM` | released immediately |
| Rollback | yes | yes (in PostgreSQL) |

Foreign keys protect parents. In the real tables, deleting a customer who has orders fails:

```sql error
DELETE FROM customers WHERE customer_id = 4;
```
```
ERROR:  update or delete on table "customers" violates foreign key constraint "orders_customer_id_fkey" on table "orders"
DETAIL:  Key (customer_id)=(4) is still referenced from table "orders".
```

---

## 5. `UPDATE ... FROM` and `DELETE ... USING`

Often the new value, or the decision to delete, comes from **another table**. PostgreSQL adds a `FROM` clause to `UPDATE` and a `USING` clause to `DELETE`, which work like joins:

```sql
-- fresh scratch copies for this section
DROP TABLE IF EXISTS p, c;
CREATE TEMP TABLE p AS SELECT * FROM products;  ALTER TABLE p ADD PRIMARY KEY (product_id);
CREATE TEMP TABLE c AS SELECT * FROM customers; ALTER TABLE c ADD PRIMARY KEY (customer_id);
CREATE TEMP TABLE price_changes (product_id int, new_price numeric(10,2));
INSERT INTO price_changes VALUES (2, 22.00), (3, 39.00), (99, 1.00);

UPDATE p
SET price = pc.new_price
FROM price_changes AS pc
WHERE pc.product_id = p.product_id;

SELECT product_id, name, price FROM p WHERE product_id IN (2, 3) ORDER BY product_id;
```
```
INSERT 0 3

UPDATE 2

 product_id |      name      | price
------------+----------------+-------
          2 | Wireless Mouse | 22.00
          3 | USB-C Hub      | 39.00
(2 rows)
```

Product 99 has no match, so nothing happens for it. If **several** source rows match one target row, PostgreSQL applies **one of them, unpredictably**. De-duplicate the source first (section 9), or use `MERGE`, which raises an error instead.

```sql
DELETE FROM c
USING (SELECT DISTINCT customer_id FROM orders WHERE status = 'cancelled') AS cancelled
WHERE c.customer_id = cancelled.customer_id;
SELECT customer_id, name FROM c ORDER BY customer_id;
```
```
DELETE 1

 customer_id |     name
-------------+--------------
           1 | Asha Rao
           2 | Ben Carter
           3 | Chen Wei
           5 | Emeka Obi
           6 | Fatima Khan
           7 | George Smith
           8 | Hana Sato
(7 rows)
```

The portable alternative is a correlated subquery: `UPDATE p SET price = (SELECT ...) WHERE EXISTS (SELECT ...)`. BigQuery supports `UPDATE ... FROM` (and errors if a target row matches more than one source row). It has no `DELETE ... USING`, so you write `DELETE ... WHERE id IN (SELECT ...)` or `WHERE EXISTS`.

---

## 6. `RETURNING`, including `OLD` and `NEW`

`RETURNING` makes a DML statement return the rows it changed, which saves a second query. It is especially useful for generated IDs:

```sql
-- fresh scratch copies for this section
DROP TABLE IF EXISTS p, c;
CREATE TEMP TABLE p AS SELECT * FROM products;  ALTER TABLE p ADD PRIMARY KEY (product_id);
CREATE TEMP TABLE c AS SELECT * FROM customers; ALTER TABLE c ADD PRIMARY KEY (customer_id);
INSERT INTO p (product_id, name, category, price)
VALUES (12, 'Webcam', 'Electronics', 59.00)
RETURNING product_id, name, price * 1.2 AS price_with_tax;
```
```
 product_id |  name  | price_with_tax
------------+--------+----------------
         12 | Webcam |         70.800
(1 row)

INSERT 0 1
```

PostgreSQL 18 added **`OLD` and `NEW`** to `RETURNING`, so one statement can report values before and after the change:

```sql
UPDATE p SET price = round(price * 0.95, 2)
WHERE category = 'Electronics'
RETURNING name, old.price AS before, new.price AS after, new.price - old.price AS change;
```
```
      name      | before  |  after  | change
----------------+---------+---------+--------
 Laptop Pro 14  | 1299.00 | 1234.05 | -64.95
 Wireless Mouse |   25.50 |   24.23 |  -1.27
 USB-C Hub      |   45.00 |   42.75 |  -2.25
 Webcam         |   59.00 |   56.05 |  -2.95
(4 rows)

UPDATE 4
```

For `INSERT`, the `OLD` values are NULL. For `DELETE`, the `NEW` values are NULL:

```sql
DELETE FROM p WHERE product_id = 12 RETURNING old.name AS deleted_name, new.name AS new_name;
```
```
 deleted_name | new_name
--------------+----------
 Webcam       | NULL
(1 row)

DELETE 1
```

BigQuery has no `RETURNING`. Query the table again after the DML (inside a transaction if you need consistency).

---

## 7. `INSERT ... ON CONFLICT` (upsert)

"Insert this row, but if it already exists, do something else" is called an **upsert**. PostgreSQL does it atomically with `ON CONFLICT`, using a unique index or primary key to detect "already exists".

### 7.1 `DO NOTHING`

```sql
-- fresh scratch copies for this section
DROP TABLE IF EXISTS p, c;
CREATE TEMP TABLE p AS SELECT * FROM products;  ALTER TABLE p ADD PRIMARY KEY (product_id);
CREATE TEMP TABLE c AS SELECT * FROM customers; ALTER TABLE c ADD PRIMARY KEY (customer_id);
INSERT INTO p (product_id, name, category, price)
VALUES (1, 'Laptop Pro 14 (dup)', 'Electronics', 1.00),
       (13, 'Tripod', 'Electronics', 35.00)
ON CONFLICT (product_id) DO NOTHING
RETURNING product_id, name;
```
```
 product_id |  name
------------+--------
         13 | Tripod
(1 row)

INSERT 0 1
```

Only the new row came back. The conflicting row was skipped silently, which makes `DO NOTHING` ideal for "insert if missing".

### 7.2 `DO UPDATE`

`EXCLUDED` refers to the row you tried to insert. A `WHERE` on `DO UPDATE` can skip updates that would change nothing:

```sql
INSERT INTO p (product_id, name, category, price)
VALUES (1, 'Laptop Pro 14', 'Electronics', 1199.00),
       (13, 'Tripod', 'Electronics', 35.00),
       (14, 'Mouse Pad', 'Electronics', 9.00)
ON CONFLICT (product_id) DO UPDATE
    SET price = EXCLUDED.price
    WHERE p.price IS DISTINCT FROM EXCLUDED.price
RETURNING product_id, name, price, (xmax = 0) AS was_inserted;
```
```
 product_id |     name      |  price  | was_inserted
------------+---------------+---------+--------------
          1 | Laptop Pro 14 | 1199.00 | f
         14 | Mouse Pad     |    9.00 | t
(2 rows)

INSERT 0 2
```

Product 13 already had price 35.00, so the `WHERE` skipped it and it is missing from `RETURNING`. The `xmax = 0` trick tells inserted rows from updated ones. It relies on an internal detail (chapter 15, MVCC), so treat it as a diagnostic, not as API.

A single statement may not affect the same row twice:

```sql error
INSERT INTO p (product_id, name, category, price)
VALUES (15, 'A', 'Home', 1), (15, 'B', 'Home', 2)
ON CONFLICT (product_id) DO UPDATE SET name = EXCLUDED.name;
```
```
ERROR:  ON CONFLICT DO UPDATE command cannot affect row a second time
HINT:  Ensure that no rows proposed for insertion within the same command have duplicate constrained values.
```

### 7.3 `DO SELECT` (PostgreSQL 19)

A common need is "give me the row for this key, creating it if needed", the **get-or-create** pattern. Before version 19 this needed a dummy `DO UPDATE` or a second query. PostgreSQL 19's `DO SELECT` returns the existing row:

```sql
INSERT INTO p (product_id, name, category, price)
VALUES (2, 'ignored', 'Electronics', 0), (16, 'Cable Ties', 'Home', 3.10)
ON CONFLICT (product_id) DO SELECT
RETURNING product_id, name, price;
```
```
 product_id |      name      | price
------------+----------------+-------
          2 | Wireless Mouse | 25.50
         16 | Cable Ties     |  3.10
(2 rows)

INSERT 0 2
```

Product 2 came back as it is stored, and product 16 was inserted. `DO SELECT FOR UPDATE` also locks the existing row.

BigQuery has no `ON CONFLICT`, and its keys are not enforced. Upserts there are written with `MERGE`.

---

## 8. `MERGE`

`MERGE` is the SQL-standard upsert. It joins a **source** to a **target** and runs different actions for matched and unmatched rows. PostgreSQL has supported it since version 15, with `RETURNING` and `NOT MATCHED BY SOURCE` since 17.

```sql
-- fresh scratch copies for this section
DROP TABLE IF EXISTS p, c;
CREATE TEMP TABLE p AS SELECT * FROM products;  ALTER TABLE p ADD PRIMARY KEY (product_id);
CREATE TEMP TABLE c AS SELECT * FROM customers; ALTER TABLE c ADD PRIMARY KEY (customer_id);
CREATE TEMP TABLE catalog_feed (product_id int, name text, category text, price numeric(10,2), discontinued boolean);
INSERT INTO catalog_feed VALUES
    (3,  'USB-C Hub',       'Electronics', 42.00, false),   -- price change
    (6,  'Notebook A5',     'Stationery',   4.75, true),    -- discontinued
    (20, 'Laptop Stand',    'Electronics', 39.00, false);   -- new

MERGE INTO p AS t
USING catalog_feed AS s ON s.product_id = t.product_id
WHEN MATCHED AND s.discontinued THEN
    DELETE
WHEN MATCHED AND t.price IS DISTINCT FROM s.price THEN
    UPDATE SET price = s.price
WHEN NOT MATCHED AND NOT s.discontinued THEN
    INSERT (product_id, name, category, price) VALUES (s.product_id, s.name, s.category, s.price)
RETURNING merge_action() AS action, s.product_id, old.price AS old_price, new.price AS new_price;
```
```
INSERT 0 3

 action | product_id | old_price | new_price
--------+------------+-----------+-----------
 UPDATE |          3 |     45.00 |     42.00
 DELETE |          6 |      4.75 |      NULL
 INSERT |         20 |      NULL |     39.00
(3 rows)

MERGE 3
```

The rules:

- `WHEN` clauses are tested **in order**. The first one that applies wins, and the others are skipped for that row.
- A target row matched by **more than one** source row is an **error** (unlike `UPDATE ... FROM`). This protects you from non-deterministic updates.
- `WHEN NOT MATCHED BY SOURCE` acts on target rows missing from the source, which is how a full sync deletes rows that disappeared upstream:

```sql
CREATE TEMP TABLE c_sync AS SELECT customer_id, name FROM customers WHERE customer_id <= 4;
MERGE INTO c_sync AS t
USING (SELECT customer_id, name FROM customers WHERE customer_id BETWEEN 3 AND 5) AS s
   ON s.customer_id = t.customer_id
WHEN NOT MATCHED THEN INSERT VALUES (s.customer_id, s.name)
WHEN NOT MATCHED BY SOURCE THEN DELETE
RETURNING merge_action() AS action, coalesce(new.customer_id, old.customer_id) AS customer_id;
```
```
 action | customer_id
--------+-------------
 DELETE |           1
 DELETE |           2
 INSERT |           5
(3 rows)

MERGE 3
```

BigQuery's `MERGE` is its main tool for upserts, SCD loads (chapter 13), and deduplicated ingestion:

```bigquery
MERGE shop.products AS t
USING (SELECT * FROM shop.catalog_feed) AS s
ON s.product_id = t.product_id
WHEN MATCHED AND s.discontinued THEN DELETE
WHEN MATCHED THEN UPDATE SET price = s.price
WHEN NOT MATCHED BY TARGET THEN INSERT (product_id, name, category, price, tags)
     VALUES (s.product_id, s.name, s.category, s.price, [])
WHEN NOT MATCHED BY SOURCE AND t.category = 'Stationery' THEN DELETE;
```

BigQuery bills `MERGE` for the bytes scanned in **both** tables. Filter the target (for example by partition) inside the `ON` condition or with a subquery, or it scans the whole table every time.

---

## 9. Idempotent loads and deduplication

A load is **idempotent** if running it twice leaves the same result as running it once. Pipelines retry after failures, so every load should be idempotent. Three patterns:

### 9.1 Upsert on a natural key

`ON CONFLICT DO UPDATE` or `MERGE` on the business key. Replaying the same batch changes nothing.

### 9.2 Delete-then-insert a slice

Replace a whole partition (a day, a batch ID) inside one transaction:

```sql
CREATE TEMP TABLE daily_sales (day date, product_id int, units int, PRIMARY KEY (day, product_id));

BEGIN;
DELETE FROM daily_sales WHERE day = '2024-04-22';
INSERT INTO daily_sales
SELECT o.order_date, oi.product_id, sum(oi.quantity)
FROM orders AS o JOIN order_items AS oi USING (order_id)
WHERE o.order_date = '2024-04-22'
GROUP BY 1, 2;
COMMIT;

SELECT * FROM daily_sales ORDER BY product_id;
```
```
DELETE 0

INSERT 0 2

COMMIT

    day     | product_id | units
------------+------------+-------
 2024-04-22 |          2 |     2
 2024-04-22 |          6 |    10
(2 rows)
```

Run the block twice and the table still holds one copy of the day. In BigQuery, the same idea is `MERGE` with a partition filter, or overwriting a partition with a load job (Part 2).

### 9.3 De-duplicate the input first

Raw feeds contain duplicates, from retries or from at-least-once delivery. Keep the latest version of each key with `row_number()`, and only then merge:

```sql
CREATE TEMP TABLE raw_feed (product_id int, price numeric(10,2), received_at timestamptz);
INSERT INTO raw_feed VALUES
    (2, 25.00, '2024-07-01 10:00+00'),
    (2, 23.00, '2024-07-01 11:00+00'),   -- newer version of the same key
    (4, 30.00, '2024-07-01 10:30+00'),
    (4, 30.00, '2024-07-01 10:30+00');   -- exact duplicate

SELECT product_id, price, received_at
FROM (
    SELECT *, row_number() OVER (PARTITION BY product_id ORDER BY received_at DESC) AS rn
    FROM raw_feed
) AS ranked
WHERE rn = 1
ORDER BY product_id;
```
```
INSERT 0 4

 product_id | price |      received_at
------------+-------+------------------------
          2 | 23.00 | 2024-07-01 11:00:00+00
          4 | 30.00 | 2024-07-01 10:30:00+00
(2 rows)
```

To remove duplicates already **inside** a PostgreSQL table without a key, use the hidden row identifier `ctid` to keep one physical row per group:

```sql
DELETE FROM raw_feed AS r
USING raw_feed AS d
WHERE r.product_id = d.product_id AND r.received_at = d.received_at AND r.price = d.price
  AND r.ctid > d.ctid;
SELECT count(*) AS rows_left FROM raw_feed;
```
```
DELETE 1

 rows_left
-----------
         3
(1 row)
```

In BigQuery, the usual way is to rebuild the table with `QUALIFY`:

```bigquery
CREATE OR REPLACE TABLE shop.raw_feed AS
SELECT * FROM shop.raw_feed
QUALIFY ROW_NUMBER() OVER (PARTITION BY product_id ORDER BY received_at DESC) = 1;
```

---

## 10. Common mistakes

| # | Mistake | What happens | Fix |
|---|---|---|---|
| 1 | `UPDATE` / `DELETE` without `WHERE` | every row changed | `SELECT` the `WHERE` first; use a transaction |
| 2 | `INSERT INTO t VALUES (...)` without a column list | breaks when columns change | list columns |
| 3 | `UPDATE ... FROM` with duplicate source keys | an arbitrary match is applied | de-duplicate the source, or `MERGE` (errors) |
| 4 | Check-then-insert in application code | race: duplicates or errors | `ON CONFLICT` / `MERGE` |
| 5 | `ON CONFLICT DO UPDATE` with duplicates within the batch | `cannot affect row a second time` | de-duplicate the batch first |
| 6 | Upsert that rewrites unchanged rows | needless writes and bloat | `WHERE t.col IS DISTINCT FROM EXCLUDED.col` |
| 7 | Non-idempotent appends in pipelines | duplicates after retries | upsert / delete-insert a slice / dedupe |
| 8 | Single-row DML in a BigQuery loop | slow, quota limits | batch `INSERT ... SELECT` / `MERGE` |
| 9 | `MERGE` scanning a whole BigQuery table | large bills | filter the target in `ON` |
| 10 | Forgetting `RETURNING` and re-querying | extra round trip, race conditions | `RETURNING` (with `OLD`/`NEW`) |
| 11 | `WHEN` clause order in `MERGE` | an earlier clause hides a later one | most specific `WHEN` first |

---

## 11. Exercises

1. **Insert.** Insert three new customers in one statement, one of them with no email. Return their IDs and names.
2. **Insert-select.** Create `product_snapshot (snapshot_date, product_id, price)` and insert today's prices for all products with one `INSERT ... SELECT`.
3. **Update with CASE.** Raise prices by 5% for Electronics, 10% for Home, and leave Stationery unchanged, in one statement. Use `RETURNING` with `OLD`/`NEW` to show the changes.
4. **UPDATE FROM.** Given a temp table of `(customer_id, new_city)`, update the cities. Then add a duplicate `customer_id` to the source with a different city, and observe what happens.
5. **DELETE USING.** Delete, from a copy of `events`, every event of users who have never purchased.
6. **Upsert.** Write an `ON CONFLICT DO UPDATE` that inserts new products and updates prices of existing ones, but only when the price changed.
7. **Get-or-create.** Use `ON CONFLICT DO SELECT` to fetch-or-create a product by ID, and show that running it twice returns the same row.
8. **MERGE.** Sync a copy of `customers` from a source query: update changed emails, insert new customers, and delete customers missing from the source. Report every action with `merge_action()`.
9. **Idempotent load.** Write a delete-then-insert load of daily units per product for `2024-05-18`, run it twice, and show that there is no duplication.
10. **Dedupe.** Insert duplicate rows into a temp table without a key, then remove the duplicates with `ctid`. Write the BigQuery `QUALIFY` version.

---

## 12. Cheat sheet

```
INSERT      INSERT INTO t (c1, c2) VALUES (..), (..)   INSERT INTO t (..) SELECT ..   DEFAULT
            all-or-nothing per statement
UPDATE      UPDATE t SET a = expr, b = CASE .. END WHERE ..   (SET sees OLD values: a = b, b = a swaps)
            BQ: WHERE required (WHERE TRUE for all rows)
DELETE      DELETE FROM t WHERE ..    TRUNCATE t (all rows, fast)
JOINED DML  PG: UPDATE t SET .. FROM s WHERE s.k = t.k    DELETE FROM t USING s WHERE ..
            duplicate source matches -> arbitrary pick (PG)   BQ: UPDATE .. FROM errors on duplicates
RETURNING   [PG] .. RETURNING *, expr    PG 18+: RETURNING old.col, new.col    BQ: none
UPSERT PG   INSERT .. ON CONFLICT (key) DO NOTHING
            .. ON CONFLICT (key) DO UPDATE SET c = EXCLUDED.c WHERE t.c IS DISTINCT FROM EXCLUDED.c
            .. ON CONFLICT (key) DO SELECT [FOR UPDATE] RETURNING *    (PG 19: get-or-create)
MERGE       MERGE INTO t USING s ON cond
              WHEN MATCHED [AND ..] THEN UPDATE SET .. | DELETE | DO NOTHING
              WHEN NOT MATCHED [BY TARGET] [AND ..] THEN INSERT (..) VALUES (..)
              WHEN NOT MATCHED BY SOURCE [AND ..] THEN DELETE | UPDATE
            first matching WHEN wins; a target row matched twice = error
            PG 17+: RETURNING merge_action(), old.*, new.*
IDEMPOTENT  upsert on natural key | BEGIN; DELETE slice; INSERT slice; COMMIT | dedupe input with
            row_number() OVER (PARTITION BY key ORDER BY received_at DESC) = 1
DEDUPE      PG: DELETE .. USING self WHERE same values AND r.ctid > d.ctid
            BQ: CREATE OR REPLACE TABLE t AS SELECT * FROM t QUALIFY ROW_NUMBER() OVER (..) = 1
```

---

### Sources

- PostgreSQL 19 documentation: `INSERT` (`ON CONFLICT`, including `DO SELECT`), `UPDATE` (`FROM`), `DELETE` (`USING`), `MERGE` (`RETURNING`, `merge_action()`, `NOT MATCHED BY SOURCE`), Returning Data from Modified Rows (`OLD` / `NEW`).
- PostgreSQL 18 and 19 release notes.
- BigQuery GoogleSQL reference: Data manipulation language (`INSERT`, `UPDATE`, `DELETE`, `MERGE`), DML best practices.
- All PostgreSQL outputs and error messages above were produced by running the examples on PostgreSQL 19.0 (PGlite 0.6.1).
