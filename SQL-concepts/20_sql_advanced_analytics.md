# SQL Advanced Analytics & Extensions: A Hands-On Tutorial

Every PostgreSQL example here was run on **PostgreSQL 19.0** (PGlite 0.6.1) against the sample database in `seed/seed_postgres.sql`, and the outputs shown are real. BigQuery examples (marked **BigQuery**) were **not run**: they follow the GoogleSQL reference and were syntax-checked with SQLGlot. In result tables, `NULL` means SQL NULL.

**Contents**

1. The mental model
2. Pivoting and unpivoting
3. Sampling with `TABLESAMPLE`
4. Top-N per group
5. Gaps and islands
6. Sessionization
7. Funnels
8. Cohorts and retention
9. Row pattern matching: `MATCH_RECOGNIZE`
10. Full-text search
11. Fuzzy matching with `pg_trgm`
12. Geospatial with PostGIS
13. Vector similarity: `pgvector` and BigQuery
14. Property graphs: BigQuery Graph and GQL
15. Common mistakes
16. Exercises
17. Cheat sheet

---

## 1. The mental model

This chapter is a toolbox. Most analytics questions reduce to a few **patterns** built from the pieces of earlier chapters: `GROUP BY` with `FILTER` (chapter 7), window functions (chapter 9), and CTEs (chapter 8).

| Question | Pattern | Key tool |
|---|---|---|
| "Months as columns" | pivot | conditional aggregation, `crosstab`, BigQuery `PIVOT` |
| "Best 3 per category" | top-N per group | `row_number()`, `LATERAL ... LIMIT` |
| "Streaks of consecutive days" | gaps and islands | `date - row_number()` |
| "Visits separated by 30 minutes of inactivity" | sessionization | `lag()` + running `sum()` |
| "How many users went from view to purchase" | funnel | per-user first time of each step |
| "Of March's new customers, how many came back" | cohorts and retention | first-activity month + months since |
| "Find words, typos, nearby places, similar items" | search | full-text, trigrams, PostGIS, vectors |

The extensions in sections 10–13 add **new data types and index types** to PostgreSQL. BigQuery builds similar features in: `SEARCH`, geography functions, `VECTOR_SEARCH`, and graph queries.

---

## 2. Pivoting and unpivoting

**Pivoting** turns row values into columns. Revenue per category and month, with months as columns, by **conditional aggregation**. This works in every SQL database:

```sql
SELECT p.category,
       sum(oi.quantity * oi.unit_price) FILTER (WHERE date_trunc('month', o.order_date) = '2024-03-01') AS mar,
       sum(oi.quantity * oi.unit_price) FILTER (WHERE date_trunc('month', o.order_date) = '2024-04-01') AS apr,
       sum(oi.quantity * oi.unit_price) FILTER (WHERE date_trunc('month', o.order_date) = '2024-05-01') AS may,
       sum(oi.quantity * oi.unit_price) FILTER (WHERE date_trunc('month', o.order_date) = '2024-06-01') AS jun
FROM orders AS o
JOIN order_items AS oi USING (order_id)
JOIN products AS p USING (product_id)
WHERE o.status <> 'cancelled'
GROUP BY p.category
ORDER BY p.category;
```
```
  category   |   mar   |  apr   |  may   |   jun
-------------+---------+--------+--------+---------
 Electronics | 1369.50 |  51.00 | 114.00 | 1294.00
 Home        |    NULL | 253.99 |  30.00 |    NULL
 Stationery  |   30.65 |  47.50 |   NULL |   60.00
(3 rows)
```

The column list is fixed in the query. SQL needs to know a result's columns before it runs, so a pivot with **dynamic** columns requires generating the SQL text (dynamic SQL, chapter 14) or pivoting in the reporting tool.

### 2.1 `crosstab` from `tablefunc`

The `tablefunc` extension's `crosstab` takes a query returning `(row, category, value)`, sorted, and a second query listing the categories. You still declare the output columns:

```sql
CREATE EXTENSION IF NOT EXISTS tablefunc;

SELECT *
FROM crosstab(
  $$ SELECT p.category, to_char(o.order_date, 'YYYY-MM'), sum(oi.quantity * oi.unit_price)
     FROM orders AS o JOIN order_items AS oi USING (order_id) JOIN products AS p USING (product_id)
     WHERE o.status <> 'cancelled'
     GROUP BY 1, 2 ORDER BY 1, 2 $$,
  $$ VALUES ('2024-03'), ('2024-04'), ('2024-05'), ('2024-06') $$
) AS ct (category text, mar numeric, apr numeric, may numeric, jun numeric);
```
```
  category   |   mar   |  apr   |  may   |   jun
-------------+---------+--------+--------+---------
 Electronics | 1369.50 |  51.00 | 114.00 | 1294.00
 Home        |    NULL | 253.99 |  30.00 |    NULL
 Stationery  |   30.65 |  47.50 |   NULL |   60.00
(3 rows)
```

Same result. The two-argument form puts each value in the right column even when a category has no sales in some month. Conditional aggregation is usually clearer, and works in BigQuery too.

### 2.2 Unpivoting

**Unpivoting** turns columns back into rows. In PostgreSQL, use a `LATERAL` join to a `VALUES` list:

```sql
WITH wide AS (
  SELECT 'Electronics' AS category, 1369.50 AS mar, 51.00 AS apr, 114.00 AS may   -- one row of the pivot above
)
SELECT w.category, m.month, m.revenue
FROM wide AS w
CROSS JOIN LATERAL (VALUES ('2024-03', w.mar), ('2024-04', w.apr), ('2024-05', w.may)) AS m (month, revenue)
ORDER BY m.month;
```
```
  category   |  month  | revenue
-------------+---------+---------
 Electronics | 2024-03 | 1369.50
 Electronics | 2024-04 |   51.00
 Electronics | 2024-05 |  114.00
(3 rows)
```

### 2.3 BigQuery `PIVOT` and `UNPIVOT`

**BigQuery.**

```bigquery
SELECT *
FROM (
  SELECT p.category, FORMAT_DATE('%Y_%m', o.order_date) AS month, oi.quantity * oi.unit_price AS revenue
  FROM shop.orders AS o
  JOIN shop.order_items AS oi USING (order_id)
  JOIN shop.products AS p USING (product_id)
  WHERE o.status != 'cancelled'
)
PIVOT (SUM(revenue) FOR month IN ('2024_03' AS mar, '2024_04' AS apr, '2024_05' AS may, '2024_06' AS jun))
ORDER BY category;
```

```bigquery
SELECT category, month, revenue
FROM shop.category_month_wide
UNPIVOT (revenue FOR month IN (mar, apr, may, jun));
```

`PIVOT` groups by every input column that is not the aggregated value or the pivot column, so feed it a subquery with exactly the columns you want. `UNPIVOT` drops rows whose value is `NULL` unless you write `UNPIVOT INCLUDE NULLS`.

---

## 3. Sampling with `TABLESAMPLE`

`TABLESAMPLE` reads a random **fraction** of a table. It is useful for exploring big tables quickly, estimating aggregates, and building test datasets.

```sql
CREATE TEMP TABLE clicks AS
SELECT g AS id, (g % 7) AS weekday, (g * 31) % 100 AS score
FROM generate_series(1, 10000) AS g;

SELECT 'bernoulli 10%' AS method, count(*) AS rows_sampled, round(avg(score), 2) AS avg_score
FROM clicks TABLESAMPLE BERNOULLI (10) REPEATABLE (42)
UNION ALL
SELECT 'system 10%', count(*), round(avg(score), 2)
FROM clicks TABLESAMPLE SYSTEM (10) REPEATABLE (42)
UNION ALL
SELECT 'whole table', count(*), round(avg(score), 2)
FROM clicks;
```
```
    method     | rows_sampled | avg_score
---------------+--------------+-----------
 bernoulli 10% |         1014 |     48.89
 system 10%    |          925 |     49.46
 whole table   |        10000 |     49.50
(3 rows)
```

| Method | Picks | Speed | Randomness |
|---|---|---|---|
| `BERNOULLI (p)` | each **row** with probability p% | reads the whole table | good |
| `SYSTEM (p)` | each **page** with probability p%, all rows in it | reads only the chosen pages: fast | clustered: rows on a page are often related |

`REPEATABLE (seed)` gives the same sample each time (as long as the table does not change), which is why the numbers above are reproducible. The sample size is approximate. For "exactly 100 random rows", use `ORDER BY random() LIMIT 100`, which reads the whole table. The `tsm_system_rows` extension adds `SYSTEM_ROWS(n)` for a fast, fixed number of rows.

**BigQuery.** `TABLESAMPLE SYSTEM` samples storage blocks, and you are billed only for the blocks read:

```bigquery
SELECT COUNT(*) AS rows_sampled, AVG(quantity) AS avg_quantity
FROM shop.order_items TABLESAMPLE SYSTEM (10 PERCENT);
```

For a row-level sample in BigQuery, filter with `WHERE RAND() < 0.1` (reads everything), or use a hash for a **reproducible** sample: `WHERE MOD(ABS(FARM_FINGERPRINT(CAST(id AS STRING))), 10) = 0`.

---

## 4. Top-N per group

The two best-selling products (by revenue) in each category. `row_number()` gives exactly N per group, `rank()` keeps ties (chapter 9):

```sql
WITH product_revenue AS (
  SELECT p.category, p.name, sum(oi.quantity * oi.unit_price) AS revenue
  FROM order_items AS oi JOIN products AS p USING (product_id)
  GROUP BY p.category, p.name
),
ranked AS (
  SELECT *, row_number() OVER (PARTITION BY category ORDER BY revenue DESC, name) AS rn
  FROM product_revenue
)
SELECT category, rn, name, revenue FROM ranked WHERE rn <= 2 ORDER BY category, rn;
```
```
  category   | rn |     name      | revenue
-------------+----+---------------+---------
 Electronics |  1 | Laptop Pro 14 | 3847.00
 Electronics |  2 | USB-C Hub     |  180.00
 Home        |  1 | Office Chair  |  559.99
 Home        |  2 | Desk Lamp     |   94.00
 Stationery  |  1 | Notebook A5   |   80.75
 Stationery  |  2 | Gel Pens (10) |   57.40
(6 rows)
```

The `LATERAL` form runs a small `LIMIT` query **per group**. With an index on the ordering column it can be much faster than ranking every row, because it stops after N rows in each group:

```sql
SELECT c.name AS customer, recent.order_id, recent.order_date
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
  customer   | order_id | order_date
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

Customers without orders disappear with `CROSS JOIN LATERAL`. Use `LEFT JOIN LATERAL (...) ON true` to keep them.

**BigQuery.** Use `QUALIFY` to filter on a window function directly, or `ARRAY_AGG(... ORDER BY ... LIMIT n)`:

```bigquery
SELECT p.category, p.name, SUM(oi.quantity * oi.unit_price) AS revenue
FROM shop.order_items AS oi JOIN shop.products AS p USING (product_id)
GROUP BY p.category, p.name
QUALIFY ROW_NUMBER() OVER (PARTITION BY p.category ORDER BY revenue DESC, p.name) <= 2;
```

---

## 5. Gaps and islands

An **island** is a run of consecutive values (days, numbers) and a **gap** is the missing stretch between runs. Typical questions: login streaks, periods of continuous subscription, sensor outages.

```sql
CREATE TEMP TABLE logins (user_id int, day date);
INSERT INTO logins VALUES
  (1, '2024-05-01'), (1, '2024-05-02'), (1, '2024-05-03'), (1, '2024-05-05'),
  (1, '2024-05-06'), (1, '2024-05-09'),
  (2, '2024-05-01'), (2, '2024-05-03'), (2, '2024-05-04'), (2, '2024-05-05');
```
```
INSERT 0 10
```

The trick: within a run of consecutive days, the day and its row number both rise by 1, so **day minus row number is constant**. That difference identifies the island:

```sql
SELECT user_id, day,
       row_number() OVER w AS rn,
       day - row_number() OVER w::int AS island
FROM logins
WINDOW w AS (PARTITION BY user_id ORDER BY day)
ORDER BY user_id, day;
```
```
 user_id |    day     | rn |   island
---------+------------+----+------------
       1 | 2024-05-01 |  1 | 2024-04-30
       1 | 2024-05-02 |  2 | 2024-04-30
       1 | 2024-05-03 |  3 | 2024-04-30
       1 | 2024-05-05 |  4 | 2024-05-01
       1 | 2024-05-06 |  5 | 2024-05-01
       1 | 2024-05-09 |  6 | 2024-05-03
       2 | 2024-05-01 |  1 | 2024-04-30
       2 | 2024-05-03 |  2 | 2024-05-01
       2 | 2024-05-04 |  3 | 2024-05-01
       2 | 2024-05-05 |  4 | 2024-05-01
(10 rows)
```

Group by it to get each streak:

```sql
WITH tagged AS (
  SELECT user_id, day, day - (row_number() OVER (PARTITION BY user_id ORDER BY day))::int AS island
  FROM logins
)
SELECT user_id, min(day) AS streak_start, max(day) AS streak_end, count(*) AS days
FROM tagged
GROUP BY user_id, island
ORDER BY user_id, streak_start;
```
```
 user_id | streak_start | streak_end | days
---------+--------------+------------+------
       1 | 2024-05-01   | 2024-05-03 |    3
       1 | 2024-05-05   | 2024-05-06 |    2
       1 | 2024-05-09   | 2024-05-09 |    1
       2 | 2024-05-01   | 2024-05-01 |    1
       2 | 2024-05-03   | 2024-05-05 |    3
(5 rows)
```

The **gaps** come from `lead()`: each day whose next day is more than one day later starts a gap:

```sql
SELECT user_id, day + 1 AS gap_start, next_day - 1 AS gap_end, next_day - day - 1 AS missing_days
FROM (SELECT user_id, day, lead(day) OVER (PARTITION BY user_id ORDER BY day) AS next_day FROM logins) AS t
WHERE next_day - day > 1
ORDER BY user_id, gap_start;
```
```
 user_id | gap_start  |  gap_end   | missing_days
---------+------------+------------+--------------
       1 | 2024-05-04 | 2024-05-04 |            1
       1 | 2024-05-07 | 2024-05-08 |            2
       2 | 2024-05-02 | 2024-05-02 |            1
(3 rows)
```

If the same day can appear twice, deduplicate first (`SELECT DISTINCT`) or use `dense_rank()` instead of `row_number()`.

---

## 6. Sessionization

A **session** is a run of a user's events where no two consecutive events are more than some timeout apart (30 minutes is the web-analytics convention). It is an islands problem on timestamps:

1. `lag()` gives each event's previous event time.
2. An event **starts a new session** if there is no previous event or the gap exceeds 30 minutes.
3. A running `sum()` of those flags numbers the sessions.

```sql
WITH flagged AS (
  SELECT user_id, event_id, event_time, event_type,
         CASE WHEN event_time - lag(event_time) OVER (PARTITION BY user_id ORDER BY event_time)
                   <= interval '30 minutes' THEN 0 ELSE 1 END AS new_session
  FROM events
),
numbered AS (
  SELECT *, sum(new_session) OVER (PARTITION BY user_id ORDER BY event_time) AS session_no
  FROM flagged
)
SELECT user_id, session_no,
       min(event_time) AS started, max(event_time) AS ended,
       max(event_time) - min(event_time) AS duration,
       count(*) AS events,
       string_agg(event_type, ' → ' ORDER BY event_time) AS path
FROM numbered
GROUP BY user_id, session_no
ORDER BY user_id, session_no;
```
```
 user_id | session_no |        started         |         ended          | duration | events |                           path
---------+------------+------------------------+------------------------+----------+--------+-----------------------------------------------------------
       1 |          1 | 2024-05-18 09:00:00+00 | 2024-05-18 09:21:00+00 | 00:21:00 |      5 | page_view → page_view → add_to_cart → checkout → purchase
       1 |          2 | 2024-05-18 14:00:00+00 | 2024-05-18 14:00:00+00 | 00:00:00 |      1 | page_view
       2 |          1 | 2024-05-18 10:00:00+00 | 2024-05-18 10:01:00+00 | 00:01:00 |      2 | page_view → add_to_cart
       2 |          2 | 2024-05-18 10:45:00+00 | 2024-05-18 10:45:00+00 | 00:00:00 |      1 | page_view
       3 |          1 | 2024-05-19 08:00:00+00 | 2024-05-19 08:04:00+00 | 00:04:00 |      3 | page_view → add_to_cart → checkout
       5 |          1 | 2024-05-19 11:00:00+00 | 2024-05-19 11:00:00+00 | 00:00:00 |      1 | page_view
       6 |          1 | 2024-05-20 12:00:00+00 | 2024-05-20 12:11:00+00 | 00:11:00 |      5 | page_view → page_view → add_to_cart → checkout → purchase
(7 rows)
```

User 1 came back in the afternoon (a second session), and user 2's cart view 44 minutes later counts as a new session. When `lag()` is `NULL` (the first event), the comparison is `NULL`, so the `CASE` falls to `ELSE 1`: the first event always starts a session.

**BigQuery.** The same query works, with `TIMESTAMP_DIFF(event_time, LAG(event_time) OVER (...), MINUTE) > 30` for the test and `STRING_AGG(event_type, ' → ' ORDER BY event_time)`.

---

## 7. Funnels

A **funnel** counts how many users reach each step of a process **in order**: page view, add to cart, checkout, purchase. Counting events per type is not enough, since a user who purchased without a recorded checkout should not count at the checkout step. Take each user's **first** time at each step, and require each step to come after the previous one:

```sql
WITH firsts AS (
  SELECT user_id,
         min(event_time) FILTER (WHERE event_type = 'page_view')   AS t_view,
         min(event_time) FILTER (WHERE event_type = 'add_to_cart') AS t_cart,
         min(event_time) FILTER (WHERE event_type = 'checkout')    AS t_checkout,
         min(event_time) FILTER (WHERE event_type = 'purchase')    AS t_purchase
  FROM events
  GROUP BY user_id
),
steps AS (
  SELECT user_id,
         t_view IS NOT NULL                                     AS s1,
         t_view IS NOT NULL AND t_cart > t_view                 AS s2,
         t_view IS NOT NULL AND t_cart > t_view AND t_checkout > t_cart AS s3,
         t_view IS NOT NULL AND t_cart > t_view AND t_checkout > t_cart AND t_purchase > t_checkout AS s4
  FROM firsts
)
SELECT step, users,
       round(100.0 * users / first_value(users) OVER (ORDER BY step), 1) AS pct_of_start,
       round(100.0 * users / lag(users) OVER (ORDER BY step), 1) AS pct_of_previous
FROM (
  SELECT 1 AS step, count(*) FILTER (WHERE s1) AS users FROM steps UNION ALL
  SELECT 2, count(*) FILTER (WHERE s2) FROM steps UNION ALL
  SELECT 3, count(*) FILTER (WHERE s3) FROM steps UNION ALL
  SELECT 4, count(*) FILTER (WHERE s4) FROM steps
) AS f
ORDER BY step;
```
```
 step | users | pct_of_start | pct_of_previous
------+-------+--------------+-----------------
    1 |     5 |        100.0 |            NULL
    2 |     4 |         80.0 |            80.0
    3 |     3 |         60.0 |            75.0
    4 |     2 |         40.0 |            66.7
(4 rows)
```

Five users viewed a page, four added to cart, three checked out, and two purchased: a 40% conversion from first view. `pct_of_previous` shows the biggest drop (here, checkout to purchase). Real funnels also restrict the time window (for example, each step within 7 days of the first) and are often computed per session rather than per user.

---

## 8. Cohorts and retention

A **cohort** groups users by when they started (here, the month of their first non-cancelled order). **Retention** asks what fraction of each cohort was active again 1, 2, 3 ... months later.

```sql
WITH activity AS (
  SELECT DISTINCT customer_id, date_trunc('month', order_date)::date AS month
  FROM orders
  WHERE status <> 'cancelled' AND customer_id IS NOT NULL
),
cohorts AS (
  SELECT customer_id, min(month) AS cohort FROM activity GROUP BY customer_id
),
cohort_activity AS (
  SELECT c.cohort,
         (extract(year FROM age(a.month, c.cohort)) * 12 + extract(month FROM age(a.month, c.cohort)))::int AS months_since,
         a.customer_id
  FROM activity AS a JOIN cohorts AS c USING (customer_id)
)
SELECT cohort,
       count(DISTINCT customer_id) FILTER (WHERE months_since = 0) AS size,
       count(DISTINCT customer_id) FILTER (WHERE months_since = 1) AS m1,
       count(DISTINCT customer_id) FILTER (WHERE months_since = 2) AS m2,
       count(DISTINCT customer_id) FILTER (WHERE months_since = 3) AS m3,
       count(DISTINCT customer_id) FILTER (WHERE months_since = 4) AS m4
FROM cohort_activity
GROUP BY cohort
ORDER BY cohort;
```
```
   cohort   | size | m1 | m2 | m3 | m4
------------+------+----+----+----+----
 2024-03-01 |    2 |  1 |  1 |  0 |  1
 2024-04-01 |    1 |  0 |  1 |  0 |  0
 2024-05-01 |    1 |  0 |  0 |  0 |  0
 2024-06-01 |    1 |  0 |  0 |  0 |  0
(4 rows)
```

Read each row as: of the customers who first ordered in that month (`size`), how many ordered again 1, 2, 3, 4 months later. The March cohort (Asha and Ben) had one customer back one month later (Ben, April), one two months later (Asha, May), and one four months later (Ben, July). Divide by `size` for retention rates. With real data, the bottom-right of such a table is empty because those months have not happened yet. Show it as blank, not as 0.

Two definitions matter and must be written down: what counts as **activity** (any order? a delivered order? a login?) and whether retention is **classic** (active in exactly month *n*) as here, or **rolling** (active in month *n* or later).

---

## 9. Row pattern matching: `MATCH_RECOGNIZE`

**BigQuery.** `MATCH_RECOGNIZE` finds **sequences of rows** that match a regular-expression-like pattern, within each partition and in a given order. It describes funnels, streaks and V-shapes in prices directly:

```bigquery
-- sqlglot: skip (SQLGlot does not parse MATCH_RECOGNIZE in the BigQuery dialect)
SELECT *
FROM shop.events
MATCH_RECOGNIZE (
  PARTITION BY user_id
  ORDER BY event_time
  MEASURES
    FIRST(cart.event_time) AS cart_time,
    LAST(buy.event_time)   AS purchase_time,
    COUNT(other.event_id)  AS steps_in_between
  AFTER MATCH SKIP PAST LAST ROW
  PATTERN (cart other* buy)
  DEFINE
    cart  AS event_type = 'add_to_cart',
    other AS event_type NOT IN ('add_to_cart', 'purchase'),
    buy   AS event_type = 'purchase'
);
```

- `PATTERN (cart other* buy)`: an add-to-cart, then any number of other events, then a purchase. Quantifiers are `*`, `+`, `?`, `{n,m}`, and alternation is `|`.
- `DEFINE` gives each pattern variable a condition on the row (and can refer to previous rows, for example `price < PREV(price)`).
- `MEASURES` computes output columns per match. `ONE ROW PER MATCH` is the default.

**PostgreSQL** does not implement `MATCH_RECOGNIZE` (the SQL standard's row pattern recognition is under discussion for future versions). The same question needs window functions, as in the funnel and sessionization sections. For example, users who purchased after adding to cart, with the number of events in between:

```sql
WITH ordered AS (
  SELECT user_id, event_id, event_time, event_type,
         max(event_time) FILTER (WHERE event_type = 'add_to_cart')
           OVER (PARTITION BY user_id ORDER BY event_time) AS last_cart_time
  FROM events
)
SELECT user_id, last_cart_time AS cart_time, event_time AS purchase_time,
       (SELECT count(*) FROM events AS e
        WHERE e.user_id = o.user_id AND e.event_time > o.last_cart_time AND e.event_time < o.event_time) AS steps_in_between
FROM ordered AS o
WHERE event_type = 'purchase' AND last_cart_time IS NOT NULL
ORDER BY user_id;
```
```
 user_id |       cart_time        |     purchase_time      | steps_in_between
---------+------------------------+------------------------+------------------
       1 | 2024-05-18 09:05:00+00 | 2024-05-18 09:21:00+00 |                1
       6 | 2024-05-20 12:02:00+00 | 2024-05-20 12:11:00+00 |                1
(2 rows)
```

---

## 10. Full-text search

`LIKE '%word%'` finds substrings, but not word forms ("ran" vs "running"), and it cannot rank results. PostgreSQL's full-text search works on **documents** and **queries**:

- `tsvector`: a document reduced to normalised **lexemes** (stems) with positions. Stop words such as "the" are removed.
- `tsquery`: a search of lexemes combined with `&` (and), `|` (or), `!` (not) and `<->` (followed by).
- `@@`: "does the document match the query?"

```sql
SELECT to_tsvector('english', 'The quick brown foxes were jumping over lazy dogs') AS document,
       to_tsquery('english', 'fox & jump') AS query,
       to_tsvector('english', 'The quick brown foxes were jumping over lazy dogs') @@ to_tsquery('english', 'fox & jump') AS matches;
```
```
                       document                        |     query      | matches
-------------------------------------------------------+----------------+---------
 'brown':3 'dog':9 'fox':4 'jump':6 'lazi':8 'quick':2 | 'fox' & 'jump' | t
(1 row)
```

"foxes" was stemmed to `fox` and "jumping" to `jump`, so the query matches.

A searchable table of product descriptions, with a **generated** `tsvector` column (title weighted higher than the description) and a GIN index:

```sql
CREATE TEMP TABLE docs (
  id int PRIMARY KEY,
  title text,
  body text,
  search tsvector GENERATED ALWAYS AS (
    setweight(to_tsvector('english', title), 'A') || setweight(to_tsvector('english', body), 'B')
  ) STORED
);
INSERT INTO docs (id, title, body) VALUES
  (1, 'Laptop Pro 14',  'A light portable computer with a fast processor and long battery life.'),
  (2, 'USB-C Hub',      'Connect your laptop to monitors, keyboards and chargers through one port.'),
  (3, 'Office Chair',   'Ergonomic chair with lumbar support for long working days.'),
  (4, 'Standing Desk',  'Switch between sitting and standing while you work on your computer.'),
  (5, 'Desk Lamp',      'Warm light for reading and working late.');
CREATE INDEX docs_search_idx ON docs USING gin (search);

SELECT id, title, round(ts_rank(search, q)::numeric, 4) AS rank
FROM docs, websearch_to_tsquery('english', 'laptop or computer') AS q
WHERE search @@ q
ORDER BY rank DESC, id;
```
```
INSERT 0 5

 id |     title     |  rank
----+---------------+--------
  1 | Laptop Pro 14 | 0.4255
  2 | USB-C Hub     | 0.1216
  4 | Standing Desk | 0.1216
(3 rows)
```

Document 1 has "laptop" in its title (weight A) and "computer" in its body, so it ranks first. Documents 2 and 4 match one word in the body only. `websearch_to_tsquery` accepts what users type in a search box: plain words (combined with AND), `"quoted phrases"`, `or`, and `-excluded`. Other parsers are `plainto_tsquery` (words, AND), `phraseto_tsquery` (phrase), and `to_tsquery` (full syntax). `ts_rank` scores by frequency and weight.

```sql
SELECT id, title, ts_headline('english', body, websearch_to_tsquery('english', 'work -chair'),
                              'StartSel=[, StopSel=]') AS snippet
FROM docs
WHERE search @@ websearch_to_tsquery('english', 'work -chair')
ORDER BY id;
```
```
 id |     title     |                                snippet
----+---------------+------------------------------------------------------------------------
  4 | Standing Desk | Switch between sitting and standing while you [work] on your computer.
  5 | Desk Lamp     | Warm light for reading and [working] late.
(2 rows)
```

`ts_headline` marks the matches in the original text. "working" matched "work", and the chair was excluded.

**BigQuery.** `SEARCH()` finds **tokens** in strings, columns or whole rows. It is accelerated by a search index (chapter 16), but it does not stem or rank:

```bigquery
SELECT product_id, name
FROM shop.products
WHERE SEARCH(name, 'laptop');

SELECT *
FROM shop.customers AS c
WHERE SEARCH(c, 'london');
```

---

## 11. Fuzzy matching with `pg_trgm`

The `pg_trgm` extension compares strings by their **trigrams** (sets of three consecutive characters). Two strings that share many trigrams are similar, which catches typos:

```sql
CREATE EXTENSION IF NOT EXISTS pg_trgm;

SELECT show_trgm('desk') AS trigrams,
       similarity('notebook', 'notbook')       AS typo,
       similarity('notebook', 'Notebook A5')   AS longer,
       similarity('notebook', 'standing desk') AS unrelated;
```
```
          trigrams           |    typo    | longer | unrelated
-----------------------------+------------+--------+-----------
 {"  d"," de",des,esk,"sk "} | 0.54545456 |   0.75 |         0
(1 row)
```

Find products whose names are similar to a misspelt search:

```sql
CREATE EXTENSION IF NOT EXISTS pg_trgm;

SELECT name, round(similarity(name, 'Ofice Chiar')::numeric, 3) AS score
FROM products
WHERE name % 'Ofice Chiar'
ORDER BY score DESC;

SELECT name, round(word_similarity('lamp', name)::numeric, 3) AS score
FROM products
WHERE 'lamp' <% name
ORDER BY score DESC;
```
```
NOTICE:  extension "pg_trgm" already exists, skipping

     name     | score
--------------+-------
 Office Chair | 0.389
(1 row)

   name    | score
-----------+-------
 Desk Lamp | 1.000
(1 row)
```

- `a % b` is true when `similarity(a, b)` exceeds `pg_trgm.similarity_threshold` (default 0.3).
- `word_similarity` and `<%` compare the search with the best-matching **part** of a longer string, which is better for searching inside names.
- `a <-> b` is the distance `1 - similarity`, usable in `ORDER BY ... LIMIT` for "closest matches".

A **GIN or GiST trigram index** speeds up `%`, `<->`, and also `LIKE '%substring%'` and `ILIKE`, which no B-tree can serve:

```sql norun
CREATE INDEX customers_name_trgm ON customers USING gin (name gin_trgm_ops);
SELECT * FROM customers WHERE name ILIKE '%rao%';      -- can use the trigram index
```

**BigQuery** has no trigram similarity built in. `EDIT_DISTANCE(a, b)` gives the Levenshtein distance, and `SOUNDEX` matches by sound.

---

## 12. Geospatial with PostGIS

**PostGIS** adds geometry and geography types, hundreds of spatial functions, and GiST indexes for them.

- `geometry`: coordinates on a flat plane. Fast, and right for small areas or projected coordinates.
- `geography`: longitude/latitude on the earth's spheroid. Distances in metres, correct worldwide.

```sql
CREATE EXTENSION IF NOT EXISTS postgis;

CREATE TEMP TABLE stores (store_id int PRIMARY KEY, city text, location geography(Point, 4326));
INSERT INTO stores VALUES
  (1, 'London',    ST_MakePoint(-0.1278, 51.5074)),
  (2, 'Madrid',    ST_MakePoint(-3.7038, 40.4168)),
  (3, 'Bengaluru', ST_MakePoint(77.5946, 12.9716)),
  (4, 'Singapore', ST_MakePoint(103.8198, 1.3521)),
  (5, 'Tokyo',     ST_MakePoint(139.6503, 35.6762)),
  (6, 'Lagos',     ST_MakePoint(3.3792, 6.5244));
CREATE INDEX stores_location_gist ON stores USING gist (location);

-- distance from Paris to every store, in km
SELECT city, round((ST_Distance(location, ST_MakePoint(2.3522, 48.8566)::geography) / 1000)::numeric) AS km_from_paris
FROM stores
ORDER BY location <-> ST_MakePoint(2.3522, 48.8566)::geography;
```
```
INSERT 0 6

   city    | km_from_paris
-----------+---------------
 London    |           344
 Madrid    |          1053
 Lagos     |          4693
 Bengaluru |          7855
 Tokyo     |          9735
 Singapore |         10734
(6 rows)
```

`ST_MakePoint` takes **longitude first**, then latitude: a classic source of points in the wrong ocean. The `<->` operator in `ORDER BY` gives a **nearest-neighbour** search that the GiST index can serve.

Stores within 1,500 km of Paris, and the distance between two stores:

```sql
CREATE EXTENSION IF NOT EXISTS postgis;

SELECT ST_AsText(ST_MakePoint(2.3522, 48.8566)) AS paris_wkt;

SELECT round((ST_Distance(ST_MakePoint(-0.1278, 51.5074)::geography, ST_MakePoint(-3.7038, 40.4168)::geography) / 1000)::numeric) AS london_madrid_km,
       ST_DWithin(ST_MakePoint(-0.1278, 51.5074)::geography, ST_MakePoint(2.3522, 48.8566)::geography, 1500000) AS london_within_1500km_of_paris;
```
```
NOTICE:  extension "postgis" already exists, skipping

       paris_wkt
-----------------------
 POINT(2.3522 48.8566)
(1 row)

 london_madrid_km | london_within_1500km_of_paris
------------------+-------------------------------
             1263 | t
(1 row)
```

Use `ST_DWithin(a, b, metres)` rather than `ST_Distance(a, b) < metres` in `WHERE`, because only `ST_DWithin` can use the spatial index. Other core functions: `ST_Contains` and `ST_Intersects` (point in polygon), `ST_Buffer`, `ST_Area`, `ST_Transform` (change coordinate system), `ST_GeomFromGeoJSON` / `ST_AsGeoJSON`.

**BigQuery** has a `GEOGRAPHY` type with the same function names:

```bigquery
SELECT city,
       ST_DISTANCE(ST_GEOGPOINT(-0.1278, 51.5074), ST_GEOGPOINT(2.3522, 48.8566)) / 1000 AS km_london_paris,
       ST_DWITHIN(ST_GEOGPOINT(-0.1278, 51.5074), ST_GEOGPOINT(2.3522, 48.8566), 1500000) AS within_1500km
FROM UNNEST(['London']) AS city;
```

---

## 13. Vector similarity: `pgvector` and BigQuery

**Embeddings** represent text, images or users as vectors of numbers, so that similar items have nearby vectors. Similarity search ("find the 5 products most like this one") is a nearest-neighbour query on those vectors.

The **`pgvector`** extension adds a `vector(n)` type, distance operators (`<->` Euclidean, `<=>` cosine distance, `<#>` negative inner product) and approximate indexes (HNSW and IVFFlat). It is not bundled with PGlite, so this block is shown but not run:

```sql norun
CREATE EXTENSION vector;
CREATE TABLE product_embeddings (product_id int PRIMARY KEY, embedding vector(3));
INSERT INTO product_embeddings VALUES (1, '[0.9, 0.1, 0.0]'), (2, '[0.8, 0.2, 0.1]'), (5, '[0.1, 0.9, 0.3]');
CREATE INDEX ON product_embeddings USING hnsw (embedding vector_cosine_ops);

SELECT product_id, embedding <=> '[0.85, 0.15, 0.05]' AS cosine_distance
FROM product_embeddings
ORDER BY embedding <=> '[0.85, 0.15, 0.05]'
LIMIT 2;
```

The idea needs no extension. Cosine similarity in plain SQL, on `float8[]` arrays (fine for small data, with no index):

```sql
CREATE TEMP TABLE item_vectors (product_id int, v float8[]);
INSERT INTO item_vectors VALUES (1, '{0.9,0.1,0.0}'), (2, '{0.8,0.2,0.1}'), (3, '{0.7,0.3,0.2}'), (5, '{0.1,0.9,0.3}'), (6, '{0.0,0.2,0.95}');

WITH q AS (SELECT '{0.85,0.15,0.05}'::float8[] AS v)
SELECT i.product_id,
       round((sum(a * b) / (sqrt(sum(a * a)) * sqrt(sum(b * b))))::numeric, 4) AS cosine_similarity
FROM item_vectors AS i, q, unnest(i.v, q.v) AS u(a, b)
GROUP BY i.product_id
ORDER BY cosine_similarity DESC
LIMIT 3;
```
```
INSERT 0 5

 product_id | cosine_similarity
------------+-------------------
          1 |            0.9963
          2 |            0.9956
          3 |            0.9548
(3 rows)
```

`unnest` with two arrays pairs their elements, so `sum(a * b)` is the dot product.

**BigQuery** stores embeddings as `ARRAY<FLOAT64>` and provides `ML.DISTANCE`, `COSINE_DISTANCE` and `VECTOR_SEARCH` (accelerated by a vector index, chapter 16):

```bigquery
SELECT base.product_id, distance
FROM VECTOR_SEARCH(
  TABLE shop.product_embeddings, 'embedding',
  (SELECT [0.85, 0.15, 0.05] AS embedding),
  top_k => 2,
  distance_type => 'COSINE');
```

---

## 14. Property graphs: BigQuery Graph and GQL

A **property graph** views tables as **nodes** (vertices) and **edges**, so that relationship queries are written as patterns instead of chains of joins. The customer referral chain (`customers.referred_by`) is a graph.

**BigQuery.** `CREATE PROPERTY GRAPH` maps existing tables onto a graph, and **GQL** (the ISO graph query language) queries it with `MATCH` patterns:

```bigquery
-- sqlglot: skip (SQLGlot does not parse property graph DDL or GQL)
CREATE PROPERTY GRAPH shop.referral_graph
  NODE TABLES (
    shop.customers KEY (customer_id) LABEL Customer
  )
  EDGE TABLES (
    shop.customers AS referrals
      KEY (customer_id)
      SOURCE KEY (customer_id) REFERENCES customers (customer_id)
      DESTINATION KEY (referred_by) REFERENCES customers (customer_id)
      LABEL ReferredBy
  );

GRAPH shop.referral_graph
MATCH (c:Customer)-[:ReferredBy]->{1,3}(root:Customer)
WHERE root.name = 'Asha Rao'
RETURN c.name AS customer;
```

`-[:ReferredBy]->{1,3}` follows one to three referral hops: everyone referred by Asha directly or indirectly. The same patterns can be used inside SQL with `GRAPH_TABLE(...)`.

**PostgreSQL 19** does not have SQL/PGQ (`CREATE PROPERTY GRAPH`, `GRAPH_TABLE`): this run rejects both with a syntax error. The equivalent is a **recursive CTE** (chapter 8):

```sql
WITH RECURSIVE referred AS (
  SELECT customer_id, name, 1 AS hops
  FROM customers WHERE referred_by = (SELECT customer_id FROM customers WHERE name = 'Asha Rao')
  UNION ALL
  SELECT c.customer_id, c.name, r.hops + 1
  FROM customers AS c JOIN referred AS r ON c.referred_by = r.customer_id
  WHERE r.hops < 3
)
SELECT name AS customer, hops FROM referred ORDER BY hops, name;
```
```
  customer   | hops
-------------+------
 Ben Carter  |    1
 Chen Wei    |    1
 Diana Lopez |    2
 Fatima Khan |    2
(4 rows)
```

The Apache AGE extension adds Cypher graph queries to PostgreSQL if you need a graph language there.

---

## 15. Common mistakes

| # | Mistake | What happens | Fix |
|---|---|---|---|
| 1 | Expecting a pivot with dynamic columns from plain SQL | not possible: columns must be known | list the columns, generate the SQL, or pivot in the BI tool |
| 2 | `crosstab` with the one-argument form and missing categories | values shift into the wrong columns | the two-argument form |
| 3 | `TABLESAMPLE SYSTEM` treated as a random row sample | page-level clustering biases results | `BERNOULLI`, or hash-based sampling |
| 4 | `row_number()` for top-N when ties matter | arbitrary rows dropped | `rank()` / `dense_rank()`, or a tie-breaker |
| 5 | Gaps and islands with duplicate dates | islands split wrongly | `DISTINCT` first, or `dense_rank()` |
| 6 | Sessionizing without `PARTITION BY user_id` | sessions mix users | partition by user (and device) |
| 7 | Funnels from event counts | users counted at steps they skipped; repeats overcount | first time per user and step, in order |
| 8 | Retention with undefined "activity" | numbers that cannot be compared | write the definition down; use it consistently |
| 9 | `to_tsvector` without a configuration | depends on `default_text_search_config` | always pass `'english'` (or the right language) |
| 10 | Computing `to_tsvector` in every query | slow, no index | generated `tsvector` column + GIN |
| 11 | `ST_MakePoint(lat, lon)` | points in the wrong place | longitude first |
| 12 | `ST_Distance(..) < d` in `WHERE` | no index use | `ST_DWithin` |

---

## 16. Exercises

1. **Pivot.** Show order counts per customer country (rows) and status (columns), with conditional aggregation. Then the same with `crosstab`.
2. **Unpivot.** Turn the result of exercise 1 back into `(country, status, orders)` rows, dropping zeros.
3. **Sampling.** Sample 1% of a 100,000-row generated table with `BERNOULLI` and `SYSTEM` (same seed) ten times with different seeds, and compare the spread of the averages.
4. **Top-N.** For each customer, show their most expensive order line (product and amount). Keep ties.
5. **Islands.** For each employee hire year in `employees`, find runs of consecutive years with at least one hire.
6. **Sessions.** Redo the sessionization with a 10-minute timeout. How many sessions are there now?
7. **Funnel per device.** Compute the four-step funnel separately for each device (`props ->> 'device'` of the first page view).
8. **Retention rates.** Turn the cohort table into percentages of `size`, rounded to whole numbers.
9. **Search.** Add a document about "wireless accessories for laptops" to `docs`, then search for `laptop -desk`, and show the ranks and headlines.
10. **Fuzzy.** Find the customer whose name is closest to `'Fatma Kahn'` using `<->`.
11. **Geo.** Which pairs of stores are less than 2,000 km apart? Use `ST_DWithin` and avoid listing each pair twice.
12. **BigQuery.** Write a `MATCH_RECOGNIZE` query that finds users with three or more consecutive `page_view` events.

---

## 17. Cheat sheet

```
PIVOT          sum(x) FILTER (WHERE col = 'a') AS a, ...   (portable)
               crosstab($$ row, cat, val ORDER BY 1,2 $$, $$ VALUES ('a'),('b') $$) AS ct(row t, a t, b t)
               BQ: FROM (..) PIVOT (SUM(v) FOR col IN ('a' AS a, 'b' AS b))
UNPIVOT        CROSS JOIN LATERAL (VALUES ('a', t.a), ('b', t.b)) AS u(key, val)
               BQ: UNPIVOT [INCLUDE NULLS] (val FOR key IN (a, b))
SAMPLE         TABLESAMPLE BERNOULLI (pct) | SYSTEM (pct) [REPEATABLE (seed)]
               BQ: TABLESAMPLE SYSTEM (n PERCENT); MOD(ABS(FARM_FINGERPRINT(..)), k) = 0
TOP-N          row_number() OVER (PARTITION BY g ORDER BY v DESC) <= n   |  LATERAL (.. LIMIT n)   | BQ QUALIFY
ISLANDS        day - row_number() OVER (PARTITION BY u ORDER BY day)  → group key
GAPS           lead(day) OVER (..) - day > 1
SESSIONS       new = (ts - lag(ts) > timeout or first);  session = sum(new) OVER (PARTITION BY u ORDER BY ts)
FUNNEL         min(ts) FILTER (WHERE step = ..) per user; require t2 > t1 ...; count per step
COHORTS        cohort = min(activity month); months_since = age(month, cohort); count per (cohort, months_since)
MATCH_RECOG    BQ: MATCH_RECOGNIZE (PARTITION BY .. ORDER BY .. MEASURES .. PATTERN (a b+ c) DEFINE a AS ..)
FULL TEXT      to_tsvector('english', doc) @@ websearch_to_tsquery('english', 'q')   ts_rank  ts_headline
               setweight(.., 'A');  generated tsvector column + GIN      BQ: SEARCH(col_or_table, 'term')
TRIGRAM        similarity(a,b)  a % b  word_similarity  a <-> b   GIN (col gin_trgm_ops) → ILIKE '%x%'
POSTGIS        geography(Point,4326)  ST_MakePoint(lon, lat)  ST_Distance (m)  ST_DWithin  ORDER BY <-> ; GiST
               BQ: ST_GEOGPOINT(lon, lat), ST_DISTANCE, ST_DWITHIN
VECTORS        pgvector: vector(n), <-> <=> <#>, hnsw/ivfflat    BQ: VECTOR_SEARCH, COSINE_DISTANCE
GRAPH          BQ: CREATE PROPERTY GRAPH .. NODE TABLES .. EDGE TABLES ..;  GRAPH g MATCH (a)-[:E]->{1,3}(b) RETURN ..
               PG: WITH RECURSIVE
```

---

### Sources

- PostgreSQL 19 documentation: Aggregate expressions (`FILTER`), `tablefunc` (`crosstab`), `SELECT` (`TABLESAMPLE`, `LATERAL`), Window Functions, Full Text Search (tables and indexes, controlling text search, ranking, headlines, `websearch_to_tsquery`), `pg_trgm`.
- PostGIS documentation: geography type, `ST_MakePoint`, `ST_Distance`, `ST_DWithin`, KNN `<->` operator. pgvector README (types, operators, HNSW/IVFFlat).
- BigQuery documentation: `PIVOT` and `UNPIVOT` operators, Table sampling, `QUALIFY`, `MATCH_RECOGNIZE`, Search functions (`SEARCH`), Geography functions, `VECTOR_SEARCH`, BigQuery Graph (`CREATE PROPERTY GRAPH`, GQL).
- All PostgreSQL outputs and error messages above were produced by running the examples on PostgreSQL 19.0 (PGlite 0.6.1).
