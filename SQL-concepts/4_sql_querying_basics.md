# SQL Querying Basics: A Hands-On Tutorial

Every PostgreSQL example here was run on **PostgreSQL 19.0** (PGlite 0.6.1) against the sample database in `seed/seed_postgres.sql`, and the outputs shown are real. BigQuery examples (marked **BigQuery**) were **not run**: they follow the GoogleSQL reference and were syntax-checked with SQLGlot. In result tables, `NULL` means SQL NULL.

**Contents**

1. The mental model: the logical order of a query
2. `SELECT`, `FROM`, `WHERE`
3. Column and table aliases
4. `DISTINCT` and `DISTINCT ON`
5. `ORDER BY`
6. `LIMIT`, `OFFSET`, `FETCH FIRST`
7. `SELECT * EXCEPT` and `SELECT * REPLACE` (BigQuery)
8. Inline data: `VALUES` and `UNNEST`
9. Logical order of evaluation, in practice
10. Pipe syntax (BigQuery)
11. Common mistakes
12. Exercises
13. Cheat sheet

---

## 1. The mental model: the logical order of a query

You **write** a query in this order:

```
SELECT DISTINCT ... FROM ... WHERE ... GROUP BY ... HAVING ... WINDOW ... QUALIFY ... ORDER BY ... LIMIT ...
```

but the database **evaluates** it (logically) in this order:

```
 1 FROM / JOIN     build the input rows
 2 WHERE           keep rows where the condition is TRUE
 3 GROUP BY        collapse rows into groups
 4 HAVING          keep groups where the condition is TRUE
 5 window funcs    compute OVER (...) values
 6 QUALIFY [BQ]    filter on window results
 7 SELECT          compute output columns and aliases
 8 DISTINCT        remove duplicate output rows
 9 ORDER BY        sort
10 LIMIT / OFFSET  cut
```

Almost every "why can't I use X here?" error comes from this order. For example, `WHERE` runs before `SELECT`, so a column alias defined in `SELECT` does not exist yet in `WHERE`. The planner may physically reorder work, for example by pushing filters into joins, but the result is always as if the steps above ran in this order.

---

## 2. `SELECT`, `FROM`, `WHERE`

`SELECT` lists the output columns, `FROM` names the input, and `WHERE` filters rows:

```sql
SELECT name, city, signup_date
FROM customers
WHERE country = 'UK';
```
```
     name     |  city  | signup_date
--------------+--------+-------------
 Ben Carter   | London | 2024-02-03
 Fatima Khan  | NULL   | 2024-05-19
 George Smith | London | 2024-06-30
(3 rows)
```

`SELECT *` returns every column in table order. It is fine for exploring, but list columns in saved queries: `*` breaks silently when columns are added or reordered, and in BigQuery it scans (and bills) every column (Part 2, cost control).

```sql
SELECT * FROM products WHERE product_id = 3;
```
```
 product_id |   name    |  category   | price |      tags
------------+-----------+-------------+-------+-----------------
          3 | USB-C Hub | Electronics | 45.00 | {accessory,usb}
(1 row)
```

`FROM` is optional. A `SELECT` without it evaluates expressions once, which makes it a handy calculator:

```sql
SELECT 2 + 2 AS four, upper('sql') AS shout, current_date - date '2024-01-01' > 0 AS after_2024;
```
```
 four | shout | after_2024
------+-------+------------
    4 | SQL   | t
(1 row)
```

`SELECT` can compute new columns from existing ones:

```sql
SELECT order_id, product_id, quantity, unit_price, quantity * unit_price AS line_total
FROM order_items
WHERE order_id = 104;
```
```
 order_id | product_id | quantity | unit_price | line_total
----------+------------+----------+------------+------------
      104 |          5 |        1 |     189.99 |     189.99
      104 |          4 |        2 |      32.00 |      64.00
(2 rows)
```

---

## 3. Column and table aliases

`AS` gives an output column a name. The keyword is optional, but always write it: `SELECT price total` is easy to misread as a missing comma.

```sql
SELECT name AS product, price AS list_price, price * 0.9 AS sale_price
FROM products
WHERE category = 'Electronics';
```
```
    product     | list_price | sale_price
----------------+------------+------------
 Laptop Pro 14  |    1299.00 |   1169.100
 Wireless Mouse |      25.50 |     22.950
 USB-C Hub      |      45.00 |     40.500
(3 rows)
```

Aliases with spaces or capitals need double quotes in PostgreSQL (backticks in BigQuery), for the reasons in chapter 1:

```sql
SELECT name AS "Product Name", price AS "Price (GBP)" FROM products WHERE product_id = 1;
```
```
 Product Name  | Price (GBP)
---------------+-------------
 Laptop Pro 14 |     1299.00
(1 row)
```

A **table alias** shortens names and is required when the same table appears twice (chapter 6):

```sql
SELECT c.name, o.order_id, o.order_date
FROM customers AS c
JOIN orders AS o ON o.customer_id = c.customer_id
WHERE c.customer_id = 1;
```
```
   name   | order_id | order_date
----------+----------+------------
 Asha Rao |      101 | 2024-03-01
 Asha Rao |      103 | 2024-03-15
 Asha Rao |      108 | 2024-05-18
(3 rows)
```

Once you alias a table, you must use the alias. The original name is hidden:

```sql error
SELECT customers.name FROM customers AS c;
```
```
ERROR:  invalid reference to FROM-clause entry for table "customers"
HINT:  Perhaps you meant to reference the table alias "c".
```

---

## 4. `DISTINCT` and `DISTINCT ON`

`DISTINCT` removes duplicate **output rows**, comparing all the selected columns together:

```sql
SELECT DISTINCT country FROM customers ORDER BY country;
SELECT DISTINCT country, city FROM customers ORDER BY country, city;
```
```
  country
-----------
 India
 Japan
 Nigeria
 Singapore
 Spain
 UK
(6 rows)

  country  |   city
-----------+-----------
 India     | Bengaluru
 Japan     | Tokyo
 Nigeria   | Lagos
 Singapore | Singapore
 Spain     | Madrid
 UK        | London
 UK        | NULL
(7 rows)
```

`DISTINCT` treats NULLs as equal to each other, so one NULL row survives (Fatima's city appears once as NULL above). `count(DISTINCT col)` counts distinct non-NULL values:

```sql
SELECT count(*) AS rows, count(city) AS non_null_cities, count(DISTINCT city) AS distinct_cities
FROM customers;
```
```
 rows | non_null_cities | distinct_cities
------+-----------------+-----------------
    8 |               7 |               6
(1 row)
```

### 4.1 `DISTINCT ON` (PostgreSQL)

`DISTINCT ON (expr)` keeps the **first row of each group**, where "first" is decided by `ORDER BY`. It is the shortest way to answer "latest order per customer":

```sql
SELECT DISTINCT ON (customer_id) customer_id, order_id, order_date, status
FROM orders
WHERE customer_id IS NOT NULL
ORDER BY customer_id, order_date DESC;
```
```
 customer_id | order_id | order_date |  status
-------------+----------+------------+-----------
           1 |      108 | 2024-05-18 | shipped
           2 |      112 | 2024-07-01 | pending
           3 |      110 | 2024-06-12 | delivered
           4 |      105 | 2024-04-10 | cancelled
           5 |      107 | 2024-05-05 | delivered
           6 |      109 | 2024-06-01 | pending
(6 rows)
```

The `ORDER BY` must start with the `DISTINCT ON` expressions. The columns after them decide which row is kept. Without a deciding order, the row kept is arbitrary.

BigQuery has no `DISTINCT ON`. It uses `QUALIFY` with `ROW_NUMBER()` instead (chapter 9), which also works in PostgreSQL via a subquery:

```bigquery
SELECT customer_id, order_id, order_date, status
FROM shop.orders
WHERE customer_id IS NOT NULL
QUALIFY ROW_NUMBER() OVER (PARTITION BY customer_id ORDER BY order_date DESC) = 1;
```

---

## 5. `ORDER BY`

Without `ORDER BY`, **row order is undefined**. It may look stable today and change after an update, a vacuum, or a parallel plan. If order matters, say so.

```sql
SELECT name, category, price
FROM products
ORDER BY category ASC, price DESC;
```
```
      name      |  category   |  price
----------------+-------------+---------
 Laptop Pro 14  | Electronics | 1299.00
 USB-C Hub      | Electronics |   45.00
 Wireless Mouse | Electronics |   25.50
 Standing Desk  | Home        |  499.00
 Office Chair   | Home        |  189.99
 Desk Lamp      | Home        |   32.00
 Gel Pens (10)  | Stationery  |    8.20
 Notebook A5    | Stationery  |    4.75
(8 rows)
```

You can sort by a column alias, an expression, or (discouraged) a column position:

```sql
SELECT name, price * 1.2 AS gross FROM products ORDER BY gross DESC LIMIT 3;
SELECT name, price FROM products ORDER BY length(name), name LIMIT 3;
SELECT name, price FROM products ORDER BY 2 LIMIT 3;
```
```
     name      |  gross
---------------+----------
 Laptop Pro 14 | 1558.800
 Standing Desk |  598.800
 Office Chair  |  227.988
(3 rows)

    name     | price
-------------+-------
 Desk Lamp   | 32.00
 USB-C Hub   | 45.00
 Notebook A5 |  4.75
(3 rows)

      name      | price
----------------+-------
 Notebook A5    |  4.75
 Gel Pens (10)  |  8.20
 Wireless Mouse | 25.50
(3 rows)
```

### 5.1 Where do NULLs go?

The dialects disagree on the default:

- **PostgreSQL** treats NULL as **larger** than every value: NULLs come **last** in `ASC` and **first** in `DESC`.
- **BigQuery** treats NULL as **smaller**: NULLs come **first** in `ASC` and **last** in `DESC`.

```sql
SELECT name, city FROM customers ORDER BY city LIMIT 3;
SELECT name, city FROM customers ORDER BY city DESC LIMIT 3;
```
```
    name    |   city
------------+-----------
 Asha Rao   | Bengaluru
 Emeka Obi  | Lagos
 Ben Carter | London
(3 rows)

    name     |   city
-------------+-----------
 Fatima Khan | NULL
 Hana Sato   | Tokyo
 Chen Wei    | Singapore
(3 rows)
```

Fatima (NULL city) is absent from the first result, because she sorts last, and appears first in the second. To get the same order on both databases, always say where NULLs go:

```sql
SELECT name, city FROM customers ORDER BY city NULLS FIRST LIMIT 3;
```
```
    name     |   city
-------------+-----------
 Fatima Khan | NULL
 Asha Rao    | Bengaluru
 Emeka Obi   | Lagos
(3 rows)
```

```bigquery
SELECT name, city FROM shop.customers ORDER BY city ASC NULLS LAST LIMIT 3;
```

### 5.2 Ties make order non-deterministic

Raj and Noah both earn 90,000. Sorting only by salary leaves their relative order up to the database, so add a unique tie-breaker such as the primary key:

```sql
SELECT name, salary FROM employees ORDER BY salary, emp_id LIMIT 3;
```
```
 name |  salary
------+----------
 Raj  | 90000.00
 Noah | 90000.00
 Emma | 95000.00
(3 rows)
```

---

## 6. `LIMIT`, `OFFSET`, `FETCH FIRST`

`LIMIT n` returns at most `n` rows. `OFFSET k` skips the first `k`. Both are meaningless without `ORDER BY`:

```sql
SELECT order_id, order_date FROM orders ORDER BY order_date DESC LIMIT 3;
SELECT order_id, order_date FROM orders ORDER BY order_date DESC LIMIT 3 OFFSET 3;
```
```
 order_id | order_date
----------+------------
      112 | 2024-07-01
      111 | 2024-06-20
      110 | 2024-06-12
(3 rows)

 order_id | order_date
----------+------------
      109 | 2024-06-01
      108 | 2024-05-18
      107 | 2024-05-05
(3 rows)
```

`FETCH FIRST n ROWS ONLY` is the SQL-standard spelling. Its `WITH TIES` option also returns rows that tie with the last one, which `LIMIT` cannot do:

```sql
SELECT name, salary FROM employees ORDER BY salary FETCH FIRST 1 ROWS ONLY;
SELECT name, salary FROM employees ORDER BY salary FETCH FIRST 1 ROWS WITH TIES;
```
```
 name |  salary
------+----------
 Raj  | 90000.00
(1 row)

 name |  salary
------+----------
 Raj  | 90000.00
 Noah | 90000.00
(2 rows)
```

BigQuery supports `LIMIT` and `OFFSET` but not `FETCH FIRST`. It has no `WITH TIES` either, so use `RANK()` with `QUALIFY` (chapter 9).

`OFFSET` is not free: to skip 10,000 rows the database still produces and discards them. For deep pagination use **keyset pagination** (`WHERE order_date < last_seen ORDER BY order_date DESC LIMIT 20`, chapter 17).

---

## 7. `SELECT * EXCEPT` and `SELECT * REPLACE` (BigQuery)

BigQuery lets you take "all columns but…" and "all columns, with this one changed":

```bigquery
SELECT * EXCEPT (email, referred_by) FROM shop.customers;

SELECT * REPLACE (ROUND(price * 1.2, 2) AS price) FROM shop.products;

SELECT * EXCEPT (props), JSON_VALUE(props, '$.device') AS device FROM shop.events;
```

These are invaluable on wide tables. PostgreSQL 19 has neither (DuckDB and some other engines spell the first one `EXCLUDE`). In PostgreSQL you list the columns. A quick way to get the list is to ask the catalog:

```sql
SELECT string_agg(column_name, ', ' ORDER BY ordinal_position) AS column_list
FROM information_schema.columns
WHERE table_name = 'customers' AND column_name NOT IN ('email', 'referred_by');
```
```
                  column_list
-----------------------------------------------
 customer_id, name, city, country, signup_date
(1 row)
```

---

## 8. Inline data: `VALUES` and `UNNEST`

A `VALUES` list is a table literal. It is useful for test data, lookup lists and parameters. Name it and its columns with an alias:

```sql
SELECT *
FROM (VALUES ('delivered', 'Done'), ('shipped', 'On the way'), ('pending', 'Waiting'))
     AS labels(status, label);
```
```
  status   |   label
-----------+------------
 delivered | Done
 shipped   | On the way
 pending   | Waiting
(3 rows)
```

`VALUES` can stand alone as a whole statement, with the columns named `column1`, `column2`, and so on:

```sql
VALUES (1, 'one'), (2, 'two');
```
```
 column1 | column2
---------+---------
       1 | one
       2 | two
(2 rows)
```

Join a `VALUES` list to real tables to attach labels:

```sql
SELECT o.order_id, o.status, l.label
FROM orders AS o
JOIN (VALUES ('delivered', 'Done'), ('shipped', 'On the way'), ('pending', 'Waiting')) AS l(status, label)
  ON l.status = o.status
WHERE o.order_id IN (101, 104, 109);
```
```
 order_id |  status   |   label
----------+-----------+------------
      101 | delivered | Done
      104 | shipped   | On the way
      109 | pending   | Waiting
(3 rows)
```

BigQuery has `VALUES` only inside `INSERT`. Inline tables are written as **`UNNEST` of an array of structs**:

```bigquery
SELECT *
FROM UNNEST([
  STRUCT('delivered' AS status, 'Done' AS label),
  ('shipped', 'On the way'),
  ('pending', 'Waiting')
]);
```

In PostgreSQL, `unnest` turns arrays into rows as well. Several arrays of the same length unnest side by side:

```sql
SELECT * FROM unnest(ARRAY['delivered', 'shipped'], ARRAY['Done', 'On the way']) AS t(status, label);
```
```
  status   |   label
-----------+------------
 delivered | Done
 shipped   | On the way
(2 rows)
```

---

## 9. Logical order of evaluation, in practice

### 9.1 A `SELECT` alias is not visible in `WHERE`

```sql error
SELECT name, price * 1.2 AS gross FROM products WHERE gross > 100;
```
```
ERROR:  column "gross" does not exist
```

`WHERE` (step 2) runs before `SELECT` (step 7). Repeat the expression, or compute it in a subquery or CTE (chapter 8):

```sql
SELECT name, gross
FROM (SELECT name, price * 1.2 AS gross FROM products) AS p
WHERE gross > 100
ORDER BY gross;
```
```
     name      |  gross
---------------+----------
 Office Chair  |  227.988
 Standing Desk |  598.800
 Laptop Pro 14 | 1558.800
(3 rows)
```

`ORDER BY` (step 9) runs after `SELECT`, which is why it can use the alias.

### 9.2 Aggregates belong in `HAVING`, not `WHERE`

```sql error
SELECT customer_id, count(*) FROM orders WHERE count(*) > 2 GROUP BY customer_id;
```
```
ERROR:  aggregate functions are not allowed in WHERE
```

```sql
SELECT customer_id, count(*) AS n_orders
FROM orders
GROUP BY customer_id
HAVING count(*) > 2;
```
```
 customer_id | n_orders
-------------+----------
           2 |        3
           1 |        3
(2 rows)
```

`WHERE` filters rows **before** grouping, and `HAVING` filters groups **after**. Filtering in `WHERE` when you can is also faster, because fewer rows reach the grouping step.

### 9.3 Window functions cannot be filtered in `WHERE`

```sql error
SELECT name, salary FROM employees WHERE rank() OVER (ORDER BY salary DESC) <= 3;
```
```
ERROR:  window functions are not allowed in WHERE
```

Window functions run at step 5, after `WHERE`. BigQuery's `QUALIFY` (step 6) exists exactly for this. In PostgreSQL, filter in an outer query:

```sql
SELECT name, salary
FROM (SELECT name, salary, rank() OVER (ORDER BY salary DESC) AS rnk FROM employees) AS r
WHERE rnk <= 3;
```
```
 name  |  salary
-------+-----------
 Maria | 250000.00
 Tom   | 180000.00
 Priya | 150000.00
(3 rows)
```

### 9.4 `DISTINCT` and `ORDER BY`

With `SELECT DISTINCT`, `ORDER BY` can only use selected expressions, because sorting happens after duplicates are removed:

```sql error
SELECT DISTINCT country FROM customers ORDER BY signup_date;
```
```
ERROR:  for SELECT DISTINCT, ORDER BY expressions must appear in select list
```

---

## 10. Pipe syntax (BigQuery)

Since 2025 BigQuery has a **pipe syntax**, in which a query is written in the order it is evaluated. It starts with `FROM`, and each `|>` step takes the previous result as input:

```bigquery
-- sqlglot: skip (SQLGlot does not parse pipe syntax for every operator)
FROM shop.orders
|> WHERE status = 'delivered'
|> AGGREGATE COUNT(*) AS n_orders GROUP BY customer_id
|> WHERE n_orders > 1
|> ORDER BY n_orders DESC;
```

Each step can reference any column from the step before, so the alias problems of section 9 disappear. Pipe and standard syntax can be mixed in one query. PostgreSQL has no pipe syntax.

---

## 11. Common mistakes

| # | Mistake | What happens | Fix |
|---|---|---|---|
| 1 | No `ORDER BY`, expecting stable order | order changes unpredictably | always `ORDER BY` when order matters |
| 2 | `LIMIT` without `ORDER BY` | an arbitrary subset | sort first |
| 3 | Sorting on a non-unique column for pagination | rows repeat or vanish between pages | add a unique tie-breaker |
| 4 | Using a `SELECT` alias in `WHERE` | `column "x" does not exist` | repeat the expression, or use a subquery/CTE |
| 5 | Aggregate in `WHERE` | `aggregate functions are not allowed in WHERE` | `HAVING` |
| 6 | Window function in `WHERE` | error | outer query, or `QUALIFY` [BQ] |
| 7 | Assuming NULLs sort the same everywhere | PG: last in ASC; BQ: first in ASC | `NULLS FIRST` / `NULLS LAST` |
| 8 | `DISTINCT` to hide duplicate rows from a bad join | slow, and hides the bug | fix the join (chapter 6) |
| 9 | `SELECT *` in production queries | breaks on schema change; BigQuery bills every column | list columns |
| 10 | `DISTINCT ON` without a deciding `ORDER BY` | an arbitrary row per group | `ORDER BY key, decider` |
| 11 | Large `OFFSET` for pagination | slow on deep pages | keyset pagination |

---

## 12. Exercises

1. **Filter.** List the name and price of products in `Electronics` or `Home` that cost less than 100, cheapest first.
2. **Aliases.** Return each order item with `line_total`, and keep only lines over 50, without repeating the expression in `WHERE`. Use a subquery.
3. **Distinct.** How many distinct countries do customers come from? How many distinct (country, city) pairs, and how is the NULL city handled?
4. **Latest per group.** For each customer with orders, show their **first** order with `DISTINCT ON`. Then write it again with `row_number()` in a subquery.
5. **NULL ordering.** List customers by `email`, with the missing email first. Then reproduce PostgreSQL's default order explicitly.
6. **Ties.** Ordering employees by salary, predict how many rows `FETCH FIRST 1 ROWS WITH TIES`, `FETCH FIRST 2 ROWS WITH TIES` and `FETCH FIRST 3 ROWS WITH TIES` return, then check. Explain each count.
7. **Pagination.** Page through `orders` by `order_date DESC` two rows at a time with `LIMIT`/`OFFSET`. Then write page 3 as a keyset query.
8. **VALUES.** Build an inline table of `(country, region)` for India, UK, Spain, Japan, Nigeria and Singapore, and join it to `customers` to count customers per region.
9. **Order of evaluation.** Write a query that fails because it uses an alias in `HAVING`, then fix it. (PostgreSQL does **not** allow `SELECT` aliases in `HAVING`.)
10. **BigQuery.** Write `SELECT * EXCEPT` and `SELECT * REPLACE` queries on `shop.orders` that drop `customer_id` and upper-case `status`.

---

## 13. Cheat sheet

```
WRITE ORDER   SELECT DISTINCT .. FROM .. WHERE .. GROUP BY .. HAVING .. QUALIFY .. ORDER BY .. LIMIT
RUN ORDER     FROM -> WHERE -> GROUP BY -> HAVING -> window -> QUALIFY -> SELECT -> DISTINCT -> ORDER BY -> LIMIT
ALIASES       col AS name   table AS t (then you must use t)   "Quoted Alias" [PG]   `Quoted` [BQ]
              SELECT aliases: usable in ORDER BY; NOT in WHERE / HAVING / GROUP BY [PG*]
              (*PG allows output column names in GROUP BY; BQ allows aliases in GROUP BY)
DISTINCT      whole output row; NULLs equal    count(DISTINCT x) skips NULLs
DISTINCT ON   [PG] SELECT DISTINCT ON (k) ... ORDER BY k, decider    BQ: QUALIFY ROW_NUMBER() = 1
ORDER BY      col [ASC|DESC] [NULLS FIRST|LAST], alias, expression, position (avoid)
              default NULLs: PG = largest (last in ASC)   BQ = smallest (first in ASC)
              add a unique tie-breaker for deterministic order
LIMIT         LIMIT n OFFSET k    FETCH FIRST n ROWS ONLY | WITH TIES [PG]
BQ STAR       SELECT * EXCEPT (a, b)   SELECT * REPLACE (expr AS col)    [PG: list columns]
INLINE        PG: (VALUES (..), (..)) AS t(a, b)    unnest(arr1, arr2) AS t(a, b)
              BQ: FROM UNNEST([STRUCT(1 AS a, 'x' AS b), (2, 'y')])
PIPES [BQ]    FROM t |> WHERE .. |> AGGREGATE .. GROUP BY .. |> ORDER BY ..
```

---

### Sources

- PostgreSQL 19 documentation: `SELECT` (including `DISTINCT ON`, `FETCH FIRST ... WITH TIES`, `NULLS FIRST/LAST`), `VALUES` lists, Table expressions.
- BigQuery GoogleSQL reference: Query syntax (`SELECT * EXCEPT`, `SELECT * REPLACE`, `QUALIFY`, `UNNEST`, `ORDER BY` NULL ordering), Pipe query syntax.
- All PostgreSQL outputs and error messages above were produced by running the examples on PostgreSQL 19.0 (PGlite 0.6.1).
