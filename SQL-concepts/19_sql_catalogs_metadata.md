# SQL Catalogs & Metadata: A Hands-On Tutorial

Every PostgreSQL example here was run on **PostgreSQL 19.0** (PGlite 0.6.1) against the sample database in `seed/seed_postgres.sql`, and the outputs shown are real. BigQuery examples (marked **BigQuery**) were **not run**: they follow the GoogleSQL reference and were syntax-checked with SQLGlot. In result tables, `NULL` means SQL NULL.

**Contents**

1. The mental model
2. `INFORMATION_SCHEMA`: tables and columns
3. `INFORMATION_SCHEMA`: constraints and keys
4. `pg_catalog`: classes, attributes, namespaces
5. Object identifiers and `regclass`
6. Indexes, constraints and definitions
7. Sizes and row estimates
8. Dependencies
9. Comments as documentation
10. Settings and server information
11. BigQuery `INFORMATION_SCHEMA`
12. Common mistakes
13. Exercises
14. Cheat sheet

---

## 1. The mental model

A database describes itself **in tables**. Everything you create (tables, columns, constraints, indexes, functions, roles) is recorded as rows in the **catalog**, and you query it with ordinary SQL.

There are two layers:

| Layer | What it is | Portable? | Detail |
|---|---|---|---|
| `information_schema` | SQL-standard **views** | yes: PostgreSQL, BigQuery, MySQL, SQL Server and others have it | standard concepts only |
| `pg_catalog` | PostgreSQL's real **system tables** | no | everything: indexes, storage, statistics, dependencies, internals |

Use `information_schema` for portable scripts (such as "list every column of type `text`"). Use `pg_catalog` when you need PostgreSQL-specific detail, such as index definitions or sizes. psql's `\d` commands are just queries on `pg_catalog`. Run psql with `-E` to see them.

Uses of catalog queries:

- documentation and data dictionaries;
- generated SQL (for example `GRANT` or `ANALYZE` for every table);
- schema checks in tests and CI (chapter 21): every table has a primary key, every foreign key has an index;
- tooling: migration diffing, lineage, and the column lists of BI tools.

---

## 2. `INFORMATION_SCHEMA`: tables and columns

```sql
SELECT table_name, table_type
FROM information_schema.tables
WHERE table_schema = 'public'
ORDER BY table_name;
```
```
 table_name  | table_type
-------------+------------
 customers   | BASE TABLE
 employees   | BASE TABLE
 events      | BASE TABLE
 order_items | BASE TABLE
 orders      | BASE TABLE
 products    | BASE TABLE
(6 rows)
```

```sql
SELECT column_name, data_type, is_nullable, column_default,
       numeric_precision, numeric_scale
FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'products'
ORDER BY ordinal_position;
```
```
 column_name | data_type | is_nullable | column_default | numeric_precision | numeric_scale
-------------+-----------+-------------+----------------+-------------------+---------------
 product_id  | integer   | NO          | NULL           |                32 |             0
 name        | text      | NO          | NULL           |              NULL |          NULL
 category    | text      | NO          | NULL           |              NULL |          NULL
 price       | numeric   | NO          | NULL           |                10 |             2
 tags        | ARRAY     | YES         | NULL           |              NULL |          NULL
(5 rows)
```

`data_type` is the standard name. Arrays show as `ARRAY`, and the element type is in `udt_name` (`_text` means `text[]`, by PostgreSQL's naming convention for array types).

Catalog queries can answer questions **across** the schema. Every nullable column in the database, and every table with a `date` column:

```sql
SELECT table_name, string_agg(column_name, ', ' ORDER BY ordinal_position) AS nullable_columns
FROM information_schema.columns
WHERE table_schema = 'public' AND is_nullable = 'YES'
GROUP BY table_name
ORDER BY table_name;
```
```
 table_name |     nullable_columns
------------+--------------------------
 customers  | email, city, referred_by
 employees  | manager_id
 events     | props
 orders     | customer_id
 products   | tags
(5 rows)
```

```sql
SELECT table_name, column_name
FROM information_schema.columns
WHERE table_schema = 'public' AND data_type IN ('date', 'timestamp with time zone')
ORDER BY table_name, column_name;
```
```
 table_name | column_name
------------+-------------
 customers  | signup_date
 employees  | hire_date
 events     | event_time
 orders     | order_date
(4 rows)
```

Other useful views: `views` (with `view_definition`), `routines` and `parameters` (functions and procedures), `schemata`, `sequences`, and the privilege views from chapter 18.

`information_schema` shows only objects **you have some privilege on**. A role with no access to a table does not see it there, which can be confusing when you debug as a restricted user.

---

## 3. `INFORMATION_SCHEMA`: constraints and keys

```sql
SELECT tc.table_name, tc.constraint_name, tc.constraint_type,
       string_agg(kcu.column_name, ', ' ORDER BY kcu.ordinal_position) AS columns
FROM information_schema.table_constraints AS tc
JOIN information_schema.key_column_usage AS kcu
  ON kcu.constraint_schema = tc.constraint_schema AND kcu.constraint_name = tc.constraint_name
WHERE tc.table_schema = 'public'
GROUP BY tc.table_name, tc.constraint_name, tc.constraint_type
ORDER BY tc.table_name, tc.constraint_type DESC, tc.constraint_name;
```
```
 table_name  |       constraint_name       | constraint_type |       columns
-------------+-----------------------------+-----------------+----------------------
 customers   | customers_pkey              | PRIMARY KEY     | customer_id
 customers   | customers_referred_by_fkey  | FOREIGN KEY     | referred_by
 employees   | employees_pkey              | PRIMARY KEY     | emp_id
 employees   | employees_manager_id_fkey   | FOREIGN KEY     | manager_id
 events      | events_pkey                 | PRIMARY KEY     | event_id
 events      | events_user_id_fkey         | FOREIGN KEY     | user_id
 order_items | order_items_pkey            | PRIMARY KEY     | order_id, product_id
 order_items | order_items_order_id_fkey   | FOREIGN KEY     | order_id
 order_items | order_items_product_id_fkey | FOREIGN KEY     | product_id
 orders      | orders_pkey                 | PRIMARY KEY     | order_id
 orders      | orders_customer_id_fkey     | FOREIGN KEY     | customer_id
 products    | products_pkey               | PRIMARY KEY     | product_id
(12 rows)
```

To see where each foreign key points, join `referential_constraints` to the key columns of the referenced unique constraint:

```sql
SELECT kcu.table_name || '.' || kcu.column_name AS foreign_key,
       ccu.table_name || '.' || ccu.column_name AS references_column,
       rc.delete_rule
FROM information_schema.referential_constraints AS rc
JOIN information_schema.key_column_usage AS kcu
  ON kcu.constraint_schema = rc.constraint_schema AND kcu.constraint_name = rc.constraint_name
JOIN information_schema.key_column_usage AS ccu
  ON ccu.constraint_schema = rc.unique_constraint_schema AND ccu.constraint_name = rc.unique_constraint_name
 AND ccu.ordinal_position = kcu.position_in_unique_constraint
WHERE kcu.table_schema = 'public'
ORDER BY foreign_key;
```
```
      foreign_key       |   references_column   | delete_rule
------------------------+-----------------------+-------------
 customers.referred_by  | customers.customer_id | NO ACTION
 employees.manager_id   | employees.emp_id      | NO ACTION
 events.user_id         | customers.customer_id | NO ACTION
 order_items.order_id   | orders.order_id       | NO ACTION
 order_items.product_id | products.product_id   | NO ACTION
 orders.customer_id     | customers.customer_id | NO ACTION
(6 rows)
```

This is the raw material of an **entity-relationship diagram**: the tables, their keys, and the arrows between them.

---

## 4. `pg_catalog`: classes, attributes, namespaces

The core PostgreSQL catalogs:

| Catalog | One row per |
|---|---|
| `pg_namespace` | schema |
| `pg_class` | **relation**: table (`relkind = 'r'`), partitioned table (`p`), index (`i`), view (`v`), materialized view (`m`), sequence (`S`), foreign table (`f`), composite type (`c`), TOAST table (`t`) |
| `pg_attribute` | column (of every relation, including system columns with `attnum < 1`) |
| `pg_type` | data type |
| `pg_index` | index (extra details; the index itself is also in `pg_class`) |
| `pg_constraint` | constraint |
| `pg_proc` | function or procedure |
| `pg_depend` | dependency between objects |
| `pg_description` | comment |

Every relation in the `public` schema, by kind:

```sql
SELECT c.relname, c.relkind
FROM pg_class AS c
JOIN pg_namespace AS n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
ORDER BY c.relkind, c.relname;
```
```
     relname      | relkind
------------------+---------
 customers_pkey   | i
 employees_pkey   | i
 events_pkey      | i
 order_items_pkey | i
 orders_pkey      | i
 products_pkey    | i
 customers        | r
 employees        | r
 events           | r
 order_items      | r
 orders           | r
 products         | r
(12 rows)
```

The indexes (`i`) appear next to the tables (`r`): each primary key created one. Columns from `pg_attribute`, with `format_type` to print the full type including modifiers:

```sql
SELECT a.attnum, a.attname, format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull AS not_null
FROM pg_attribute AS a
WHERE a.attrelid = 'public.products'::regclass AND a.attnum > 0 AND NOT a.attisdropped
ORDER BY a.attnum;
```
```
 attnum |  attname   |     type      | not_null
--------+------------+---------------+----------
      1 | product_id | integer       | t
      2 | name       | text          | t
      3 | category   | text          | t
      4 | price      | numeric(10,2) | t
      5 | tags       | text[]        | f
(5 rows)
```

Unlike `information_schema.columns`, `format_type` shows `numeric(10,2)` and `text[]` directly. `attisdropped` marks columns removed with `DROP COLUMN`, which stay in the catalog until the table is rewritten.

---

## 5. Object identifiers and `regclass`

Catalog rows refer to each other by **OID** (object identifier), an internal number. OIDs differ between databases, so never hard-code them. The `reg*` types convert between names and OIDs:

```sql
SELECT 'orders'::regclass::oid > 0 AS has_oid,
       'orders'::regclass AS as_name,
       'customers_pkey'::regclass AS index_name,
       to_regclass('no_such_table') AS missing,
       'upper(text)'::regprocedure AS function,
       'numeric'::regtype AS type;
```
```
 has_oid | as_name |   index_name   | missing |  function   |  type
---------+---------+----------------+---------+-------------+---------
 t       | orders  | customers_pkey | NULL    | upper(text) | numeric
(1 row)
```

| Type | Converts | Example |
|---|---|---|
| `regclass` | relation name ↔ `pg_class.oid` | `'public.orders'::regclass` |
| `regtype` | type name ↔ `pg_type.oid` | `'int4'::regtype` prints `integer` |
| `regproc` / `regprocedure` | function name (with argument types) ↔ `pg_proc.oid` | `'lower(text)'::regprocedure` |
| `regnamespace`, `regrole` | schema, role | `relnamespace::regnamespace` |

A cast to `regclass` raises an error for a missing table. `to_regclass` returns `NULL` instead, which makes it the right test for "does this table exist?".

`tableoid::regclass` (chapter 16) used the same trick to print a row's partition.

---

## 6. Indexes, constraints and definitions

PostgreSQL can print the **DDL** of many objects with the `pg_get_*def` functions:

```sql
SELECT indexrelid::regclass AS index,
       indisunique AS is_unique,
       indisprimary AS is_primary,
       pg_get_indexdef(indexrelid) AS definition
FROM pg_index
WHERE indrelid = 'order_items'::regclass;
```
```
      index       | is_unique | is_primary |                                          definition
------------------+-----------+------------+-----------------------------------------------------------------------------------------------
 order_items_pkey | t         | t          | CREATE UNIQUE INDEX order_items_pkey ON public.order_items USING btree (order_id, product_id)
(1 row)
```

```sql
SELECT conname, contype, pg_get_constraintdef(oid) AS definition
FROM pg_constraint
WHERE conrelid = 'orders'::regclass
ORDER BY conname;
```
```
          conname           | contype |                         definition
----------------------------+---------+-------------------------------------------------------------
 orders_customer_id_fkey    | f       | FOREIGN KEY (customer_id) REFERENCES customers(customer_id)
 orders_order_date_not_null | n       | NOT NULL order_date
 orders_order_id_not_null   | n       | NOT NULL order_id
 orders_pkey                | p       | PRIMARY KEY (order_id)
 orders_status_not_null     | n       | NOT NULL status
(5 rows)
```

`contype` codes: `p` primary key, `f` foreign key, `u` unique, `c` check, `x` exclusion, `n` not-null (stored as constraints since PostgreSQL 18).

Others: `pg_get_viewdef('view_name'::regclass, true)`, `pg_get_functiondef('f(int)'::regprocedure)`, `pg_get_triggerdef(oid)`, `pg_get_expr(...)` for stored expressions such as defaults.

A classic schema check: **foreign keys without a supporting index** on the referencing columns. Deleting a parent row must search the child table for references, and without an index that is a full scan for every deleted row:

```sql
SELECT c.conrelid::regclass AS table_name, c.conname AS foreign_key,
       pg_get_constraintdef(c.oid) AS definition
FROM pg_constraint AS c
WHERE c.contype = 'f'
  AND c.connamespace = 'public'::regnamespace
  AND NOT EXISTS (
        SELECT 1 FROM pg_index AS i
        WHERE i.indrelid = c.conrelid
          AND (i.indkey::int2[])[0:cardinality(c.conkey) - 1] = c.conkey)
ORDER BY c.conrelid::regclass::text, c.conname;
```
```
 table_name  |         foreign_key         |                         definition
-------------+-----------------------------+-------------------------------------------------------------
 customers   | customers_referred_by_fkey  | FOREIGN KEY (referred_by) REFERENCES customers(customer_id)
 employees   | employees_manager_id_fkey   | FOREIGN KEY (manager_id) REFERENCES employees(emp_id)
 events      | events_user_id_fkey         | FOREIGN KEY (user_id) REFERENCES customers(customer_id)
 order_items | order_items_product_id_fkey | FOREIGN KEY (product_id) REFERENCES products(product_id)
 orders      | orders_customer_id_fkey     | FOREIGN KEY (customer_id) REFERENCES customers(customer_id)
(5 rows)
```

The test is "some index starts with the foreign-key columns". `order_items.order_id` is covered by the primary key `(order_id, product_id)`; `product_id` is not, because it is the **second** column of that key. `indkey` is an `int2vector`, which is zero-based when cast to an array.

---

## 7. Sizes and row estimates

```sql
SELECT c.relname AS table_name,
       c.reltuples::bigint AS estimated_rows,
       pg_size_pretty(pg_table_size(c.oid)) AS table_size,
       pg_size_pretty(pg_indexes_size(c.oid)) AS indexes_size,
       pg_size_pretty(pg_total_relation_size(c.oid)) AS total_size
FROM pg_class AS c
WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
ORDER BY pg_total_relation_size(c.oid) DESC, c.relname;
```
```
 table_name  | estimated_rows | table_size | indexes_size | total_size
-------------+----------------+------------+--------------+------------
 customers   |             -1 | 16 kB      | 16 kB        | 32 kB
 employees   |             -1 | 16 kB      | 16 kB        | 32 kB
 events      |             -1 | 16 kB      | 16 kB        | 32 kB
 orders      |             -1 | 16 kB      | 16 kB        | 32 kB
 products    |             -1 | 16 kB      | 16 kB        | 32 kB
 order_items |             -1 | 8192 bytes | 16 kB        | 24 kB
(6 rows)
```

| Function | Includes |
|---|---|
| `pg_relation_size(rel)` | the main data file only |
| `pg_table_size(rel)` | table + TOAST + free space and visibility maps (no indexes) |
| `pg_indexes_size(rel)` | all indexes of the table |
| `pg_total_relation_size(rel)` | everything |
| `pg_database_size(name)` | the whole database |

`reltuples` is the planner's **estimate**, updated by `VACUUM`, `ANALYZE` and `CREATE INDEX`. It is `-1` for a table that has never been vacuumed or analyzed, which is the case here right after loading. After `ANALYZE` it is set:

```sql
ANALYZE customers;
SELECT relname, reltuples::bigint AS estimated_rows, relpages
FROM pg_class WHERE oid = 'customers'::regclass;
```
```
  relname  | estimated_rows | relpages
-----------+----------------+----------
 customers |              8 |        1
(1 row)
```

On a huge table, `reltuples` is a free, instant row count when an approximate answer is enough, while `count(*)` must read the whole table.

---

## 8. Dependencies

PostgreSQL records which objects depend on which, so `DROP` can refuse to break them:

```sql error
CREATE VIEW customer_cities AS SELECT name, city FROM customers;
ALTER TABLE customers DROP COLUMN city;
```
```
ERROR:  cannot drop column city of table customers because other objects depend on it
DETAIL:  view customer_cities depends on column city of table customers
HINT:  Use DROP ... CASCADE to drop the dependent objects too.
```

The views that depend on a table are found through `pg_depend` and `pg_rewrite` (a view's query is stored as a rewrite rule):

```sql
CREATE OR REPLACE VIEW customer_cities AS SELECT name, city FROM customers;
CREATE VIEW uk_customers AS SELECT * FROM customers WHERE country = 'UK';

SELECT DISTINCT v.oid::regclass AS dependent_view
FROM pg_depend AS d
JOIN pg_rewrite AS r ON r.oid = d.objid
JOIN pg_class AS v ON v.oid = r.ev_class
WHERE d.refobjid = 'customers'::regclass AND v.oid <> 'customers'::regclass
ORDER BY 1;
```
```
 dependent_view
-----------------
 customer_cities
 uk_customers
(2 rows)
```

This is the query to run before changing a column type or dropping a column: it lists the views you will have to recreate. `DROP ... CASCADE` drops the dependent objects too, and is rarely what you want in production.

---

## 9. Comments as documentation

`COMMENT ON` stores a description with any object. Tools (psql's `\d+`, IDEs, data catalogs and BI tools) display it, which makes it the simplest data dictionary:

```sql
COMMENT ON TABLE orders IS 'One row per order. Guest checkouts have a NULL customer_id.';
COMMENT ON COLUMN orders.status IS 'pending → shipped → delivered, or cancelled';

SELECT obj_description('orders'::regclass, 'pg_class') AS table_comment,
       col_description('orders'::regclass, 4) AS status_comment;
```
```
                        table_comment                        |               status_comment
-------------------------------------------------------------+---------------------------------------------
 One row per order. Guest checkouts have a NULL customer_id. | pending → shipped → delivered, or cancelled
(1 row)
```

`col_description` takes the column number (`attnum`). A data dictionary for a whole table, with comments:

```sql
COMMENT ON TABLE orders IS 'One row per order. Guest checkouts have a NULL customer_id.';
COMMENT ON COLUMN orders.status IS 'pending → shipped → delivered, or cancelled';
COMMENT ON COLUMN orders.customer_id IS 'NULL for guest checkout';

SELECT a.attname AS column_name, format_type(a.atttypid, a.atttypmod) AS type,
       coalesce(col_description(a.attrelid, a.attnum), '') AS description
FROM pg_attribute AS a
WHERE a.attrelid = 'orders'::regclass AND a.attnum > 0 AND NOT a.attisdropped
ORDER BY a.attnum;
```
```
 column_name |  type   |                 description
-------------+---------+---------------------------------------------
 order_id    | integer |
 customer_id | integer | NULL for guest checkout
 order_date  | date    |
 status      | text    | pending → shipped → delivered, or cancelled
(4 rows)
```

---

## 10. Settings and server information

```sql
SELECT current_database(), current_schema(), current_user, split_part(version(), ' ', 2) AS version;

SELECT name, setting, unit, source
FROM pg_settings
WHERE name IN ('work_mem', 'TimeZone', 'default_statistics_target', 'random_page_cost')
ORDER BY name;

SELECT extname, extversion FROM pg_extension ORDER BY extname;
```
```
 current_database | current_schema | current_user | version
------------------+----------------+--------------+---------
 postgres         | public         | postgres     | 19.0
(1 row)

           name            | setting | unit | source
---------------------------+---------+------+---------
 TimeZone                  | UTC     | NULL | session
 default_statistics_target | 100     | NULL | default
 random_page_cost          | 4       | NULL | default
 work_mem                  | 4096    | kB   | default
(4 rows)

 extname | extversion
---------+------------
 plpgsql | 1.0
(1 row)
```

`pg_settings` shows every configuration setting with its value, unit, source (`default`, `configuration file`, `session` for a `SET` in this session, and others) and whether a restart is needed (`context`). `SHOW name` and `current_setting('name')` read a single one.

Other catalog views to know: `pg_stat_activity` (current sessions and queries), `pg_locks`, `pg_stat_user_tables` (scans, inserted/updated/deleted rows, last vacuum and analyze), `pg_stat_user_indexes` (chapter 16), and `pg_stats` (chapter 17). Part 2 covers monitoring with them.

---

## 11. BigQuery `INFORMATION_SCHEMA`

**BigQuery.** `INFORMATION_SCHEMA` views are qualified by a **dataset** or by a **region**:

```bigquery
-- tables in one dataset
SELECT table_name, table_type, creation_time
FROM shop.INFORMATION_SCHEMA.TABLES
ORDER BY table_name;

-- columns, with partitioning and clustering roles
SELECT table_name, column_name, data_type, is_nullable,
       is_partitioning_column, clustering_ordinal_position
FROM shop.INFORMATION_SCHEMA.COLUMNS
WHERE table_name = 'orders'
ORDER BY ordinal_position;
```

`COLUMN_FIELD_PATHS` expands nested `STRUCT` and `ARRAY` columns into one row per field path, and `TABLE_OPTIONS` lists options such as descriptions, labels and expiration:

```bigquery
SELECT table_name, field_path, data_type
FROM shop.INFORMATION_SCHEMA.COLUMN_FIELD_PATHS
WHERE table_name = 'products';

SELECT table_name, option_name, option_value
FROM shop.INFORMATION_SCHEMA.TABLE_OPTIONS
WHERE option_name IN ('description', 'labels', 'expiration_timestamp');
```

Region-qualified views cover the whole project (or organisation) in a region: storage, jobs and more:

```bigquery
SELECT table_schema, table_name,
       total_rows, total_logical_bytes / POW(1024, 3) AS logical_gib,
       active_logical_bytes, long_term_logical_bytes
FROM `region-us`.INFORMATION_SCHEMA.TABLE_STORAGE
ORDER BY total_logical_bytes DESC
LIMIT 20;

SELECT table_name, partition_id, total_rows, last_modified_time
FROM shop.INFORMATION_SCHEMA.PARTITIONS
WHERE table_name = 'orders_part'
ORDER BY partition_id DESC;
```

Descriptions are BigQuery's comments, set with table and column options:

```bigquery
ALTER TABLE shop.orders SET OPTIONS (description = 'One row per order. Guest checkouts have a NULL customer_id.');
ALTER TABLE shop.orders ALTER COLUMN status SET OPTIONS (description = 'pending, shipped, delivered or cancelled');
```

| PostgreSQL | BigQuery |
|---|---|
| `information_schema.tables` / `columns` | `dataset.INFORMATION_SCHEMA.TABLES` / `COLUMNS` |
| `pg_get_*def` | `INFORMATION_SCHEMA.TABLES.ddl` column (the full `CREATE` statement) |
| `pg_total_relation_size` | `INFORMATION_SCHEMA.TABLE_STORAGE` |
| `COMMENT ON` | `OPTIONS (description = ...)` |
| `pg_stat_activity` | `INFORMATION_SCHEMA.JOBS` (`state = 'RUNNING'`) |
| `pg_depend` for views | no dependency tracking: views can break silently when tables change |

Some regional views (such as `JOBS` and `TABLE_STORAGE`) are billed like any query and require project-level permissions.

---

## 12. Common mistakes

| # | Mistake | What happens | Fix |
|---|---|---|---|
| 1 | Forgetting the schema filter | `pg_catalog` and `information_schema` objects mixed in | `WHERE table_schema = 'public'` / `relnamespace = ...` |
| 2 | Hard-coding OIDs | breaks in another database | `'name'::regclass` |
| 3 | `'t'::regclass` to test existence | error if missing | `to_regclass('t') IS NOT NULL` |
| 4 | Expecting `information_schema` to show everything | objects without privileges are hidden; no indexes | `pg_catalog` |
| 5 | Treating `reltuples` as exact | it is an estimate; `-1` before first analyze | `count(*)` when exactness matters |
| 6 | Joining `information_schema` constraint views on name only | wrong matches when names repeat across schemas | join on schema and name |
| 7 | Including dropped columns | phantom columns from `pg_attribute` | `NOT attisdropped AND attnum > 0` |
| 8 | Changing a column without checking dependent views | `DROP` fails, or `CASCADE` drops views | query `pg_depend` first |
| 9 | Region mismatch in BigQuery (`region-us` vs `region-eu`) | empty results or "not found" | use the dataset's region |

---

## 13. Exercises

1. **Inventory.** List every table in `public` with its number of columns and whether it has a primary key.
2. **Types.** Find every `numeric` column in the database with its precision and scale.
3. **Foreign keys.** Produce a list `child_table.column → parent_table.column` using `pg_constraint` only (hint: `unnest(conkey)`, `unnest(confkey)` and `pg_attribute`).
4. **Missing indexes.** Create the missing index found in section 6 and run the check again.
5. **Self-reference.** Which tables have a foreign key to themselves?
6. **Generated DDL.** Generate an `ANALYZE` statement for every table in `public` with `format('ANALYZE %I.%I;', ...)`.
7. **Sizes.** Which index in the database is the largest? Compare it with its table's size.
8. **Dictionary.** Add comments to every column of `customers`, then produce a markdown table (one line per column) with `string_agg`.
9. **Settings.** List every setting whose `source` is not `default`.
10. **BigQuery.** Write a query that lists every column in dataset `shop` that is `NULLABLE` and has no description.

---

## 14. Cheat sheet

```
INFO SCHEMA    information_schema.tables | columns | views | routines | parameters | schemata
               table_constraints + key_column_usage (PK/UNIQUE/FK columns), referential_constraints
               role_table_grants, column_privileges     (shows only objects you have privileges on)
PG_CATALOG     pg_namespace (schemas)  pg_class (relkind r/p/i/v/m/S/f)  pg_attribute (attnum > 0, NOT attisdropped)
               pg_type  pg_index (indkey, indisunique, indisprimary)  pg_constraint (contype p/f/u/c/x/n)
               pg_proc  pg_depend  pg_rewrite  pg_description  pg_settings  pg_extension
OIDS           'schema.t'::regclass   ::regtype  ::regprocedure  ::regnamespace  ::regrole
               to_regclass('t') → NULL if missing     tableoid::regclass
DDL            pg_get_indexdef  pg_get_constraintdef  pg_get_viewdef  pg_get_functiondef  pg_get_triggerdef
               format_type(atttypid, atttypmod)
SIZES          pg_relation_size  pg_table_size  pg_indexes_size  pg_total_relation_size  pg_database_size
               pg_size_pretty(..)    reltuples (estimate, -1 = never analyzed), relpages
COMMENTS       COMMENT ON TABLE|COLUMN|.. IS '..';  obj_description(oid, 'pg_class'), col_description(oid, attnum)
SERVER         version(), current_database(), current_schema(), SHOW x, current_setting('x')
BIGQUERY       ds.INFORMATION_SCHEMA.TABLES | COLUMNS | COLUMN_FIELD_PATHS | TABLE_OPTIONS | PARTITIONS
               `region-us`.INFORMATION_SCHEMA.TABLE_STORAGE | JOBS      TABLES.ddl
               OPTIONS (description = '..')
```

---

### Sources

- PostgreSQL 19 documentation: The Information Schema (`tables`, `columns`, `table_constraints`, `key_column_usage`, `referential_constraints`, `constraint_column_usage`), System Catalogs (`pg_class`, `pg_attribute`, `pg_namespace`, `pg_index`, `pg_constraint`, `pg_depend`, `pg_rewrite`, `pg_description`, `pg_settings`, `pg_extension`), Object Identifier Types, System Information and Catalog Information Functions (`format_type`, `pg_get_*def`, `obj_description`, `col_description`, `to_regclass`), Database Object Size Functions, `COMMENT`.
- BigQuery documentation: Introduction to `INFORMATION_SCHEMA`, `TABLES`, `COLUMNS`, `COLUMN_FIELD_PATHS`, `TABLE_OPTIONS`, `PARTITIONS`, `TABLE_STORAGE`, `JOBS` views; Table and column descriptions.
- All PostgreSQL outputs and error messages above were produced by running the examples on PostgreSQL 19.0 (PGlite 0.6.1).
