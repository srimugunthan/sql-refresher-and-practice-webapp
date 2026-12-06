# SQL Joins & Set Operations: A Hands-On Tutorial

Every PostgreSQL example here was run on **PostgreSQL 19.0** (PGlite 0.6.1) against the sample database in `seed/seed_postgres.sql`, and the outputs shown are real. BigQuery examples (marked **BigQuery**) were **not run**: they follow the GoogleSQL reference and were syntax-checked with SQLGlot. In result tables, `NULL` means SQL NULL.

**Contents**

1. The mental model
2. `INNER JOIN`
3. Outer joins: `LEFT`, `RIGHT`, `FULL`
4. `CROSS JOIN`
5. Self joins, non-equi joins, and range joins
6. `USING` and `NATURAL`
7. `LATERAL` joins and correlated `UNNEST`
8. Semi-joins and anti-joins
9. The `NOT IN` trap
10. Join fan-out
11. Set operations: `UNION`, `INTERSECT`, `EXCEPT`
12. `UNION ALL BY NAME` and `CORRESPONDING` (BigQuery)
13. Common mistakes
14. Exercises
15. Cheat sheet

---

## 1. The mental model

A join pairs every row of the left table with every row of the right table, and keeps the pairs for which the `ON` condition is true. Databases do not literally build all the pairs, but the result is always as if they did.

```
 customers (c)           orders (o)                    c JOIN o ON o.customer_id = c.customer_id
 ┌────┬───────┐         ┌─────┬────┐                  ┌────┬───────┬─────┐
 │ id │ name  │         │ oid │ cid│                  │ id │ name  │ oid │
 ├────┼───────┤         ├─────┼────┤                  ├────┼───────┼─────┤
 │ 1  │ Asha  │ ──────► │ 101 │ 1  │   matching pairs │ 1  │ Asha  │ 101 │
 │ 7  │George │  (none) │ 103 │ 1  │  ─────────────►  │ 1  │ Asha  │ 103 │
 └────┴───────┘         │ 111 │NULL│ (matches nobody) └────┴───────┴─────┘
                        └─────┴────┘
 INNER: only matched pairs   LEFT: + unmatched left rows (NULLs on the right)
 RIGHT: + unmatched right    FULL: + unmatched rows from both sides
```

Two consequences follow:

- A row can appear **many times** if it matches many rows. Joins can multiply rows (section 10).
- A row can **vanish** if it matches nothing, unless you use an outer join.

---

## 2. `INNER JOIN`

`JOIN` means `INNER JOIN`. Only matching pairs are kept:

```sql
SELECT o.order_id, c.name, o.order_date, o.status
FROM orders AS o
JOIN customers AS c ON c.customer_id = o.customer_id
WHERE o.order_date < '2024-04-01'
ORDER BY o.order_id;
```
```
 order_id |    name    | order_date |  status
----------+------------+------------+-----------
      101 | Asha Rao   | 2024-03-01 | delivered
      102 | Ben Carter | 2024-03-03 | delivered
      103 | Asha Rao   | 2024-03-15 | delivered
(3 rows)
```

Chain joins to follow relationships. This query lists each order line with its customer and product:

```sql
SELECT o.order_id, c.name AS customer, p.name AS product, oi.quantity, oi.quantity * oi.unit_price AS line_total
FROM orders AS o
JOIN customers   AS c  ON c.customer_id = o.customer_id
JOIN order_items AS oi ON oi.order_id = o.order_id
JOIN products    AS p  ON p.product_id = oi.product_id
WHERE o.order_id IN (101, 104)
ORDER BY o.order_id, p.name;
```
```
 order_id | customer |    product     | quantity | line_total
----------+----------+----------------+----------+------------
      101 | Asha Rao | Laptop Pro 14  |        1 |    1299.00
      101 | Asha Rao | Wireless Mouse |        1 |      25.50
      104 | Chen Wei | Desk Lamp      |        2 |      64.00
      104 | Chen Wei | Office Chair   |        1 |     189.99
(4 rows)
```

Order 111 (a guest checkout, `customer_id` NULL) can never appear in an inner join with `customers`, because `NULL = anything` is never true:

```sql
SELECT count(*) AS all_orders,
       (SELECT count(*) FROM orders o JOIN customers c ON c.customer_id = o.customer_id) AS joined_orders
FROM orders;
```
```
 all_orders | joined_orders
------------+---------------
         12 |            11
(1 row)
```

The old comma syntax, `FROM a, b WHERE a.id = b.id`, is an inner join with the condition moved into `WHERE`. It works, but if you forget the condition you silently get a cross join. Prefer explicit `JOIN ... ON`.

---

## 3. Outer joins: `LEFT`, `RIGHT`, `FULL`

### 3.1 `LEFT JOIN`

`LEFT JOIN` keeps **every** left row. Where there is no match, the right-hand columns are NULL:

```sql
SELECT c.customer_id, c.name, o.order_id
FROM customers AS c
LEFT JOIN orders AS o ON o.customer_id = c.customer_id
WHERE c.customer_id >= 5
ORDER BY c.customer_id, o.order_id;
```
```
 customer_id |     name     | order_id
-------------+--------------+----------
           5 | Emeka Obi    |      107
           6 | Fatima Khan  |      109
           7 | George Smith |     NULL
           8 | Hana Sato    |     NULL
(4 rows)
```

George (7) and Hana (8) have no orders, so they appear once, with `order_id` NULL.

### 3.2 The `ON` vs `WHERE` trap

For an outer join, a condition on the right table means different things in `ON` and in `WHERE`:

- In **`ON`** it decides which right rows match. Unmatched left rows are still kept.
- In **`WHERE`** it filters the joined result. Left rows whose right side is NULL fail the test and disappear, which quietly turns the `LEFT JOIN` back into an inner join.

```sql
SELECT c.name, o.order_id, o.status
FROM customers AS c
LEFT JOIN orders AS o ON o.customer_id = c.customer_id AND o.status = 'delivered'
WHERE c.customer_id IN (1, 4, 7)
ORDER BY c.name, o.order_id;
```
```
     name     | order_id |  status
--------------+----------+-----------
 Asha Rao     |      101 | delivered
 Asha Rao     |      103 | delivered
 Diana Lopez  |     NULL | NULL
 George Smith |     NULL | NULL
(4 rows)
```

```sql
SELECT c.name, o.order_id, o.status
FROM customers AS c
LEFT JOIN orders AS o ON o.customer_id = c.customer_id
WHERE o.status = 'delivered' AND c.customer_id IN (1, 4, 7)
ORDER BY c.name, o.order_id;
```
```
   name   | order_id |  status
----------+----------+-----------
 Asha Rao |      101 | delivered
 Asha Rao |      103 | delivered
(2 rows)
```

The first query keeps Diana (whose only order was cancelled) and George (no orders), with NULLs. The second loses them both.

### 3.3 `RIGHT JOIN` and `FULL OUTER JOIN`

`RIGHT JOIN` is a `LEFT JOIN` with the tables swapped, and most people just swap the tables. `FULL OUTER JOIN` keeps unmatched rows from **both** sides, which is perfect for reconciliation (comparing two lists):

```sql
SELECT c.customer_id AS customer, o.order_id AS orphan_or_matched_order
FROM customers AS c
FULL OUTER JOIN orders AS o ON o.customer_id = c.customer_id
WHERE c.customer_id IS NULL OR o.order_id IS NULL
ORDER BY 1, 2;
```
```
 customer | orphan_or_matched_order
----------+-------------------------
        7 |                    NULL
        8 |                    NULL
     NULL |                     111
(3 rows)
```

That query found the customers without orders and the order without a customer.

---

## 4. `CROSS JOIN`

`CROSS JOIN` returns every pair (the Cartesian product): 3 × 2 = 6 rows here. It is useful for building grids, such as every category for every month:

```sql
SELECT cat.category, m.month::date
FROM (SELECT DISTINCT category FROM products) AS cat
CROSS JOIN generate_series(date '2024-03-01', date '2024-04-01', interval '1 month') AS m(month)
ORDER BY 2, 1;
```
```
  category   |   month
-------------+------------
 Electronics | 2024-03-01
 Home        | 2024-03-01
 Stationery  | 2024-03-01
 Electronics | 2024-04-01
 Home        | 2024-04-01
 Stationery  | 2024-04-01
(6 rows)
```

Then left-join the facts onto the grid, so that empty combinations show 0 instead of being missing:

```sql
SELECT cat.category, m.month::date, coalesce(sum(oi.quantity * oi.unit_price), 0) AS revenue
FROM (SELECT DISTINCT category FROM products) AS cat
CROSS JOIN generate_series(date '2024-03-01', date '2024-04-01', interval '1 month') AS m(month)
LEFT JOIN orders AS o ON date_trunc('month', o.order_date) = m.month
LEFT JOIN order_items AS oi ON oi.order_id = o.order_id
LEFT JOIN products AS p ON p.product_id = oi.product_id AND p.category = cat.category
GROUP BY cat.category, m.month
ORDER BY 2, 1;
```
```
  category   |   month    | revenue
-------------+------------+---------
 Electronics | 2024-03-01 | 1400.15
 Home        | 2024-03-01 | 1400.15
 Stationery  | 2024-03-01 | 1400.15
 Electronics | 2024-04-01 | 1651.49
 Home        | 2024-04-01 | 1651.49
 Stationery  | 2024-04-01 | 1651.49
(6 rows)
```

Look closely at that result: the totals are wrong. The `products` join is outer, so line items of other categories are not removed: they just get NULL product columns, but their amounts are still summed. This is the `ON` / `WHERE` subtlety again, in a three-way join. The fix is to join `order_items` to `products` first (inner) and attach that combination as a unit:

```sql
SELECT cat.category, m.month::date, coalesce(sum(x.line_total), 0) AS revenue
FROM (SELECT DISTINCT category FROM products) AS cat
CROSS JOIN generate_series(date '2024-03-01', date '2024-04-01', interval '1 month') AS m(month)
LEFT JOIN (
    SELECT date_trunc('month', o.order_date) AS month, p.category, oi.quantity * oi.unit_price AS line_total
    FROM orders AS o
    JOIN order_items AS oi ON oi.order_id = o.order_id
    JOIN products AS p ON p.product_id = oi.product_id
) AS x ON x.month = m.month AND x.category = cat.category
GROUP BY cat.category, m.month
ORDER BY 2, 1;
```
```
  category   |   month    | revenue
-------------+------------+---------
 Electronics | 2024-03-01 | 1369.50
 Home        | 2024-03-01 |       0
 Stationery  | 2024-03-01 |   30.65
 Electronics | 2024-04-01 | 1350.00
 Home        | 2024-04-01 |  253.99
 Stationery  | 2024-04-01 |   47.50
(6 rows)
```

An accidental cross join, from a missing or always-true join condition, is the classic way to produce billions of rows. In BigQuery it is also an expensive bill.

---

## 5. Self joins, non-equi joins, and range joins

### 5.1 Self joins

A **self join** joins a table to itself, with two aliases. Here each employee is matched to their manager:

```sql
SELECT e.name AS employee, m.name AS manager
FROM employees AS e
LEFT JOIN employees AS m ON m.emp_id = e.manager_id
ORDER BY e.emp_id;
```
```
 employee | manager
----------+---------
 Maria    | NULL
 Tom      | Maria
 Priya    | Maria
 Liam     | Tom
 Sofia    | Tom
 Raj      | Priya
 Emma     | Liam
 Noah     | Priya
(8 rows)
```

Here are customers and the customer who referred them:

```sql
SELECT c.name AS customer, r.name AS referred_by
FROM customers AS c
JOIN customers AS r ON r.customer_id = c.referred_by
ORDER BY c.customer_id;
```
```
  customer   | referred_by
-------------+-------------
 Ben Carter  | Asha Rao
 Chen Wei    | Asha Rao
 Diana Lopez | Ben Carter
 Fatima Khan | Chen Wei
 Hana Sato   | Emeka Obi
(5 rows)
```

### 5.2 Non-equi joins

The join condition can be any boolean expression, not just `=`. This query matches each product to a price band:

```sql
SELECT p.name, p.price, b.band
FROM products AS p
JOIN (VALUES ('budget', 0, 30), ('mid', 30, 200), ('premium', 200, 100000)) AS b(band, lo, hi)
  ON p.price >= b.lo AND p.price < b.hi
ORDER BY p.price;
```
```
      name      |  price  |  band
----------------+---------+---------
 Notebook A5    |    4.75 | budget
 Gel Pens (10)  |    8.20 | budget
 Wireless Mouse |   25.50 | budget
 Desk Lamp      |   32.00 | mid
 USB-C Hub      |   45.00 | mid
 Office Chair   |  189.99 | mid
 Standing Desk  |  499.00 | premium
 Laptop Pro 14  | 1299.00 | premium
(8 rows)
```

This one finds pairs of employees in the same department where the first earns more than the second. The `>` both orders the pair and avoids matching a row with itself:

```sql
SELECT a.name AS higher, b.name AS lower, a.dept
FROM employees AS a
JOIN employees AS b ON a.dept = b.dept AND a.salary > b.salary
WHERE a.dept = 'Sales'
ORDER BY a.salary DESC, b.name;
```
```
 higher | lower | dept
--------+-------+-------
 Priya  | Noah  | Sales
 Priya  | Raj   | Sales
(2 rows)
```

### 5.3 Range joins

A **range join** matches a point to an interval. Which events happened within 15 minutes before a purchase?

```sql
SELECT p.event_id AS purchase_event, e.event_id, e.event_type, e.event_time
FROM events AS p
JOIN events AS e
  ON e.user_id = p.user_id
 AND e.event_time >= p.event_time - interval '15 minutes'
 AND e.event_time <  p.event_time
WHERE p.event_type = 'purchase'
ORDER BY p.event_id, e.event_time;
```
```
 purchase_event | event_id | event_type  |       event_time
----------------+----------+-------------+------------------------
              5 |        4 | checkout    | 2024-05-18 09:20:00+00
             18 |       14 | page_view   | 2024-05-20 12:00:00+00
             18 |       15 | page_view   | 2024-05-20 12:01:00+00
             18 |       16 | add_to_cart | 2024-05-20 12:02:00+00
             18 |       17 | checkout    | 2024-05-20 12:10:00+00
(5 rows)
```

With PostgreSQL range types the condition is shorter, and a GiST index can speed it up (chapter 16):

```sql
SELECT p.event_id AS purchase_event, count(*) AS events_in_window
FROM events AS p
JOIN events AS e
  ON e.user_id = p.user_id
 AND tstzrange(p.event_time - interval '15 minutes', p.event_time) @> e.event_time
WHERE p.event_type = 'purchase'
GROUP BY p.event_id ORDER BY 1;
```
```
 purchase_event | events_in_window
----------------+------------------
              5 |                1
             18 |                4
(2 rows)
```

Range joins cannot use a hash join, so they are slow on large tables in both databases. In BigQuery, pre-bucketing both sides by day (and joining on the bucket plus the range) is a common optimisation.

---

## 6. `USING` and `NATURAL`

When the join columns have the same name on both sides, `USING` is a shorthand. The column appears **once** in the output, and you refer to it unqualified:

```sql
SELECT order_id, product_id, quantity, name
FROM order_items
JOIN products USING (product_id)
WHERE order_id = 101;
```
```
 order_id | product_id | quantity |      name
----------+------------+----------+----------------
      101 |          1 |        1 | Laptop Pro 14
      101 |          2 |        1 | Wireless Mouse
(2 rows)
```

`NATURAL JOIN` joins on **every** column name the two tables share. That is dangerous: adding a column with a common name, such as `name`, `created_at` or `status`, silently changes the join. Here `customers` and `employees` share `name`, so a natural join matches on names and finds nothing:

```sql
SELECT count(*) AS natural_pairs FROM customers NATURAL JOIN employees;
```
```
 natural_pairs
---------------
             0
(1 row)
```

Avoid `NATURAL` in real code. BigQuery supports `USING` but has no `NATURAL JOIN`.

---

## 7. `LATERAL` joins and correlated `UNNEST`

### 7.1 `LATERAL` (PostgreSQL)

A normal subquery in `FROM` cannot see other tables in the same `FROM`. A **`LATERAL`** subquery can: it runs once for each row on its left, like a `for` loop. This is the cleanest way to do "top N per group":

```sql
SELECT c.name, recent.order_id, recent.order_date
FROM customers AS c
CROSS JOIN LATERAL (
    SELECT o.order_id, o.order_date
    FROM orders AS o
    WHERE o.customer_id = c.customer_id
    ORDER BY o.order_date DESC
    LIMIT 2
) AS recent
ORDER BY c.name, recent.order_date DESC;
```
```
    name     | order_id | order_date
-------------+----------+------------
 Asha Rao    |      108 | 2024-05-18
 Asha Rao    |      103 | 2024-03-15
 Ben Carter  |      112 | 2024-07-01
 Ben Carter  |      106 | 2024-04-22
 Chen Wei    |      110 | 2024-06-12
 Chen Wei    |      104 | 2024-04-02
 Diana Lopez |      105 | 2024-04-10
 Emeka Obi   |      107 | 2024-05-05
 Fatima Khan |      109 | 2024-06-01
(9 rows)
```

`CROSS JOIN LATERAL` drops customers for whom the subquery returns no rows. To keep them, use `LEFT JOIN LATERAL (...) ON true`:

```sql
SELECT c.name, last_order.order_date
FROM customers AS c
LEFT JOIN LATERAL (
    SELECT max(o.order_date) AS order_date FROM orders AS o WHERE o.customer_id = c.customer_id
) AS last_order ON true
WHERE c.customer_id >= 6
ORDER BY c.name;
```
```
     name     | order_date
--------------+------------
 Fatima Khan  | 2024-06-01
 George Smith | NULL
 Hana Sato    | NULL
(3 rows)
```

A set-returning function in `FROM` is implicitly lateral. That is how you unnest a column of arrays:

```sql
SELECT p.name, t.tag
FROM products AS p
CROSS JOIN LATERAL unnest(p.tags) AS t(tag)
WHERE p.category = 'Electronics'
ORDER BY p.name, t.tag;
```
```
      name      |    tag
----------------+-----------
 Laptop Pro 14  | computer
 Laptop Pro 14  | portable
 USB-C Hub      | accessory
 USB-C Hub      | usb
 Wireless Mouse | accessory
(5 rows)
```

### 7.2 Correlated `UNNEST` (BigQuery)

BigQuery has no `LATERAL` keyword, but `UNNEST` of a column from a table earlier in `FROM` is implicitly correlated. A comma before `UNNEST` means `CROSS JOIN`:

```bigquery
SELECT p.name, tag
FROM shop.products AS p, UNNEST(p.tags) AS tag
WHERE p.category = 'Electronics';

-- keep products with no tags:
SELECT p.name, tag
FROM shop.products AS p
LEFT JOIN UNNEST(p.tags) AS tag;
```

For top-N per group, BigQuery uses `QUALIFY ROW_NUMBER()` (chapter 9) or `ARRAY_AGG(... ORDER BY ... LIMIT n)` (chapter 10).

---

## 8. Semi-joins and anti-joins

A **semi-join** answers "rows of A that have at least one match in B". It does not duplicate A rows the way a join would. Write it with `EXISTS` or `IN`:

```sql
SELECT c.name
FROM customers AS c
WHERE EXISTS (SELECT 1 FROM orders AS o WHERE o.customer_id = c.customer_id AND o.status = 'pending')
ORDER BY c.name;
```
```
    name
-------------
 Ben Carter
 Fatima Khan
(2 rows)
```

```sql
SELECT name FROM products
WHERE product_id IN (SELECT product_id FROM order_items WHERE quantity >= 3)
ORDER BY name;
```
```
     name
---------------
 Gel Pens (10)
 Notebook A5
(2 rows)
```

An **anti-join** answers "rows of A with **no** match in B". `NOT EXISTS` is the safe way to write it:

```sql
SELECT c.name
FROM customers AS c
WHERE NOT EXISTS (SELECT 1 FROM orders AS o WHERE o.customer_id = c.customer_id)
ORDER BY c.name;
```
```
     name
--------------
 George Smith
 Hana Sato
(2 rows)
```

The `LEFT JOIN ... IS NULL` form gives the same answer. Test a column that cannot be NULL in a real match, such as the primary key:

```sql
SELECT p.name
FROM products AS p
LEFT JOIN order_items AS oi ON oi.product_id = p.product_id
WHERE oi.product_id IS NULL;
```
```
     name
---------------
 Standing Desk
(1 row)
```

Both databases optimise `EXISTS` / `NOT EXISTS` into efficient semi- and anti-join plans.

---

## 9. The `NOT IN` trap

Here is the same anti-join question, "customers with no orders", written with `NOT IN`:

```sql
SELECT name FROM customers
WHERE customer_id NOT IN (SELECT customer_id FROM orders);
```
```
 name
------
(0 rows)
```

**No rows!** Order 111 has `customer_id` NULL, so the subquery's list contains a NULL. For George, the condition expands to `7 <> 1 AND 7 <> 2 AND ... AND 7 <> NULL`. The last comparison is unknown, so the whole `AND` is unknown, and the row is dropped. One NULL in the subquery makes `NOT IN` return nothing at all, and it does so without any error.

Either filter out the NULLs or, better, use `NOT EXISTS`:

```sql
SELECT name FROM customers
WHERE customer_id NOT IN (SELECT customer_id FROM orders WHERE customer_id IS NOT NULL)
ORDER BY name;
```
```
     name
--------------
 George Smith
 Hana Sato
(2 rows)
```

The rule is simple: **never use `NOT IN` with a subquery**. Use `NOT EXISTS`. BigQuery behaves the same way, because this is standard SQL logic.

---

## 10. Join fan-out

When you join a one-to-many relationship, each "one" row is repeated for each of its "many" rows. If you then aggregate a column of the "one" side, you count it several times.

Suppose we want, per customer, the number of orders and the number of events. Joining both at once multiplies them:

```sql
SELECT c.name, count(o.order_id) AS n_orders_wrong, count(e.event_id) AS n_events_wrong
FROM customers AS c
LEFT JOIN orders AS o ON o.customer_id = c.customer_id
LEFT JOIN events AS e ON e.user_id = c.customer_id
WHERE c.customer_id IN (1, 2)
GROUP BY c.name ORDER BY c.name;
```
```
    name    | n_orders_wrong | n_events_wrong
------------+----------------+----------------
 Asha Rao   |             18 |             18
 Ben Carter |              9 |              9
(2 rows)
```

Asha has 3 orders and 6 events, and the join produced 3 × 6 = 18 rows for her, so both counts say 18. `count(DISTINCT ...)` rescues counts, but not sums. The fix is to **aggregate each side before joining**:

```sql
SELECT c.name, coalesce(o.n_orders, 0) AS n_orders, coalesce(e.n_events, 0) AS n_events
FROM customers AS c
LEFT JOIN (SELECT customer_id, count(*) AS n_orders FROM orders GROUP BY customer_id) AS o
       ON o.customer_id = c.customer_id
LEFT JOIN (SELECT user_id, count(*) AS n_events FROM events GROUP BY user_id) AS e
       ON e.user_id = c.customer_id
WHERE c.customer_id IN (1, 2)
ORDER BY c.name;
```
```
    name    | n_orders | n_events
------------+----------+----------
 Asha Rao   |        3 |        6
 Ben Carter |        3 |        3
(2 rows)
```

A quick fan-out check: count rows before and after a join, and confirm that the join key is unique on the side you expect to be "one":

```sql
SELECT product_id, count(*) FROM order_items GROUP BY product_id HAVING count(*) > 1 ORDER BY 1;
```
```
 product_id | count
------------+-------
          1 |     3
          2 |     3
          3 |     3
          4 |     2
          5 |     2
          6 |     3
          7 |     2
(7 rows)
```

`product_id` is not unique in `order_items`, so joining it to anything keyed by product fans out.

---

## 11. Set operations: `UNION`, `INTERSECT`, `EXCEPT`

Set operations combine the **rows** of two queries that have the same number of columns, with compatible types. Columns are matched **by position**, not by name, and the output takes its column names from the first query.

```sql
SELECT city FROM customers WHERE country = 'UK'
UNION
SELECT city FROM customers WHERE city LIKE 'L%';
```
```
  city
--------
 Lagos
 London
 NULL
(3 rows)
```

```sql
SELECT city FROM customers WHERE country = 'UK'
UNION ALL
SELECT city FROM customers WHERE city LIKE 'L%';
```
```
  city
--------
 London
 NULL
 London
 London
 Lagos
 London
(6 rows)
```

- `UNION` removes duplicates (a sort or hash, which is extra work). `UNION ALL` keeps everything and is faster. Use `UNION ALL` unless you need de-duplication.
- `INTERSECT` keeps rows found in both queries. `EXCEPT` keeps rows of the first that are not in the second.
- Set operations treat NULLs as equal to each other (London and NULL each appear once in the `UNION`).

```sql
SELECT customer_id FROM orders WHERE status = 'delivered'
INTERSECT
SELECT user_id FROM events WHERE event_type = 'purchase';
```
```
 customer_id
-------------
           1
(1 row)
```

```sql
SELECT customer_id FROM customers
EXCEPT
SELECT customer_id FROM orders
ORDER BY customer_id;
```
```
 customer_id
-------------
           7
           8
(2 rows)
```

`EXCEPT` is another anti-join, and unlike `NOT IN` it is NULL-safe. `ORDER BY` and `LIMIT` at the end apply to the whole combined result. Wrap a branch in parentheses to sort or limit that branch alone.

PostgreSQL supports `INTERSECT ALL` and `EXCEPT ALL`, which keep duplicate multiplicities:

```sql
SELECT x FROM (VALUES (1), (1), (1), (2)) AS a(x)
EXCEPT ALL
SELECT x FROM (VALUES (1), (2)) AS b(x);
```
```
 x
---
 1
 1
(2 rows)
```

In **BigQuery** you must write `UNION DISTINCT` or `UNION ALL`, because a bare `UNION` is a syntax error. `INTERSECT` and `EXCEPT` exist only as `DISTINCT`:

```bigquery
SELECT city FROM shop.customers WHERE country = 'UK'
UNION DISTINCT
SELECT city FROM shop.customers WHERE city LIKE 'L%';

SELECT customer_id FROM shop.customers
EXCEPT DISTINCT
SELECT customer_id FROM shop.orders;
```

---

## 12. `UNION ALL BY NAME` and `CORRESPONDING` (BigQuery)

Matching by position breaks when someone reorders columns. Since 2025, BigQuery can match columns **by name** instead:

```bigquery
SELECT customer_id, name FROM shop.customers WHERE customer_id = 1
UNION ALL BY NAME
SELECT name, customer_id FROM shop.customers WHERE customer_id = 2;

-- keep only the columns both sides share:
SELECT customer_id, name, email FROM shop.customers
UNION ALL CORRESPONDING
SELECT emp_id AS customer_id, name FROM shop.employees;
```

`BY NAME` requires the same set of column names on both sides. Variants allow missing columns (filled with NULL): `FULL BY NAME`, `LEFT BY NAME`, `STRICT CORRESPONDING`. PostgreSQL 19 has no by-name set operations, so list the columns in the same order in each branch.

---

## 13. Common mistakes

| # | Mistake | What happens | Fix |
|---|---|---|---|
| 1 | Right-table filter in `WHERE` after a `LEFT JOIN` | turns it into an inner join | put it in `ON` |
| 2 | `NOT IN (subquery)` where the subquery can return NULL | no rows, silently | `NOT EXISTS` |
| 3 | Joining two one-to-many tables and then aggregating | inflated counts and sums | aggregate each side first |
| 4 | Using `DISTINCT` to hide fan-out | wrong sums, slow queries | fix the join grain |
| 5 | Missing join condition | a cross join with a huge result | explicit `JOIN ... ON` |
| 6 | `NATURAL JOIN` | joins on every shared column name, changes silently | `JOIN ... USING` / `ON` |
| 7 | Inner join on a nullable FK | rows with NULL FK vanish (order 111) | `LEFT JOIN` when needed |
| 8 | `UNION` when `UNION ALL` would do | extra de-duplication work | `UNION ALL` |
| 9 | Bare `UNION` in BigQuery | syntax error | `UNION DISTINCT` / `UNION ALL` |
| 10 | Assuming set operations match columns by name | data lands in the wrong columns | same order, or `BY NAME` [BQ] |
| 11 | Outer-joining a third table to a filtered second | the filter no longer removes rows | join the inner pair in a subquery first |
| 12 | `LEFT JOIN ... WHERE b.nullable_col IS NULL` for an anti-join | also returns real matches with a NULL value | test B's primary key |

---

## 14. Exercises

1. **Inner join.** List every order line with the customer name, product name, category, and line total, for delivered orders only.
2. **Outer join.** List every product with the total quantity sold (0 if never sold). Use `LEFT JOIN` and `coalesce`.
3. **ON vs WHERE.** For every customer, show the number of their `delivered` orders, including customers with zero. Write a wrong version with the filter in `WHERE`, and explain the difference.
4. **Self join.** Show each employee, their manager, and their manager's manager.
5. **Non-equi join.** For each order, show the employee hired most recently **before** the order date (pretend they handled it), using `LATERAL`.
6. **Anti-join, three ways.** Find products never ordered using `NOT EXISTS`, `LEFT JOIN ... IS NULL`, and `EXCEPT`. Then try `NOT IN` against `order_items.product_id`. Is it safe here, and why?
7. **NOT IN trap.** Insert an order with a NULL `customer_id` into a temp copy of `orders` and show `NOT IN` breaking. (Hint: the seed already has one.)
8. **Fan-out.** Compute revenue per customer by joining `orders` and `order_items`. Then also join `events` and watch the revenue inflate. Fix it.
9. **Range join.** For each `add_to_cart` event, find whether the same user had a `checkout` within 30 minutes afterwards.
10. **Set operations.** Return the IDs of customers who either placed an order in June 2024 or generated an event, without duplicates. Then return those who did both.
11. **Grid.** Build a category × month grid for March–July 2024 with revenue, showing 0 for empty cells (use the corrected pattern from section 4).

---

## 15. Cheat sheet

```
INNER    a JOIN b ON cond                 only matching pairs
LEFT     a LEFT JOIN b ON cond            all of a; b cols NULL when unmatched
         filters on b go in ON (WHERE b.x = .. turns it into an inner join)
RIGHT    swap the tables and use LEFT      FULL: unmatched from both sides (reconciliation)
CROSS    a CROSS JOIN b                   every pair; grids/calendars; beware accidental ones
SELF     employees e JOIN employees m ON m.emp_id = e.manager_id
NON-EQUI ON a.x >= b.lo AND a.x < b.hi   RANGE: tstzrange(a, b) @> ts [PG]
USING    JOIN t USING (col)               col appears once     NATURAL: avoid [PG]
LATERAL  [PG] CROSS JOIN LATERAL (subquery using left cols ... LIMIT n)   LEFT JOIN LATERAL (...) ON true
         [BQ] FROM t, UNNEST(t.arr) AS x    LEFT JOIN UNNEST(t.arr) AS x
SEMI     WHERE EXISTS (SELECT 1 FROM b WHERE b.k = a.k)    WHERE k IN (SELECT ..)
ANTI     WHERE NOT EXISTS (...)   LEFT JOIN b .. WHERE b.pk IS NULL   EXCEPT
         NEVER: NOT IN (subquery) -> any NULL = zero rows
FAN-OUT  1-to-many joins repeat rows; aggregate each child table BEFORE joining
SETS     UNION (dedupe) | UNION ALL | INTERSECT [ALL] | EXCEPT [ALL] [PG]
         by POSITION; names from the first query; NULLs compare equal
         BQ: UNION ALL | UNION DISTINCT (bare UNION = error); INTERSECT/EXCEPT DISTINCT only
         BQ: UNION ALL BY NAME, CORRESPONDING, FULL/LEFT BY NAME
```

---

### Sources

- PostgreSQL 19 documentation: Table Expressions (joined tables, `LATERAL`), Subquery Expressions (`EXISTS`, `IN`, `NOT IN`), Combining Queries (`UNION`, `INTERSECT`, `EXCEPT`).
- BigQuery GoogleSQL reference: Query syntax (join types, correlated `UNNEST`, set operators, `BY NAME` and `CORRESPONDING`).
- All PostgreSQL outputs and error messages above were produced by running the examples on PostgreSQL 19.0 (PGlite 0.6.1).
