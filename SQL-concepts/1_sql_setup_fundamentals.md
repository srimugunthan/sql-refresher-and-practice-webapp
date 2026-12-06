# SQL Setup & Fundamentals: A Hands-On Tutorial

Every PostgreSQL example here was run on **PostgreSQL 19.0** (PGlite 0.6.1) against the sample database in `seed/seed_postgres.sql`, and the outputs shown are real. BigQuery examples (marked **BigQuery**) were **not run**: they follow the GoogleSQL reference and were syntax-checked with SQLGlot. In result tables, `NULL` means SQL NULL.

**Contents**

1. The sample database
2. Statements and how they run
3. Comments
4. Identifiers and quoting
5. Case sensitivity
6. Schemas, `search_path`, and qualified names
7. Common mistakes
8. Exercises
9. Cheat sheet

---

## 1. The sample database

Every chapter uses the same small shop database, so results fit on screen and you can predict them.

```
 customers ─────────────┐ referred_by → customers
   customer_id PK       │
   name, email, city, country, signup_date
        │ 1
        │ n
 orders                     order_items                products
   order_id PK  ──1───n──►    order_id   FK  ◄──n───1──  product_id PK
   customer_id FK (NULL =     product_id FK               name, category, price
     guest checkout)          quantity, unit_price        tags text[]
   order_date, status

 employees (emp_id PK, manager_id → employees, dept, salary, hire_date)
 events    (event_id PK, user_id → customers, event_time timestamptz, event_type, props jsonb)
```

```sql
SELECT 'customers' AS table_name, count(*) AS row_count FROM customers
UNION ALL SELECT 'products',    count(*) FROM products
UNION ALL SELECT 'orders',      count(*) FROM orders
UNION ALL SELECT 'order_items', count(*) FROM order_items
UNION ALL SELECT 'employees',   count(*) FROM employees
UNION ALL SELECT 'events',      count(*) FROM events;
```
```
 table_name  | row_count
-------------+-----------
 customers   |         8
 products    |         8
 orders      |        12
 order_items |        18
 employees   |         8
 events      |        18
(6 rows)
```

Things to remember because later chapters depend on them:

- Customer 4 (Diana) has no email and customer 6 (Fatima) has no city: these are the NULL examples.
- Order 111 has `customer_id` NULL (a guest checkout). It is the trap in the `NOT IN` examples.
- Customers 7 and 8 have no orders, and product 8 (Standing Desk) was never ordered: these are the anti-join examples.
- Raj and Noah earn the same salary: these are the tie examples for ranking functions.

In BigQuery the same tables live in a dataset called `shop`. Run `seed/seed_bigquery.sql` once in the BigQuery console (the free sandbox is enough). From then on you refer to tables as `shop.customers` and so on.

```bigquery
SELECT 'customers' AS table_name, COUNT(*) AS row_count FROM shop.customers
UNION ALL SELECT 'orders', COUNT(*) FROM shop.orders;
```

---

## 2. Statements and how they run

A SQL script is a list of **statements**, each ended by a semicolon. Each statement runs on its own. When you run several statements together, you see one result for each statement that returns rows, plus a status line (such as `UPDATE 3`) for each statement that changes data.

```sql
SELECT name FROM products WHERE price > 400;
SELECT count(*) AS cheap FROM products WHERE price < 10;
```
```
     name
---------------
 Laptop Pro 14
 Standing Desk
(2 rows)

 cheap
-------
     2
(1 row)
```

SQL is **declarative**. You describe the rows you want, and the database decides how to get them. Whitespace and line breaks do not matter, so these two queries are identical:

```sql
SELECT name, price FROM products WHERE category = 'Home' ORDER BY price;

SELECT name,
       price
  FROM products
 WHERE category = 'Home'
 ORDER BY price;
```
```
     name      | price
---------------+--------
 Desk Lamp     |  32.00
 Office Chair  | 189.99
 Standing Desk | 499.00
(3 rows)

     name      | price
---------------+--------
 Desk Lamp     |  32.00
 Office Chair  | 189.99
 Standing Desk | 499.00
(3 rows)
```

Statements fall into five families. You do not need the names to write SQL, but documentation uses them:

| Family | Meaning | Examples |
|---|---|---|
| DDL | data definition | `CREATE`, `ALTER`, `DROP` |
| DML | data manipulation | `INSERT`, `UPDATE`, `DELETE`, `MERGE` |
| DQL | data query | `SELECT` |
| DCL | data control (permissions) | `GRANT`, `REVOKE` |
| TCL | transaction control | `BEGIN`, `COMMIT`, `ROLLBACK` |

An error in one statement does not undo statements that already finished, unless they were inside a transaction (chapter 15):

```sql error
CREATE TEMP TABLE t (x int);
INSERT INTO t VALUES (1);
INSERT INTO t VALUES ('not a number');
SELECT * FROM t;
```
```
INSERT 0 1

ERROR:  invalid input syntax for type integer: "not a number"

 x
---
 1
(1 row)
```

---

## 3. Comments

```sql
-- A line comment runs to the end of the line.
SELECT 1 AS one;   -- it can follow code

/* A block comment
   can span lines. */
SELECT 2 AS two;

/* PostgreSQL allows /* nested */ block comments. */
SELECT 3 AS three;
```
```
 one
-----
   1
(1 row)

 two
-----
   2
(1 row)

 three
-------
     3
(1 row)
```

BigQuery also accepts `#` as a line comment. PostgreSQL does not, because `#` is the bitwise XOR operator there:

```bigquery
# BigQuery only: a hash comment
SELECT 1 AS one;  -- the standard comment works too
```

```sql
SELECT 5 # 3 AS xor_in_postgres;
```
```
 xor_in_postgres
-----------------
               6
(1 row)
```

Prefer `--` and `/* */`. They work in both databases and in every SQL tool.

---

## 4. Identifiers and quoting

An **identifier** names a table, column, schema, and so on. A **string literal** is data. They use different quotes:

| | PostgreSQL | BigQuery |
|---|---|---|
| String literal | `'single quotes'` | `'single'` or `"double"` quotes |
| Quoted identifier | `"double quotes"` | `` `backticks` `` |

This is the most common mix-up when moving between the two. In PostgreSQL, double quotes always mean "this is a name":

```sql error
SELECT name FROM customers WHERE city = "London";
```
```
ERROR:  column "London" does not exist
```

PostgreSQL read `"London"` as a column name. The fix is single quotes:

```sql
SELECT name FROM customers WHERE city = 'London';
```
```
     name
--------------
 Ben Carter
 George Smith
(2 rows)
```

In BigQuery, both quote styles make strings, so the BigQuery version of the broken query works. Backticks quote names, and you need them when a project ID contains a hyphen:

```bigquery
SELECT name FROM shop.customers WHERE city = "London";
SELECT name FROM `my-project-123.shop.customers` WHERE city = 'London';
```

Quoting lets you use names that are otherwise illegal, such as reserved words, spaces, or a leading digit:

```sql
CREATE TEMP TABLE quoting_demo ("order" int, "first name" text, "2024_total" numeric);
INSERT INTO quoting_demo VALUES (1, 'Asha', 99.5);
SELECT "order", "first name", "2024_total" FROM quoting_demo;
```
```
INSERT 0 1

 order | first name | 2024_total
-------+------------+------------
     1 | Asha       |       99.5
(1 row)
```

Without the quotes, `order` is a syntax error because it is a reserved word:

```sql error
SELECT order FROM quoting_demo;
```
```
ERROR:  syntax error at or near "FROM"
```

To put a single quote inside a string, double it. PostgreSQL also has **dollar quoting**, which needs no escaping and is used for function bodies (chapter 14). An `E'...'` string turns on backslash escapes such as `\'`, `\n` and `\t`:

```sql
SELECT 'O''Brien' AS doubled_quote, $$O'Brien$$ AS dollar_quoted, E'O\'Brien' AS escape_string;
```
```
 doubled_quote | dollar_quoted | escape_string
---------------+---------------+---------------
 O'Brien       | O'Brien       | O'Brien
(1 row)
```

BigQuery escapes with a backslash, and also has raw strings (`r'...'`), which are handy for regular expressions:

```bigquery
SELECT 'O\'Brien' AS escaped, "O'Brien" AS double_quoted, r'\d+' AS raw_regex;
```

Rule of thumb: never quote names unless you must. Quoted names are a constant source of bugs, as the next section shows.

---

## 5. Case sensitivity

### 5.1 Keywords

Keywords are case-insensitive everywhere. `select`, `SELECT` and `SeLeCt` are the same. Upper-case keywords are a style convention, not a rule.

### 5.2 Identifiers in PostgreSQL: folded to lower case unless quoted

PostgreSQL **folds unquoted names to lower case**. Quoted names keep their exact case:

```sql
CREATE TEMP TABLE CaseDemo (CustomerName text, "MixedCase" text);
INSERT INTO casedemo VALUES ('Asha', 'kept');
SELECT customername, CUSTOMERNAME, "MixedCase" FROM CASEDEMO;
```
```
INSERT 0 1

 customername | customername | MixedCase
--------------+--------------+-----------
 Asha         | Asha         | kept
(1 row)
```

The table is really called `casedemo` and the column `customername`, so any spelling works. But `"MixedCase"` was created quoted, so you must quote it, with that exact case, every time:

```sql error
SELECT MixedCase FROM casedemo;
```
```
ERROR:  column "mixedcase" does not exist
HINT:  Perhaps you meant to reference the column "casedemo.MixedCase".
```

This is why tables created by some tools (which quote everything) are painful to query by hand. Use lower-case `snake_case` names and you never need quotes.

### 5.3 Identifiers in BigQuery

In BigQuery, **column names are case-insensitive**, but **dataset and table names are case-sensitive** by default. `shop.Customers` is a different table from `shop.customers`, while the column `Name` matches `name`:

```bigquery
SELECT NAME, City FROM shop.customers LIMIT 3;
```

### 5.4 String comparison is case-sensitive in both

```sql
SELECT 'London' = 'london' AS equal,
       lower('London') = lower('london') AS equal_after_lower,
       'London' ILIKE 'LONDON' AS ilike_match;
```
```
 equal | equal_after_lower | ilike_match
-------+-------------------+-------------
 f     | t                 | t
(1 row)
```

```sql
SELECT name FROM customers WHERE city = 'london';
```
```
 name
------
(0 rows)
```

That returned no rows, because the data says `London`. Compare with `lower(...)`, or use `ILIKE` in PostgreSQL. BigQuery has no `ILIKE`, so use `LOWER()` there:

```bigquery
SELECT name FROM shop.customers WHERE LOWER(city) = 'london';
```

PostgreSQL can also make comparisons case-insensitive for a whole column. One way is the `citext` extension (case-insensitive text):

```sql
CREATE EXTENSION IF NOT EXISTS citext;
SELECT 'London'::citext = 'LONDON'::citext AS citext_equal;
```
```
 citext_equal
--------------
 t
(1 row)
```

The other way is a **non-deterministic ICU collation**, for example `CREATE COLLATION case_insensitive (provider = icu, locale = 'und-u-ks-level2', deterministic = false)`, after which `'London' = 'LONDON' COLLATE case_insensitive` is true. That needs a server built with ICU. PGlite (the in-browser PostgreSQL used to run these examples) ships only a stub ICU: it accepts the `CREATE COLLATION` but still compares case-sensitively. Practise with `citext` here, and try collations on a full PostgreSQL install.

BigQuery offers the same idea with `COLLATE(value, 'und:ci')`.

---

## 6. Schemas, `search_path`, and qualified names

### 6.1 PostgreSQL: database → schema → table

A PostgreSQL **schema** is a namespace inside a database. Tables you create without naming a schema go into the first schema on the **`search_path`**. A stock server's default is `"$user", public`: a schema named after your login role if one exists, then `public`. PGlite starts with just `public`:

```sql
SHOW search_path;
SELECT table_schema, table_name
FROM information_schema.tables
WHERE table_schema = 'public'
ORDER BY table_name;
```
```
 search_path
-------------
 public
(1 row)

 table_schema | table_name
--------------+-------------
 public       | customers
 public       | employees
 public       | events
 public       | order_items
 public       | orders
 public       | products
(6 rows)
```

Create a schema and put a table in it. Then you can refer to the table with a **qualified name**, `schema.table`:

```sql
CREATE SCHEMA IF NOT EXISTS reporting;
CREATE TABLE reporting.daily_totals (day date, total numeric);
INSERT INTO reporting.daily_totals VALUES ('2024-03-01', 1324.50);
SELECT * FROM reporting.daily_totals;
```
```
INSERT 0 1

    day     |  total
------------+---------
 2024-03-01 | 1324.50
(1 row)
```

An unqualified name is looked up along `search_path`, so `daily_totals` alone is not found until you add the schema:

```sql error
SELECT * FROM daily_totals;
```
```
ERROR:  relation "daily_totals" does not exist
```

```sql
SET search_path = reporting, public;
SELECT * FROM daily_totals;                       -- found in reporting
SELECT count(*) AS customers FROM customers;      -- still found in public
RESET search_path;
```
```
    day     |  total
------------+---------
 2024-03-01 | 1324.50
(1 row)

 customers
-----------
         8
(1 row)
```

When two schemas have a table with the same name, the first one on the path wins. That is a classic source of "it works on my machine" bugs, so qualify names in scripts that matter.

The full name has three parts, `database.schema.table`. A PostgreSQL query can only read tables in the database it is connected to, so the database part is rarely written. Reaching another database needs a foreign data wrapper (Part 2).

### 6.2 BigQuery: project → dataset → table

BigQuery has no `search_path`. A table is named `project.dataset.table`, and you can leave out the project if it is your default project. The dataset plays the role of the schema:

```bigquery
SELECT COUNT(*) FROM shop.customers;                          -- default project
SELECT COUNT(*) FROM `my-project-123.shop.customers`;         -- fully qualified
SELECT COUNT(*) FROM `bigquery-public-data.samples.shakespeare`;  -- a public dataset in another project
```

A single BigQuery query can join tables from different datasets and even different projects. Permissions allowing, there is no equivalent of PostgreSQL's one-database limit. Inside a script you can set a default dataset with `SET @@dataset_id = 'shop';`.

---

## 7. Common mistakes

| # | Mistake | What happens | Fix |
|---|---|---|---|
| 1 | `WHERE city = "London"` in PostgreSQL | `column "London" does not exist` | single quotes for strings |
| 2 | Creating `"CustomerName"` with quotes | every later query must quote it exactly | unquoted `snake_case` names |
| 3 | Assuming `'abc' = 'ABC'` | false in both databases | `lower()`, `ILIKE` [PG], or a case-insensitive collation |
| 4 | `#` comments in PostgreSQL | parsed as the XOR operator or a syntax error | `--` comments |
| 5 | Unqualified names in scripts | the wrong table wins on `search_path` | `schema.table` |
| 6 | Hyphenated BigQuery project without backticks | parsed as subtraction, syntax error | `` `my-project.shop.t` `` |
| 7 | `Shop.Customers` in BigQuery | table not found: table names are case-sensitive | match the exact case |
| 8 | Using a reserved word (`order`, `user`, `group`) as a name | syntax errors unless quoted | pick another name (`orders`, `app_user`) |

---

## 8. Exercises

1. **Row counts.** Write one query that returns the number of rows in `orders` and in `order_items` as two columns of a single row.
2. **Quotes.** Write a query that returns the string `It's "fine"` in PostgreSQL in two ways: with doubled quotes and with dollar quoting.
3. **Folding.** Create a temp table `Demo` with column `Value` (unquoted). Query it as `demo.value`, `DEMO.VALUE` and `"demo"."value"`. Then create `"Demo2"` with quotes and find which spellings fail.
4. **Case-insensitive search.** Find customers whose name contains `chen` regardless of case, in two different ways in PostgreSQL and one way in BigQuery.
5. **Schemas.** Create a schema `sandbox`, a table `sandbox.customers` with one row, and show that `SELECT * FROM customers` returns different rows depending on `search_path`. Reset the path afterwards.
6. **Catalog.** Use `information_schema.columns` to list the columns and data types of `orders`.
7. **BigQuery.** Write the fully qualified name of a table `events` in dataset `analytics` in project `acme-prod-42`, quoted correctly.

---

## 9. Cheat sheet

```
STATEMENT   ends with ;   whitespace is free   keywords are case-insensitive
COMMENTS    -- line    /* block */ (nestable in PG)    # line [BQ only; XOR in PG]
STRINGS     PG: 'text' only; '' escapes a quote; $$dollar quoted$$; E'\t' escapes
            BQ: 'text' or "text"; \' escapes; r'raw\d'
NAMES       PG: "Quoted Name" (case kept)   unquoted -> folded to lower case
            BQ: `backticks`; needed for hyphenated project IDs
CASE        string comparison is case-sensitive everywhere
            PG: ILIKE, lower(), citext, nondeterministic collation   BQ: LOWER(), COLLATE 'und:ci'
            BQ: column names case-insensitive; dataset/table names case-sensitive
PG NAMES    database.schema.table   SHOW search_path   SET search_path = s1, public
BQ NAMES    project.dataset.table   project optional for the default project
FAMILIES    DDL create/alter/drop   DML insert/update/delete/merge   DQL select
            DCL grant/revoke        TCL begin/commit/rollback
```

---

### Sources

- PostgreSQL 19 documentation: Lexical Structure (identifiers, constants, comments, dollar quoting), Schemas and the Schema Search Path, Collation Support.
- BigQuery GoogleSQL reference: Lexical structure and syntax (quoting, comments, case sensitivity), Collation.
- All PostgreSQL outputs and error messages above were produced by running the examples on PostgreSQL 19.0 (PGlite 0.6.1).
