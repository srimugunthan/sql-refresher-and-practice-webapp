# SQL Testing: A Hands-On Tutorial

Every PostgreSQL example here was run on **PostgreSQL 19.0** (PGlite 0.6.1) against the sample database in `seed/seed_postgres.sql`, and the outputs shown are real. BigQuery examples (marked **BigQuery**) were **not run**: they follow the GoogleSQL reference and were syntax-checked with SQLGlot. In result tables, `NULL` means SQL NULL.

**Contents**

1. The mental model
2. A staging table with problems
3. Uniqueness
4. Nulls and accepted values
5. Referential integrity
6. Ranges, freshness and volume
7. Reconciliation
8. A test suite in one query
9. `ASSERT` in PL/pgSQL and BigQuery
10. Unit testing with pgTAP
11. Testing in a pipeline
12. Common mistakes
13. Exercises
14. Cheat sheet

---

## 1. The mental model

There are two kinds of tests for SQL:

| Kind | Tests | Example | Tools |
|---|---|---|---|
| **Data tests** | the **data**: is what arrived correct? | "every order has a known customer" | check queries, constraints, `ASSERT`, dbt tests |
| **Unit tests** | the **code**: does this function, view or query do what it should? | "`order_total(101)` returns 1324.50" | pgTAP, fixtures in a transaction |

The most useful convention for data tests: **a test is a query that returns the bad rows**. Zero rows means the test passes. The rows it returns are the evidence you need to fix the problem.

```
test query  ──▶  0 rows   → pass
            ──▶  n rows   → fail, and here are the n rows
```

**Constraints** (`NOT NULL`, `UNIQUE`, `CHECK`, foreign keys, chapter 11) are tests that run on every write and can never be skipped. Prefer them wherever the database can enforce the rule. Check queries are for what constraints cannot express, for data you do not control (staging tables, external sources, BigQuery, where keys are not enforced), and for rules across tables or over time.

---

## 2. A staging table with problems

Data usually lands in a **staging** table with no constraints, then gets checked before it is merged into the real tables. This staging table has a problem planted in almost every column:

```sql
CREATE TEMP TABLE stg_orders (order_id int, customer_id int, order_date date, status text, amount numeric);
INSERT INTO stg_orders VALUES
  (201, 1,    '2024-07-02', 'pending',   120.00),
  (202, 2,    '2024-07-02', 'delivered',  80.00),
  (202, 2,    '2024-07-02', 'delivered',  80.00),   -- exact duplicate
  (203, 99,   '2024-07-03', 'shipped',    45.00),   -- unknown customer
  (204, 3,    '2024-07-03', NULL,         60.00),   -- missing status
  (205, 5,    '2024-07-04', 'returnd',    30.00),   -- misspelt status
  (206, 7,    '2034-07-04', 'pending',    15.00),   -- date in the future
  (207, 8,    '2024-07-05', 'pending',   -10.00);   -- negative amount
```
```
INSERT 0 8
```

Each section in this chapter creates the staging table it needs, so the sections can be run separately. The checks in sections 3–8 are written so they can run on `stg_orders` and, unchanged apart from the table name, on the real tables.

---

## 3. Uniqueness

A key must identify one row. Find the key values that appear more than once:

```sql
CREATE TEMP TABLE IF NOT EXISTS stg_orders (order_id int, customer_id int, order_date date, status text, amount numeric);
TRUNCATE stg_orders;
INSERT INTO stg_orders VALUES (201, 1, '2024-07-02', 'pending', 120.00), (202, 2, '2024-07-02', 'delivered', 80.00),
  (202, 2, '2024-07-02', 'delivered', 80.00), (203, 99, '2024-07-03', 'shipped', 45.00), (204, 3, '2024-07-03', NULL, 60.00),
  (205, 5, '2024-07-04', 'returnd', 30.00), (206, 7, '2034-07-04', 'pending', 15.00), (207, 8, '2024-07-05', 'pending', -10.00);

-- test: order_id is unique
SELECT order_id, count(*) AS copies
FROM stg_orders
GROUP BY order_id
HAVING count(*) > 1;
```
```
NOTICE:  relation "stg_orders" already exists, skipping

INSERT 0 8

 order_id | copies
----------+--------
      202 |      2
(1 row)
```

The same check on the production table passes (zero rows):

```sql
SELECT order_id, count(*) AS copies FROM orders GROUP BY order_id HAVING count(*) > 1;
```
```
 order_id | copies
----------+--------
(0 rows)
```

For a composite key, group by all its columns. To see the **whole** duplicate rows (not just the key), use a window count:

```sql
CREATE TEMP TABLE IF NOT EXISTS stg_orders (order_id int, customer_id int, order_date date, status text, amount numeric);
TRUNCATE stg_orders;
INSERT INTO stg_orders VALUES (201, 1, '2024-07-02', 'pending', 120.00), (202, 2, '2024-07-02', 'delivered', 80.00),
  (202, 2, '2024-07-02', 'delivered', 80.00), (203, 99, '2024-07-03', 'shipped', 45.00), (204, 3, '2024-07-03', NULL, 60.00),
  (205, 5, '2024-07-04', 'returnd', 30.00), (206, 7, '2034-07-04', 'pending', 15.00), (207, 8, '2024-07-05', 'pending', -10.00);

SELECT * FROM (
  SELECT s.*, count(*) OVER (PARTITION BY order_id) AS copies FROM stg_orders AS s
) AS t
WHERE copies > 1;
```
```
NOTICE:  relation "stg_orders" already exists, skipping

INSERT 0 8

 order_id | customer_id | order_date |  status   | amount | copies
----------+-------------+------------+-----------+--------+--------
      202 |           2 | 2024-07-02 | delivered |  80.00 |      2
      202 |           2 | 2024-07-02 | delivered |  80.00 |      2
(2 rows)
```

Uniqueness that is **not** a key also deserves checks, for example one email per customer, ignoring case (`GROUP BY lower(email) HAVING count(*) > 1`). Remember that `NULL`s are not equal to each other: `GROUP BY` puts all `NULL`s in one group, while a `UNIQUE` constraint allows many.

---

## 4. Nulls and accepted values

```sql
CREATE TEMP TABLE IF NOT EXISTS stg_orders (order_id int, customer_id int, order_date date, status text, amount numeric);
TRUNCATE stg_orders;
INSERT INTO stg_orders VALUES (201, 1, '2024-07-02', 'pending', 120.00), (202, 2, '2024-07-02', 'delivered', 80.00),
  (202, 2, '2024-07-02', 'delivered', 80.00), (203, 99, '2024-07-03', 'shipped', 45.00), (204, 3, '2024-07-03', NULL, 60.00),
  (205, 5, '2024-07-04', 'returnd', 30.00), (206, 7, '2034-07-04', 'pending', 15.00), (207, 8, '2024-07-05', 'pending', -10.00);

-- test: required columns are not null
SELECT * FROM stg_orders
WHERE order_id IS NULL OR order_date IS NULL OR status IS NULL;

-- test: status is one of the accepted values
SELECT * FROM stg_orders
WHERE status NOT IN ('pending', 'shipped', 'delivered', 'cancelled');
```
```
NOTICE:  relation "stg_orders" already exists, skipping

INSERT 0 8

 order_id | customer_id | order_date | status | amount
----------+-------------+------------+--------+--------
      204 |           3 | 2024-07-03 | NULL   |  60.00
(1 row)

 order_id | customer_id | order_date | status  | amount
----------+-------------+------------+---------+--------
      205 |           5 | 2024-07-04 | returnd |  30.00
(1 row)
```

The accepted-values test did **not** catch the `NULL` status: `NULL NOT IN (...)` is `NULL`, not true (chapter 3). That is why "not null" and "accepted values" are separate tests, or the second one must say `status IS NULL OR status NOT IN (...)`.

A **profile** of null rates per column helps to spot columns that suddenly fill up with `NULL`s after an upstream change:

```sql
SELECT count(*) AS total_rows,
       count(*) - count(referred_by) AS null_referred_by,
       round(100.0 * (count(*) - count(email)) / count(*), 1) AS pct_null_email,
       round(100.0 * (count(*) - count(city)) / count(*), 1)  AS pct_null_city
FROM customers;
```
```
 total_rows | null_referred_by | pct_null_email | pct_null_city
------------+------------------+----------------+---------------
          8 |                3 |           12.5 |          12.5
(1 row)
```

---

## 5. Referential integrity

An **orphan** is a row whose foreign key points at nothing. Foreign key constraints prevent orphans, but staging tables, BigQuery tables (keys are `NOT ENFORCED`) and data from other systems need a check. Use an **anti-join**:

```sql
CREATE TEMP TABLE IF NOT EXISTS stg_orders (order_id int, customer_id int, order_date date, status text, amount numeric);
TRUNCATE stg_orders;
INSERT INTO stg_orders VALUES (201, 1, '2024-07-02', 'pending', 120.00), (202, 2, '2024-07-02', 'delivered', 80.00),
  (202, 2, '2024-07-02', 'delivered', 80.00), (203, 99, '2024-07-03', 'shipped', 45.00), (204, 3, '2024-07-03', NULL, 60.00),
  (205, 5, '2024-07-04', 'returnd', 30.00), (206, 7, '2034-07-04', 'pending', 15.00), (207, 8, '2024-07-05', 'pending', -10.00);

-- test: every customer_id exists in customers
SELECT s.*
FROM stg_orders AS s
WHERE s.customer_id IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM customers AS c WHERE c.customer_id = s.customer_id);
```
```
NOTICE:  relation "stg_orders" already exists, skipping

INSERT 0 8

 order_id | customer_id | order_date | status  | amount
----------+-------------+------------+---------+--------
      203 |          99 | 2024-07-03 | shipped |  45.00
(1 row)
```

`IS NOT NULL` makes the rule explicit: in this schema a `NULL` customer means a guest checkout, which is allowed. Use `NOT EXISTS` (or `LEFT JOIN ... WHERE c.customer_id IS NULL`) rather than `NOT IN (SELECT ...)`, which returns nothing at all if the subquery contains a `NULL` (chapter 8).

The reverse question, parents without children, is often a business check rather than an error. Products never ordered:

```sql
SELECT p.product_id, p.name
FROM products AS p
WHERE NOT EXISTS (SELECT 1 FROM order_items AS oi WHERE oi.product_id = p.product_id);
```
```
 product_id |     name
------------+---------------
          8 | Standing Desk
(1 row)
```

---

## 6. Ranges, freshness and volume

```sql
CREATE TEMP TABLE IF NOT EXISTS stg_orders (order_id int, customer_id int, order_date date, status text, amount numeric);
TRUNCATE stg_orders;
INSERT INTO stg_orders VALUES (201, 1, '2024-07-02', 'pending', 120.00), (202, 2, '2024-07-02', 'delivered', 80.00),
  (202, 2, '2024-07-02', 'delivered', 80.00), (203, 99, '2024-07-03', 'shipped', 45.00), (204, 3, '2024-07-03', NULL, 60.00),
  (205, 5, '2024-07-04', 'returnd', 30.00), (206, 7, '2034-07-04', 'pending', 15.00), (207, 8, '2024-07-05', 'pending', -10.00);

-- test: amounts are positive and dates are plausible
SELECT * FROM stg_orders
WHERE amount <= 0
   OR order_date > DATE '2024-07-31'      -- in a real pipeline: > current_date
   OR order_date < DATE '2020-01-01';
```
```
NOTICE:  relation "stg_orders" already exists, skipping

INSERT 0 8

 order_id | customer_id | order_date | status  | amount
----------+-------------+------------+---------+--------
      206 |           7 | 2034-07-04 | pending |  15.00
      207 |           8 | 2024-07-05 | pending | -10.00
(2 rows)
```

A fixed date stands in for `current_date` here so that the output does not change as time passes. In a real pipeline, compare with `current_date` or with the load date.

**Freshness** checks that new data is still arriving. **Volume** checks that a load is not suspiciously small or large compared with history:

```sql
-- freshness: the latest order should be at most 2 days older than the reference date
SELECT max(order_date) AS latest_order,
       DATE '2024-07-02' - max(order_date) AS days_behind,
       DATE '2024-07-02' - max(order_date) <= 2 AS fresh
FROM orders;

-- volume: orders per month compared with the average month
SELECT month, orders, round(avg(orders) OVER (), 1) AS avg_orders,
       orders < 0.5 * avg(orders) OVER () AS suspiciously_low
FROM (SELECT date_trunc('month', order_date)::date AS month, count(*) AS orders FROM orders GROUP BY 1) AS m
ORDER BY month;
```
```
 latest_order | days_behind | fresh
--------------+-------------+-------
 2024-07-01   |           1 | t
(1 row)

   month    | orders | avg_orders | suspiciously_low
------------+--------+------------+------------------
 2024-03-01 |      3 |        2.4 | f
 2024-04-01 |      3 |        2.4 | f
 2024-05-01 |      2 |        2.4 | f
 2024-06-01 |      3 |        2.4 | f
 2024-07-01 |      1 |        2.4 | t
(5 rows)
```

July is flagged as low, but it is the current, incomplete month. Volume checks need care with partial periods. Compare like with like (for example, the same weekday last week), or check only complete periods.

---

## 7. Reconciliation

**Reconciliation** compares two datasets that should agree: source and target after a load, a table and its summary, or the old and new version of a query after a refactor.

**Totals.** The cheapest check compares counts and sums:

```sql
CREATE TEMP TABLE order_summary AS
SELECT order_id, sum(quantity * unit_price) AS total FROM order_items GROUP BY order_id;
UPDATE order_summary SET total = total + 1 WHERE order_id = 104;   -- a deliberate mistake

SELECT 'source' AS side, count(DISTINCT order_id) AS orders, sum(quantity * unit_price) AS revenue FROM order_items
UNION ALL
SELECT 'target', count(*), sum(total) FROM order_summary;
```
```
UPDATE 1

  side  | orders | revenue
--------+--------+---------
 source |     12 | 4919.64
 target |     12 | 4920.64
(2 rows)
```

The totals differ by 1, so something is wrong, but they do not say **where**. Comparing the rows finds the culprit. `EXCEPT` in **both directions** lists rows in one side and not the other:

```sql
CREATE TEMP TABLE IF NOT EXISTS order_summary AS
SELECT order_id, sum(quantity * unit_price) AS total FROM order_items GROUP BY order_id;
UPDATE order_summary SET total = sum_ok.total + 1
FROM (SELECT order_id, sum(quantity * unit_price) AS total FROM order_items GROUP BY order_id) AS sum_ok
WHERE order_summary.order_id = sum_ok.order_id AND sum_ok.order_id = 104;

WITH source AS (SELECT order_id, sum(quantity * unit_price) AS total FROM order_items GROUP BY order_id),
     target AS (SELECT order_id, total FROM order_summary)
(SELECT 'missing or different in target' AS problem, * FROM source EXCEPT SELECT 'missing or different in target', * FROM target)
UNION ALL
(SELECT 'missing or different in source', * FROM target EXCEPT SELECT 'missing or different in source', * FROM source)
ORDER BY order_id, problem;
```
```
NOTICE:  relation "order_summary" already exists, skipping

UPDATE 1

            problem             | order_id | total
--------------------------------+----------+--------
 missing or different in source |      104 | 254.99
 missing or different in target |      104 | 253.99
(2 rows)
```

A `FULL JOIN` on the key gives a side-by-side view, including rows missing on either side:

```sql
CREATE TEMP TABLE IF NOT EXISTS order_summary AS
SELECT order_id, sum(quantity * unit_price) AS total FROM order_items GROUP BY order_id;
UPDATE order_summary SET total = sum_ok.total + 1
FROM (SELECT order_id, sum(quantity * unit_price) AS total FROM order_items GROUP BY order_id) AS sum_ok
WHERE order_summary.order_id = sum_ok.order_id AND sum_ok.order_id = 104;

SELECT coalesce(s.order_id, t.order_id) AS order_id, s.total AS source_total, t.total AS target_total
FROM (SELECT order_id, sum(quantity * unit_price) AS total FROM order_items GROUP BY order_id) AS s
FULL JOIN order_summary AS t USING (order_id)
WHERE s.total IS DISTINCT FROM t.total;
```
```
NOTICE:  relation "order_summary" already exists, skipping

UPDATE 1

 order_id | source_total | target_total
----------+--------------+--------------
      104 |       253.99 |       254.99
(1 row)
```

`IS DISTINCT FROM` treats two `NULL`s as equal and a `NULL` against a value as different, which is what a comparison needs. A plain `<>` would silently skip rows missing on one side.

---

## 8. A test suite in one query

Collect the checks into one query that reports each test's name and the number of failing rows. This is easy to run from a scheduler, a CI job or a dashboard:

```sql
CREATE TEMP TABLE IF NOT EXISTS stg_orders (order_id int, customer_id int, order_date date, status text, amount numeric);
TRUNCATE stg_orders;
INSERT INTO stg_orders VALUES (201, 1, '2024-07-02', 'pending', 120.00), (202, 2, '2024-07-02', 'delivered', 80.00),
  (202, 2, '2024-07-02', 'delivered', 80.00), (203, 99, '2024-07-03', 'shipped', 45.00), (204, 3, '2024-07-03', NULL, 60.00),
  (205, 5, '2024-07-04', 'returnd', 30.00), (206, 7, '2034-07-04', 'pending', 15.00), (207, 8, '2024-07-05', 'pending', -10.00);

SELECT test, failures, CASE WHEN failures = 0 THEN 'PASS' ELSE 'FAIL' END AS result
FROM (VALUES
  ('order_id unique',
     (SELECT count(*) FROM (SELECT order_id FROM stg_orders GROUP BY order_id HAVING count(*) > 1) AS t)),
  ('status not null',
     (SELECT count(*) FROM stg_orders WHERE status IS NULL)),
  ('status accepted values',
     (SELECT count(*) FROM stg_orders WHERE status NOT IN ('pending', 'shipped', 'delivered', 'cancelled'))),
  ('customer exists',
     (SELECT count(*) FROM stg_orders AS s WHERE s.customer_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM customers AS c WHERE c.customer_id = s.customer_id))),
  ('amount positive',
     (SELECT count(*) FROM stg_orders WHERE amount <= 0)),
  ('date not in future',
     (SELECT count(*) FROM stg_orders WHERE order_date > DATE '2024-07-31'))
) AS checks (test, failures)
ORDER BY test;
```
```
NOTICE:  relation "stg_orders" already exists, skipping

INSERT 0 8

          test          | failures | result
------------------------+----------+--------
 amount positive        |        1 | FAIL
 customer exists        |        1 | FAIL
 date not in future     |        1 | FAIL
 order_id unique        |        1 | FAIL
 status accepted values |        1 | FAIL
 status not null        |        1 | FAIL
(6 rows)
```

Every planted problem was caught, each by exactly one test. In a pipeline, a failing test should **stop** the merge from staging into production. Some checks can be **warnings** instead (log and continue), such as the volume check, but decide that per test in advance.

---

## 9. `ASSERT` in PL/pgSQL and BigQuery

PL/pgSQL's `ASSERT condition, message` raises an error when the condition is false. In a `DO` block it turns a check into something that **fails loudly**, which a script running with `ON_ERROR_STOP` (psql) or a migration tool will stop on:

```sql
DO $$
DECLARE
  n_orphans int;
BEGIN
  SELECT count(*) INTO n_orphans
  FROM orders AS o
  WHERE o.customer_id IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM customers AS c WHERE c.customer_id = o.customer_id);
  ASSERT n_orphans = 0, format('%s orders have an unknown customer', n_orphans);
  RAISE NOTICE 'orders: referential integrity OK';
END $$;
```
```
NOTICE:  orders: referential integrity OK
```

```sql error
DO $$
DECLARE
  n_bad int;
BEGIN
  SELECT count(*) INTO n_bad FROM products WHERE tags IS NULL OR cardinality(tags) = 0;
  ASSERT n_bad = 0, format('%s products have no tags', n_bad);
END $$;
```
```
ERROR:  2 products have no tags
```

`ASSERT` is meant for **testing and debugging**: it can be switched off with `plpgsql.check_asserts = off`. Rules that must always hold in production belong in constraints or in `IF ... THEN RAISE EXCEPTION`.

**BigQuery.** `ASSERT` is a statement of its own. It fails the script when the query returns false:

```bigquery
ASSERT (
  SELECT COUNT(*) = 0
  FROM shop.orders AS o
  LEFT JOIN shop.customers AS c USING (customer_id)
  WHERE o.customer_id IS NOT NULL AND c.customer_id IS NULL
) AS 'orders reference unknown customers';

ASSERT (
  SELECT COUNT(*) = COUNT(DISTINCT order_id) FROM shop.orders
) AS 'order_id is not unique';
```

Because BigQuery does not enforce primary and foreign keys, scripted `ASSERT`s (or scheduled check queries) are the main defence against duplicate and orphan rows there.

---

## 10. Unit testing with pgTAP

**pgTAP** is a unit-testing framework for PostgreSQL, written in SQL. Tests are function calls that print results in **TAP** (Test Anything Protocol) format, `ok N - description` or `not ok N - description`, which test runners understand.

The structure: declare how many tests you will run with `plan(n)`, run them, call `finish()`, all inside a transaction that is rolled back so the tests leave nothing behind.

### 10.1 Schema tests

```sql
CREATE EXTENSION IF NOT EXISTS pgtap;

BEGIN;
SELECT plan(6);

SELECT has_table('customers');
SELECT has_column('orders', 'status');
SELECT col_is_pk('order_items', ARRAY['order_id', 'product_id']);
SELECT col_not_null('orders', 'order_date');
SELECT fk_ok('orders', 'customer_id', 'customers', 'customer_id');
SELECT col_type_is('products', 'price', 'numeric(10,2)');

SELECT * FROM finish();
ROLLBACK;
```
```
 plan
------
 1..6
(1 row)

              has_table
-------------------------------------
 ok 1 - Table customers should exist
(1 row)

                has_column
------------------------------------------
 ok 2 - Column orders.status should exist
(1 row)

                                col_is_pk
--------------------------------------------------------------------------
 ok 3 - Columns order_items(order_id, product_id) should be a primary key
(1 row)

                    col_not_null
----------------------------------------------------
 ok 4 - Column orders.order_date should be NOT NULL
(1 row)

                               fk_ok
--------------------------------------------------------------------
 ok 5 - orders(customer_id) should reference customers(customer_id)
(1 row)

                        col_type_is
-----------------------------------------------------------
 ok 6 - Column products.price should be type numeric(10,2)
(1 row)

 finish
--------
(0 rows)

ROLLBACK
```

Schema tests catch migrations that drop a constraint or change a type by mistake.

### 10.2 Testing results and behaviour

Test a function with known inputs and expected outputs. Here a small function computes an order's total:

```sql
CREATE EXTENSION IF NOT EXISTS pgtap;

CREATE OR REPLACE FUNCTION order_total(p_order_id int) RETURNS numeric
LANGUAGE sql STABLE
RETURN (SELECT coalesce(sum(quantity * unit_price), 0) FROM order_items WHERE order_id = p_order_id);

BEGIN;
SELECT plan(5);

SELECT is(order_total(101), 1324.50, 'order 101 total');
SELECT is(order_total(999), 0::numeric, 'unknown order totals 0');
SELECT results_eq(
  'SELECT order_id FROM orders WHERE status = ''pending'' ORDER BY order_id',
  ARRAY[109, 112],
  'pending orders');
SELECT throws_ok(
  'INSERT INTO orders (order_id, customer_id, order_date, status) VALUES (101, 1, ''2024-08-01'', ''pending'')',
  '23505',
  NULL,
  'duplicate order_id is rejected');
SELECT is_empty(
  'SELECT order_id, count(*) FROM orders GROUP BY order_id HAVING count(*) > 1',
  'no duplicate orders');

SELECT * FROM finish();
ROLLBACK;
```
```
NOTICE:  extension "pgtap" already exists, skipping

 plan
------
 1..5
(1 row)

           is
------------------------
 ok 1 - order 101 total
(1 row)

              is
-------------------------------
 ok 2 - unknown order totals 0
(1 row)

      results_eq
-----------------------
 ok 3 - pending orders
(1 row)

               throws_ok
---------------------------------------
 ok 4 - duplicate order_id is rejected
(1 row)

          is_empty
----------------------------
 ok 5 - no duplicate orders
(1 row)

 finish
--------
(0 rows)

ROLLBACK
```

Useful assertions:

| Function | Passes when |
|---|---|
| `ok(boolean, desc)` | the condition is true |
| `is(got, expected, desc)` / `isnt(...)` | values are equal (`IS NOT DISTINCT FROM`) / different |
| `results_eq(sql, sql_or_array, desc)` | two queries return the same rows **in the same order** |
| `set_eq(sql, sql_or_array, desc)` | same rows, any order |
| `is_empty(sql, desc)` | the query returns no rows: a data test in pgTAP form |
| `throws_ok(sql, errcode, errmsg, desc)` / `lives_ok(sql, desc)` | the statement fails with that SQLSTATE / succeeds |
| `has_table`, `has_column`, `col_is_pk`, `col_not_null`, `fk_ok`, `has_index`, `col_type_is`, `has_function` | schema objects exist as described |

### 10.3 A failing test

When a test fails, pgTAP prints `not ok` with what it got and what it expected, and `finish()` reports the failures:

```sql
CREATE EXTENSION IF NOT EXISTS pgtap;

BEGIN;
SELECT plan(2);
SELECT is((SELECT count(*)::int FROM customers), 8, 'eight customers');
SELECT is((SELECT count(*)::int FROM customers WHERE email IS NULL), 0, 'every customer has an email');
SELECT * FROM finish();
ROLLBACK;
```
```
NOTICE:  extension "pgtap" already exists, skipping

 plan
------
 1..2
(1 row)

           is
------------------------
 ok 1 - eight customers
(1 row)

                       is
------------------------------------------------
 not ok 2 - every customer has an email
 # Failed test 2: "every customer has an email"
 #         have: 1
 #         want: 0
(1 row)

               finish
-------------------------------------
 # Looks like you failed 1 test of 2
(1 row)

ROLLBACK
```

### 10.4 Fixtures

A test that needs specific data **inserts it inside the transaction**. The `ROLLBACK` removes it, so tests do not depend on, or change, the shared data:

```sql
CREATE EXTENSION IF NOT EXISTS pgtap;

BEGIN;
SELECT plan(2);

-- fixture: a customer with one cancelled and one delivered order
INSERT INTO customers (customer_id, name, email, country, signup_date) VALUES (900, 'Test User', 'test@example.com', 'UK', '2024-01-01');
INSERT INTO orders VALUES (900, 900, '2024-02-01', 'cancelled'), (901, 900, '2024-02-02', 'delivered');
INSERT INTO order_items VALUES (900, 1, 1, 100.00), (901, 2, 2, 10.00);

SELECT is(order_total(900) + order_total(901), 120.00, 'totals include all orders');
SELECT is(
  (SELECT sum(oi.quantity * oi.unit_price) FROM orders o JOIN order_items oi USING (order_id)
   WHERE o.customer_id = 900 AND o.status <> 'cancelled'),
  20.00,
  'revenue excludes cancelled orders');

SELECT * FROM finish();
ROLLBACK;
```
```
NOTICE:  extension "pgtap" already exists, skipping

 plan
------
 1..2
(1 row)

INSERT 0 1

INSERT 0 2

INSERT 0 2

                is
----------------------------------
 ok 1 - totals include all orders
(1 row)

                    is
------------------------------------------
 ok 2 - revenue excludes cancelled orders
(1 row)

 finish
--------
(0 rows)

ROLLBACK
```

(`order_total` was created in 10.2. Run that block first if you run this section on its own.)

Tests can also be packaged as functions that return `SETOF text` and run together with `runtests()`, and run from the command line with `pg_prove`, which gives a summary and an exit code for CI.

---

## 11. Testing in a pipeline

| Stage | What to test | How |
|---|---|---|
| Schema change (migration) | schema tests, function unit tests | pgTAP in CI against a fresh database built from the migrations |
| Load into staging | keys, nulls, accepted values, orphans, ranges | check queries; stop the merge on failure |
| After merge | reconciliation of counts and totals with the source | totals + `EXCEPT` / `FULL JOIN` |
| Continuously | freshness, volume, distributions | scheduled checks with alerts |
| Query refactor | old and new query give the same result | `EXCEPT` both ways on the two queries' outputs |

Tools such as **dbt** package the common checks as **generic tests** (`unique`, `not_null`, `accepted_values`, `relationships`) declared next to each model. Each one compiles to exactly the kind of "return the bad rows" query used in this chapter, so knowing the SQL lets you write custom tests and debug the generic ones.

**BigQuery** pipelines use the same check queries, `ASSERT` in scripts, and scheduled queries. Dataplex data quality scans can run rule sets (null, uniqueness, range, set, regex, and custom SQL) on tables on a schedule.

---

## 12. Common mistakes

| # | Mistake | What happens | Fix |
|---|---|---|---|
| 1 | Checks written as `count(*) = 0` only | you know it failed, not which rows | return the bad rows; count them in the suite |
| 2 | `status NOT IN (...)` to catch bad values | `NULL`s slip through | separate not-null test, or `IS NULL OR NOT IN` |
| 3 | `NOT IN (SELECT fk ...)` for orphans | returns nothing if the subquery has a `NULL` | `NOT EXISTS` |
| 4 | Reconciling with totals only | errors that cancel out go unnoticed; no location | row-level `EXCEPT` both ways |
| 5 | Comparing with `<>` | `NULL`s and missing rows skipped | `IS DISTINCT FROM`, `FULL JOIN` |
| 6 | Tests depending on today's date or shared data | flaky results | fixed reference dates in tests; fixtures in a rolled-back transaction |
| 7 | pgTAP tests without `ROLLBACK` | test data left behind | `BEGIN ... ROLLBACK` |
| 8 | `results_eq` on a query without `ORDER BY` | random failures | `ORDER BY`, or `set_eq` |
| 9 | Using `ASSERT` for production rules | can be disabled | constraints, `RAISE EXCEPTION` |
| 10 | Checks that only warn | bad data merges anyway | decide in advance which tests block the pipeline |
| 11 | Trusting BigQuery primary keys | not enforced: duplicates possible | uniqueness checks or `ASSERT` |

---

## 13. Exercises

1. **Uniqueness.** Write a test that finds customers sharing an email address, ignoring case and surrounding spaces. Insert a duplicate in a transaction to see it fail, then roll back.
2. **Accepted values.** Write a single test for `events.event_type` that also catches `NULL`s.
3. **Orphans.** Find `order_items` rows whose `product_id` is not in `products`, and `events` whose `user_id` is not in `customers`.
4. **Ranges.** Test that `order_items.unit_price` is never more than 10% above the product's current price. Which rows fail, and are they really errors?
5. **Reconciliation.** Build `customer_revenue` (customer, revenue excluding cancelled orders), deliberately drop one customer from it, and find the difference with a `FULL JOIN`.
6. **Suite.** Extend the suite in section 8 with three checks on `events`: unique `event_id`, known user, and `props` is a JSON object (`jsonb_typeof(props) = 'object'`).
7. **ASSERT.** Write a `DO` block that asserts every `purchase` event's `order_id` property refers to an existing order.
8. **pgTAP schema.** Write a pgTAP plan with tests that `events` has a primary key, a foreign key to `customers`, and an index on `user_id`. Which tests fail?
9. **pgTAP behaviour.** Write a function `customer_tier(customer_id)` returning `'gold'` for revenue above 1000, `'silver'` above 100, otherwise `'bronze'`, and test all three tiers with fixtures.
10. **BigQuery.** Write a BigQuery script that `ASSERT`s that `shop.order_items` has no duplicate `(order_id, product_id)` pairs and that every row has a positive quantity.

---

## 14. Cheat sheet

```
CONVENTION     a test is a query returning the bad rows; 0 rows = pass
UNIQUE         SELECT key, count(*) FROM t GROUP BY key HAVING count(*) > 1
NOT NULL       SELECT * FROM t WHERE col IS NULL
ACCEPTED       SELECT * FROM t WHERE col IS NULL OR col NOT IN ('a','b')
ORPHANS        SELECT * FROM child c WHERE c.fk IS NOT NULL AND NOT EXISTS (SELECT 1 FROM parent p WHERE p.id = c.fk)
RANGES         SELECT * FROM t WHERE amount <= 0 OR d > current_date
FRESHNESS      SELECT current_date - max(d) <= 1 FROM t
RECONCILE      totals: count(*), sum(x) on both sides
               rows:   (A EXCEPT B) UNION ALL (B EXCEPT A)
               side by side: FULL JOIN .. USING (key) WHERE a.v IS DISTINCT FROM b.v
SUITE          SELECT test, failures FROM (VALUES ('name', (SELECT count(*) FROM ..)), ..) AS c(test, failures)
ASSERT         DO $$ BEGIN ASSERT cond, 'msg'; END $$;   (plpgsql.check_asserts)
               BQ: ASSERT (SELECT bool_expr) AS 'message';
PGTAP          CREATE EXTENSION pgtap;  BEGIN; SELECT plan(n); ... SELECT * FROM finish(); ROLLBACK;
               ok  is  isnt  results_eq  set_eq  is_empty  throws_ok(sql, '23505')  lives_ok
               has_table  has_column  col_is_pk  col_not_null  fk_ok  col_type_is  has_index
               fixtures: INSERT inside the transaction;  runtests(), pg_prove for CI
```

---

### Sources

- PostgreSQL 19 documentation: Constraints, `NOT IN` and `NOT EXISTS` subquery expressions, `EXCEPT`, Comparison predicates (`IS DISTINCT FROM`), PL/pgSQL Errors and Messages (`ASSERT`, `plpgsql.check_asserts`), `DO`.
- pgTAP documentation: `plan`, `finish`, `ok`, `is`, `results_eq`, `set_eq`, `is_empty`, `throws_ok`, schema-testing functions, `runtests`, `pg_prove`.
- BigQuery documentation: Procedural language `ASSERT`, Dataplex data quality scans. dbt documentation: generic data tests.
- All PostgreSQL outputs and error messages above were produced by running the examples on PostgreSQL 19.0 (PGlite 0.6.1).
