# SQL Views & Programmability: A Hands-On Tutorial

Every PostgreSQL example here was run on **PostgreSQL 19.0** (PGlite 0.6.1) against the sample database in `seed/seed_postgres.sql`, and the outputs shown are real. BigQuery examples (marked **BigQuery**) were **not run**: they follow the GoogleSQL reference and were syntax-checked with SQLGlot. In result tables, `NULL` means SQL NULL.

Later sections reuse the `order_totals` view created in section 2, so run the sections in order.

<!-- sequential -->

**Contents**

1. The mental model
2. Views and updatable views
3. Materialized views
4. SQL functions and user-defined functions
5. PL/pgSQL functions
6. Table functions
7. Stored procedures and `CALL`
8. BigQuery scripting
9. Dynamic SQL
10. Triggers, event triggers, and rules
11. Cursors
12. Error handling: `RAISE`, `ASSERT`, exception blocks
13. Common mistakes
14. Exercises
15. Cheat sheet

---

## 1. The mental model

Everything in this chapter stores **logic** in the database instead of in each query or application:

| Object | Stores | Called as | Returns |
|---|---|---|---|
| View | a query | `SELECT ... FROM view` | rows, computed on each read |
| Materialized view | a query **and its result** | `SELECT ... FROM mv` | stored rows, refreshed on demand |
| Function | code | inside expressions: `SELECT f(x)` | a value, a row, or a set of rows |
| Procedure | code | `CALL p(...)` | nothing (or OUT parameters); may commit |
| Trigger | a function bound to table events | automatically on `INSERT`/`UPDATE`/`DELETE` | modifies or rejects the change |

PostgreSQL's main procedural language is **PL/pgSQL**. BigQuery uses **GoogleSQL scripting**, plus SQL, JavaScript and Python UDFs.

---

## 2. Views and updatable views

A **view** is a named query. It stores no data: each use runs the query.

```sql
CREATE VIEW order_totals AS
SELECT o.order_id, o.customer_id, o.order_date, o.status,
       sum(oi.quantity * oi.unit_price) AS total, count(*) AS n_lines
FROM orders AS o JOIN order_items AS oi USING (order_id)
GROUP BY o.order_id;

SELECT order_id, status, total FROM order_totals WHERE total > 300 ORDER BY total DESC;
```
```
 order_id |  status   |  total
----------+-----------+---------
      101 | delivered | 1324.50
      105 | cancelled | 1299.00
      110 | delivered | 1294.00
      112 | pending   |  370.00
(4 rows)
```

Views give one definition of "order total" that every report shares, and they can hide columns or rows (chapter 18). The planner **inlines** a view into the outer query, so filters on the view are pushed down just as for a subquery. `CREATE OR REPLACE VIEW` can add columns at the end, but cannot drop or retype them.

### 2.1 Updatable views

A **simple** view (one table, no aggregates, `DISTINCT`, `GROUP BY`, `LIMIT` or set operations) is automatically **updatable**: `INSERT`, `UPDATE` and `DELETE` on the view change the base table.

```sql
CREATE VIEW uk_customers AS
SELECT customer_id, name, email, city, country, signup_date FROM customers WHERE country = 'UK';

UPDATE uk_customers SET city = 'Leeds' WHERE customer_id = 7;
SELECT customer_id, name, city FROM customers WHERE customer_id = 7;
```
```
UPDATE 1

 customer_id |     name     | city
-------------+--------------+-------
           7 | George Smith | Leeds
(1 row)
```

Without protection, you can insert a row the view itself cannot see. `WITH CHECK OPTION` rejects such rows:

```sql
CREATE OR REPLACE VIEW uk_customers AS
SELECT customer_id, name, email, city, country, signup_date FROM customers WHERE country = 'UK'
WITH CHECK OPTION;
```

```sql error
INSERT INTO uk_customers VALUES (9, 'Ines Silva', 'ines@example.com', 'Lisbon', 'Portugal', '2024-08-01');
```
```
ERROR:  new row violates check option for view "uk_customers"
DETAIL:  Failing row contains (9, Ines Silva, ines@example.com, Lisbon, Portugal, 2024-08-01, null).
```

Views that are not automatically updatable (like `order_totals`) can be made writable with `INSTEAD OF` triggers (section 10).

BigQuery views are read-only. In BigQuery, a view is also an access-control boundary: an **authorized view** can expose data its readers cannot query directly (Part 2).

```bigquery
CREATE OR REPLACE VIEW shop.order_totals AS
SELECT o.order_id, o.customer_id, o.order_date, o.status,
       SUM(oi.quantity * oi.unit_price) AS total
FROM shop.orders AS o JOIN shop.order_items AS oi USING (order_id)
GROUP BY o.order_id, o.customer_id, o.order_date, o.status;
```

---

## 3. Materialized views

A **materialized view** stores its query result like a table. Reads are fast, but the data is a **snapshot** until refreshed:

```sql
CREATE MATERIALIZED VIEW monthly_revenue AS
SELECT date_trunc('month', order_date)::date AS month, sum(total) AS revenue, count(*) AS n_orders
FROM order_totals WHERE status <> 'cancelled'
GROUP BY 1;

SELECT * FROM monthly_revenue ORDER BY month;
```
```
   month    | revenue | n_orders
------------+---------+----------
 2024-03-01 | 1400.15 |        3
 2024-04-01 |  352.49 |        2
 2024-05-01 |  144.00 |        2
 2024-06-01 | 1354.00 |        3
 2024-07-01 |  370.00 |        1
(5 rows)
```

Change the underlying data, and the materialized view does **not** change until `REFRESH`:

```sql
INSERT INTO orders VALUES (113, 7, '2024-07-15', 'delivered');
INSERT INTO order_items VALUES (113, 8, 1, 499.00);

SELECT month, revenue FROM monthly_revenue WHERE month = '2024-07-01';
REFRESH MATERIALIZED VIEW monthly_revenue;
SELECT month, revenue FROM monthly_revenue WHERE month = '2024-07-01';
```
```
INSERT 0 1

INSERT 0 1

   month    | revenue
------------+---------
 2024-07-01 |  370.00
(1 row)

   month    | revenue
------------+---------
 2024-07-01 |  869.00
(1 row)
```

Plain `REFRESH` locks out readers while it runs. `REFRESH ... CONCURRENTLY` lets reads continue and swaps in the changes, but it requires a **unique index** on the materialized view:

```sql
CREATE UNIQUE INDEX ON monthly_revenue (month);
REFRESH MATERIALIZED VIEW CONCURRENTLY monthly_revenue;
SELECT count(*) AS months FROM monthly_revenue;
```
```
 months
--------
      5
(1 row)
```

PostgreSQL never refreshes automatically. Schedule refreshes (with `pg_cron` or an external scheduler, Part 2), or maintain summary tables with triggers.

BigQuery **materialized views refresh automatically and incrementally**. The optimiser can even rewrite queries on the base table to read the materialized view instead ("smart tuning", Part 2). They support a restricted set of SQL (mainly aggregations and inner joins):

```bigquery
CREATE MATERIALIZED VIEW shop.monthly_revenue
OPTIONS (enable_refresh = TRUE, refresh_interval_minutes = 60) AS
SELECT DATE_TRUNC(o.order_date, MONTH) AS month, SUM(oi.quantity * oi.unit_price) AS revenue
FROM shop.orders AS o JOIN shop.order_items AS oi ON oi.order_id = o.order_id
GROUP BY month;
```

---

## 4. SQL functions and user-defined functions

A **SQL function** wraps an expression or a query. Declare its **volatility** honestly, because the planner uses it:

| Volatility | Meaning | Example |
|---|---|---|
| `IMMUTABLE` | same inputs, same output, forever | arithmetic, string formatting |
| `STABLE` | same output within one statement | reads tables, `now()` |
| `VOLATILE` (default) | may change at any call | `random()`, inserts |

```sql
CREATE FUNCTION price_with_tax(price numeric, rate numeric DEFAULT 0.2)
RETURNS numeric
LANGUAGE sql IMMUTABLE
RETURN round(price * (1 + rate), 2);

SELECT name, price, price_with_tax(price) AS gross, price_with_tax(price, rate => 0.05) AS gross_reduced
FROM products WHERE category = 'Home' ORDER BY price;
```
```
     name      | price  | gross  | gross_reduced
---------------+--------+--------+---------------
 Desk Lamp     |  32.00 |  38.40 |         33.60
 Office Chair  | 189.99 | 227.99 |        199.49
 Standing Desk | 499.00 | 598.80 |        523.95
(3 rows)
```

`RETURN expr` is the SQL-standard function body (PostgreSQL 14+), which is checked when the function is created. A function may also read tables:

```sql
CREATE FUNCTION customer_revenue(p_customer_id int)
RETURNS numeric
LANGUAGE sql STABLE
AS $$
    SELECT coalesce(sum(total), 0) FROM order_totals
    WHERE customer_id = p_customer_id AND status <> 'cancelled'
$$;

SELECT name, customer_revenue(customer_id) AS revenue FROM customers ORDER BY revenue DESC LIMIT 3;
```
```
    name    | revenue
------------+---------
 Chen Wei   | 1547.99
 Asha Rao   | 1483.50
 Ben Carter |  499.15
(3 rows)
```

Calling a table-reading function once per row is a hidden correlated subquery (chapter 8). It is fine for small sets, slow for big ones.

Functions can be **overloaded**: the same name with different argument types. Use `CREATE OR REPLACE FUNCTION` to change the body, and `DROP FUNCTION name(argtypes)` to remove a function.

BigQuery has **SQL UDFs** (temporary, inside a query or script, or persistent in a dataset) and **JavaScript UDFs**. Python UDFs and remote functions (Cloud Run) are covered in Part 2:

```bigquery
CREATE TEMP FUNCTION price_with_tax(price NUMERIC, rate NUMERIC) AS (ROUND(price * (1 + rate), 2));

CREATE TEMP FUNCTION slugify(s STRING)
RETURNS STRING
LANGUAGE js AS r"""
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
""";

SELECT name, price_with_tax(price, 0.2) AS gross, slugify(name) AS slug FROM shop.products;
```

---

## 5. PL/pgSQL functions

**PL/pgSQL** adds variables, `IF`, loops and exception handling to SQL. A function body is a block, `DECLARE ... BEGIN ... END`, usually written in a dollar-quoted string:

```sql
CREATE FUNCTION loyalty_tier(p_customer_id int)
RETURNS text
LANGUAGE plpgsql STABLE
AS $$
DECLARE
    v_revenue  numeric;
    v_orders   int;
BEGIN
    SELECT coalesce(sum(total), 0), count(*)
    INTO v_revenue, v_orders
    FROM order_totals
    WHERE customer_id = p_customer_id AND status <> 'cancelled';

    IF v_revenue >= 1000 THEN
        RETURN 'gold';
    ELSIF v_orders >= 2 THEN
        RETURN 'silver';
    ELSE
        RETURN 'bronze';
    END IF;
END;
$$;

SELECT name, loyalty_tier(customer_id) AS tier FROM customers ORDER BY customer_id;
```
```
     name     |  tier
--------------+--------
 Asha Rao     | gold
 Ben Carter   | silver
 Chen Wei     | gold
 Diana Lopez  | bronze
 Emeka Obi    | bronze
 Fatima Khan  | bronze
 George Smith | bronze
 Hana Sato    | bronze
(8 rows)
```

Loops iterate over integers, query results, or arrays:

```sql
CREATE FUNCTION fizzbuzz(n int) RETURNS text
LANGUAGE plpgsql IMMUTABLE
AS $$
DECLARE
    out text[] := '{}';
BEGIN
    FOR i IN 1..n LOOP
        out := out || CASE WHEN i % 15 = 0 THEN 'FizzBuzz'
                           WHEN i % 3 = 0 THEN 'Fizz'
                           WHEN i % 5 = 0 THEN 'Buzz'
                           ELSE i::text END;
    END LOOP;
    RETURN array_to_string(out, ' ');
END;
$$;

SELECT fizzbuzz(15);
```
```
                         fizzbuzz
-----------------------------------------------------------
 1 2 Fizz 4 Buzz Fizz 7 8 Fizz Buzz 11 Fizz 13 14 FizzBuzz
(1 row)
```

```sql
DO $$
DECLARE
    r record;
BEGIN
    FOR r IN SELECT dept, count(*) AS n FROM employees GROUP BY dept ORDER BY dept LOOP
        RAISE NOTICE 'dept % has % employees', r.dept, r.n;
    END LOOP;
END;
$$;
```
```
NOTICE:  dept Engineering has 4 employees

NOTICE:  dept Exec has 1 employees

NOTICE:  dept Sales has 3 employees
```

A `DO` block is an anonymous, one-off PL/pgSQL block. It is useful for scripts, and it returns nothing.

Prefer **set-based SQL** over row-by-row loops. A loop that runs one `UPDATE` per row is usually 10–100 times slower than a single `UPDATE ... FROM`. Use PL/pgSQL for control flow and orchestration, not for data crunching that SQL can express.

---

## 6. Table functions

A function can return a **set of rows** and be used in `FROM` like a table. `RETURNS TABLE (...)` declares the columns:

```sql
CREATE FUNCTION orders_between(p_from date, p_to date)
RETURNS TABLE (order_id int, customer text, order_date date, total numeric)
LANGUAGE sql STABLE
AS $$
    SELECT ot.order_id, c.name, ot.order_date, ot.total
    FROM order_totals AS ot LEFT JOIN customers AS c USING (customer_id)
    WHERE ot.order_date >= p_from AND ot.order_date < p_to
    ORDER BY ot.order_date
$$;

SELECT * FROM orders_between('2024-04-01', '2024-05-01');
```
```
 order_id |  customer   | order_date |  total
----------+-------------+------------+---------
      104 | Chen Wei    | 2024-04-02 |  253.99
      105 | Diana Lopez | 2024-04-10 | 1299.00
      106 | Ben Carter  | 2024-04-22 |   98.50
(3 rows)
```

A SQL table function is often **inlined** like a parameterised view, so filters on it reach the indexes. In PL/pgSQL, `RETURN QUERY` and `RETURN NEXT` produce the rows:

```sql
CREATE FUNCTION manager_chain(p_emp_id int)
RETURNS SETOF employees
LANGUAGE plpgsql STABLE
AS $$
DECLARE
    v_id int := p_emp_id;
    v_row employees;
BEGIN
    LOOP
        SELECT * INTO v_row FROM employees WHERE emp_id = v_id;
        EXIT WHEN NOT FOUND;
        RETURN NEXT v_row;
        v_id := v_row.manager_id;
    END LOOP;
END;
$$;

SELECT emp_id, name, dept FROM manager_chain(7);
```
```
 emp_id | name  |    dept
--------+-------+-------------
      7 | Emma  | Engineering
      4 | Liam  | Engineering
      2 | Tom   | Engineering
      1 | Maria | Exec
(4 rows)
```

BigQuery has persistent **table functions** (parameterised views):

```bigquery
CREATE OR REPLACE TABLE FUNCTION shop.orders_between(p_from DATE, p_to DATE) AS
SELECT o.order_id, o.order_date, o.status
FROM shop.orders AS o
WHERE o.order_date >= p_from AND o.order_date < p_to;

SELECT * FROM shop.orders_between('2024-04-01', '2024-05-01');
```

---

## 7. Stored procedures and `CALL`

A **procedure** is invoked with `CALL`, returns no value (apart from `OUT`/`INOUT` parameters), and, unlike a function, **may commit or roll back transactions** inside its body. That makes procedures the right tool for batch jobs that process data in chunks:

```sql
CREATE TABLE order_status_log (order_id int, old_status text, new_status text, changed_at timestamptz DEFAULT now());

CREATE PROCEDURE ship_pending_orders(INOUT n_shipped int DEFAULT 0)
LANGUAGE plpgsql
AS $$
BEGIN
    WITH changed AS (
        UPDATE orders SET status = 'shipped'
        WHERE status = 'pending'
        RETURNING order_id
    )
    INSERT INTO order_status_log (order_id, old_status, new_status)
    SELECT order_id, 'pending', 'shipped' FROM changed;

    GET DIAGNOSTICS n_shipped = ROW_COUNT;
    COMMIT;    -- allowed in a procedure called outside an explicit transaction block
END;
$$;

CALL ship_pending_orders();
SELECT order_id, old_status, new_status FROM order_status_log ORDER BY order_id;
```
```
 n_shipped
-----------
         2
(1 row)

CALL

 order_id | old_status | new_status
----------+------------+------------
      109 | pending    | shipped
      112 | pending    | shipped
(2 rows)
```

`GET DIAGNOSTICS ... = ROW_COUNT` reads the number of rows affected by the last statement. BigQuery procedures look similar and are central to BigQuery scripting:

```bigquery
-- sqlglot: skip (SQLGlot cannot parse OUT parameters; this is valid GoogleSQL)
CREATE OR REPLACE PROCEDURE shop.ship_pending_orders(OUT n_shipped INT64)
BEGIN
  UPDATE shop.orders SET status = 'shipped' WHERE status = 'pending';
  SET n_shipped = @@row_count;
END;

DECLARE n INT64;
CALL shop.ship_pending_orders(n);
SELECT n AS shipped;
```

---

## 8. BigQuery scripting

A BigQuery **script** is a sequence of statements with variables and control flow, run as one job. PostgreSQL's nearest equivalent is a `DO` block or a procedure.

```bigquery
DECLARE cutoff DATE DEFAULT DATE '2024-05-01';
DECLARE n_recent INT64;
DECLARE tiers ARRAY<STRING>;

SET n_recent = (SELECT COUNT(*) FROM shop.orders WHERE order_date >= cutoff);

IF n_recent > 5 THEN
  SELECT 'busy' AS period, n_recent;
ELSEIF n_recent > 0 THEN
  SELECT 'normal' AS period, n_recent;
ELSE
  SELECT 'quiet' AS period;
END IF;

-- loops: LOOP / WHILE / REPEAT / FOR ... IN (query)
FOR rec IN (SELECT dept, COUNT(*) AS n FROM shop.employees GROUP BY dept) DO
  SELECT FORMAT('%s has %d employees', rec.dept, rec.n);
END FOR;

-- errors: BEGIN ... EXCEPTION WHEN ERROR THEN ... END
BEGIN
  SELECT 1 / 0;
EXCEPTION WHEN ERROR THEN
  SELECT @@error.message AS caught;
END;
```

Things to know:

- `DECLARE` must come at the start of the script or block.
- Each statement in a script is a separate child job, billed separately.
- System variables such as `@@row_count`, `@@error.message` and `@@script.job_id` expose runtime state.
- Temporary tables created in a script live until the script ends.

---

## 9. Dynamic SQL

Sometimes the **SQL text itself** must be built at run time, for example when the table or column name is a parameter. In PL/pgSQL, `EXECUTE` runs a string. Build identifiers with `format('%I')` and pass values with `USING`, **never** by concatenating text (SQL injection, chapter 18):

```sql
CREATE FUNCTION count_rows_where(p_table text, p_column text, p_value text)
RETURNS bigint
LANGUAGE plpgsql STABLE
AS $$
DECLARE
    n bigint;
BEGIN
    EXECUTE format('SELECT count(*) FROM %I WHERE %I = $1', p_table, p_column)
    INTO n
    USING p_value;
    RETURN n;
END;
$$;

SELECT count_rows_where('orders', 'status', 'delivered') AS delivered,
       count_rows_where('customers', 'country', 'UK') AS uk_customers;
```
```
 delivered | uk_customers
-----------+--------------
         8 |            3
(1 row)
```

`%I` quotes identifiers safely, `%L` quotes literals, and `$1 ... USING` binds parameters. A malicious "value" stays a value:

```sql
SELECT count_rows_where('customers', 'country', $$UK' OR '1'='1$$) AS injection_attempt;
```
```
 injection_attempt
-------------------
                 0
(1 row)
```

BigQuery uses `EXECUTE IMMEDIATE` with `USING` parameters:

```bigquery
DECLARE tbl STRING DEFAULT 'orders';
EXECUTE IMMEDIATE FORMAT('SELECT COUNT(*) FROM shop.%s WHERE status = @s', tbl)
USING 'delivered' AS s;
```

BigQuery has no `%I` quoting. Validate identifier parameters against an allow-list (for example `INFORMATION_SCHEMA.TABLES`) before formatting them into the SQL.

---

## 10. Triggers, event triggers, and rules

### 10.1 Row triggers

A **trigger** runs a function automatically when rows change. `BEFORE` triggers can modify or reject the row. `AFTER` triggers see the final row and are used for side effects such as audit logs.

The first example keeps an `updated_at` column current:

```sql
ALTER TABLE products ADD COLUMN updated_at timestamptz;

CREATE FUNCTION set_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    NEW.updated_at := now();
    RETURN NEW;            -- the (modified) row to store; RETURN NULL would skip it
END;
$$;

CREATE TRIGGER products_updated_at
BEFORE UPDATE ON products
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

UPDATE products SET price = 27.00 WHERE product_id = 2;
SELECT product_id, price, updated_at IS NOT NULL AS stamped FROM products WHERE product_id IN (1, 2) ORDER BY 1;
```
```
UPDATE 1

 product_id |  price  | stamped
------------+---------+---------
          1 | 1299.00 | f
          2 |   27.00 | t
(2 rows)
```

The second is an audit trail of price changes. `OLD` and `NEW` hold the row before and after the change:

```sql
CREATE TABLE price_audit (product_id int, old_price numeric, new_price numeric, changed_by text, changed_at timestamptz);

CREATE FUNCTION audit_price() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO price_audit VALUES (OLD.product_id, OLD.price, NEW.price, current_user, now());
    RETURN NULL;           -- return value of AFTER triggers is ignored
END;
$$;

CREATE TRIGGER products_price_audit
AFTER UPDATE OF price ON products
FOR EACH ROW WHEN (OLD.price IS DISTINCT FROM NEW.price)
EXECUTE FUNCTION audit_price();

UPDATE products SET price = price * 1.1 WHERE category = 'Stationery';
UPDATE products SET name = name WHERE product_id = 1;          -- no price change: no audit row
SELECT product_id, old_price, round(new_price, 2) AS new_price, changed_by FROM price_audit ORDER BY product_id;
```
```
UPDATE 2

UPDATE 1

 product_id | old_price | new_price | changed_by
------------+-----------+-----------+------------
          6 |      4.75 |      5.23 | postgres
          7 |      8.20 |      9.02 | postgres
(2 rows)
```

The third rejects invalid changes. Raising an error aborts the whole statement:

```sql
CREATE FUNCTION forbid_status_regression() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF OLD.status = 'delivered' AND NEW.status <> 'delivered' THEN
        RAISE EXCEPTION 'order % is delivered and cannot move back to %', OLD.order_id, NEW.status
            USING HINT = 'create a return instead';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER orders_status_guard BEFORE UPDATE OF status ON orders
FOR EACH ROW EXECUTE FUNCTION forbid_status_regression();
```

```sql error
UPDATE orders SET status = 'pending' WHERE order_id = 101;
```
```
ERROR:  order 101 is delivered and cannot move back to pending
HINT:  create a return instead
```

Other options:

- `FOR EACH STATEMENT` triggers fire once per statement, and with `REFERENCING NEW TABLE AS ...` they can process all changed rows as a set, which is far faster for bulk changes.
- `INSTEAD OF` triggers make complex views writable.
- Triggers are invisible to people reading the application code. Use them for **invariants and auditing**, keep them small, and document them.

### 10.2 Event triggers

An **event trigger** fires on **DDL** (`CREATE`, `ALTER`, `DROP`) rather than on rows. It is useful for logging schema changes or blocking dangerous DDL:

```sql
CREATE TABLE ddl_log (id int GENERATED ALWAYS AS IDENTITY, at timestamptz DEFAULT now(), command text, object text);

CREATE FUNCTION log_ddl() RETURNS event_trigger
LANGUAGE plpgsql AS $$
DECLARE r record;
BEGIN
    FOR r IN SELECT * FROM pg_event_trigger_ddl_commands() LOOP
        INSERT INTO ddl_log (command, object) VALUES (r.command_tag, r.object_identity);
    END LOOP;
END;
$$;

CREATE EVENT TRIGGER track_ddl ON ddl_command_end EXECUTE FUNCTION log_ddl();

CREATE TABLE coupons (code text PRIMARY KEY);
ALTER TABLE coupons ADD COLUMN pct int;
SELECT command, object FROM ddl_log ORDER BY id;
```
```
   command    |       object
--------------+---------------------
 CREATE TABLE | public.coupons
 CREATE INDEX | public.coupons_pkey
 ALTER TABLE  | public.coupons
(3 rows)
```

### 10.3 Rules

**Rules** are PostgreSQL's older query-rewrite mechanism (`CREATE RULE ... DO INSTEAD ...`). Views are implemented with rules internally, but for your own logic, triggers are clearer and safer. Avoid writing new rules.

BigQuery has no triggers. React to changes with scheduled queries, change history (`APPENDS`/`CHANGES` table functions), or Pub/Sub and Eventarc pipelines (Part 2).

---

## 11. Cursors

A **cursor** lets a client fetch a large result **piece by piece** instead of all at once. SQL-level cursors live inside a transaction:

```sql
BEGIN;
DECLARE big_orders CURSOR FOR
    SELECT order_id, total FROM order_totals ORDER BY total DESC;
FETCH 2 FROM big_orders;
FETCH 2 FROM big_orders;
CLOSE big_orders;
COMMIT;
```
```
 order_id |  total
----------+---------
      101 | 1324.50
      105 | 1299.00
(2 rows)

 order_id |  total
----------+---------
      110 | 1294.00
      113 |  499.00
(2 rows)

COMMIT
```

`DECLARE ... WITH HOLD` keeps a cursor open after the commit (the result is materialised). In PL/pgSQL, a `FOR r IN SELECT ...` loop uses a cursor internally, so explicit cursors are mostly needed for returning a cursor to a client (`refcursor`) or for very large batch scans. Most client drivers expose the same idea as "server-side cursors" or streaming.

BigQuery has no cursors. Results are paged through the API (`maxResults`, `pageToken`), or exported.

---

## 12. Error handling: `RAISE`, `ASSERT`, exception blocks

### 12.1 `RAISE`

`RAISE` reports messages at a level (`DEBUG`, `LOG`, `INFO`, `NOTICE`, `WARNING`, `EXCEPTION`). Only `EXCEPTION` aborts:

```sql
DO $$
BEGIN
    RAISE NOTICE 'processing % rows', (SELECT count(*) FROM orders);
    RAISE WARNING 'stock for product % is low', 7;
END;
$$;
```
```
NOTICE:  processing 13 rows

WARNING:  stock for product 7 is low
```

```sql error
DO $$
BEGIN
    RAISE EXCEPTION 'refund amount % exceeds order total %', 500, 370
        USING ERRCODE = 'check_violation', HINT = 'refund at most the order total';
END;
$$;
```
```
ERROR:  refund amount 500 exceeds order total 370
HINT:  refund at most the order total
```

### 12.2 `ASSERT`

`ASSERT condition, message` raises an error when the condition is false. It is for **internal sanity checks** (they can be disabled with `plpgsql.check_asserts = off`), not for validating user input:

```sql error
DO $$
DECLARE
    n_orphans int;
BEGIN
    SELECT count(*) INTO n_orphans FROM orders WHERE customer_id IS NULL;
    ASSERT n_orphans = 0, format('%s orders have no customer', n_orphans);
END;
$$;
```
```
ERROR:  1 orders have no customer
```

### 12.3 Exception blocks

A block with an `EXCEPTION` section catches errors raised inside it. The block's changes are **rolled back to its start** (an implicit savepoint), and execution continues after the handler:

```sql
CREATE FUNCTION safe_to_int(p text) RETURNS int
LANGUAGE plpgsql IMMUTABLE
AS $$
BEGIN
    RETURN p::int;
EXCEPTION
    WHEN invalid_text_representation OR numeric_value_out_of_range THEN
        RETURN NULL;
END;
$$;

SELECT v, safe_to_int(v) FROM (VALUES ('42'), ('4x2'), ('99999999999')) AS t(v);
```
```
      v      | safe_to_int
-------------+-------------
 42          |          42
 4x2         |        NULL
 99999999999 |        NULL
(3 rows)
```

`GET STACKED DIAGNOSTICS` reads the details of the caught error:

```sql
DO $$
DECLARE
    v_state text; v_msg text; v_detail text;
BEGIN
    INSERT INTO customers (customer_id, name, country, signup_date) VALUES (1, 'Dup', 'UK', '2024-01-01');
EXCEPTION WHEN unique_violation THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT, v_detail = PG_EXCEPTION_DETAIL;
    RAISE NOTICE 'caught % (%): %', v_state, v_msg, v_detail;
END;
$$;
```
```
NOTICE:  caught 23505 (duplicate key value violates unique constraint "customers_pkey"): Key (customer_id)=(1) already exists.
```

Exception blocks are not free, because each entry sets a savepoint. Do not wrap every statement of a hot loop in one, and **never** catch `OTHERS` just to hide errors.

BigQuery: `RAISE USING MESSAGE = '...'` raises an error, `BEGIN ... EXCEPTION WHEN ERROR THEN ... END` catches it (with `@@error.message`, `@@error.statement_text`), and `ASSERT expr AS 'message'` stops the script when the check fails. `ASSERT` is popular for data-quality gates (chapter 21):

```bigquery
ASSERT (SELECT COUNT(*) FROM shop.orders WHERE order_date > CURRENT_DATE()) = 0
  AS 'orders dated in the future';
```

---

## 13. Common mistakes

| # | Mistake | What happens | Fix |
|---|---|---|---|
| 1 | Expecting a materialized view to stay current | stale data | `REFRESH` on a schedule [PG]; BQ refreshes itself |
| 2 | `REFRESH ... CONCURRENTLY` without a unique index | error | add a unique index on the MV |
| 3 | Inserting through a filtered view | rows vanish from the view | `WITH CHECK OPTION` |
| 4 | Wrong function volatility (`IMMUTABLE` reading tables) | wrong cached results, broken indexes | declare `STABLE` / `VOLATILE` honestly |
| 5 | Row-by-row loops in PL/pgSQL | very slow | set-based SQL |
| 6 | Building dynamic SQL by concatenation | SQL injection | `format('%I', ..)` + `USING` / `EXECUTE IMMEDIATE .. USING` |
| 7 | `COMMIT` inside a function | error: functions cannot commit | use a procedure (`CALL`) |
| 8 | Heavy logic in triggers | hidden side effects, slow bulk loads | small triggers; statement-level with transition tables |
| 9 | `WHEN OTHERS THEN NULL` | swallowed errors and silent data loss | catch specific conditions, re-raise |
| 10 | `ASSERT` for user input validation | can be disabled | `RAISE EXCEPTION` / constraints |
| 11 | Writing new `RULE`s | surprising rewrites | triggers |
| 12 | Calling a table-reading scalar function per row on big tables | hidden N+1 queries | join, or a table function |

---

## 14. Exercises

1. **View.** Create `customer_stats` (one row per customer: orders, revenue excluding cancelled orders, first and last order date). Query the top 3 by revenue.
2. **Updatable view.** Create a view of Stationery products `WITH CHECK OPTION`. Show that updating a price works and that changing the category fails.
3. **Materialized view.** Build a materialized view of revenue per category. Insert a new order line, show that the view is stale, refresh it concurrently, and show the change.
4. **SQL function.** Write `full_address(city text, country text)` returning `'City, Country'`, or just the country when the city is NULL. Mark it with the right volatility.
5. **PL/pgSQL.** Write `days_since_last_order(customer_id)` returning NULL for customers without orders.
6. **Table function.** Write `top_products(p_category text, p_n int)` returning name and revenue, and call it for each category with `LATERAL`.
7. **Procedure.** Write a procedure that archives cancelled orders and their items into archive tables and commits, returning the number archived.
8. **Dynamic SQL.** Write `column_null_counts(p_table text)` that returns, for every column of the table, the number of NULLs. Use `information_schema.columns` and `EXECUTE format(...)`.
9. **Trigger.** Add a trigger that stops `order_items.quantity` from being set to 0 or less, with a helpful `HINT`.
10. **Audit.** Extend the audit trigger to log inserts and deletes on `products` too (use `TG_OP`).
11. **Exception handling.** Write `safe_date(text)` that returns NULL for unparseable dates, and test it on `'2024-02-30'`, `'2024-02-29'`, and `'yesterday'`.
12. **BigQuery script.** Write a script that declares a date, counts orders after it, raises an error with `RAISE` if there are none, and otherwise returns them.

---

## 15. Cheat sheet

```
VIEW         CREATE [OR REPLACE] VIEW v AS SELECT ..   inlined; no data stored
             simple views updatable; WITH CHECK OPTION; INSTEAD OF triggers for complex views
MAT VIEW     CREATE MATERIALIZED VIEW mv AS ..   REFRESH MATERIALIZED VIEW [CONCURRENTLY] mv (unique index)
             BQ: auto + incremental refresh, query rewrite, limited SQL
SQL FUNC     CREATE FUNCTION f(a int, b int DEFAULT 1) RETURNS t LANGUAGE sql IMMUTABLE|STABLE|VOLATILE
             RETURN expr;  |  AS $$ SELECT .. $$      named args: f(1, b => 2)
             BQ: CREATE TEMP FUNCTION f(x T) AS (expr)   LANGUAGE js AS r""" .. """
PL/pgSQL     DECLARE v t; BEGIN SELECT .. INTO v ..; IF .. ELSIF .. ELSE .. END IF;
             FOR i IN 1..n LOOP .. END LOOP;  FOR r IN SELECT .. LOOP .. END LOOP;  EXIT WHEN ..; END
             DO $$ .. $$ (anonymous block)    GET DIAGNOSTICS n = ROW_COUNT    FOUND
TABLE FUNC   RETURNS TABLE (c1 t1, ..) | RETURNS SETOF tbl    RETURN QUERY .. / RETURN NEXT
             BQ: CREATE TABLE FUNCTION ds.f(p T) AS SELECT ..
PROCEDURE    CREATE PROCEDURE p(INOUT n int DEFAULT 0) .. COMMIT allowed;  CALL p();
SCRIPT [BQ]  DECLARE x T DEFAULT ..; SET x = ..; IF/ELSEIF/END IF; LOOP/WHILE/FOR .. IN (query) DO .. END FOR
             BEGIN .. EXCEPTION WHEN ERROR THEN .. @@error.message .. END;   @@row_count
DYNAMIC      PG: EXECUTE format('.. %I .. $1', ident) INTO v USING val     %I ident  %L literal
             BQ: EXECUTE IMMEDIATE sql USING val AS name    (allow-list identifiers)
TRIGGER      CREATE TRIGGER t BEFORE|AFTER|INSTEAD OF INSERT|UPDATE [OF col]|DELETE ON tbl
             FOR EACH ROW|STATEMENT [WHEN (cond)] EXECUTE FUNCTION f();   NEW/OLD, TG_OP; RETURN NEW|NULL
EVENT TRIG   CREATE EVENT TRIGGER e ON ddl_command_end EXECUTE FUNCTION f()  pg_event_trigger_ddl_commands()
CURSOR       BEGIN; DECLARE c CURSOR FOR ..; FETCH n FROM c; CLOSE c; COMMIT;   WITH HOLD
ERRORS       RAISE NOTICE|WARNING|EXCEPTION 'msg %', v USING ERRCODE = .., HINT = ..
             ASSERT cond, 'msg'    EXCEPTION WHEN unique_violation THEN .. GET STACKED DIAGNOSTICS
             BQ: RAISE USING MESSAGE = ..; ASSERT cond AS 'msg'
```

---

### Sources

- PostgreSQL 19 documentation: `CREATE VIEW` (updatable views, `WITH CHECK OPTION`), Materialized Views, `CREATE FUNCTION` (volatility, SQL-standard bodies), PL/pgSQL (structure, control structures, dynamic commands, cursors, errors and messages, trapping errors, trigger functions, event trigger functions), `CREATE PROCEDURE` / `CALL` and transaction management, `CREATE TRIGGER`, `CREATE EVENT TRIGGER`, The Rule System.
- BigQuery GoogleSQL reference: Views and materialized views, User-defined functions (SQL and JavaScript), Table functions, Procedural language (scripting, `EXECUTE IMMEDIATE`, `RAISE`, `ASSERT`, exception handling), Stored procedures.
- All PostgreSQL outputs and error messages above were produced by running the examples on PostgreSQL 19.0 (PGlite 0.6.1).
