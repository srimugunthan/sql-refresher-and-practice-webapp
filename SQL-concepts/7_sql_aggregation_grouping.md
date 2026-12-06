# SQL Aggregation & Grouping: A Hands-On Tutorial

Every PostgreSQL example here was run on **PostgreSQL 19.0** (PGlite 0.6.1) against the sample database in `seed/seed_postgres.sql`, and the outputs shown are real. BigQuery examples (marked **BigQuery**) were **not run**: they follow the GoogleSQL reference and were syntax-checked with SQLGlot. In result tables, `NULL` means SQL NULL.

**Contents**

1. The mental model
2. `COUNT`, `SUM`, `AVG`, `MIN`, `MAX`
3. `GROUP BY` and `HAVING`
4. `GROUP BY ALL` (BigQuery)
5. `ROLLUP`, `CUBE`, `GROUPING SETS`, `GROUPING()`
6. Conditional aggregation: `FILTER` and `COUNTIF`
7. Collecting values: `string_agg`, `array_agg`, `jsonb_agg`, `bool_and` (PostgreSQL)
8. BigQuery aggregates: `STRING_AGG`, `ARRAY_AGG`, `ANY_VALUE`, `MAX_BY`, `MIN_BY`
9. Ordered-set aggregates: percentiles and mode
10. Approximate aggregation (BigQuery)
11. Common mistakes
12. Exercises
13. Cheat sheet

---

## 1. The mental model

An **aggregate function** collapses many rows into one value. `GROUP BY` decides which rows are collapsed together:

```
 orders                         GROUP BY status              one row per group
 ┌─────┬───────────┐           ┌───────────┬─────────┐      ┌───────────┬──────────┐
 │ 101 │ delivered │ ─┐        │ delivered │ 101 102 │ ───► │ delivered │ count: 7 │
 │ 104 │ shipped   │  ├──────► │ shipped   │ 104 108 │ ───► │ shipped   │ count: 2 │
 │ 109 │ pending   │ ─┘        │ pending   │ 109 112 │ ───► │ pending   │ count: 2 │
 └─────┴───────────┘           └───────────┴─────────┘      └───────────┴──────────┘
```

After `GROUP BY`, each output row stands for a whole group. So `SELECT` may contain only:

- the grouping columns (or expressions of them),
- aggregate functions,
- columns that are **functionally dependent** on the grouping key (in PostgreSQL, the other columns of a table whose primary key you grouped by).

Without `GROUP BY`, an aggregate treats the whole table as one group and returns exactly one row, **even if the table is empty**.

---

## 2. `COUNT`, `SUM`, `AVG`, `MIN`, `MAX`

```sql
SELECT count(*) AS n_items, sum(quantity) AS units, avg(quantity) AS avg_units,
       min(unit_price) AS cheapest, max(unit_price) AS dearest
FROM order_items;
```
```
 n_items | units |     avg_units      | cheapest | dearest
---------+-------+--------------------+----------+---------
      18 |    41 | 2.2777777777777778 |     4.75 | 1299.00
(1 row)
```

### 2.1 NULLs are ignored, except by `count(*)`

```sql
SELECT count(*) AS rows, count(email) AS with_email, count(city) AS with_city,
       count(DISTINCT country) AS countries
FROM customers;
```
```
 rows | with_email | with_city | countries
------+------------+-----------+-----------
    8 |          7 |         7 |         6
(1 row)
```

- `count(*)` counts rows.
- `count(expr)` counts rows where `expr` is not NULL.
- `count(DISTINCT expr)` counts distinct non-NULL values.

`sum`, `avg`, `min` and `max` skip NULLs too, which changes averages:

```sql
SELECT avg(x) AS avg_ignoring_null, avg(coalesce(x, 0)) AS avg_null_as_zero, sum(x) / count(*) AS sum_over_all_rows
FROM (VALUES (10), (20), (NULL)) AS t(x);
```
```
  avg_ignoring_null  |  avg_null_as_zero   | sum_over_all_rows
---------------------+---------------------+-------------------
 15.0000000000000000 | 10.0000000000000000 |                10
(1 row)
```

Which one is right depends on what NULL means in your data: "unknown" (skip it) or "zero" (count it).

### 2.2 Empty input

With no rows, `count` returns 0 but `sum` / `avg` / `min` / `max` return **NULL**, not 0:

```sql
SELECT count(*) AS n, sum(quantity) AS total, max(unit_price) AS dearest
FROM order_items WHERE quantity > 100;
```
```
 n | total | dearest
---+-------+---------
 0 |  NULL |    NULL
(1 row)
```

Wrap the result in `coalesce(sum(x), 0)` when a report needs a number.

### 2.3 Result types

`sum` of an `integer` column returns `bigint`, so it does not overflow easily. `avg` of integers returns `numeric` in PostgreSQL and `FLOAT64` in BigQuery:

```sql
SELECT pg_typeof(sum(quantity)) AS sum_type, pg_typeof(avg(quantity)) AS avg_type,
       round(avg(quantity), 2) AS avg_rounded
FROM order_items;
```
```
 sum_type | avg_type | avg_rounded
----------+----------+-------------
 bigint   | numeric  |        2.28
(1 row)
```

---

## 3. `GROUP BY` and `HAVING`

```sql
SELECT status, count(*) AS n_orders
FROM orders
GROUP BY status
ORDER BY n_orders DESC, status;
```
```
  status   | n_orders
-----------+----------
 delivered |        7
 pending   |        2
 shipped   |        2
 cancelled |        1
(4 rows)
```

Group by several columns, or by an expression:

```sql
SELECT date_trunc('month', order_date)::date AS month, status, count(*) AS n
FROM orders
GROUP BY month, status
ORDER BY month, status;
```
```
   month    |  status   | n
------------+-----------+---
 2024-03-01 | delivered | 3
 2024-04-01 | cancelled | 1
 2024-04-01 | delivered | 1
 2024-04-01 | shipped   | 1
 2024-05-01 | delivered | 1
 2024-05-01 | shipped   | 1
 2024-06-01 | delivered | 2
 2024-06-01 | pending   | 1
 2024-07-01 | pending   | 1
(9 rows)
```

PostgreSQL lets you group by an output column **alias** (`month` above) or a position (`GROUP BY 1, 2`). BigQuery allows both too.

### 3.1 Every non-aggregated column must be grouped

```sql error
SELECT customer_id, order_date, count(*) FROM orders GROUP BY customer_id;
```
```
ERROR:  column "orders.order_date" must appear in the GROUP BY clause or be used in an aggregate function
```

Which `order_date` should a group of three orders show? The database refuses to guess. Either group by it, or aggregate it (`max(order_date)`).

### 3.2 Functional dependency (PostgreSQL)

Grouping by a table's **primary key** lets you select its other columns without listing them, because they cannot vary within the group:

```sql
SELECT c.customer_id, c.name, c.country, count(o.order_id) AS n_orders
FROM customers AS c
LEFT JOIN orders AS o ON o.customer_id = c.customer_id
GROUP BY c.customer_id
ORDER BY n_orders DESC, c.customer_id
LIMIT 4;
```
```
 customer_id |    name     |  country  | n_orders
-------------+-------------+-----------+----------
           1 | Asha Rao    | India     |        3
           2 | Ben Carter  | UK        |        3
           3 | Chen Wei    | Singapore |        2
           4 | Diana Lopez | Spain     |        1
(4 rows)
```

BigQuery does not do this analysis (its keys are not enforced), so there you list `c.name, c.country` in `GROUP BY`, wrap them in `ANY_VALUE()`, or use `GROUP BY ALL` (section 4).

### 3.3 `HAVING` filters groups

`WHERE` filters rows before grouping. `HAVING` filters groups after:

```sql
SELECT customer_id, count(*) AS n_orders, sum(oi.quantity * oi.unit_price) AS revenue
FROM orders AS o
JOIN order_items AS oi USING (order_id)
WHERE o.status <> 'cancelled'
GROUP BY customer_id
HAVING sum(oi.quantity * oi.unit_price) > 200
ORDER BY revenue DESC;
```
```
 customer_id | n_orders | revenue
-------------+----------+---------
           3 |        4 | 1547.99
           1 |        5 | 1483.50
           2 |        5 |  499.15
(3 rows)
```

`n_orders` here counts **order lines**, not orders, because of the join. Use `count(DISTINCT order_id)` for orders (chapter 6, fan-out).

---

## 4. `GROUP BY ALL` (BigQuery)

BigQuery's `GROUP BY ALL` groups by every `SELECT` expression that is not an aggregate. You no longer have to keep two lists in sync:

```bigquery
SELECT c.country, DATE_TRUNC(o.order_date, MONTH) AS month, COUNT(*) AS n_orders
FROM shop.orders AS o
JOIN shop.customers AS c USING (customer_id)
GROUP BY ALL
ORDER BY month, country;
```

`GROUP BY ALL` was added to PostgreSQL 19 betas but **reverted before the release**, so PostgreSQL 19 does not have it:

```sql error
SELECT status, count(*) FROM orders GROUP BY ALL;
```
```
ERROR:  syntax error at or near ";"
```

In PostgreSQL, list the columns, or use positions (`GROUP BY 1, 2`).

---

## 5. `ROLLUP`, `CUBE`, `GROUPING SETS`, `GROUPING()`

These produce **several levels of grouping** in one query: details plus subtotals plus a grand total.

`ROLLUP (a, b)` produces the groupings `(a, b)`, `(a)` and `()`, a hierarchy of subtotals:

```sql
SELECT p.category, p.name, sum(oi.quantity) AS units
FROM order_items AS oi JOIN products AS p USING (product_id)
GROUP BY ROLLUP (p.category, p.name)
ORDER BY p.category NULLS LAST, p.name NULLS LAST;
```
```
  category   |      name      | units
-------------+----------------+-------
 Electronics | Laptop Pro 14  |     3
 Electronics | USB-C Hub      |     4
 Electronics | Wireless Mouse |     4
 Electronics | NULL           |    11
 Home        | Desk Lamp      |     3
 Home        | Office Chair   |     3
 Home        | NULL           |     6
 Stationery  | Gel Pens (10)  |     7
 Stationery  | Notebook A5    |    17
 Stationery  | NULL           |    24
 NULL        | NULL           |    41
(11 rows)
```

In the subtotal rows, the rolled-up column is NULL. `GROUPING(col)` returns 1 when a NULL means "this is a subtotal" rather than "the data is NULL". Use it to label the rows:

```sql
SELECT CASE WHEN GROUPING(p.category) = 1 THEN 'ALL CATEGORIES' ELSE p.category END AS category,
       sum(oi.quantity * oi.unit_price) AS revenue,
       GROUPING(p.category) AS is_total
FROM order_items AS oi JOIN products AS p USING (product_id)
GROUP BY ROLLUP (p.category)
ORDER BY is_total, category;
```
```
    category    | revenue | is_total
----------------+---------+----------
 Electronics    | 4127.50 |        0
 Home           |  653.99 |        0
 Stationery     |  138.15 |        0
 ALL CATEGORIES | 4919.64 |        1
(4 rows)
```

`CUBE (a, b)` produces **every combination**: `(a, b)`, `(a)`, `(b)`, `()`. `GROUPING SETS` lists exactly the groupings you want:

```sql
SELECT c.country, o.status, count(*) AS n
FROM orders AS o JOIN customers AS c USING (customer_id)
WHERE c.country IN ('UK', 'Singapore')
GROUP BY GROUPING SETS ((c.country), (o.status), ())
ORDER BY GROUPING(c.country), c.country, GROUPING(o.status), o.status;
```
```
  country  |  status   | n
-----------+-----------+---
 Singapore | NULL      | 2
 UK        | NULL      | 4
 NULL      | delivered | 3
 NULL      | pending   | 2
 NULL      | shipped   | 1
 NULL      | NULL      | 6
(6 rows)
```

That single query returned a count per country, a count per status, and the grand total. BigQuery supports `ROLLUP`, `CUBE`, `GROUPING SETS` and `GROUPING()` with the same meaning.

---

## 6. Conditional aggregation: `FILTER` and `COUNTIF`

To compute several differently filtered aggregates in **one pass**, PostgreSQL adds a `FILTER (WHERE ...)` clause to any aggregate:

```sql
SELECT c.country,
       count(*) AS orders,
       count(*) FILTER (WHERE o.status = 'delivered') AS delivered,
       count(*) FILTER (WHERE o.status IN ('pending', 'shipped')) AS open,
       round(100.0 * count(*) FILTER (WHERE o.status = 'delivered') / count(*), 1) AS pct_delivered
FROM orders AS o JOIN customers AS c USING (customer_id)
GROUP BY c.country
ORDER BY orders DESC, c.country;
```
```
  country  | orders | delivered | open | pct_delivered
-----------+--------+-----------+------+---------------
 UK        |      4 |         2 |    2 |          50.0
 India     |      3 |         2 |    1 |          66.7
 Singapore |      2 |         1 |    1 |          50.0
 Nigeria   |      1 |         1 |    0 |         100.0
 Spain     |      1 |         0 |    0 |           0.0
(5 rows)
```

The portable form, which works everywhere, is `CASE` inside the aggregate. A `CASE` without `ELSE` yields NULL, which aggregates skip:

```sql
SELECT sum(CASE WHEN status = 'delivered' THEN 1 ELSE 0 END) AS delivered,
       count(CASE WHEN status = 'pending' THEN 1 END) AS pending
FROM orders;
```
```
 delivered | pending
-----------+---------
         7 |       2
(1 row)
```

This is also how you **pivot** rows into columns (chapter 20 covers `PIVOT` and `crosstab`):

```sql
SELECT p.category,
       sum(oi.quantity) FILTER (WHERE o.order_date <  '2024-05-01') AS units_before_may,
       sum(oi.quantity) FILTER (WHERE o.order_date >= '2024-05-01') AS units_from_may
FROM order_items AS oi
JOIN orders AS o USING (order_id)
JOIN products AS p USING (product_id)
GROUP BY p.category ORDER BY p.category;
```
```
  category   | units_before_may | units_from_may
-------------+------------------+----------------
 Electronics |                6 |              5
 Home        |                3 |              3
 Stationery  |               15 |              9
(3 rows)
```

BigQuery has `COUNTIF` and `SUM(IF(...))`, and since 2026 (in Preview) a `WHERE` clause inside aggregate calls:

```bigquery
SELECT c.country,
       COUNT(*) AS orders,
       COUNTIF(o.status = 'delivered') AS delivered,
       SUM(IF(o.status = 'pending', 1, 0)) AS pending,
       ROUND(100 * SAFE_DIVIDE(COUNTIF(o.status = 'delivered'), COUNT(*)), 1) AS pct_delivered
FROM shop.orders AS o JOIN shop.customers AS c USING (customer_id)
GROUP BY c.country;
```

---

## 7. Collecting values: `string_agg`, `array_agg`, `jsonb_agg`, `bool_and` (PostgreSQL)

These aggregates gather the values of a group into one string, array or JSON value. Put an `ORDER BY` **inside** the call to control element order. Without it, the order is unspecified:

```sql
SELECT c.name,
       string_agg(o.order_id::text, ', ' ORDER BY o.order_date) AS order_ids,
       array_agg(o.status ORDER BY o.order_date) AS statuses
FROM customers AS c JOIN orders AS o USING (customer_id)
GROUP BY c.name ORDER BY c.name LIMIT 3;
```
```
    name    |   order_ids   |           statuses
------------+---------------+-------------------------------
 Asha Rao   | 101, 103, 108 | {delivered,delivered,shipped}
 Ben Carter | 102, 106, 112 | {delivered,delivered,pending}
 Chen Wei   | 104, 110      | {shipped,delivered}
(3 rows)
```

`array_agg(DISTINCT ...)` de-duplicates, and `FILTER` drops values. Unlike most aggregates, `array_agg` **keeps NULLs**:

```sql
SELECT array_agg(city) AS with_nulls,
       array_agg(DISTINCT city) FILTER (WHERE city IS NOT NULL) AS distinct_non_null
FROM customers WHERE country = 'UK';
```
```
      with_nulls      | distinct_non_null
----------------------+-------------------
 {London,London,NULL} | {London}
(1 row)
```

`jsonb_agg` and `jsonb_object_agg` build JSON, which is a common way to return nested data from one query:

```sql
SELECT o.order_id,
       jsonb_agg(jsonb_build_object('product', p.name, 'qty', oi.quantity) ORDER BY p.name) AS items
FROM orders AS o
JOIN order_items AS oi USING (order_id)
JOIN products AS p USING (product_id)
WHERE o.order_id IN (101, 104)
GROUP BY o.order_id ORDER BY o.order_id;
```
```
 order_id |                                       items
----------+-----------------------------------------------------------------------------------
      101 | [{"qty": 1, "product": "Laptop Pro 14"}, {"qty": 1, "product": "Wireless Mouse"}]
      104 | [{"qty": 2, "product": "Desk Lamp"}, {"qty": 1, "product": "Office Chair"}]
(2 rows)
```

```sql
SELECT jsonb_object_agg(status, n) AS status_counts
FROM (SELECT status, count(*) AS n FROM orders GROUP BY status) AS s;
```
```
                        status_counts
--------------------------------------------------------------
 {"pending": 2, "shipped": 2, "cancelled": 1, "delivered": 7}
(1 row)
```

`bool_and` is true only if every value is true. `bool_or` is true if any value is:

```sql
SELECT customer_id,
       bool_and(status = 'delivered') AS all_delivered,
       bool_or(status = 'pending') AS any_pending
FROM orders WHERE customer_id IS NOT NULL
GROUP BY customer_id ORDER BY customer_id;
```
```
 customer_id | all_delivered | any_pending
-------------+---------------+-------------
           1 | f             | f
           2 | f             | t
           3 | f             | f
           4 | f             | f
           5 | t             | f
           6 | f             | t
(6 rows)
```

PostgreSQL 16+ also supports the SQL-standard `json_arrayagg` and `json_objectagg`, and `any_value`, which returns an arbitrary value from the group. `range_agg` merges ranges into a multirange.

---

## 8. BigQuery aggregates: `STRING_AGG`, `ARRAY_AGG`, `ANY_VALUE`, `MAX_BY`, `MIN_BY`

```bigquery
SELECT c.name,
       STRING_AGG(CAST(o.order_id AS STRING), ', ' ORDER BY o.order_date) AS order_ids,
       ARRAY_AGG(o.status ORDER BY o.order_date LIMIT 2) AS first_two_statuses,
       ARRAY_AGG(c.city IGNORE NULLS) AS cities,
       ANY_VALUE(c.country) AS country
FROM shop.customers AS c JOIN shop.orders AS o USING (customer_id)
GROUP BY c.name;
```

Things to know:

- `ARRAY_AGG` **fails** if it meets a NULL element, because BigQuery arrays cannot hold NULL. Add `IGNORE NULLS`.
- `ARRAY_AGG(... ORDER BY ... LIMIT n)` is a compact top-N per group.
- `MAX_BY(x, y)` returns the `x` from the row with the largest `y` ("the name of the best-paid employee"). `MIN_BY` is the mirror. `ANY_VALUE` returns any value from the group.

```bigquery
SELECT dept, MAX_BY(name, salary) AS best_paid, MIN_BY(name, hire_date) AS longest_serving
FROM shop.employees
GROUP BY dept;
```

PostgreSQL 19 has no `max_by`. The idiom is `(array_agg(x ORDER BY y DESC))[1]`, or `DISTINCT ON`:

```sql
SELECT dept,
       (array_agg(name ORDER BY salary DESC, emp_id))[1] AS best_paid,
       (array_agg(name ORDER BY hire_date))[1] AS longest_serving
FROM employees
GROUP BY dept ORDER BY dept;
```
```
    dept     | best_paid | longest_serving
-------------+-----------+-----------------
 Engineering | Tom       | Tom
 Exec        | Maria     | Maria
 Sales       | Priya     | Priya
(3 rows)
```

---

## 9. Ordered-set aggregates: percentiles and mode

An **ordered-set aggregate** needs its input sorted. You give the sort in `WITHIN GROUP (ORDER BY ...)`:

```sql
SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY salary) AS median_interpolated,
       percentile_disc(0.5) WITHIN GROUP (ORDER BY salary) AS median_actual_value,
       percentile_cont(ARRAY[0.25, 0.75]) WITHIN GROUP (ORDER BY salary) AS quartiles,
       mode() WITHIN GROUP (ORDER BY salary) AS most_common_salary
FROM employees;
```
```
 median_interpolated | median_actual_value |   quartiles    | most_common_salary
---------------------+---------------------+----------------+--------------------
              122500 |           120000.00 | {93750,157500} |           90000.00
(1 row)
```

- `percentile_cont` **interpolates** between values, so the median of an even count can be a value nobody earns.
- `percentile_disc` returns an **actual** value from the data.
- `mode()` returns the most frequent value. Raj and Noah share 90,000, so that is the mode.

They combine with `GROUP BY` like any aggregate:

```sql
SELECT dept, count(*) AS n, percentile_cont(0.5) WITHIN GROUP (ORDER BY salary) AS median_salary
FROM employees GROUP BY dept ORDER BY dept;
```
```
    dept     | n | median_salary
-------------+---+---------------
 Engineering | 4 |        122500
 Exec        | 1 |        250000
 Sales       | 3 |         90000
(3 rows)
```

In BigQuery, `PERCENTILE_CONT` and `PERCENTILE_DISC` are **window** functions, not aggregates. In a `GROUP BY` query use `APPROX_QUANTILES`. For an exact median, compute the window function and de-duplicate:

```bigquery
SELECT dept, APPROX_QUANTILES(salary, 2)[OFFSET(1)] AS approx_median
FROM shop.employees
GROUP BY dept;

SELECT DISTINCT dept, PERCENTILE_CONT(salary, 0.5) OVER (PARTITION BY dept) AS exact_median
FROM shop.employees;
```

---

## 10. Approximate aggregation (BigQuery)

On billions of rows, exact `COUNT(DISTINCT)` and percentiles are expensive. BigQuery's approximate functions trade a small, bounded error (typically around 1%) for much less memory and time:

```bigquery
SELECT APPROX_COUNT_DISTINCT(user_id) AS approx_users,
       APPROX_QUANTILES(TIMESTAMP_DIFF(event_time, TIMESTAMP '2024-05-18', MINUTE), 4) AS quartile_minutes,
       APPROX_TOP_COUNT(event_type, 2) AS top_event_types
FROM shop.events;
```

- `APPROX_QUANTILES(x, n)` returns an array of n + 1 boundaries: min, the quantiles, max.
- `APPROX_TOP_COUNT(x, n)` returns the n most frequent values with their counts, as an array of structs.

**HyperLogLog++ sketches** go further: compute a compact sketch per day once, store it, and merge sketches later to get distinct counts over any period, without rescanning raw data:

```bigquery
-- one sketch per day
CREATE TEMP TABLE daily_sketch AS
SELECT DATE(event_time) AS day, HLL_COUNT.INIT(user_id) AS users_sketch
FROM shop.events GROUP BY day;

-- distinct users across all days, from the sketches
SELECT HLL_COUNT.MERGE(users_sketch) AS distinct_users FROM daily_sketch;
```

Distinct counts **cannot be summed across days**: the same user active on two days would be counted twice. Sketches solve exactly that. PostgreSQL has no built-in approximate aggregates. The `hll` extension (not in PGlite) provides HyperLogLog, and exact `count(DISTINCT)` is fine at PostgreSQL's usual scale.

BigQuery also has a Preview feature (2026) for **multi-level aggregation**, which aggregates over aggregates in one query without a subquery. Check the release notes before relying on Preview syntax.

---

## 11. Common mistakes

| # | Mistake | What happens | Fix |
|---|---|---|---|
| 1 | Non-aggregated column not in `GROUP BY` | `must appear in the GROUP BY clause` error | group it, aggregate it, or group by the PK [PG] |
| 2 | `count(col)` when you meant rows | NULLs are not counted | `count(*)` |
| 3 | `avg` over data with NULLs meaning 0 | average too high | `avg(coalesce(x, 0))` |
| 4 | `sum` on no rows | NULL, not 0 | `coalesce(sum(x), 0)` |
| 5 | Aggregate condition in `WHERE` | error | `HAVING` |
| 6 | Counting after a fan-out join | counts lines, not orders | `count(DISTINCT id)`, or pre-aggregate |
| 7 | `string_agg` / `array_agg` without inner `ORDER BY` | random element order | `agg(x ORDER BY y)` |
| 8 | `ARRAY_AGG` over NULLs in BigQuery | error | `IGNORE NULLS` |
| 9 | Treating `ROLLUP` NULLs as data NULLs | mislabelled totals | `GROUPING(col)` |
| 10 | Summing daily distinct counts | users double-counted | count over the whole period, or HLL sketches [BQ] |
| 11 | `percentile_cont` when you need a real value | interpolated values | `percentile_disc` |
| 12 | `GROUP BY ALL` in PostgreSQL 19 | syntax error | list columns or positions |

---

## 12. Exercises

1. **Basics.** For each product category: number of distinct products sold, units sold, revenue, and average unit price, sorted by revenue.
2. **NULL counting.** In one query, count customers, customers with an email, customers with a city, and customers missing either.
3. **HAVING.** List customers who placed at least two orders that were not cancelled, with their order count and first order date.
4. **Functional dependency.** Rewrite exercise 3 to also show the customer's name and country, grouping only by `customer_id` in PostgreSQL. Then explain what BigQuery would need.
5. **ROLLUP.** Revenue by country and city with country subtotals and a grand total. Label subtotal rows with `GROUPING()`.
6. **FILTER.** One row per month with the number of orders in each status as separate columns.
7. **Collect.** For each order, return a comma-separated list of product names in alphabetical order and a JSON array of `{product, qty}` objects.
8. **bool_and.** Find customers all of whose orders are delivered.
9. **max_by.** For each department, return the most recently hired employee's name without a subquery (PostgreSQL idiom). Write the BigQuery version with `MAX_BY`.
10. **Percentiles.** Compute the median and 90th percentile of order value (sum of line totals per order), both interpolated and discrete.
11. **Sketch thinking.** Explain with numbers from `events` why summing daily distinct users overcounts. Compute both the sum of daily distinct users and the true distinct users for 18–20 May.

---

## 13. Cheat sheet

```
AGGREGATES   count(*) rows | count(x) non-NULL | count(DISTINCT x) | sum avg min max (skip NULLs)
EMPTY INPUT  count -> 0, sum/avg/min/max -> NULL   (coalesce(sum(x), 0))
TYPES        PG: sum(int) -> bigint, avg(int) -> numeric    BQ: AVG -> FLOAT64
GROUP BY     every non-aggregated SELECT column grouped; PG: grouping by PK allows its other columns
             group by expressions, aliases, positions    BQ: GROUP BY ALL (PG 19: no)
HAVING       filters groups after aggregation; WHERE filters rows before
SUBTOTALS    ROLLUP(a, b) = (a,b),(a),()   CUBE(a, b) = all combos   GROUPING SETS ((a),(b),())
             GROUPING(col) = 1 on subtotal rows
CONDITIONAL  PG: agg(x) FILTER (WHERE cond)   portable: sum(CASE WHEN .. THEN 1 ELSE 0 END)
             BQ: COUNTIF(cond), SUM(IF(cond, x, 0))
COLLECT PG   string_agg(x, ', ' ORDER BY y)  array_agg(x ORDER BY y) (keeps NULLs)  array_agg(DISTINCT x)
             jsonb_agg  jsonb_object_agg(k, v)  bool_and  bool_or  any_value  range_agg  json_arrayagg
COLLECT BQ   STRING_AGG(x, ', ' ORDER BY y)  ARRAY_AGG(x IGNORE NULLS ORDER BY y LIMIT n)
             ANY_VALUE  MAX_BY(x, y)  MIN_BY(x, y)    PG idiom: (array_agg(x ORDER BY y DESC))[1]
PERCENTILES  PG: percentile_cont(0.5) WITHIN GROUP (ORDER BY x)  percentile_disc  mode()
             BQ: PERCENTILE_CONT(x, 0.5) OVER (...) (window only), APPROX_QUANTILES(x, 100)[OFFSET(50)]
APPROX [BQ]  APPROX_COUNT_DISTINCT  APPROX_QUANTILES  APPROX_TOP_COUNT  HLL_COUNT.INIT/MERGE/EXTRACT
```

---

### Sources

- PostgreSQL 19 documentation: Aggregate Functions (general-purpose, statistical, ordered-set, hypothetical-set), `GROUPING SETS`, `CUBE`, and `ROLLUP`, Aggregate Expressions (`FILTER`, `ORDER BY` in aggregates), `GROUP BY` and functional dependency.
- BigQuery GoogleSQL reference: Aggregate functions (`ARRAY_AGG`, `STRING_AGG`, `ANY_VALUE`, `MAX_BY`, `MIN_BY`, `COUNTIF`), `GROUP BY ALL`, Approximate aggregate functions, HyperLogLog++ functions, Navigation functions (`PERCENTILE_CONT`).
- PostgreSQL 19 release notes (on `GROUP BY ALL` being reverted).
- All PostgreSQL outputs and error messages above were produced by running the examples on PostgreSQL 19.0 (PGlite 0.6.1).
