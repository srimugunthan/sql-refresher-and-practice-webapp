# SQL Subqueries & CTEs: A Hands-On Tutorial

Every PostgreSQL example here was run on **PostgreSQL 19.0** (PGlite 0.6.1) against the sample database in `seed/seed_postgres.sql`, and the outputs shown are real. BigQuery examples (marked **BigQuery**) were **not run**: they follow the GoogleSQL reference and were syntax-checked with SQLGlot. In result tables, `NULL` means SQL NULL.

**Contents**

1. The mental model
2. Scalar, row, and table subqueries
3. Correlated subqueries
4. `IN`, `ANY`, `ALL`, `EXISTS`
5. Common table expressions (`WITH`)
6. Recursive CTEs
7. `MATERIALIZED` / `NOT MATERIALIZED` (PostgreSQL)
8. Data-modifying CTEs (PostgreSQL)
9. Common mistakes
10. Exercises
11. Cheat sheet

---

## 1. The mental model

A **subquery** is a query inside another query, in parentheses. What it may return depends on where it is used:

| Kind | Returns | Used where | Example |
|---|---|---|---|
| Scalar | 1 row × 1 column | anywhere a value fits | `(SELECT max(price) FROM products)` |
| Row | 1 row × n columns | row comparisons | `(a, b) = (SELECT x, y FROM ...)` |
| Table | n rows × m columns | `FROM`, `IN`, `EXISTS` | `FROM (SELECT ...) AS t` |

A **correlated** subquery refers to columns of the outer query, so logically it runs once per outer row. A **CTE** (`WITH name AS (...)`) is a named subquery written before the main query. It makes long queries readable and can be **recursive**.

---

## 2. Scalar, row, and table subqueries

### 2.1 Scalar subqueries

A scalar subquery can stand anywhere a single value can. Here it compares each product with the average price:

```sql
SELECT name, price, round(price - (SELECT avg(price) FROM products), 2) AS diff_from_avg
FROM products
WHERE price > (SELECT avg(price) FROM products)
ORDER BY price DESC;
```
```
     name      |  price  | diff_from_avg
---------------+---------+---------------
 Laptop Pro 14 | 1299.00 |       1036.07
 Standing Desk |  499.00 |        236.07
(2 rows)
```

If a scalar subquery returns **no rows**, its value is NULL. If it returns **more than one row**, that is an error:

```sql
SELECT (SELECT name FROM customers WHERE customer_id = 99) AS no_such_customer;
```
```
 no_such_customer
------------------
 NULL
(1 row)
```

```sql error
SELECT (SELECT name FROM customers WHERE country = 'UK') AS too_many;
```
```
ERROR:  more than one row returned by a subquery used as an expression
```

### 2.2 Row subqueries

A row subquery compares several columns at once:

```sql
SELECT order_id, customer_id, order_date
FROM orders
WHERE (customer_id, order_date) = (SELECT customer_id, max(order_date) FROM orders WHERE customer_id = 1 GROUP BY customer_id);
```
```
 order_id | customer_id | order_date
----------+-------------+------------
      108 |           1 | 2024-05-18
(1 row)
```

Row constructors also compare **lexicographically** (first column, then second as a tie-breaker), which is the basis of keyset pagination (chapter 17):

```sql
SELECT order_date, order_id FROM orders
WHERE (order_date, order_id) > (date '2024-05-18', 108)
ORDER BY order_date, order_id;
```
```
 order_date | order_id
------------+----------
 2024-06-01 |      109
 2024-06-12 |      110
 2024-06-20 |      111
 2024-07-01 |      112
(4 rows)
```

### 2.3 Table subqueries (derived tables)

A subquery in `FROM` must have an alias in BigQuery. PostgreSQL 16+ allows leaving it out, but name it anyway:

```sql
SELECT category, avg_price
FROM (SELECT category, round(avg(price), 2) AS avg_price FROM products GROUP BY category) AS by_cat
WHERE avg_price > 50
ORDER BY avg_price DESC;
```
```
  category   | avg_price
-------------+-----------
 Electronics |    456.50
 Home        |    240.33
(2 rows)
```

Derived tables are how you **filter on aggregates of aggregates**, or reuse a computed column (chapter 4, section 9). Here is the average number of orders per customer, among customers who ordered:

```sql
SELECT round(avg(n_orders), 2) AS avg_orders_per_customer
FROM (SELECT customer_id, count(*) AS n_orders FROM orders WHERE customer_id IS NOT NULL GROUP BY customer_id) AS per_customer;
```
```
 avg_orders_per_customer
-------------------------
                    1.83
(1 row)
```

---

## 3. Correlated subqueries

A correlated subquery uses a value from the current outer row. Here each employee is compared with the average of **their own** department:

```sql
SELECT e.name, e.dept, e.salary
FROM employees AS e
WHERE e.salary > (SELECT avg(e2.salary) FROM employees AS e2 WHERE e2.dept = e.dept)
ORDER BY e.dept, e.salary DESC;
```
```
 name  |    dept     |  salary
-------+-------------+-----------
 Tom   | Engineering | 180000.00
 Priya | Sales       | 150000.00
(2 rows)
```

A correlated scalar subquery in `SELECT` is a common way to attach one value per row:

```sql
SELECT c.name,
       (SELECT max(o.order_date) FROM orders AS o WHERE o.customer_id = c.customer_id) AS last_order
FROM customers AS c
ORDER BY c.customer_id;
```
```
     name     | last_order
--------------+------------
 Asha Rao     | 2024-05-18
 Ben Carter   | 2024-07-01
 Chen Wei     | 2024-06-12
 Diana Lopez  | 2024-04-10
 Emeka Obi    | 2024-05-05
 Fatima Khan  | 2024-06-01
 George Smith | NULL
 Hana Sato    | NULL
(8 rows)
```

Logically, the subquery runs once for every outer row. PostgreSQL often executes it that way (a "SubPlan"), which is fine for small outer sets and slow for large ones. The same result as a join plus `GROUP BY`, or as a window function, usually scales better:

```sql
SELECT c.name, max(o.order_date) AS last_order
FROM customers AS c
LEFT JOIN orders AS o ON o.customer_id = c.customer_id
GROUP BY c.customer_id, c.name
ORDER BY c.customer_id
LIMIT 3;
```
```
    name    | last_order
------------+------------
 Asha Rao   | 2024-05-18
 Ben Carter | 2024-07-01
 Chen Wei   | 2024-06-12
(3 rows)
```

BigQuery de-correlates most correlated subqueries automatically, but some forms are rejected outright. If BigQuery reports that a correlated subquery cannot be de-correlated, rewrite it as a join.

---

## 4. `IN`, `ANY`, `ALL`, `EXISTS`

```sql
SELECT name FROM products
WHERE product_id IN (SELECT product_id FROM order_items WHERE unit_price < 10)
ORDER BY name;
```
```
     name
---------------
 Gel Pens (10)
 Notebook A5
(2 rows)
```

`= ANY (subquery)` means the same as `IN`. `ANY` and `ALL` also work with other operators:

```sql
SELECT name, salary FROM employees
WHERE salary > ALL (SELECT salary FROM employees WHERE dept = 'Sales')
ORDER BY salary DESC;
```
```
 name  |  salary
-------+-----------
 Maria | 250000.00
 Tom   | 180000.00
(2 rows)
```

```sql
SELECT name, salary FROM employees
WHERE salary < ANY (SELECT salary FROM employees WHERE dept = 'Sales') AND dept <> 'Sales'
ORDER BY salary;
```
```
 name  |  salary
-------+-----------
 Emma  |  95000.00
 Liam  | 120000.00
 Sofia | 125000.00
(3 rows)
```

Two edge cases matter:

- `x > ALL (empty set)` is **true** (vacuous truth), and `x > ANY (empty set)` is false.
- A NULL in the subquery makes `ALL` / `NOT IN` unknown for any row that could otherwise pass. That is the trap from chapter 6.

```sql
SELECT 5 > ALL (SELECT 1 WHERE false) AS all_of_empty,
       5 > ANY (SELECT 1 WHERE false) AS any_of_empty,
       5 > ALL (VALUES (1), (NULL)) AS all_with_null;
```
```
 all_of_empty | any_of_empty | all_with_null
--------------+--------------+---------------
 t            | f            | NULL
(1 row)
```

`ANY` also takes an **array** in PostgreSQL, which is very handy for parameter lists: `WHERE id = ANY($1)` with an array parameter:

```sql
SELECT name FROM customers WHERE customer_id = ANY (ARRAY[2, 5, 8]) ORDER BY name;
```
```
    name
------------
 Ben Carter
 Emeka Obi
 Hana Sato
(3 rows)
```

`EXISTS` only checks whether a row exists. The select list inside it is ignored, so `SELECT 1` is the convention. It is the clearest way to write semi- and anti-joins (chapter 6, section 8).

BigQuery supports `IN`, `EXISTS`, and `IN UNNEST(array)`. For arrays it uses `x IN UNNEST([2, 5, 8])` instead of `= ANY(...)`:

```bigquery
SELECT name FROM shop.customers WHERE customer_id IN UNNEST([2, 5, 8]);
```

---

## 5. Common table expressions (`WITH`)

A CTE names a subquery so the main query reads top-down. Here is revenue per customer, then customers above the average:

```sql
WITH order_totals AS (
    SELECT o.order_id, o.customer_id, sum(oi.quantity * oi.unit_price) AS total
    FROM orders AS o JOIN order_items AS oi USING (order_id)
    WHERE o.status <> 'cancelled'
    GROUP BY o.order_id, o.customer_id
),
customer_revenue AS (
    SELECT customer_id, sum(total) AS revenue, count(*) AS n_orders
    FROM order_totals
    WHERE customer_id IS NOT NULL
    GROUP BY customer_id
)
SELECT c.name, cr.n_orders, cr.revenue
FROM customer_revenue AS cr
JOIN customers AS c USING (customer_id)
WHERE cr.revenue > (SELECT avg(revenue) FROM customer_revenue)
ORDER BY cr.revenue DESC;
```
```
   name   | n_orders | revenue
----------+----------+---------
 Chen Wei |        2 | 1547.99
 Asha Rao |        3 | 1483.50
(2 rows)
```

The rules:

- CTEs are separated by commas and share **one** `WITH`.
- A CTE can refer to CTEs defined **before** it.
- A CTE can be referenced several times (`customer_revenue` is used twice above).
- CTEs exist only for that one statement.

CTEs vs subqueries is mostly a readability choice. Use a CTE when a step has a meaningful name, is reused, or would otherwise be nested three levels deep. A good habit for debugging: build a pipeline of CTEs and check each step on its own by changing the final `SELECT` to `SELECT * FROM step_n`.

BigQuery CTEs look the same. One difference: a non-recursive CTE referenced several times **may be evaluated once per reference** in BigQuery (Part 2), so an expensive or non-deterministic CTE (`RAND()`, `GENERATE_UUID()`) can give different values in each reference. Materialise it into a temp table when that matters.

---

## 6. Recursive CTEs

A recursive CTE has two parts joined by `UNION [ALL]`:

1. an **anchor** query that runs once and gives the starting rows,
2. a **recursive** query that refers to the CTE itself and runs repeatedly on the rows produced by the previous step, until it produces no new rows.

### 6.1 Counting

```sql
WITH RECURSIVE n AS (
    SELECT 1 AS i           -- anchor
    UNION ALL
    SELECT i + 1 FROM n     -- recursive step
    WHERE i < 5             -- stop condition
)
SELECT i FROM n;
```
```
 i
---
 1
 2
 3
 4
 5
(5 rows)
```

### 6.2 Walking a hierarchy

Here is everyone under Tom, with their depth and the path from Tom:

```sql
WITH RECURSIVE reports AS (
    SELECT emp_id, name, manager_id, 0 AS depth, name::text AS path
    FROM employees WHERE name = 'Tom'
    UNION ALL
    SELECT e.emp_id, e.name, e.manager_id, r.depth + 1, r.path || ' > ' || e.name
    FROM employees AS e
    JOIN reports AS r ON e.manager_id = r.emp_id
)
SELECT depth, name, path FROM reports ORDER BY path;
```
```
 depth | name  |       path
-------+-------+-------------------
     0 | Tom   | Tom
     1 | Liam  | Tom > Liam
     2 | Emma  | Tom > Liam > Emma
     1 | Sofia | Tom > Sofia
(4 rows)
```

Walking **up** is the same with the join reversed. Here is the management chain above Emma:

```sql
WITH RECURSIVE chain AS (
    SELECT emp_id, name, manager_id, 0 AS level FROM employees WHERE name = 'Emma'
    UNION ALL
    SELECT m.emp_id, m.name, m.manager_id, c.level + 1
    FROM employees AS m JOIN chain AS c ON m.emp_id = c.manager_id
)
SELECT level, name FROM chain ORDER BY level;
```
```
 level | name
-------+-------
     0 | Emma
     1 | Liam
     2 | Tom
     3 | Maria
(4 rows)
```

The same pattern follows the customer referral chain, or a bill of materials, or any parent-child table.

### 6.3 Cycles

If the data contains a cycle (A refers to B, and B refers to A), a recursive CTE with `UNION ALL` loops forever. PostgreSQL 14+ has a `CYCLE` clause that detects cycles and stops:

```sql
CREATE TEMP TABLE edges (src int, dst int);
INSERT INTO edges VALUES (1, 2), (2, 3), (3, 1), (3, 4);

WITH RECURSIVE walk AS (
    SELECT src, dst FROM edges WHERE src = 1
    UNION ALL
    SELECT e.src, e.dst FROM edges AS e JOIN walk AS w ON e.src = w.dst
) CYCLE src SET is_cycle USING path
SELECT src, dst, is_cycle, path FROM walk;
```
```
INSERT 0 4

 src | dst | is_cycle |       path
-----+-----+----------+-------------------
   1 |   2 | f        | {(1)}
   2 |   3 | f        | {(1),(2)}
   3 |   1 | f        | {(1),(2),(3)}
   3 |   4 | f        | {(1),(2),(3)}
   1 |   2 | t        | {(1),(2),(3),(1)}
(5 rows)
```

Without `CYCLE`, you can track visited nodes in an array and stop with `WHERE NOT e.dst = ANY(path)`, which also works in older versions. A depth limit (`WHERE depth < 100`) is a cheap safety net in any version.

`SEARCH DEPTH FIRST BY ... SET ordercol` and `SEARCH BREADTH FIRST` control the output order of tree walks in PostgreSQL.

### 6.4 BigQuery

BigQuery supports `WITH RECURSIVE`, with the same anchor `UNION ALL` recursive structure. There is a limit on the number of iterations (500 by default), and there is no `CYCLE` clause:

```bigquery
WITH RECURSIVE reports AS (
  SELECT emp_id, name, 0 AS depth FROM shop.employees WHERE name = 'Tom'
  UNION ALL
  SELECT e.emp_id, e.name, r.depth + 1
  FROM shop.employees AS e JOIN reports AS r ON e.manager_id = r.emp_id
)
SELECT * FROM reports ORDER BY depth, name;
```

---

## 7. `MATERIALIZED` / `NOT MATERIALIZED` (PostgreSQL)

Since PostgreSQL 12, a non-recursive CTE without side effects that is referenced **once** is **inlined** into the main query, as if you had written a subquery. That lets the planner push filters into it. A CTE referenced **more than once** is computed once and stored (materialised). You can override both choices:

```sql
EXPLAIN (COSTS OFF)
WITH big AS (SELECT * FROM order_items)
SELECT * FROM big WHERE order_id = 101;
```
```
                 QUERY PLAN
---------------------------------------------
 Bitmap Heap Scan on order_items
   Recheck Cond: (order_id = 101)
   ->  Bitmap Index Scan on order_items_pkey
         Index Cond: (order_id = 101)
(4 rows)
```

```sql
EXPLAIN (COSTS OFF)
WITH big AS MATERIALIZED (SELECT * FROM order_items)
SELECT * FROM big WHERE order_id = 101;
```
```
           QUERY PLAN
---------------------------------
 CTE Scan on big
   Filter: (order_id = 101)
   CTE big
     ->  Seq Scan on order_items
(4 rows)
```

The first plan scans `order_items` with the filter pushed in. The second builds the whole CTE (`CTE Scan`) and filters afterwards. Use `MATERIALIZED` as an **optimisation fence**, when computing something once is cheaper than inlining it into several places. Use `NOT MATERIALIZED` to force inlining when a CTE is referenced twice but each use filters it differently. Read the plans with `EXPLAIN` (chapter 17) before choosing.

---

## 8. Data-modifying CTEs (PostgreSQL)

In PostgreSQL, a CTE can contain `INSERT`, `UPDATE` or `DELETE` with `RETURNING`, and the main query can use the returned rows. Everything happens in one statement, so it is atomic. The classic use is **moving rows**: delete from one table and insert into another:

```sql
CREATE TEMP TABLE orders_archive (LIKE orders);
CREATE TEMP TABLE orders_work AS SELECT * FROM orders;

WITH moved AS (
    DELETE FROM orders_work
    WHERE status = 'cancelled'
    RETURNING *
)
INSERT INTO orders_archive SELECT * FROM moved;

SELECT (SELECT count(*) FROM orders_work) AS remaining,
       (SELECT count(*) FROM orders_archive) AS archived;
```
```
INSERT 0 1

 remaining | archived
-----------+----------
        11 |        1
(1 row)
```

Another common use is upserting and reporting in one round trip:

```sql
WITH bumped AS (
    UPDATE orders_work SET status = 'shipped'
    WHERE status = 'pending'
    RETURNING order_id, status
)
SELECT count(*) AS n_bumped, array_agg(order_id ORDER BY order_id) AS ids FROM bumped;
```
```
 n_bumped |    ids
----------+-----------
        2 | {109,112}
(1 row)
```

All sub-statements see the **same snapshot** of the data. The main query does not see changes made by the data-modifying CTE, except through `RETURNING`. Avoid modifying the same row twice in one statement: the outcome is not predictable.

BigQuery has no data-modifying CTEs. Use multi-statement scripts and transactions (chapter 15), or `MERGE` (chapter 12).

---

## 9. Common mistakes

| # | Mistake | What happens | Fix |
|---|---|---|---|
| 1 | Scalar subquery that can return 2+ rows | `more than one row returned by a subquery` | aggregate, `LIMIT 1` with `ORDER BY`, or a join |
| 2 | Expecting a scalar subquery with no rows to return 0 | NULL | `coalesce((SELECT ...), 0)` |
| 3 | `NOT IN (subquery)` | NULL in the subquery = no rows | `NOT EXISTS` |
| 4 | `x > ALL (empty)` | true, surprisingly | check that the set is non-empty |
| 5 | Correlated subquery in `SELECT` over millions of rows | slow, runs per row | join + `GROUP BY`, or window function |
| 6 | Recursive CTE without a stop condition | infinite loop / iteration limit | `WHERE depth < n`, `CYCLE` [PG] |
| 7 | `UNION` vs `UNION ALL` in recursion | `UNION` de-duplicates every step (slower; can hide cycles) | `UNION ALL` plus explicit cycle handling |
| 8 | Assuming a CTE is always computed once | PG inlines single references; BQ may re-evaluate | `MATERIALIZED` [PG], temp table [BQ] |
| 9 | Using a CTE as an "optimisation fence" by habit (pre-PG 12 advice) | missed filter pushdown | let PG inline; fence only when measured |
| 10 | Reading changes of a data-modifying CTE in the main query | the main query sees the old snapshot | use `RETURNING` output |

---

## 10. Exercises

1. **Scalar.** List orders whose total exceeds the average order total. Compute the average with a scalar subquery over a derived table.
2. **Correlated.** For every product, show its price and the highest price in its category, using a correlated subquery. Rewrite with a join to a grouped derived table.
3. **Row comparison.** Find each customer's most recent order with a row subquery `(customer_id, order_date) IN (SELECT ...)`.
4. **ALL/ANY.** Find employees paid more than everyone in Sales. Then find departments where every employee earns more than 100,000, using `ALL` or `bool_and`.
5. **CTE pipeline.** Using CTEs, compute per customer: first order date, last order date, number of orders, and the days between first and last. Keep only customers with more than one order.
6. **Recursive org chart.** Print the full org chart with indentation (`repeat('  ', depth) || name`), sorted depth-first.
7. **Referral chain.** For Hana Sato, list the chain of referrers back to someone who was not referred.
8. **Calendar.** Use a recursive CTE (not `generate_series`) to list all dates in March 2024.
9. **Cycle.** Add an edge `(4, 1)` to the `edges` example and walk from node 4 with and without the `CYCLE` clause plus a depth limit.
10. **Materialisation.** Write a CTE referenced twice and compare the `EXPLAIN` output with `MATERIALIZED` and `NOT MATERIALIZED`.
11. **Data-modifying CTE.** In one statement, delete all events of type `page_view` for user 1 from a temp copy of `events`, and return how many were removed per page (from `props->>'page'`).

---

## 11. Cheat sheet

```
SCALAR     (SELECT one_value ...)   0 rows -> NULL   2+ rows -> ERROR
ROW        (a, b) = (SELECT x, y ...)   (a, b) > (x, y) lexicographic
TABLE      FROM (SELECT ...) AS alias   (alias required in BQ; name it anyway)
CORRELATED inner query references outer columns; logically per row; often rewrite as join/window
IN / ANY   x IN (subq) = x = ANY (subq)   PG: x = ANY(array)   BQ: x IN UNNEST(array)
ALL        x > ALL (subq); empty set -> TRUE; NULL in set -> unknown
EXISTS     WHERE [NOT] EXISTS (SELECT 1 FROM .. WHERE correlated)   safest anti-join
CTE        WITH a AS (...), b AS (SELECT .. FROM a) SELECT .. FROM b   statement-scoped, readable
RECURSIVE  WITH RECURSIVE r AS (anchor UNION ALL SELECT .. FROM t JOIN r ON ..) SELECT ..
           stop condition! PG: CYCLE col SET is_cycle USING path; SEARCH DEPTH|BREADTH FIRST
           BQ: WITH RECURSIVE supported, iteration limit, no CYCLE
MATERIAL   PG 12+: single-reference CTE inlined; multi-reference materialised
           WITH x AS [NOT] MATERIALIZED (...)     BQ: a CTE may be re-evaluated per reference
DML CTE    [PG] WITH d AS (DELETE .. RETURNING *) INSERT INTO archive SELECT * FROM d
           one statement, one snapshot, atomic
```

---

### Sources

- PostgreSQL 19 documentation: Subquery Expressions, Row and Array Comparisons, `WITH` Queries (Common Table Expressions), including recursive queries, `SEARCH` / `CYCLE`, CTE materialisation, and data-modifying statements in `WITH`.
- BigQuery GoogleSQL reference: Subqueries, `WITH` clause and recursive CTEs, `IN UNNEST`.
- All PostgreSQL outputs and error messages above were produced by running the examples on PostgreSQL 19.0 (PGlite 0.6.1).
