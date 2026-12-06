# SQL Data Definition (DDL): A Hands-On Tutorial

Every PostgreSQL example here was run on **PostgreSQL 19.0** (PGlite 0.6.1) against the sample database in `seed/seed_postgres.sql`, and the outputs shown are real. BigQuery examples (marked **BigQuery**) were **not run**: they follow the GoogleSQL reference and were syntax-checked with SQLGlot. In result tables, `NULL` means SQL NULL.

**Contents**

1. The mental model
2. `CREATE`, `ALTER`, `DROP`, `TRUNCATE`, `RENAME`
3. `CREATE TABLE AS`, `CREATE OR REPLACE`, `IF [NOT] EXISTS`
4. Temporary and unlogged tables
5. Identity columns, sequences, and `serial`
6. Defaults and generated columns
7. Constraints: `NOT NULL`, `UNIQUE`, `PRIMARY KEY`, `FOREIGN KEY`, `CHECK`
8. Exclusion constraints and deferrable constraints
9. Temporal keys: `WITHOUT OVERLAPS`
10. Common mistakes
11. Exercises
12. Cheat sheet

---

## 1. The mental model

**DDL** (data definition language) creates and changes the **structure** of the database: tables, columns, types, constraints, indexes, views. DML (chapter 12) changes the **rows**.

```
 CREATE TABLE ──► table exists, empty ──► ALTER TABLE (add/drop/rename columns, constraints)
                                     └──► DROP TABLE (gone, with its data)
 constraints = rules the database enforces on every INSERT/UPDATE/DELETE, forever
```

Constraints are the most valuable part of DDL. They turn "we assume emails are unique" into "emails **are** unique". A rule enforced by the database cannot be broken by a buggy script, a second application, or a hurried manual fix.

In PostgreSQL, DDL is **transactional**: a `CREATE` or `ALTER` inside a transaction can be rolled back (chapter 15). Most databases, BigQuery included, cannot do that.

---

## 2. `CREATE`, `ALTER`, `DROP`, `TRUNCATE`, `RENAME`

```sql
CREATE TABLE suppliers (
    supplier_id  integer PRIMARY KEY,
    name         text NOT NULL,
    country      text
);
INSERT INTO suppliers VALUES (1, 'Acme', 'UK'), (2, 'Globex', 'India');
SELECT * FROM suppliers;
```
```
INSERT 0 2

 supplier_id |  name  | country
-------------+--------+---------
           1 | Acme   | UK
           2 | Globex | India
(2 rows)
```

`ALTER TABLE` changes the structure in place:

```sql
ALTER TABLE suppliers ADD COLUMN rating numeric(2,1);
ALTER TABLE suppliers ALTER COLUMN rating SET DEFAULT 3.0;
ALTER TABLE suppliers RENAME COLUMN country TO country_code;
ALTER TABLE suppliers ALTER COLUMN country_code TYPE char(2) USING left(country_code, 2);
SELECT * FROM suppliers;
```
```
 supplier_id |  name  | country_code | rating
-------------+--------+--------------+--------
           1 | Acme   | UK           |   NULL
           2 | Globex | In           |   NULL
(2 rows)
```

- Adding a column with a constant default is instant in PostgreSQL 11+. Existing rows show the default without being rewritten. But `SET DEFAULT` after `ADD COLUMN` affects only **future** rows, which is why `rating` is NULL above.
- `ALTER COLUMN ... TYPE ... USING expr` converts existing values with an expression. It rewrites the table and takes a strong lock.

```sql
ALTER TABLE suppliers DROP COLUMN rating;
ALTER TABLE suppliers RENAME TO vendors;
SELECT column_name, data_type FROM information_schema.columns WHERE table_name = 'vendors' ORDER BY ordinal_position;
```
```
 column_name  | data_type
--------------+-----------
 supplier_id  | integer
 name         | text
 country_code | character
(3 rows)
```

`TRUNCATE` empties a table instantly, without scanning rows. `DROP` removes the table itself:

```sql
TRUNCATE vendors;
SELECT count(*) FROM vendors;
DROP TABLE vendors;
```
```
 count
-------
     0
(1 row)
```

A table that other objects depend on cannot be dropped without `CASCADE`. Here `orders` references `customers` through a foreign key:

```sql error
DROP TABLE customers;
```
```
ERROR:  cannot drop table customers because other objects depend on it
DETAIL:  constraint orders_customer_id_fkey on table orders depends on table customers
constraint events_user_id_fkey on table events depends on table customers
HINT:  Use DROP ... CASCADE to drop the dependent objects too.
```

`DROP ... CASCADE` drops the dependent objects as well (here it would drop the foreign key constraints on `orders` and `events`, not those tables). Read the `NOTICE` it prints before running it in production.

BigQuery supports `CREATE`, `ALTER TABLE ... ADD COLUMN / DROP COLUMN / RENAME COLUMN / SET OPTIONS`, `DROP`, and `TRUNCATE TABLE`. Column type changes are limited to widening (for example `INT64` → `NUMERIC`), and BigQuery DDL is not transactional.

---

## 3. `CREATE TABLE AS`, `CREATE OR REPLACE`, `IF [NOT] EXISTS`

`CREATE TABLE ... AS SELECT` (CTAS) creates a table from a query result. It copies the column names and types, but **no constraints, defaults, or indexes**:

```sql
CREATE TABLE customer_summary AS
SELECT c.customer_id, c.name, count(o.order_id) AS n_orders
FROM customers AS c LEFT JOIN orders AS o USING (customer_id)
GROUP BY c.customer_id, c.name;

SELECT * FROM customer_summary ORDER BY customer_id LIMIT 3;
SELECT count(*) AS n_constraints FROM information_schema.table_constraints WHERE table_name = 'customer_summary';
```
```
 customer_id |    name    | n_orders
-------------+------------+----------
           1 | Asha Rao   |        3
           2 | Ben Carter |        3
           3 | Chen Wei   |        2
(3 rows)

 n_constraints
---------------
             0
(1 row)
```

`CREATE TABLE ... (LIKE other INCLUDING ALL)` copies a table's structure **with** defaults, constraints and indexes, but no rows.

`IF NOT EXISTS` and `IF EXISTS` make scripts re-runnable. They turn errors into notices:

```sql
CREATE TABLE IF NOT EXISTS customer_summary (x int);
DROP TABLE IF EXISTS no_such_table;
```
```
NOTICE:  relation "customer_summary" already exists, skipping

NOTICE:  table "no_such_table" does not exist, skipping
```

PostgreSQL has `CREATE OR REPLACE` for **views, functions and procedures**, but not for tables. BigQuery has `CREATE OR REPLACE TABLE`, which atomically swaps the table's contents and schema and is the standard way to rebuild a table:

```bigquery
CREATE OR REPLACE TABLE shop.customer_summary AS
SELECT c.customer_id, c.name, COUNT(o.order_id) AS n_orders
FROM shop.customers AS c LEFT JOIN shop.orders AS o USING (customer_id)
GROUP BY c.customer_id, c.name;
```

`IF NOT EXISTS` checks only the **name**. It does not compare definitions, so an old table with a different structure is silently kept.

---

## 4. Temporary and unlogged tables

A **temporary table** exists only for your session, and other sessions cannot see it. It is dropped when the session ends (or at commit, with `ON COMMIT DROP`):

```sql
CREATE TEMP TABLE scratch (k int, v text);
INSERT INTO scratch VALUES (1, 'a');
SELECT schemaname, tablename FROM pg_tables WHERE tablename = 'scratch';
```
```
INSERT 0 1

 schemaname | tablename
------------+-----------
 pg_temp_0  | scratch
(1 row)
```

Temp tables live in a private `pg_temp_N` schema that comes first in the search path, so a temp table **hides** a permanent table with the same name.

An **unlogged table** is permanent and shared, but skips the write-ahead log. Writes are much faster, but after a crash the table is **emptied**, and it is not replicated. Use it for staging data you can reload:

```sql
CREATE UNLOGGED TABLE staging_events (LIKE events);
SELECT relname, relpersistence FROM pg_class WHERE relname IN ('staging_events', 'events', 'scratch') ORDER BY relname;
```
```
    relname     | relpersistence
----------------+----------------
 events         | p
 scratch        | t
 staging_events | u
(3 rows)
```

`relpersistence` is `p` for permanent, `u` for unlogged and `t` for temporary.

BigQuery has temporary tables inside multi-statement scripts and sessions (`CREATE TEMP TABLE`). They live until the script or session ends. For anything else, use regular tables with an expiration time (Part 2).

---

## 5. Identity columns, sequences, and `serial`

An **identity column** gets its values automatically from a sequence. It is the SQL-standard way to make surrogate keys, and it is preferred over the older `serial`:

```sql
CREATE TABLE tickets (
    ticket_id  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    subject    text NOT NULL
);
INSERT INTO tickets (subject) VALUES ('Login fails'), ('Refund request') RETURNING ticket_id, subject;
```
```
 ticket_id |    subject
-----------+----------------
         1 | Login fails
         2 | Refund request
(2 rows)

INSERT 0 2
```

`GENERATED ALWAYS` rejects explicit values, which protects the sequence from being bypassed. `GENERATED BY DEFAULT` accepts them:

```sql error
INSERT INTO tickets (ticket_id, subject) VALUES (100, 'Manual id');
```
```
ERROR:  cannot insert a non-DEFAULT value into column "ticket_id"
DETAIL:  Column "ticket_id" is an identity column defined as GENERATED ALWAYS.
HINT:  Use OVERRIDING SYSTEM VALUE to override.
```

```sql
INSERT INTO tickets (ticket_id, subject) OVERRIDING SYSTEM VALUE VALUES (100, 'Imported id');
SELECT * FROM tickets ORDER BY ticket_id;
```
```
INSERT 0 1

 ticket_id |    subject
-----------+----------------
         1 | Login fails
         2 | Refund request
       100 | Imported id
(3 rows)
```

A **sequence** is a separate object that hands out increasing numbers. You can use one directly:

```sql
CREATE SEQUENCE invoice_no START 1000 INCREMENT 10;
SELECT nextval('invoice_no') AS first, nextval('invoice_no') AS second, currval('invoice_no') AS current;
```
```
 first | second | current
-------+--------+---------
  1000 |   1010 |    1010
(1 row)
```

Sequences are **not transactional** and **not gap-free**. A rolled-back insert still uses up its number, and so does a crash. Never use them where gapless numbering is a legal requirement (such as invoice numbers in some countries). Use a counter row updated in the same transaction instead.

`serial` / `bigserial` are older shorthand for "integer column + sequence + default". They still work, but identity columns have cleaner permission and ownership rules.

BigQuery has no sequences or identity columns. Generate keys with `GENERATE_UUID()`, a hash of natural keys (`FARM_FINGERPRINT`), or `ROW_NUMBER()` plus the current maximum during a batch load.

---

## 6. Defaults and generated columns

A **default** is used when an `INSERT` does not provide a value:

```sql
CREATE TABLE notes (
    note_id     int GENERATED ALWAYS AS IDENTITY,
    body        text NOT NULL,
    status      text NOT NULL DEFAULT 'draft',
    created_at  timestamptz NOT NULL DEFAULT now()
);
INSERT INTO notes (body) VALUES ('first');
INSERT INTO notes (body, status) VALUES ('second', DEFAULT);
SELECT note_id, body, status, created_at IS NOT NULL AS has_timestamp FROM notes;
```
```
INSERT 0 1

INSERT 0 1

 note_id |  body  | status | has_timestamp
---------+--------+--------+---------------
       1 | first  | draft  | t
       2 | second | draft  | t
(2 rows)
```

A **generated column** is computed from other columns of the same row. You cannot write it directly:

- `STORED`: computed on write and saved on disk. It can be indexed.
- `VIRTUAL`: computed when read, so it takes no space. It is the **default since PostgreSQL 18**.

```sql
CREATE TABLE lines (
    qty         int NOT NULL,
    unit_price  numeric(10,2) NOT NULL,
    line_total  numeric(12,2) GENERATED ALWAYS AS (qty * unit_price) STORED,
    is_bulk     boolean GENERATED ALWAYS AS (qty >= 10)            -- VIRTUAL by default
);
INSERT INTO lines (qty, unit_price) VALUES (3, 4.75), (10, 4.75);
SELECT * FROM lines;
SELECT attname, attgenerated FROM pg_attribute WHERE attrelid = 'lines'::regclass AND attgenerated <> '';
```
```
INSERT 0 2

 qty | unit_price | line_total | is_bulk
-----+------------+------------+---------
   3 |       4.75 |      14.25 | f
  10 |       4.75 |      47.50 | t
(2 rows)

  attname   | attgenerated
------------+--------------
 line_total | s
 is_bulk    | v
(2 rows)
```

`attgenerated` is `s` for stored and `v` for virtual. Generated columns can only use immutable expressions and columns of the same row: no `now()`, no subqueries, no other tables.

```sql error
INSERT INTO lines (qty, unit_price, line_total) VALUES (1, 1, 999);
```
```
ERROR:  cannot insert a non-DEFAULT value into column "line_total"
DETAIL:  Column "line_total" is a generated column.
```

BigQuery has column `DEFAULT` values (including `CURRENT_TIMESTAMP()`), but no generated columns. Compute such values in views or at load time.

---

## 7. Constraints: `NOT NULL`, `UNIQUE`, `PRIMARY KEY`, `FOREIGN KEY`, `CHECK`

```sql
CREATE TABLE accounts (
    account_id  int PRIMARY KEY,
    email       text NOT NULL UNIQUE,
    plan        text NOT NULL CHECK (plan IN ('free', 'pro', 'team')),
    seats       int  NOT NULL DEFAULT 1,
    referrer_id int REFERENCES accounts (account_id) ON DELETE SET NULL,
    CONSTRAINT seats_positive CHECK (seats > 0),
    CONSTRAINT team_has_seats CHECK (plan <> 'team' OR seats >= 3)
);
INSERT INTO accounts VALUES (1, 'a@x.com', 'free', 1, NULL), (2, 'b@x.com', 'team', 5, 1);
```
```
INSERT 0 2
```

Each violation produces a clear error that names the constraint. That is a good reason to **name** your constraints:

```sql error
INSERT INTO accounts VALUES (3, 'a@x.com', 'pro', 1, NULL);
```
```
ERROR:  duplicate key value violates unique constraint "accounts_email_key"
DETAIL:  Key (email)=(a@x.com) already exists.
```

```sql error
INSERT INTO accounts VALUES (3, 'c@x.com', 'team', 2, NULL);
```
```
ERROR:  new row for relation "accounts" violates check constraint "team_has_seats"
DETAIL:  Failing row contains (3, c@x.com, team, 2, null).
```

```sql error
INSERT INTO accounts VALUES (3, 'c@x.com', 'pro', 1, 99);
```
```
ERROR:  insert or update on table "accounts" violates foreign key constraint "accounts_referrer_id_fkey"
DETAIL:  Key (referrer_id)=(99) is not present in table "accounts".
```

```sql error
INSERT INTO accounts VALUES (3, NULL, 'pro', 1, NULL);
```
```
ERROR:  null value in column "email" of relation "accounts" violates not-null constraint
DETAIL:  Failing row contains (3, null, pro, 1, null).
```

### 7.1 `UNIQUE` and NULLs

By default, NULLs are **distinct** from each other, so a `UNIQUE` column accepts many NULLs. PostgreSQL 15+ can treat them as equal with `NULLS NOT DISTINCT`:

```sql
CREATE TABLE u1 (code text UNIQUE);
INSERT INTO u1 VALUES (NULL), (NULL);
SELECT count(*) AS nulls_accepted FROM u1;
```
```
INSERT 0 2

 nulls_accepted
----------------
              2
(1 row)
```

```sql error
CREATE TABLE u2 (code text UNIQUE NULLS NOT DISTINCT);
INSERT INTO u2 VALUES (NULL), (NULL);
```
```
ERROR:  duplicate key value violates unique constraint "u2_code_key"
DETAIL:  Key (code)=(null) already exists.
```

### 7.2 Foreign key actions

`ON DELETE` / `ON UPDATE` decide what happens to child rows when the parent changes:

| Action | Effect |
|---|---|
| `NO ACTION` / `RESTRICT` (default) | refuse the change |
| `CASCADE` | delete or update the children too |
| `SET NULL` / `SET DEFAULT` | clear the reference |

```sql
DELETE FROM accounts WHERE account_id = 1;
SELECT account_id, referrer_id FROM accounts;
```
```
DELETE 1

 account_id | referrer_id
------------+-------------
          2 |        NULL
(1 row)
```

Account 2's `referrer_id` became NULL (`ON DELETE SET NULL`). PostgreSQL does **not** index foreign key columns automatically. Index them yourself, or deletes on the parent table scan the whole child table (chapter 16).

### 7.3 Adding constraints to existing tables

Adding a constraint checks every existing row. On a big table, add it as `NOT VALID` (new rows are checked immediately), and then `VALIDATE` later with a weaker lock:

```sql
CREATE TABLE big_orders AS SELECT * FROM orders;
ALTER TABLE big_orders ADD CONSTRAINT status_known
    CHECK (status IN ('pending', 'shipped', 'delivered', 'cancelled')) NOT VALID;
ALTER TABLE big_orders VALIDATE CONSTRAINT status_known;
SELECT conname, convalidated FROM pg_constraint WHERE conrelid = 'big_orders'::regclass;
```
```
   conname    | convalidated
--------------+--------------
 status_known | t
(1 row)
```

### 7.4 BigQuery: keys are declared, not enforced

BigQuery accepts `PRIMARY KEY` and `FOREIGN KEY` only as `NOT ENFORCED`. The optimiser uses them as hints, for example to eliminate joins, but **duplicates and orphans are not rejected**. Only `NOT NULL` (the `REQUIRED` mode) is enforced. Data-quality checks (chapter 21) have to do the rest:

```bigquery
CREATE TABLE shop.accounts (
  account_id INT64 NOT NULL,
  email STRING NOT NULL,
  PRIMARY KEY (account_id) NOT ENFORCED
);
-- both rows are accepted: the key is not enforced
INSERT INTO shop.accounts VALUES (1, 'a@x.com'), (1, 'dup@x.com');
```

---

## 8. Exclusion constraints and deferrable constraints

### 8.1 Exclusion constraints

`UNIQUE` says "no two rows are **equal**". An **exclusion constraint** says "no two rows **conflict** under these operators". The classic example is room bookings that must not overlap. It needs a GiST index, and the `btree_gist` extension for the `=` part:

```sql
CREATE EXTENSION IF NOT EXISTS btree_gist;
CREATE TABLE bookings (
    room     text NOT NULL,
    during   tstzrange NOT NULL,
    EXCLUDE USING gist (room WITH =, during WITH &&)
);
INSERT INTO bookings VALUES ('A', '[2024-05-18 09:00, 2024-05-18 10:00)'),
                            ('A', '[2024-05-18 10:00, 2024-05-18 11:00)'),
                            ('B', '[2024-05-18 09:30, 2024-05-18 10:30)');
SELECT room, during FROM bookings ORDER BY room, during;
```
```
INSERT 0 3

 room |                       during
------+-----------------------------------------------------
 A    | ["2024-05-18 09:00:00+00","2024-05-18 10:00:00+00")
 A    | ["2024-05-18 10:00:00+00","2024-05-18 11:00:00+00")
 B    | ["2024-05-18 09:30:00+00","2024-05-18 10:30:00+00")
(3 rows)
```

The half-open ranges `[9, 10)` and `[10, 11)` touch but do not overlap, so they are allowed. A real overlap is rejected:

```sql error
INSERT INTO bookings VALUES ('A', '[2024-05-18 09:30, 2024-05-18 09:45)');
```
```
ERROR:  conflicting key value violates exclusion constraint "bookings_room_during_excl"
DETAIL:  Key (room, during)=(A, ["2024-05-18 09:30:00+00","2024-05-18 09:45:00+00")) conflicts with existing key (room, during)=(A, ["2024-05-18 09:00:00+00","2024-05-18 10:00:00+00")).
```

### 8.2 Deferrable constraints

Normally, constraints are checked **after each statement**. A `DEFERRABLE INITIALLY DEFERRED` constraint is checked at **commit** instead. That allows intermediate states that break the rule, such as swapping two unique positions:

```sql
CREATE TABLE playlist (song text PRIMARY KEY, position int UNIQUE DEFERRABLE INITIALLY IMMEDIATE);
INSERT INTO playlist VALUES ('Intro', 1), ('Outro', 2);

BEGIN;
SET CONSTRAINTS ALL DEFERRED;
UPDATE playlist SET position = 2 WHERE song = 'Intro';   -- duplicate 2 here, allowed for now
UPDATE playlist SET position = 1 WHERE song = 'Outro';
COMMIT;
SELECT * FROM playlist ORDER BY position;
```
```
INSERT 0 2

UPDATE 1

UPDATE 1

COMMIT

 song  | position
-------+----------
 Outro |        1
 Intro |        2
(2 rows)
```

Deferrable foreign keys also let you insert parent and child rows in either order within a transaction, and load tables with circular references.

---

## 9. Temporal keys: `WITHOUT OVERLAPS`

PostgreSQL 18 added **temporal primary and unique keys**. The last column of the key is a range, and `WITHOUT OVERLAPS` means the same entity cannot have two rows whose periods overlap. It is a built-in version of the exclusion constraint above, designed for history tables. Like the exclusion constraint, it needs `btree_gist` for the non-range key columns:

```sql
CREATE EXTENSION IF NOT EXISTS btree_gist;
CREATE TABLE product_prices (
    product_id  int NOT NULL,
    valid       daterange NOT NULL,
    price       numeric(10,2) NOT NULL,
    PRIMARY KEY (product_id, valid WITHOUT OVERLAPS)
);
INSERT INTO product_prices VALUES
    (1, '[2024-01-01, 2024-06-01)', 1299.00),
    (1, '[2024-06-01,)',            1249.00),
    (3, '[2024-01-01,)',              45.00);

SELECT product_id, price FROM product_prices
WHERE product_id = 1 AND valid @> date '2024-06-12';
```
```
NOTICE:  extension "btree_gist" already exists, skipping

INSERT 0 3

 product_id |  price
------------+---------
          1 | 1249.00
(1 row)
```

The query answered "what was the price on 12 June?". An overlapping period for the same product is rejected:

```sql error
INSERT INTO product_prices VALUES (1, '[2024-05-15, 2024-07-01)', 999.00);
```
```
ERROR:  conflicting key value violates exclusion constraint "product_prices_pkey"
DETAIL:  Key (product_id, valid)=(1, [2024-05-15,2024-07-01)) conflicts with existing key (product_id, valid)=(1, [2024-01-01,2024-06-01)).
```

A **temporal foreign key** (`FOREIGN KEY (product_id, PERIOD valid) REFERENCES product_prices (product_id, PERIOD valid)`) requires the referenced row to cover the child's whole period. Slowly changing dimensions (chapter 13) map directly onto this feature.

---

## 10. Common mistakes

| # | Mistake | What happens | Fix |
|---|---|---|---|
| 1 | Relying on the application to keep data valid | duplicates, orphans, bad values | constraints in the database |
| 2 | `CREATE TABLE AS` expecting constraints | none copied | add constraints, or `LIKE ... INCLUDING ALL` |
| 3 | `ALTER COLUMN SET DEFAULT` expecting old rows to change | only future rows | `UPDATE` existing rows |
| 4 | Expecting sequences to be gap-free | gaps after rollbacks | accept gaps, or use a counter row |
| 5 | `serial` in new code | messy ownership/permissions | `GENERATED ... AS IDENTITY` |
| 6 | `UNIQUE` on a nullable column, expecting one NULL max | many NULLs allowed | `NULLS NOT DISTINCT` [PG 15+] |
| 7 | Unindexed foreign key columns | slow parent deletes, lock contention | index the FK column |
| 8 | Adding a validated constraint to a huge table at peak time | long blocking scan | `NOT VALID`, then `VALIDATE` |
| 9 | Trusting BigQuery primary keys | duplicates accepted silently | dedupe in `MERGE`, test with queries |
| 10 | Overlap checks in application code | race conditions | exclusion constraint / `WITHOUT OVERLAPS` |
| 11 | `DROP ... CASCADE` without reading what cascades | dependent objects silently dropped | run without `CASCADE` first, read the error |
| 12 | Closed ranges `[a, b]` for periods | adjacent periods "overlap" | half-open `[a, b)` |

---

## 11. Exercises

1. **Create.** Create `reviews (review_id identity, product_id FK → products, customer_id FK → customers, rating 1–5, body, created_at default now())` with named constraints. Insert two valid rows and three rows that each violate a different constraint.
2. **Alter.** Add a `verified boolean NOT NULL DEFAULT false` column to `reviews`. Rename `body` to `review_text`. Change `rating` to `smallint`.
3. **CTAS.** Create `product_revenue` from a query, then add a primary key and a `CHECK (revenue >= 0)` to it.
4. **Identity.** Show that `GENERATED ALWAYS` rejects an explicit ID and `GENERATED BY DEFAULT` accepts it. Then show the sequence gap after a rolled-back insert.
5. **Generated.** Add a stored generated column `email_domain` to a copy of `customers`, and a virtual one `name_upper`. Query both.
6. **UNIQUE NULLs.** Create a table where at most one row may have `is_primary = true` per customer. (Hint: a partial unique index, chapter 16, or `UNIQUE NULLS NOT DISTINCT` on a nullable column.)
7. **FK actions.** Build `parent` / `child` tables and demonstrate `CASCADE`, `SET NULL` and `RESTRICT` with deletes.
8. **Exclusion.** Prevent the same employee from having overlapping shifts in a `shifts (emp_id, during tstzrange)` table.
9. **Deferrable.** Create two tables that reference each other (`a.b_id → b`, `b.a_id → a`) with deferrable foreign keys, and insert one row into each in a single transaction.
10. **Temporal.** Create `employee_salaries (emp_id, valid daterange, salary, PRIMARY KEY (emp_id, valid WITHOUT OVERLAPS))`. Record a raise for Tom on 2024-04-01 and query his salary on two dates.

---

## 12. Cheat sheet

```
CREATE      CREATE TABLE t (col type [constraints], ..., [table constraints])
            CREATE TABLE t AS SELECT ...   (no constraints/defaults/indexes)
            CREATE TABLE t (LIKE src INCLUDING ALL)   IF NOT EXISTS (checks the name only)
            PG: CREATE OR REPLACE for views/functions    BQ: CREATE OR REPLACE TABLE
ALTER       ADD COLUMN c type [DEFAULT ..]   DROP COLUMN   RENAME COLUMN a TO b   RENAME TO
            ALTER COLUMN c TYPE t USING expr   SET/DROP DEFAULT   SET/DROP NOT NULL
DROP        DROP TABLE [IF EXISTS] t [CASCADE]    TRUNCATE t (fast, all rows)
TEMP        CREATE TEMP TABLE (session; hides same-name tables)   UNLOGGED (fast, emptied on crash)
IDENTITY    id bigint GENERATED ALWAYS | BY DEFAULT AS IDENTITY    OVERRIDING SYSTEM VALUE
SEQUENCE    nextval('s') currval('s') setval('s', n)   not transactional, gaps are normal
DEFAULT     col type DEFAULT expr   INSERT .. VALUES (DEFAULT)
GENERATED   col type GENERATED ALWAYS AS (expr) [STORED | VIRTUAL]   (VIRTUAL default since PG 18)
CONSTRAINTS NOT NULL | UNIQUE [NULLS NOT DISTINCT] | PRIMARY KEY | CHECK (expr)
            REFERENCES t (c) ON DELETE CASCADE | SET NULL | RESTRICT     CONSTRAINT name ...
            ADD CONSTRAINT .. NOT VALID; VALIDATE CONSTRAINT ..   (big tables)
            index your FK columns yourself
EXCLUDE     EXCLUDE USING gist (room WITH =, during WITH &&)   (btree_gist for =)
DEFERRABLE  UNIQUE/FK .. DEFERRABLE INITIALLY DEFERRED | IMMEDIATE    SET CONSTRAINTS ALL DEFERRED
TEMPORAL    PRIMARY KEY (id, valid WITHOUT OVERLAPS)   FOREIGN KEY (id, PERIOD valid) REFERENCES ..  [PG 18+]
BIGQUERY    PRIMARY KEY / FOREIGN KEY .. NOT ENFORCED (hints only); NOT NULL enforced; DEFAULT ok;
            no sequences/identity/generated/CHECK; DDL not transactional
```

---

### Sources

- PostgreSQL 19 documentation: Data Definition (table basics, default values, generated columns, constraints, modifying tables), `CREATE TABLE` (identity, `LIKE`, `EXCLUDE`, `DEFERRABLE`, `WITHOUT OVERLAPS`, `PERIOD`), `CREATE SEQUENCE`, `ALTER TABLE` (`NOT VALID`, `VALIDATE CONSTRAINT`), `btree_gist`.
- PostgreSQL 18 release notes (virtual generated columns as the default, temporal constraints).
- BigQuery GoogleSQL reference: Data definition language statements, Table constraints (`NOT ENFORCED`), Default column values.
- All PostgreSQL outputs and error messages above were produced by running the examples on PostgreSQL 19.0 (PGlite 0.6.1).
