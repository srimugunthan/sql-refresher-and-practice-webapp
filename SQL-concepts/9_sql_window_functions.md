# SQL Window Functions: A Hands-On Tutorial

Every PostgreSQL example here was run on **PostgreSQL 19.0** (PGlite 0.6.1) against the sample database in `seed/seed_postgres.sql`, and the outputs shown are real. BigQuery examples (marked **BigQuery**) were **not run**: they follow the GoogleSQL reference and were syntax-checked with SQLGlot. In result tables, `NULL` means SQL NULL.

**Contents**

1. The mental model
2. `OVER`, `PARTITION BY`, `ORDER BY`
3. Ranking functions
4. Offset functions: `LAG`, `LEAD`, `FIRST_VALUE`, `LAST_VALUE`, `NTH_VALUE`
5. Aggregate windows: running totals, moving averages, shares
6. Frames: `ROWS`, `RANGE`, `GROUPS`, and the default-frame pitfall
7. Frame exclusion (`EXCLUDE`)
8. Named windows (`WINDOW`)
9. Filtering on window results: `QUALIFY`
10. `IGNORE NULLS` / `RESPECT NULLS`
11. Common mistakes
12. Exercises
13. Cheat sheet

---

## 1. The mental model

`GROUP BY` collapses each group into **one** row. A window function computes a value **over a set of related rows** (the "window") but **keeps every row**:

```
 GROUP BY dept                     avg(salary) OVER (PARTITION BY dept)
 ┌─────────────┬─────────┐         ┌───────┬─────────────┬────────┬──────────┐
 │ Engineering │ 130000  │         │ Tom   │ Engineering │ 180000 │ 130000   │
 │ Sales       │ 110000  │         │ Liam  │ Engineering │ 120000 │ 130000   │
 └─────────────┴─────────┘         │ Priya │ Sales       │ 150000 │ 110000   │
   one row per group               │ Raj   │ Sales       │  90000 │ 110000   │
                                   └───────┴─────────────┴────────┴──────────┘
                                     every row kept, group value attached
```

The window of each row is defined by three parts of `OVER (...)`:

- **`PARTITION BY`**: which rows belong together (like `GROUP BY`, but without collapsing).
- **`ORDER BY`**: the order of rows inside the partition. It is needed for ranking, offsets and running totals.
- **frame**: which rows, relative to the current one, the function sees (section 6).

Window functions run after `WHERE`, `GROUP BY` and `HAVING`, and before `ORDER BY` / `LIMIT` (chapter 4). So you cannot filter on them in `WHERE`, but you can window over the results of a `GROUP BY`.

---

## 2. `OVER`, `PARTITION BY`, `ORDER BY`

An empty `OVER ()` makes the whole result one window:

```sql
SELECT name, salary, avg(salary) OVER () AS company_avg, salary - avg(salary) OVER () AS diff
FROM employees ORDER BY emp_id LIMIT 4;
```
```
 name  |  salary   |     company_avg     |        diff
-------+-----------+---------------------+---------------------
 Maria | 250000.00 | 137500.000000000000 | 112500.000000000000
 Tom   | 180000.00 | 137500.000000000000 |  42500.000000000000
 Priya | 150000.00 | 137500.000000000000 |  12500.000000000000
 Liam  | 120000.00 | 137500.000000000000 | -17500.000000000000
(4 rows)
```

`PARTITION BY` restarts the calculation for each group:

```sql
SELECT name, dept, salary,
       round(avg(salary) OVER (PARTITION BY dept), 0) AS dept_avg,
       count(*) OVER (PARTITION BY dept) AS dept_size,
       max(salary) OVER (PARTITION BY dept) AS dept_max
FROM employees ORDER BY dept, salary DESC;
```
```
 name  |    dept     |  salary   | dept_avg | dept_size | dept_max
-------+-------------+-----------+----------+-----------+-----------
 Tom   | Engineering | 180000.00 |   130000 |         4 | 180000.00
 Sofia | Engineering | 125000.00 |   130000 |         4 | 180000.00
 Liam  | Engineering | 120000.00 |   130000 |         4 | 180000.00
 Emma  | Engineering |  95000.00 |   130000 |         4 | 180000.00
 Maria | Exec        | 250000.00 |   250000 |         1 | 250000.00
 Priya | Sales       | 150000.00 |   110000 |         3 | 150000.00
 Raj   | Sales       |  90000.00 |   110000 |         3 | 150000.00
 Noah  | Sales       |  90000.00 |   110000 |         3 | 150000.00
(8 rows)
```

Adding `ORDER BY` inside `OVER` changes aggregates into **running** aggregates, because the default frame becomes "from the start of the partition up to this row" (section 6):

```sql
SELECT name, hire_date, salary,
       count(*) OVER (ORDER BY hire_date) AS headcount_so_far,
       sum(salary) OVER (ORDER BY hire_date) AS payroll_so_far
FROM employees ORDER BY hire_date;
```
```
 name  | hire_date  |  salary   | headcount_so_far | payroll_so_far
-------+------------+-----------+------------------+----------------
 Maria | 2015-01-10 | 250000.00 |                1 |      250000.00
 Tom   | 2016-03-01 | 180000.00 |                2 |      430000.00
 Priya | 2017-07-15 | 150000.00 |                3 |      580000.00
 Liam  | 2019-02-11 | 120000.00 |                4 |      700000.00
 Sofia | 2020-09-01 | 125000.00 |                5 |      825000.00
 Raj   | 2021-01-05 |  90000.00 |                6 |      915000.00
 Noah  | 2022-11-30 |  90000.00 |                7 |     1005000.00
 Emma  | 2023-06-19 |  95000.00 |                8 |     1100000.00
(8 rows)
```

Window functions can use grouped results. Here is revenue per month together with a running total:

```sql
SELECT date_trunc('month', o.order_date)::date AS month,
       sum(oi.quantity * oi.unit_price) AS revenue,
       sum(sum(oi.quantity * oi.unit_price)) OVER (ORDER BY date_trunc('month', o.order_date)::date) AS running_revenue
FROM orders AS o JOIN order_items AS oi USING (order_id)
WHERE o.status <> 'cancelled'
GROUP BY 1 ORDER BY 1;
```
```
   month    | revenue | running_revenue
------------+---------+-----------------
 2024-03-01 | 1400.15 |         1400.15
 2024-04-01 |  352.49 |         1752.64
 2024-05-01 |  144.00 |         1896.64
 2024-06-01 | 1354.00 |         3250.64
 2024-07-01 |  370.00 |         3620.64
(5 rows)
```

`sum(sum(...)) OVER` looks odd but is correct: the inner `sum` is the `GROUP BY` aggregate, and the outer `sum` is the window over those grouped rows. The window's `ORDER BY` must use exactly the grouped expression (`date_trunc(...)::date` here). A slightly different expression, such as one without the cast, is an ungrouped column and an error.

---

## 3. Ranking functions

Ranking functions need `ORDER BY` in `OVER`. They differ only in how they treat **ties**, and Raj and Noah both earn 90,000:

```sql
SELECT name, salary,
       row_number() OVER w AS row_number,
       rank()       OVER w AS rank,
       dense_rank() OVER w AS dense_rank,
       ntile(3)     OVER w AS ntile_3,
       round(percent_rank() OVER w::numeric, 3) AS percent_rank,
       round(cume_dist() OVER w::numeric, 3) AS cume_dist
FROM employees
WINDOW w AS (ORDER BY salary)
ORDER BY salary, emp_id;
```
```
 name  |  salary   | row_number | rank | dense_rank | ntile_3 | percent_rank | cume_dist
-------+-----------+------------+------+------------+---------+--------------+-----------
 Raj   |  90000.00 |          1 |    1 |          1 |       1 |        0.000 |     0.250
 Noah  |  90000.00 |          2 |    1 |          1 |       1 |        0.000 |     0.250
 Emma  |  95000.00 |          3 |    3 |          2 |       1 |        0.286 |     0.375
 Liam  | 120000.00 |          4 |    4 |          3 |       2 |        0.429 |     0.500
 Sofia | 125000.00 |          5 |    5 |          4 |       2 |        0.571 |     0.625
 Priya | 150000.00 |          6 |    6 |          5 |       2 |        0.714 |     0.750
 Tom   | 180000.00 |          7 |    7 |          6 |       3 |        0.857 |     0.875
 Maria | 250000.00 |          8 |    8 |          7 |       3 |        1.000 |     1.000
(8 rows)
```

| Function | Ties | Gaps after ties | Typical use |
|---|---|---|---|
| `row_number()` | arbitrary order, distinct numbers | n/a | de-duplication, "pick one per group" |
| `rank()` | same rank | yes (1, 1, 3) | competition ranking |
| `dense_rank()` | same rank | no (1, 1, 2) | "top 3 distinct values" |
| `ntile(n)` | may split ties | n/a | quartiles, deciles |
| `percent_rank()` | `(rank - 1) / (rows - 1)` | | relative standing, 0 to 1 |
| `cume_dist()` | share of rows ≤ current | | percentiles |

`row_number()` gives tied rows distinct numbers in an **arbitrary** order. Add a tie-breaker to `ORDER BY` (`ORDER BY salary, emp_id`) for repeatable results.

### 3.1 Top N per group

This is the most common window pattern. Here are the two best-paid employees per department:

```sql
SELECT dept, name, salary
FROM (
    SELECT dept, name, salary,
           row_number() OVER (PARTITION BY dept ORDER BY salary DESC, emp_id) AS rn
    FROM employees
) AS ranked
WHERE rn <= 2
ORDER BY dept, salary DESC;
```
```
    dept     | name  |  salary
-------------+-------+-----------
 Engineering | Tom   | 180000.00
 Engineering | Sofia | 125000.00
 Exec        | Maria | 250000.00
 Sales       | Priya | 150000.00
 Sales       | Raj   |  90000.00
(5 rows)
```

Use `rank()` instead of `row_number()` if ties at the cut-off should all be included.

### 3.2 De-duplication

`row_number()` also keeps exactly one row per key, for example the latest event per user and type:

```sql
SELECT user_id, event_type, event_time
FROM (
    SELECT *, row_number() OVER (PARTITION BY user_id, event_type ORDER BY event_time DESC) AS rn
    FROM events
) AS e
WHERE rn = 1 AND user_id = 1
ORDER BY event_time;
```
```
 user_id | event_type  |       event_time
---------+-------------+------------------------
       1 | add_to_cart | 2024-05-18 09:05:00+00
       1 | checkout    | 2024-05-18 09:20:00+00
       1 | purchase    | 2024-05-18 09:21:00+00
       1 | page_view   | 2024-05-18 14:00:00+00
(4 rows)
```

---

## 4. Offset functions: `LAG`, `LEAD`, `FIRST_VALUE`, `LAST_VALUE`, `NTH_VALUE`

`lag(x, n, default)` reads `x` from `n` rows **before** the current row (default 1 row). `lead` reads from rows **after** it. They are the standard tool for "compared with the previous one":

```sql
SELECT customer_id, order_id, order_date,
       lag(order_date) OVER (PARTITION BY customer_id ORDER BY order_date) AS prev_order,
       order_date - lag(order_date) OVER (PARTITION BY customer_id ORDER BY order_date) AS days_since_prev,
       lead(order_id, 1, -1) OVER (PARTITION BY customer_id ORDER BY order_date) AS next_order_or_minus1
FROM orders WHERE customer_id IN (1, 2)
ORDER BY customer_id, order_date;
```
```
 customer_id | order_id | order_date | prev_order | days_since_prev | next_order_or_minus1
-------------+----------+------------+------------+-----------------+----------------------
           1 |      101 | 2024-03-01 | NULL       |            NULL |                  103
           1 |      103 | 2024-03-15 | 2024-03-01 |              14 |                  108
           1 |      108 | 2024-05-18 | 2024-03-15 |              64 |                   -1
           2 |      102 | 2024-03-03 | NULL       |            NULL |                  106
           2 |      106 | 2024-04-22 | 2024-03-03 |              50 |                  112
           2 |      112 | 2024-07-01 | 2024-04-22 |              70 |                   -1
(6 rows)
```

Here is the time between consecutive events, the building block of sessionization (chapter 20):

```sql
SELECT event_id, event_type, event_time,
       event_time - lag(event_time) OVER (PARTITION BY user_id ORDER BY event_time) AS gap
FROM events WHERE user_id = 1 ORDER BY event_time;
```
```
 event_id | event_type  |       event_time       |   gap
----------+-------------+------------------------+----------
        1 | page_view   | 2024-05-18 09:00:00+00 | NULL
        2 | page_view   | 2024-05-18 09:02:00+00 | 00:02:00
        3 | add_to_cart | 2024-05-18 09:05:00+00 | 00:03:00
        4 | checkout    | 2024-05-18 09:20:00+00 | 00:15:00
        5 | purchase    | 2024-05-18 09:21:00+00 | 00:01:00
        6 | page_view   | 2024-05-18 14:00:00+00 | 04:39:00
(6 rows)
```

`first_value`, `last_value` and `nth_value` return a value from a position in the **frame**. Here they hit the most famous window pitfall:

```sql
SELECT name, salary,
       first_value(name) OVER (ORDER BY salary) AS lowest_paid,
       last_value(name)  OVER (ORDER BY salary) AS last_value_default_frame,
       last_value(name)  OVER (ORDER BY salary ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING) AS highest_paid
FROM employees ORDER BY salary, emp_id;
```
```
 name  |  salary   | lowest_paid | last_value_default_frame | highest_paid
-------+-----------+-------------+--------------------------+--------------
 Raj   |  90000.00 | Raj         | Noah                     | Maria
 Noah  |  90000.00 | Raj         | Noah                     | Maria
 Emma  |  95000.00 | Raj         | Emma                     | Maria
 Liam  | 120000.00 | Raj         | Liam                     | Maria
 Sofia | 125000.00 | Raj         | Sofia                    | Maria
 Priya | 150000.00 | Raj         | Priya                    | Maria
 Tom   | 180000.00 | Raj         | Tom                      | Maria
 Maria | 250000.00 | Raj         | Maria                    | Maria
(8 rows)
```

`last_value` with the default frame returns the **current row's** value (or its last tie), not the partition's last row, because the default frame ends at the current row. Section 6 explains why. Either give an explicit full frame, or use `first_value(...) OVER (ORDER BY salary DESC)`.

```sql
SELECT DISTINCT dept,
       nth_value(name, 2) OVER (PARTITION BY dept ORDER BY salary DESC
                                ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING) AS second_best_paid
FROM employees ORDER BY dept;
```
```
    dept     | second_best_paid
-------------+------------------
 Engineering | Sofia
 Exec        | NULL
 Sales       | Raj
(3 rows)
```

---

## 5. Aggregate windows: running totals, moving averages, shares

Any aggregate (`sum`, `avg`, `count`, `min`, `max`, `string_agg`, …) can be a window function.

### 5.1 Running totals

```sql
SELECT order_id, order_date, total,
       sum(total) OVER (ORDER BY order_date, order_id) AS running_total
FROM (
    SELECT o.order_id, o.order_date, sum(oi.quantity * oi.unit_price) AS total
    FROM orders AS o JOIN order_items AS oi USING (order_id)
    GROUP BY o.order_id, o.order_date
) AS t
ORDER BY order_date, order_id;
```
```
 order_id | order_date |  total  | running_total
----------+------------+---------+---------------
      101 | 2024-03-01 | 1324.50 |       1324.50
      102 | 2024-03-03 |   30.65 |       1355.15
      103 | 2024-03-15 |   45.00 |       1400.15
      104 | 2024-04-02 |  253.99 |       1654.14
      105 | 2024-04-10 | 1299.00 |       2953.14
      106 | 2024-04-22 |   98.50 |       3051.64
      107 | 2024-05-05 |   30.00 |       3081.64
      108 | 2024-05-18 |  114.00 |       3195.64
      109 | 2024-06-01 |   41.00 |       3236.64
      110 | 2024-06-12 | 1294.00 |       4530.64
      111 | 2024-06-20 |   19.00 |       4549.64
      112 | 2024-07-01 |  370.00 |       4919.64
(12 rows)
```

Add `PARTITION BY customer_id` for a running total per customer.

### 5.2 Moving averages

A frame of `ROWS BETWEEN 2 PRECEDING AND CURRENT ROW` gives a 3-row moving average. The first rows average fewer values, because there is no data before them:

```sql
SELECT order_id, total,
       round(avg(total) OVER (ORDER BY order_date, order_id ROWS BETWEEN 2 PRECEDING AND CURRENT ROW), 2) AS moving_avg_3,
       count(*) OVER (ORDER BY order_date, order_id ROWS BETWEEN 2 PRECEDING AND CURRENT ROW) AS n_in_frame
FROM (
    SELECT o.order_id, o.order_date, sum(oi.quantity * oi.unit_price) AS total
    FROM orders AS o JOIN order_items AS oi USING (order_id)
    GROUP BY o.order_id, o.order_date
) AS t
ORDER BY order_date, order_id LIMIT 5;
```
```
 order_id |  total  | moving_avg_3 | n_in_frame
----------+---------+--------------+------------
      101 | 1324.50 |      1324.50 |          1
      102 |   30.65 |       677.58 |          2
      103 |   45.00 |       466.72 |          3
      104 |  253.99 |       109.88 |          3
      105 | 1299.00 |       532.66 |          3
(5 rows)
```

### 5.3 Share of total

Dividing by a windowed sum gives each row's share of its group:

```sql
SELECT p.category, p.name, sum(oi.quantity * oi.unit_price) AS revenue,
       round(100 * sum(oi.quantity * oi.unit_price)
             / sum(sum(oi.quantity * oi.unit_price)) OVER (PARTITION BY p.category), 1) AS pct_of_category
FROM order_items AS oi JOIN products AS p USING (product_id)
GROUP BY p.category, p.name
ORDER BY p.category, revenue DESC;
```
```
  category   |      name      | revenue | pct_of_category
-------------+----------------+---------+-----------------
 Electronics | Laptop Pro 14  | 3847.00 |            93.2
 Electronics | USB-C Hub      |  180.00 |             4.4
 Electronics | Wireless Mouse |  100.50 |             2.4
 Home        | Office Chair   |  559.99 |            85.6
 Home        | Desk Lamp      |   94.00 |            14.4
 Stationery  | Notebook A5    |   80.75 |            58.5
 Stationery  | Gel Pens (10)  |   57.40 |            41.5
(7 rows)
```

---

## 6. Frames: `ROWS`, `RANGE`, `GROUPS`, and the default-frame pitfall

A **frame** is the subset of the partition that the function sees for the current row. The full syntax is:

```
{ ROWS | RANGE | GROUPS } BETWEEN start AND end
  start/end:  UNBOUNDED PRECEDING | n PRECEDING | CURRENT ROW | n FOLLOWING | UNBOUNDED FOLLOWING
```

- **`ROWS`** counts physical rows.
- **`RANGE`** works on values of the `ORDER BY` column: "within 7 days before". Rows with equal values (**peers**) are always all in or all out.
- **`GROUPS`** counts groups of peers: "the previous 2 distinct salaries". This one is PostgreSQL only.

**The default frame:**

- With no `ORDER BY` in `OVER`, it is the whole partition.
- With `ORDER BY`, it is `RANGE BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW`. That **includes all peers of the current row**.

That second rule surprises people when the order key has ties:

```sql
SELECT name, salary,
       sum(salary) OVER (ORDER BY salary) AS default_range_frame,
       sum(salary) OVER (ORDER BY salary ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS rows_frame,
       sum(salary) OVER (ORDER BY salary, emp_id) AS unique_order_key
FROM employees ORDER BY salary, emp_id LIMIT 4;
```
```
 name |  salary   | default_range_frame | rows_frame | unique_order_key
------+-----------+---------------------+------------+------------------
 Raj  |  90000.00 |           180000.00 |   90000.00 |         90000.00
 Noah |  90000.00 |           180000.00 |  180000.00 |        180000.00
 Emma |  95000.00 |           275000.00 |  275000.00 |        275000.00
 Liam | 120000.00 |           395000.00 |  395000.00 |        395000.00
(4 rows)
```

Raj and Noah are peers (both 90,000), so the default `RANGE` frame gives them **both** 180,000. A running total should step through one row at a time: use `ROWS`, or make the order key unique.

`RANGE` with an offset is a value-based window. Here it counts orders in the 30 days up to and including each order, gaps and all, which `ROWS` cannot express:

```sql
SELECT order_id, order_date,
       count(*) OVER (ORDER BY order_date RANGE BETWEEN interval '30 days' PRECEDING AND CURRENT ROW) AS orders_last_30d
FROM orders ORDER BY order_date;
```
```
 order_id | order_date | orders_last_30d
----------+------------+-----------------
      101 | 2024-03-01 |               1
      102 | 2024-03-03 |               2
      103 | 2024-03-15 |               3
      104 | 2024-04-02 |               3
      105 | 2024-04-10 |               3
      106 | 2024-04-22 |               3
      107 | 2024-05-05 |               3
      108 | 2024-05-18 |               3
      109 | 2024-06-01 |               3
      110 | 2024-06-12 |               3
      111 | 2024-06-20 |               3
      112 | 2024-07-01 |               4
(12 rows)
```

`GROUPS` counts distinct order-key values:

```sql
SELECT name, salary,
       string_agg(name, ',') OVER (ORDER BY salary GROUPS BETWEEN 1 PRECEDING AND CURRENT ROW) AS this_and_prev_salary_level
FROM employees ORDER BY salary, emp_id LIMIT 4;
```
```
 name |  salary   | this_and_prev_salary_level
------+-----------+----------------------------
 Raj  |  90000.00 | Raj,Noah
 Noah |  90000.00 | Raj,Noah
 Emma |  95000.00 | Raj,Noah,Emma
 Liam | 120000.00 | Emma,Liam
(4 rows)
```

BigQuery supports `ROWS` and `RANGE` (with numeric `RANGE` offsets; for dates, order by `UNIX_DATE(d)` and use a number of days). It does not support `GROUPS`.

---

## 7. Frame exclusion (`EXCLUDE`)

PostgreSQL can remove rows from a frame with `EXCLUDE CURRENT ROW`, `EXCLUDE GROUP` (the current row and its peers), `EXCLUDE TIES` (peers but not the current row), or `EXCLUDE NO OTHERS` (the default). "Average of my colleagues, not counting me" is a natural use:

```sql
SELECT name, dept, salary,
       round(avg(salary) OVER (PARTITION BY dept ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING
                               EXCLUDE CURRENT ROW), 0) AS avg_of_colleagues
FROM employees WHERE dept IN ('Sales', 'Engineering')
ORDER BY dept, salary DESC;
```
```
 name  |    dept     |  salary   | avg_of_colleagues
-------+-------------+-----------+-------------------
 Tom   | Engineering | 180000.00 |            113333
 Sofia | Engineering | 125000.00 |            131667
 Liam  | Engineering | 120000.00 |            133333
 Emma  | Engineering |  95000.00 |            141667
 Priya | Sales       | 150000.00 |             90000
 Raj   | Sales       |  90000.00 |            120000
 Noah  | Sales       |  90000.00 |            120000
(7 rows)
```

BigQuery has no `EXCLUDE`. Compute `(sum - salary) / (count - 1)` instead.

---

## 8. Named windows (`WINDOW`)

When several functions share a window, define it once in a `WINDOW` clause. A named window can also be extended, for example by adding a frame:

```sql
SELECT name, dept, salary,
       rank() OVER by_salary AS rank_in_dept,
       sum(salary) OVER (by_salary ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS cumulative
FROM employees
WINDOW by_salary AS (PARTITION BY dept ORDER BY salary DESC)
ORDER BY dept, rank_in_dept;
```
```
 name  |    dept     |  salary   | rank_in_dept | cumulative
-------+-------------+-----------+--------------+------------
 Tom   | Engineering | 180000.00 |            1 |  180000.00
 Sofia | Engineering | 125000.00 |            2 |  305000.00
 Liam  | Engineering | 120000.00 |            3 |  425000.00
 Emma  | Engineering |  95000.00 |            4 |  520000.00
 Maria | Exec        | 250000.00 |            1 |  250000.00
 Priya | Sales       | 150000.00 |            1 |  150000.00
 Raj   | Sales       |  90000.00 |            2 |  240000.00
 Noah  | Sales       |  90000.00 |            2 |  330000.00
(8 rows)
```

BigQuery supports the `WINDOW` clause too.

---

## 9. Filtering on window results: `QUALIFY`

Window functions are computed after `WHERE`, so filtering on them needs another step. BigQuery has **`QUALIFY`**, which filters on window results the way `HAVING` filters on aggregates:

```bigquery
SELECT dept, name, salary
FROM shop.employees
QUALIFY ROW_NUMBER() OVER (PARTITION BY dept ORDER BY salary DESC) <= 2;

-- latest event per user, without a subquery
SELECT * FROM shop.events
WHERE TRUE
QUALIFY ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY event_time DESC) = 1;
```

Older BigQuery versions required a `WHERE`, `GROUP BY` or `HAVING` alongside `QUALIFY`, hence the habit of writing `WHERE TRUE`. PostgreSQL 19 has no `QUALIFY`:

```sql error
SELECT name FROM employees QUALIFY row_number() OVER (ORDER BY salary DESC) = 1;
```
```
ERROR:  syntax error at or near "row_number"
```

In PostgreSQL, use a subquery or CTE (as in section 3.1), or `DISTINCT ON` for "one row per group" (chapter 4).

---

## 10. `IGNORE NULLS` / `RESPECT NULLS`

By default, `lag`, `lead`, `first_value`, `last_value` and `nth_value` return whatever value is at that position, **even if it is NULL** (`RESPECT NULLS`). With `IGNORE NULLS` they skip NULLs and look further. This is how you **forward-fill** gaps in data.

BigQuery has had it for years. PostgreSQL added it in **version 19**:

```sql
CREATE TEMP TABLE readings (day int, temp numeric);
INSERT INTO readings VALUES (1, 20.5), (2, NULL), (3, NULL), (4, 22.0), (5, NULL);

SELECT day, temp,
       lag(temp) OVER w AS lag_respect,
       lag(temp) IGNORE NULLS OVER w AS lag_ignore,
       coalesce(temp, last_value(temp) IGNORE NULLS OVER w) AS forward_filled
FROM readings
WINDOW w AS (ORDER BY day)
ORDER BY day;
```
```
INSERT 0 5

 day | temp | lag_respect | lag_ignore | forward_filled
-----+------+-------------+------------+----------------
   1 | 20.5 |        NULL |       NULL |           20.5
   2 | NULL |        20.5 |       20.5 |           20.5
   3 | NULL |        NULL |       20.5 |           20.5
   4 | 22.0 |        NULL |       20.5 |           22.0
   5 | NULL |        22.0 |       22.0 |           22.0
(5 rows)
```

`last_value(temp) IGNORE NULLS` over the default frame (start of partition to current row) is "the most recent non-NULL value so far", which is exactly a forward fill. Before PostgreSQL 19, this needed a trick: count non-NULL values with a running `count(temp)` to make groups, then take `max(temp)` per group.

```bigquery
SELECT day, temp,
       LAST_VALUE(temp IGNORE NULLS) OVER (ORDER BY day) AS forward_filled
FROM UNNEST([STRUCT(1 AS day, 20.5 AS temp), (2, NULL), (3, NULL), (4, 22.0), (5, NULL)]);
```

Note where the keyword goes: **inside** the parentheses in BigQuery (`LAST_VALUE(x IGNORE NULLS)`), and **after** them in PostgreSQL (`last_value(x) IGNORE NULLS`).

---

## 11. Common mistakes

| # | Mistake | What happens | Fix |
|---|---|---|---|
| 1 | Window function in `WHERE` | `window functions are not allowed in WHERE` | subquery/CTE, `QUALIFY` [BQ] |
| 2 | `last_value` with the default frame | returns the current row's value | `ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING` |
| 3 | Running total on a non-unique order key | peers jump together (default `RANGE`) | `ROWS` frame, or a unique tie-breaker |
| 4 | `row_number()` without a tie-breaker | non-repeatable picks | add `emp_id`, the primary key |
| 5 | `rank()` when you want exactly N rows | ties return more than N | `row_number()` |
| 6 | `row_number()` when ties at the cut-off should be kept | arbitrary exclusion | `rank()` / `dense_rank()` |
| 7 | Moving average where data has gaps | "last 7 rows" ≠ "last 7 days" | `RANGE BETWEEN interval '6 days' PRECEDING` [PG] |
| 8 | Forgetting `PARTITION BY` | numbering runs across groups | partition by the group key |
| 9 | Using `IGNORE NULLS` with PostgreSQL ≤ 18 | syntax error | the count-groups trick, or upgrade |
| 10 | `GROUPS` / `EXCLUDE` in BigQuery | not supported | rewrite with `RANGE`, arithmetic |

---

## 12. Exercises

1. **Partition aggregate.** For every order line, show the line total and the order total, and the line's percentage of its order.
2. **Rank.** Rank products by revenue within each category with `rank()` and `dense_rank()`. Find a case where they differ (hint: add a product with equal revenue in a temp copy).
3. **Top N.** Return each customer's two largest orders by total, using `row_number()`. Then using `LATERAL` (chapter 6). Which is easier to read?
4. **LAG.** For each customer with more than one order, compute the average number of days between consecutive orders.
5. **First and last.** For each user in `events`, show the first and last event type in one row (use `first_value` and a correct `last_value` frame, then `DISTINCT`).
6. **Running total.** Show cumulative revenue by order date, per customer and overall, in one query.
7. **Default frame.** Reproduce the peers pitfall with `count(*) OVER (ORDER BY salary)` and explain the numbers for Raj and Noah.
8. **Value-based window.** For each event, count how many events the same user had in the previous 10 minutes, using `RANGE BETWEEN interval '10 minutes' PRECEDING AND CURRENT ROW`.
9. **EXCLUDE.** For each employee, show the maximum salary among their department colleagues, excluding themselves.
10. **Forward fill.** Using `events.props->>'product_id'`, forward-fill the last viewed product for each user's events with `IGNORE NULLS`.
11. **BigQuery.** Rewrite exercise 3 (first part) with `QUALIFY`.

---

## 13. Cheat sheet

```
SHAPE        func(...) OVER ([PARTITION BY p] [ORDER BY o] [frame])   rows are kept, not collapsed
RUNS         after WHERE/GROUP BY/HAVING, before ORDER BY/LIMIT; can wrap aggregates: sum(sum(x)) OVER (..)
RANKING      row_number (unique) | rank (gaps 1,1,3) | dense_rank (1,1,2) | ntile(n) | percent_rank | cume_dist
TOP N        row_number() OVER (PARTITION BY g ORDER BY x DESC, pk) -> outer WHERE rn <= N  (BQ: QUALIFY)
OFFSET       lag(x, n, default) | lead(...) | first_value | last_value | nth_value(x, n)
AGGREGATES   sum/avg/count/min/max OVER (...)   running: ORDER BY   share: x / sum(x) OVER (PARTITION BY g)
DEFAULT      no ORDER BY -> whole partition
FRAME        ORDER BY   -> RANGE BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW (includes PEERS!)
FRAMES       ROWS (physical) | RANGE (value; PG: interval offsets) | GROUPS (peer groups) [PG]
             BETWEEN UNBOUNDED PRECEDING | n PRECEDING | CURRENT ROW | n FOLLOWING | UNBOUNDED FOLLOWING
LAST_VALUE   needs ... AND UNBOUNDED FOLLOWING
EXCLUDE [PG] EXCLUDE CURRENT ROW | GROUP | TIES | NO OTHERS
NAMED        WINDOW w AS (PARTITION BY .. ORDER BY ..)   OVER w   OVER (w ROWS ...)
QUALIFY [BQ] SELECT .. QUALIFY row_number() OVER (..) = 1     PG: subquery / DISTINCT ON
NULLS        PG 19: lag(x) IGNORE NULLS OVER w     BQ: LAST_VALUE(x IGNORE NULLS) OVER w
             forward fill: last_value(x) IGNORE NULLS OVER (ORDER BY t)
```

---

### Sources

- PostgreSQL 19 documentation: Window Functions tutorial, Window Function Calls (frame clauses, `EXCLUDE`, `GROUPS`), Window Functions reference (`IGNORE NULLS` / `RESPECT NULLS` added in 19).
- PostgreSQL 19 release notes.
- BigQuery GoogleSQL reference: Window function calls, Numbering functions, Navigation functions (`IGNORE NULLS`), `QUALIFY` clause, `WINDOW` clause.
- All PostgreSQL outputs and error messages above were produced by running the examples on PostgreSQL 19.0 (PGlite 0.6.1).
