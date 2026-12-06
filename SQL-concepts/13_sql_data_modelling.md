# SQL Data Modelling: Star Schemas and Slowly Changing Dimensions: A Hands-On Tutorial

Every PostgreSQL example here was run on **PostgreSQL 19.0** (PGlite 0.6.1) against the sample database in `seed/seed_postgres.sql`, and the outputs shown are real. BigQuery examples (marked **BigQuery**) were **not run**: they follow the GoogleSQL reference and were syntax-checked with SQLGlot. In result tables, `NULL` means SQL NULL.

This chapter covers the parts of data modelling you **practise in SQL**: building and querying a star schema, and loading slowly changing dimensions. The design theory (entity-relationship modelling, normal forms, surrogate vs natural keys, Data Vault) is in Part 2.

The sections build on each other: section 2 creates the `dw` schema that the later sections use, so run them in order.

<!-- sequential -->

**Contents**

1. The mental model: facts and dimensions
2. Building a star schema from the shop data
3. Querying a star schema
4. Snowflaking a dimension
5. Slowly changing dimensions: Type 1
6. Slowly changing dimensions: Type 2
7. Point-in-time joins against a Type 2 dimension
8. Slowly changing dimensions: Type 3
9. SCD loads in BigQuery
10. Common mistakes
11. Exercises
12. Cheat sheet

---

## 1. The mental model: facts and dimensions

The shop tables are **normalised** for transactions: every fact is stored once, and you need joins to answer questions. Analytics prefers a **dimensional model** (Kimball): a central **fact table** of measurable events, surrounded by **dimension tables** that describe them.

```
                    dim_date                     dim_customer
                  ┌──────────────┐             ┌──────────────────┐
                  │ date_key PK  │             │ customer_key PK  │ surrogate key
                  │ date, month, │             │ customer_id (NK) │ natural key
                  │ quarter, dow │             │ name, city, ...  │
                  └──────┬───────┘             └────────┬─────────┘
                         │        fact_sales            │
                         │   ┌───────────────────────┐  │
                         └───┤ date_key      FK      ├──┘
                             │ customer_key  FK      │
                             │ product_key   FK      ├──┐
                             │ order_id (degenerate) │  │
                             │ quantity, revenue     │  │   dim_product
                             └───────────────────────┘  │ ┌─────────────────┐
                               grain: one order line    └─┤ product_key PK  │
                                                          │ name, category  │
                                                          └─────────────────┘
```

The vocabulary:

- **Grain**: what one fact row represents. Here it is one order line. Decide the grain first: it determines everything else.
- **Measures**: the numeric columns you aggregate (quantity, revenue). They should be **additive** where possible.
- **Dimensions**: the descriptive context you filter and group by (who, what, when).
- **Surrogate key**: a meaningless integer key owned by the warehouse. It is needed when a dimension keeps history (Type 2), because one customer then has several rows.
- **Degenerate dimension**: an identifier kept on the fact row with no dimension table of its own (`order_id`).

---

## 2. Building a star schema from the shop data

The model lives in its own schema:

```sql
CREATE SCHEMA IF NOT EXISTS dw;

CREATE TABLE dw.dim_date AS
SELECT to_char(d, 'YYYYMMDD')::int AS date_key,
       d::date AS full_date,
       extract(year FROM d)::int AS year,
       extract(quarter FROM d)::int AS quarter,
       to_char(d, 'YYYY-MM') AS year_month,
       to_char(d, 'Dy') AS day_name,
       extract(isodow FROM d) IN (6, 7) AS is_weekend
FROM generate_series(date '2024-01-01', date '2024-12-31', interval '1 day') AS d;
ALTER TABLE dw.dim_date ADD PRIMARY KEY (date_key);

SELECT * FROM dw.dim_date WHERE full_date BETWEEN '2024-05-17' AND '2024-05-19';
```
```
 date_key | full_date  | year | quarter | year_month | day_name | is_weekend
----------+------------+------+---------+------------+----------+------------
 20240517 | 2024-05-17 | 2024 |       2 | 2024-05    | Fri      | f
 20240518 | 2024-05-18 | 2024 |       2 | 2024-05    | Sat      | t
 20240519 | 2024-05-19 | 2024 |       2 | 2024-05    | Sun      | t
(3 rows)
```

A **date dimension** is generated rather than loaded. It holds every day, including days with no sales, plus attributes such as holidays, fiscal periods and weekends that are awkward to compute in every query.

```sql
CREATE TABLE dw.dim_customer (
    customer_key  int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    customer_id   int NOT NULL,             -- natural key from the source system
    name          text NOT NULL,
    city          text NOT NULL,
    country       text NOT NULL
);
INSERT INTO dw.dim_customer (customer_id, name, city, country)
SELECT customer_id, name, coalesce(city, 'Unknown'), country FROM customers;
-- a special member for facts without a customer (guest checkout)
INSERT INTO dw.dim_customer (customer_id, name, city, country) VALUES (-1, 'Guest', 'Unknown', 'Unknown');

CREATE TABLE dw.dim_product (
    product_key  int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    product_id   int NOT NULL,
    name         text NOT NULL,
    category     text NOT NULL
);
INSERT INTO dw.dim_product (product_id, name, category) SELECT product_id, name, category FROM products;

SELECT customer_key, customer_id, name, city FROM dw.dim_customer ORDER BY customer_key DESC LIMIT 3;
```
```
INSERT 0 8

INSERT 0 1

INSERT 0 8

 customer_key | customer_id |     name     |  city
--------------+-------------+--------------+---------
            9 |          -1 | Guest        | Unknown
            8 |           8 | Hana Sato    | Tokyo
            7 |           7 | George Smith | London
(3 rows)
```

Notice two dimension conventions:

- NULLs become a readable `'Unknown'`, so that `GROUP BY city` produces a labelled group.
- The guest checkout gets a dedicated **"unknown member"** row, so every fact row can join with an **inner** join and no fact is silently lost.

```sql
CREATE TABLE dw.fact_sales AS
SELECT to_char(o.order_date, 'YYYYMMDD')::int AS date_key,
       dc.customer_key,
       dp.product_key,
       o.order_id,
       o.status,
       oi.quantity,
       oi.quantity * oi.unit_price AS revenue
FROM orders AS o
JOIN order_items AS oi USING (order_id)
JOIN dw.dim_customer AS dc ON dc.customer_id = coalesce(o.customer_id, -1)
JOIN dw.dim_product  AS dp ON dp.product_id = oi.product_id;

SELECT count(*) AS fact_rows, sum(revenue) AS total_revenue,
       (SELECT count(*) FROM order_items) AS source_lines
FROM dw.fact_sales;
```
```
 fact_rows | total_revenue | source_lines
-----------+---------------+--------------
        18 |       4919.64 |           18
(1 row)
```

That last query is a **reconciliation check**: the fact table has as many rows as the source has order lines, so nothing was dropped or duplicated by the joins. Always reconcile after a load (chapter 21).

---

## 3. Querying a star schema

Star queries all have the same shape: join the fact to the dimensions you need, filter on dimension attributes, and group by dimension attributes:

```sql
SELECT d.year_month, p.category, sum(f.quantity) AS units, sum(f.revenue) AS revenue
FROM dw.fact_sales AS f
JOIN dw.dim_date    AS d ON d.date_key = f.date_key
JOIN dw.dim_product AS p ON p.product_key = f.product_key
WHERE f.status <> 'cancelled'
GROUP BY d.year_month, p.category
ORDER BY d.year_month, p.category;
```
```
 year_month |  category   | units | revenue
------------+-------------+-------+---------
 2024-03    | Electronics |     3 | 1369.50
 2024-03    | Stationery  |     5 |   30.65
 2024-04    | Electronics |     2 |   51.00
 2024-04    | Home        |     3 |  253.99
 2024-04    | Stationery  |    10 |   47.50
 2024-05    | Electronics |     3 |  114.00
 2024-05    | Home        |     1 |   30.00
 2024-06    | Electronics |     2 | 1294.00
 2024-06    | Stationery  |     9 |   60.00
 2024-07    | Home        |     2 |  370.00
(10 rows)
```

```sql
SELECT c.country, d.is_weekend, count(DISTINCT f.order_id) AS orders, sum(f.revenue) AS revenue
FROM dw.fact_sales AS f
JOIN dw.dim_customer AS c ON c.customer_key = f.customer_key
JOIN dw.dim_date     AS d ON d.date_key = f.date_key
GROUP BY c.country, d.is_weekend
ORDER BY revenue DESC
LIMIT 5;
```
```
  country  | is_weekend | orders | revenue
-----------+------------+--------+---------
 Singapore | f          |      2 | 1547.99
 India     | f          |      2 | 1369.50
 Spain     | f          |      1 | 1299.00
 UK        | f          |      2 |  468.50
 India     | t          |      1 |  114.00
(5 rows)
```

Because the date dimension contains every day, it can drive a report that includes days with no sales:

```sql
SELECT d.full_date, coalesce(sum(f.revenue), 0) AS revenue
FROM dw.dim_date AS d
LEFT JOIN dw.fact_sales AS f ON f.date_key = d.date_key
WHERE d.full_date BETWEEN '2024-03-01' AND '2024-03-05'
GROUP BY d.full_date ORDER BY d.full_date;
```
```
 full_date  | revenue
------------+---------
 2024-03-01 | 1324.50
 2024-03-02 |       0
 2024-03-03 |   30.65
 2024-03-04 |       0
 2024-03-05 |       0
(5 rows)
```

**Additivity** decides which measures can be summed:

- **Additive** measures (revenue, quantity) can be summed across every dimension.
- **Semi-additive** measures (account balance, stock level) can be summed across customers but **not across time**: use the last value or an average.
- **Non-additive** measures (unit price, ratios) must be recomputed from additive parts, as `sum(revenue) / sum(quantity)`, never `avg(unit_price)`.

```sql
SELECT p.name, round(sum(f.revenue) / sum(f.quantity), 3) AS true_avg_price,
       round(avg(f.revenue / f.quantity), 3) AS naive_avg_of_prices
FROM dw.fact_sales AS f JOIN dw.dim_product AS p USING (product_key)
WHERE p.product_id = 2
GROUP BY p.name;
```
```
      name      | true_avg_price | naive_avg_of_prices
----------------+----------------+---------------------
 Wireless Mouse |         25.125 |              25.000
(1 row)
```

The Wireless Mouse sold 1 + 2 units at 25.50 and 1 unit at 24.00. The naive average weights the three **lines** equally. The true average weights the four **units**.

---

## 4. Snowflaking a dimension

A **snowflake** schema normalises a dimension into sub-dimensions, for example moving category attributes into their own table:

```sql
CREATE TABLE dw.dim_category (category_key int GENERATED ALWAYS AS IDENTITY PRIMARY KEY, category text UNIQUE, department text);
INSERT INTO dw.dim_category (category, department)
VALUES ('Electronics', 'Tech'), ('Home', 'Living'), ('Stationery', 'Office');

ALTER TABLE dw.dim_product ADD COLUMN category_key int REFERENCES dw.dim_category;
UPDATE dw.dim_product AS p SET category_key = c.category_key FROM dw.dim_category AS c WHERE c.category = p.category;

SELECT c.department, sum(f.revenue) AS revenue
FROM dw.fact_sales AS f
JOIN dw.dim_product  AS p ON p.product_key = f.product_key
JOIN dw.dim_category AS c ON c.category_key = p.category_key
GROUP BY c.department ORDER BY revenue DESC;
```
```
INSERT 0 3

UPDATE 8

 department | revenue
------------+---------
 Tech       | 4127.50
 Living     |  653.99
 Office     |  138.15
(3 rows)
```

Snowflaking saves a little space and keeps attributes consistent, but every query needs one more join. Most warehouses keep dimensions **flat** (a star). In BigQuery, the most common choice is to go further: denormalise dimension attributes, or nest them as `STRUCT`s, straight into a wide fact table (Part 2).

---

## 5. Slowly changing dimensions: Type 1

Dimension attributes change: customers move, products are re-categorised. A **slowly changing dimension (SCD)** strategy decides what happens to history.

**Type 1: overwrite.** Keep only the current value. Old facts now report under the new value, as if it had always been that way. Use it for corrections (a typo) and for attributes where history does not matter.

```sql
UPDATE dw.dim_customer SET city = 'Manchester' WHERE customer_id = 2;

SELECT c.city, sum(f.revenue) AS revenue
FROM dw.fact_sales AS f JOIN dw.dim_customer AS c USING (customer_key)
WHERE c.customer_id = 2
GROUP BY c.city;
```
```
UPDATE 1

    city    | revenue
------------+---------
 Manchester |  499.15
(1 row)
```

All of Ben's past revenue now appears under Manchester, even the orders he placed while living in London. That is exactly what Type 1 means.

---

## 6. Slowly changing dimensions: Type 2

**Type 2: add a new row** for every change, with validity dates. Each version has its own surrogate key, and each fact points to the version that was current when the fact happened. History is preserved.

```sql
CREATE TABLE dw.dim_customer_scd2 (
    customer_key  int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    customer_id   int NOT NULL,
    name          text NOT NULL,
    city          text NOT NULL,
    valid_from    date NOT NULL,
    valid_to      date NOT NULL DEFAULT '9999-12-31',
    is_current    boolean NOT NULL DEFAULT true
);
-- a customer may have only one current row
CREATE UNIQUE INDEX one_current_version ON dw.dim_customer_scd2 (customer_id) WHERE is_current;

INSERT INTO dw.dim_customer_scd2 (customer_id, name, city, valid_from)
SELECT customer_id, name, coalesce(city, 'Unknown'), signup_date FROM customers;

SELECT customer_key, customer_id, city, valid_from, valid_to, is_current
FROM dw.dim_customer_scd2 WHERE customer_id IN (2, 3) ORDER BY customer_key;
```
```
INSERT 0 8

 customer_key | customer_id |   city    | valid_from |  valid_to  | is_current
--------------+-------------+-----------+------------+------------+------------
            2 |           2 | London    | 2024-02-03 | 9999-12-31 | t
            3 |           3 | Singapore | 2024-02-20 | 9999-12-31 | t
(2 rows)
```

A load receives a snapshot of the source. Changed customers get their current row **expired** and a **new version** inserted, in one transaction:

```sql
CREATE TEMP TABLE customer_snapshot (customer_id int, name text, city text);
INSERT INTO customer_snapshot
SELECT customer_id, name, coalesce(city, 'Unknown') FROM customers;
UPDATE customer_snapshot SET city = 'Manchester' WHERE customer_id = 2;   -- Ben moved
UPDATE customer_snapshot SET city = 'Kuala Lumpur' WHERE customer_id = 3; -- Chen moved

BEGIN;
-- 1. expire current rows whose tracked attributes changed
UPDATE dw.dim_customer_scd2 AS d
SET valid_to = date '2024-05-01', is_current = false
FROM customer_snapshot AS s
WHERE s.customer_id = d.customer_id AND d.is_current
  AND (s.name, s.city) IS DISTINCT FROM (d.name, d.city);

-- 2. insert a new current version for every customer without a current row (changed or brand new)
INSERT INTO dw.dim_customer_scd2 (customer_id, name, city, valid_from)
SELECT s.customer_id, s.name, s.city, date '2024-05-01'
FROM customer_snapshot AS s
WHERE NOT EXISTS (SELECT 1 FROM dw.dim_customer_scd2 AS d WHERE d.customer_id = s.customer_id AND d.is_current);
COMMIT;

SELECT customer_key, customer_id, city, valid_from, valid_to, is_current
FROM dw.dim_customer_scd2 WHERE customer_id IN (2, 3) ORDER BY customer_id, valid_from;
```
```
INSERT 0 8

UPDATE 1

UPDATE 1

UPDATE 2

INSERT 0 2

COMMIT

 customer_key | customer_id |     city     | valid_from |  valid_to  | is_current
--------------+-------------+--------------+------------+------------+------------
            2 |           2 | London       | 2024-02-03 | 2024-05-01 | f
            9 |           2 | Manchester   | 2024-05-01 | 9999-12-31 | t
            3 |           3 | Singapore    | 2024-02-20 | 2024-05-01 | f
           10 |           3 | Kuala Lumpur | 2024-05-01 | 9999-12-31 | t
(4 rows)
```

Notes:

- `(s.name, s.city) IS DISTINCT FROM (d.name, d.city)` compares several attributes at once, NULL-safely.
- Rerunning the same load changes nothing: there are no differences left and every customer has a current row. The load is **idempotent**.
- `valid_to = '9999-12-31'` (rather than NULL) for current rows makes range predicates simple, and the partial unique index guarantees one current row per customer.
- With PostgreSQL 18+, a `daterange` column with `PRIMARY KEY (customer_id, valid WITHOUT OVERLAPS)` makes the database itself forbid overlapping versions (chapter 11).

---

## 7. Point-in-time joins against a Type 2 dimension

To attribute each fact to the customer version valid **on the order date**, join on the natural key plus the date range. This is the "as was" view:

```sql
SELECT o.order_id, o.order_date, d.customer_key, d.city AS city_at_order_time
FROM orders AS o
JOIN dw.dim_customer_scd2 AS d
  ON d.customer_id = o.customer_id
 AND o.order_date >= d.valid_from AND o.order_date < d.valid_to
WHERE o.customer_id IN (2, 3)
ORDER BY o.order_date;
```
```
 order_id | order_date | customer_key | city_at_order_time
----------+------------+--------------+--------------------
      102 | 2024-03-03 |            2 | London
      104 | 2024-04-02 |            3 | Singapore
      106 | 2024-04-22 |            2 | London
      110 | 2024-06-12 |           10 | Kuala Lumpur
      112 | 2024-07-01 |            9 | Manchester
(5 rows)
```

Ben's March and April orders keep London, and his July order gets Manchester. In a real warehouse, the fact load does this lookup once and **stores the surrogate key** in the fact row, so queries need a plain equi-join. To see history under **current** attributes ("as is"), join through the natural key to the `is_current` row instead:

```sql
SELECT cur.city AS current_city, sum(oi.quantity * oi.unit_price) AS revenue
FROM orders AS o
JOIN order_items AS oi USING (order_id)
JOIN dw.dim_customer_scd2 AS cur ON cur.customer_id = o.customer_id AND cur.is_current
WHERE o.customer_id IN (2, 3)
GROUP BY cur.city ORDER BY cur.city;
```
```
 current_city | revenue
--------------+---------
 Kuala Lumpur | 1547.99
 Manchester   |  499.15
(2 rows)
```

---

## 8. Slowly changing dimensions: Type 3

**Type 3: add a "previous value" column.** It keeps exactly **one** step of history on the same row. It suits planned, one-off changes, such as a sales-territory re-organisation where reports must show both the old and the new territory side by side:

```sql
CREATE TABLE dw.dim_product_t3 AS
SELECT product_id, name, category, NULL::text AS previous_category, NULL::date AS category_changed_on
FROM products;

UPDATE dw.dim_product_t3
SET previous_category = category, category = 'Accessories', category_changed_on = date '2024-06-01'
WHERE product_id IN (2, 3);

SELECT product_id, name, category, previous_category, category_changed_on
FROM dw.dim_product_t3 WHERE product_id IN (1, 2, 3) ORDER BY product_id;
```
```
UPDATE 2

 product_id |      name      |  category   | previous_category | category_changed_on
------------+----------------+-------------+-------------------+---------------------
          1 | Laptop Pro 14  | Electronics | NULL              | NULL
          2 | Wireless Mouse | Accessories | Electronics       | 2024-06-01
          3 | USB-C Hub      | Accessories | Electronics       | 2024-06-01
(3 rows)
```

A second change overwrites `previous_category`, so older history is lost. That is the trade-off of Type 3.

| Type | Change handling | History | Typical use |
|---|---|---|---|
| 0 | never change | original value only | birth date, original signup channel |
| 1 | overwrite | none | corrections, unimportant attributes |
| 2 | new row + validity range | full | address, segment, price tier |
| 3 | previous-value column | one step | planned re-organisations |
| 6 (1+2+3) | Type 2 rows plus a current-value column on each | full + easy "as is" | when both views are used constantly |

---

## 9. SCD loads in BigQuery

BigQuery has no enforced keys and no partial unique indexes, so SCD Type 2 loads lean on `MERGE`. A well-known trick expires and inserts in **one** `MERGE`: the source is unioned with a copy of the changed rows whose merge key is NULL. The NULL-keyed copies never match, so they fall into the `INSERT` branch:

```bigquery
MERGE shop.dim_customer_scd2 AS t
USING (
  SELECT s.customer_id AS merge_key, s.* FROM shop.customer_snapshot AS s
  UNION ALL
  SELECT NULL AS merge_key, s.*                       -- changed rows again, to insert the new version
  FROM shop.customer_snapshot AS s
  JOIN shop.dim_customer_scd2 AS d
    ON d.customer_id = s.customer_id AND d.is_current
  WHERE (s.name, s.city) != (d.name, d.city)
) AS src
ON t.customer_id = src.merge_key AND t.is_current
WHEN MATCHED AND (src.name, src.city) != (t.name, t.city) THEN
  UPDATE SET valid_to = CURRENT_DATE(), is_current = FALSE
WHEN NOT MATCHED THEN
  INSERT (customer_key, customer_id, name, city, valid_from, valid_to, is_current)
  VALUES (FARM_FINGERPRINT(FORMAT('%d|%t', src.customer_id, CURRENT_DATE())),
          src.customer_id, src.name, src.city, CURRENT_DATE(), DATE '9999-12-31', TRUE);
```

BigQuery cannot compare `STRUCT`s with `IS DISTINCT FROM`, so this sketch uses `!=` and assumes the tracked columns are never NULL. With nullable columns, compare a hash of the attributes, or `IFNULL` each column. The surrogate key is a hash of the natural key and the version date, because BigQuery has no identity columns. dbt's and Dataform's **snapshot** features generate this SQL for you (Part 2).

---

## 10. Common mistakes

| # | Mistake | What happens | Fix |
|---|---|---|---|
| 1 | Not declaring the grain | mixed-grain facts, double counting | write the grain down first |
| 2 | Averaging non-additive measures | wrong averages | `sum(a) / sum(b)` |
| 3 | Summing semi-additive measures over time | inflated balances | last value / average over time |
| 4 | NULL foreign keys in facts | facts vanish in inner joins | "unknown member" rows |
| 5 | NULL attributes in dimensions | unlabelled NULL groups | `'Unknown'` / `'N/A'` |
| 6 | Natural keys as fact keys with Type 2 dimensions | joins fan out across versions | surrogate keys looked up at load |
| 7 | Type 2 without a one-current-row guarantee | two current versions, fan-out | partial unique index / `WITHOUT OVERLAPS` [PG] / tests [BQ] |
| 8 | Overlapping or gapped validity ranges | facts match 0 or 2 versions | half-open ranges, one load date per batch |
| 9 | Change detection with `<>` on nullable columns | NULL→value changes missed | `IS DISTINCT FROM` (row-wise) |
| 10 | No reconciliation after a load | silent row loss or duplication | compare counts and sums with the source |
| 11 | Using Type 1 when history matters | past reports change retroactively | Type 2 |

---

## 11. Exercises

1. **Grain.** State the grain of `events`, of `orders`, and of `order_items`. Which would you choose for a "funnel" fact table, and why?
2. **Date dimension.** Add `week_start` (Monday), `month_name` and `is_month_end` columns to `dw.dim_date`.
3. **Fact load.** Build `dw.fact_orders` at **order** grain (one row per order, with item count and order revenue). Reconcile its revenue with `dw.fact_sales`.
4. **Star query.** Revenue per category per quarter, excluding cancelled orders, with categories as rows and quarters as columns (use `FILTER`).
5. **Unknown member.** Remove the guest member and rebuild `fact_sales` with inner joins. How many rows go missing? Restore it.
6. **Additivity.** Show for every product that `avg(unit_price)` and `sum(revenue) / sum(quantity)` differ, and explain which is right for "average selling price".
7. **SCD1 vs SCD2.** Move Emeka from Lagos to Abuja on 2024-06-01 in both `dw.dim_customer` (Type 1) and `dw.dim_customer_scd2` (Type 2). Show revenue by city both ways.
8. **Idempotency.** Run the Type 2 load from section 6 twice and prove that the second run changes nothing.
9. **Point in time.** For each order, show the customer's city as of the order date and their current city side by side.
10. **Type 3.** Re-categorise product 4 twice (Home → Lighting → Decor) and show which history Type 3 loses.

---

## 12. Cheat sheet

```
STAR        fact (FKs + measures, grain declared) + flat dimensions (surrogate PK, natural key, attributes)
GRAIN       "one row per ___" decided first; never mix grains in one fact table
DIM DATE    generated with generate_series; date_key = YYYYMMDD int; weekend/holiday/fiscal flags
MEMBERS     "unknown"/"guest" dimension rows so facts always inner-join; 'Unknown' instead of NULL attributes
QUERY       FROM fact JOIN dims ON keys WHERE dim attrs GROUP BY dim attrs
MEASURES    additive (sum anywhere) | semi-additive (not over time) | non-additive (sum(a)/sum(b))
SNOWFLAKE   dims normalised into sub-dims; more joins; usually keep stars flat (BQ: even nest into facts)
RECONCILE   count/sum of fact = count/sum of source after every load
SCD 1       UPDATE dim SET attr = new   (history rewritten)
SCD 2       expire: UPDATE .. SET valid_to = d, is_current = false WHERE changed (IS DISTINCT FROM)
            insert: INSERT new version WHERE NOT EXISTS current row      -- in one transaction
            one current row: UNIQUE INDEX .. WHERE is_current [PG]; WITHOUT OVERLAPS [PG 18+]
            as-was: JOIN ON nk AND date >= valid_from AND date < valid_to   as-is: JOIN ON nk AND is_current
SCD 3       previous_attr column; one step of history
BQ SCD 2    MERGE with UNION ALL of (key, rows) and (NULL key, changed rows); hash surrogate keys
```

---

### Sources

- Ralph Kimball and Margy Ross, *The Data Warehouse Toolkit*, 3rd ed.: dimensional modelling, grain, additivity, slowly changing dimension types 0–7.
- PostgreSQL 19 documentation: partial unique indexes, `UPDATE ... FROM`, row-wise comparison with `IS DISTINCT FROM`, `WITHOUT OVERLAPS`.
- BigQuery GoogleSQL reference: `MERGE` statement.
- All PostgreSQL outputs and error messages above were produced by running the examples on PostgreSQL 19.0 (PGlite 0.6.1).
