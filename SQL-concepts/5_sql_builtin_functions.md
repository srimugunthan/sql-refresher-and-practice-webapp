# SQL Built-in Functions: A Hands-On Tutorial

Every PostgreSQL example here was run on **PostgreSQL 19.0** (PGlite 0.6.1) against the sample database in `seed/seed_postgres.sql`, and the outputs shown are real. BigQuery examples (marked **BigQuery**) were **not run**: they follow the GoogleSQL reference and were syntax-checked with SQLGlot. In result tables, `NULL` means SQL NULL.

**Contents**

1. The mental model
2. String functions
3. Numeric functions
4. Date and time functions (PostgreSQL)
5. Date and time functions (BigQuery)
6. Series generation
7. Hashing and IDs
8. Common mistakes
9. Exercises
10. Cheat sheet

---

## 1. The mental model

A **scalar function** takes values from one row and returns one value: `upper(name)`, `round(price)`. (Aggregate functions, which collapse many rows into one, are chapter 7. Window functions are chapter 9.)

Three facts cover most of the surprises:

- **NULL in, NULL out.** Nearly every function returns NULL when an argument is NULL. Exceptions are documented, for example `concat` and `coalesce` in PostgreSQL.
- **Names and argument orders differ between dialects.** `date_trunc('month', d)` in PostgreSQL is `DATE_TRUNC(d, MONTH)` in BigQuery. When porting, check every function.
- **Positions are 1-based** in string functions in both databases (`substr('abc', 1, 1) = 'a'`).

---

## 2. String functions

### 2.1 Length, case, and trimming

```sql
SELECT name, length(name) AS len, upper(name) AS up, lower(name) AS low, initcap(lower(name)) AS title
FROM customers WHERE customer_id IN (1, 7);
```
```
     name     | len |      up      |     low      |    title
--------------+-----+--------------+--------------+--------------
 Asha Rao     |   8 | ASHA RAO     | asha rao     | Asha Rao
 George Smith |  12 | GEORGE SMITH | george smith | George Smith
(2 rows)
```

```sql
SELECT '|' || trim('  padded  ') || '|' AS trim_both,
       '|' || ltrim('  padded  ') || '|' AS trim_left,
       trim(both 'x' from 'xxabcxx') AS trim_chars,
       rtrim('price: 10.500', '0') AS trim_trailing_zero;
```
```
 trim_both | trim_left  | trim_chars | trim_trailing_zero
-----------+------------+------------+--------------------
 |padded|  | |padded  | | abc        | price: 10.5
(1 row)
```

### 2.2 Substrings and searching

```sql
SELECT substr('Laptop Pro 14', 1, 6) AS substr_1_6,
       substring('Laptop Pro 14' from 8) AS from_8,
       left('Laptop Pro 14', 3) AS left_3,
       right('Laptop Pro 14', 2) AS right_2,
       position('Pro' in 'Laptop Pro 14') AS position_pro,
       strpos('Laptop Pro 14', 'xyz') AS not_found;
```
```
 substr_1_6 | from_8 | left_3 | right_2 | position_pro | not_found
------------+--------+--------+---------+--------------+-----------
 Laptop     | Pro 14 | Lap    | 14      |            8 |         0
(1 row)
```

`position` / `strpos` return 0 when the text is not found. Domain-style parsing combines them:

```sql
SELECT email,
       substr(email, 1, strpos(email, '@') - 1) AS local_part,
       substr(email, strpos(email, '@') + 1) AS domain
FROM customers WHERE customer_id IN (1, 2);
```
```
      email       | local_part |   domain
------------------+------------+-------------
 asha@example.com | asha       | example.com
 ben@example.com  | ben        | example.com
(2 rows)
```

### 2.3 Replacing, padding, repeating

```sql
SELECT replace('Gel Pens (10)', ' (10)', '') AS replaced,
       translate('2024-05-18', '-', '/') AS translated,
       lpad('42', 6, '0') AS zero_padded,
       rpad('ab', 5, '.') AS right_padded,
       repeat('ab', 3) AS repeated,
       reverse('stressed') AS reversed;
```
```
 replaced | translated | zero_padded | right_padded | repeated | reversed
----------+------------+-------------+--------------+----------+----------
 Gel Pens | 2024/05/18 | 000042      | ab...        | ababab   | desserts
(1 row)
```

### 2.4 Splitting

`split_part(text, delimiter, n)` returns the n-th piece (1-based). A negative `n` counts from the end. `string_to_array` returns all the pieces:

```sql
SELECT split_part('2024-05-18', '-', 2) AS month_part,
       split_part('a.b.c', '.', -1) AS last_part,
       string_to_array('red,green,,blue', ',') AS pieces,
       array_to_string(ARRAY['red', NULL, 'blue'], '|', '?') AS joined;
```
```
 month_part | last_part |       pieces        |   joined
------------+-----------+---------------------+------------
 05         | c         | {red,green,"",blue} | red|?|blue
(1 row)
```

`string_to_table` splits straight into rows:

```sql
SELECT piece, ordinality
FROM string_to_table('red,green,blue', ',') WITH ORDINALITY AS t(piece, ordinality);
```
```
 piece | ordinality
-------+------------
 red   |          1
 green |          2
 blue  |          3
(3 rows)
```

BigQuery's `SPLIT` returns an **array**. Pick an element with `OFFSET` / `SAFE_OFFSET`, or turn it into rows with `UNNEST`:

```bigquery
SELECT SPLIT('2024-05-18', '-')[OFFSET(1)] AS month_part,
       ARRAY_REVERSE(SPLIT('a.b.c', '.'))[OFFSET(0)] AS last_part,
       SPLIT('red,green,,blue', ',') AS pieces;
```

### 2.5 `FORMAT`

PostgreSQL's `format()` is like `printf`, with `%s` for a string, `%I` for a safely quoted identifier and `%L` for a safely quoted literal. The last two are essential for dynamic SQL (chapter 14):

```sql
SELECT format('%s ordered %s item(s)', 'Asha', 3) AS message,
       format('SELECT * FROM %I WHERE name = %L', 'My Table', 'O''Brien') AS safe_sql;
```
```
        message         |                     safe_sql
------------------------+--------------------------------------------------
 Asha ordered 3 item(s) | SELECT * FROM "My Table" WHERE name = 'O''Brien'
(1 row)
```

For number and date formatting, PostgreSQL uses `to_char`:

```sql
SELECT to_char(1234567.891, 'FM9,999,999.00') AS money_format,
       to_char(date '2024-05-18', 'Dy DD Mon YYYY') AS pretty_date,
       to_char(0.256 * 100, 'FM990.0') || '%' AS percent;
```
```
 money_format |   pretty_date   | percent
--------------+-----------------+---------
 1,234,567.89 | Sat 18 May 2024 | 25.6%
(1 row)
```

BigQuery's `FORMAT` follows C `printf` closely and handles numbers itself:

```bigquery
SELECT FORMAT('%s ordered %d item(s)', 'Asha', 3) AS message,
       FORMAT("%'.2f", 1234567.891) AS grouped,
       FORMAT('%05d', 42) AS zero_padded;
```

---

## 3. Numeric functions

```sql
SELECT round(2.456, 2) AS round_2dp, round(1234.5, -2) AS round_hundreds,
       trunc(2.456, 1) AS trunc_1dp, ceil(2.1) AS ceil, floor(-2.1) AS floor,
       mod(17, 5) AS mod, abs(-3) AS abs, sign(-3.5) AS sign;
```
```
 round_2dp | round_hundreds | trunc_1dp | ceil | floor | mod | abs | sign
-----------+----------------+-----------+------+-------+-----+-----+------
      2.46 |           1200 |       2.4 |    3 |    -3 |   2 |   3 |   -1
(1 row)
```

The details that matter:

- `trunc` cuts toward zero, while `floor` goes down: `trunc(-2.7) = -2` but `floor(-2.7) = -3`.
- A negative precision in `round` rounds to tens, hundreds, and so on.
- `round(numeric)` rounds halves away from zero, but `round(double precision)` rounds halves to even (chapter 2).

```sql
SELECT trunc(-2.7) AS trunc_neg, floor(-2.7) AS floor_neg, ceil(-2.7) AS ceil_neg;
```
```
 trunc_neg | floor_neg | ceil_neg
-----------+-----------+----------
        -2 |        -3 |       -2
(1 row)
```

Other useful functions are `power`, `sqrt`, `exp`, `ln`, `log10`, `pi()`, `random()`, `width_bucket`, `gcd` and `lcm`. `width_bucket(x, low, high, n)` assigns values to `n` equal-width buckets, which is handy for histograms:

```sql
SELECT name, price, width_bucket(price, 0, 100, 4) AS bucket
FROM products ORDER BY price;
```
```
      name      |  price  | bucket
----------------+---------+--------
 Notebook A5    |    4.75 |      1
 Gel Pens (10)  |    8.20 |      1
 Wireless Mouse |   25.50 |      2
 Desk Lamp      |   32.00 |      2
 USB-C Hub      |   45.00 |      2
 Office Chair   |  189.99 |      5
 Standing Desk  |  499.00 |      5
 Laptop Pro 14  | 1299.00 |      5
(8 rows)
```

The buckets here are 0–25, 25–50, 50–75 and 75–100. Values at or above `high` go to bucket `n + 1` (5 here), and values below `low` go to bucket 0, so outliers are counted rather than lost.
```
      name      |  price  | bucket_of_3
----------------+---------+-------------
 Notebook A5    |    4.75 |           1
 Gel Pens (10)  |    8.20 |           1
 Wireless Mouse |   25.50 |           1
 Desk Lamp      |   32.00 |           1
 USB-C Hub      |   45.00 |           1
 Office Chair   |  189.99 |           1
 Standing Desk  |  499.00 |           1
 Laptop Pro 14  | 1299.00 |           3
(8 rows)
```

`random()` returns a float in [0, 1). `setseed()` makes a sequence of `random()` calls repeatable. To pick random rows, use `ORDER BY random() LIMIT n` on small tables and `TABLESAMPLE` on large ones (chapter 20).

BigQuery has the same core functions (`ROUND`, `TRUNC`, `CEIL`, `FLOOR`, `MOD`, `ABS`, `SIGN`, `POW`, `SQRT`, `RAND`), plus `DIV` for integer division and `IEEE_DIVIDE`, which returns `inf` / `NaN` instead of erroring:

```bigquery
SELECT ROUND(2.456, 2) AS round_2dp, TRUNC(-2.7) AS trunc_neg, DIV(17, 5) AS int_div,
       IEEE_DIVIDE(1, 0) AS inf, ROUND(2.5) AS half;
```

---

## 4. Date and time functions (PostgreSQL)

### 4.1 Current date and time

```sql
SELECT pg_typeof(current_date) AS current_date, pg_typeof(now()) AS now,
       pg_typeof(localtimestamp) AS localtimestamp, now() = current_timestamp AS same_value;
```
```
 current_date |           now            |       localtimestamp        | same_value
--------------+--------------------------+-----------------------------+------------
 date         | timestamp with time zone | timestamp without time zone | t
(1 row)
```

### 4.2 `date_trunc` and `extract`

`date_trunc(unit, value)` rounds **down** to the start of the unit. It is the standard way to group by month, week or hour:

```sql
SELECT date_trunc('month', order_date)::date AS month, count(*) AS n_orders
FROM orders GROUP BY 1 ORDER BY 1;
```
```
   month    | n_orders
------------+----------
 2024-03-01 |        3
 2024-04-01 |        3
 2024-05-01 |        2
 2024-06-01 |        3
 2024-07-01 |        1
(5 rows)
```

```sql
SELECT ts, date_trunc('hour', ts) AS hour, date_trunc('week', ts) AS week_monday, date_trunc('quarter', ts) AS quarter
FROM (VALUES (timestamp '2024-05-18 09:47:12')) AS t(ts);
```
```
         ts          |        hour         |     week_monday     |       quarter
---------------------+---------------------+---------------------+---------------------
 2024-05-18 09:47:12 | 2024-05-18 09:00:00 | 2024-05-13 00:00:00 | 2024-04-01 00:00:00
(1 row)
```

Weeks start on **Monday** (ISO 8601). `extract(field FROM value)` pulls out one field as a number:

```sql
SELECT order_date,
       extract(year FROM order_date) AS year,
       extract(month FROM order_date) AS month,
       extract(dow FROM order_date) AS dow_sun0,
       extract(isodow FROM order_date) AS isodow_mon1,
       extract(doy FROM order_date) AS day_of_year,
       extract(epoch FROM timestamp '2024-05-18 00:00') AS epoch_seconds
FROM orders WHERE order_id = 108;
```
```
 order_date | year | month | dow_sun0 | isodow_mon1 | day_of_year |   epoch_seconds
------------+------+-------+----------+-------------+-------------+-------------------
 2024-05-18 | 2024 |     5 |        6 |           6 |         139 | 1715990400.000000
(1 row)
```

### 4.3 `age`, `AT TIME ZONE`, `date_bin`

```sql
SELECT name, hire_date,
       age(date '2024-12-31', hire_date) AS tenure,
       extract(year FROM age(date '2024-12-31', hire_date)) AS full_years
FROM employees WHERE emp_id IN (1, 7);
```
```
 name  | hire_date  |         tenure          | full_years
-------+------------+-------------------------+------------
 Maria | 2015-01-10 | 9 years 11 mons 21 days |          9
 Emma  | 2023-06-19 | 1 year 6 mons 12 days   |          1
(2 rows)
```

`AT TIME ZONE` converts between instants and local wall-clock time (chapter 2, section 7). A common use is grouping events by **local** day:

```sql
SELECT (event_time AT TIME ZONE 'America/Los_Angeles')::date AS la_day, count(*)
FROM events GROUP BY 1 ORDER BY 1;
```
```
   la_day   | count
------------+-------
 2024-05-18 |     9
 2024-05-19 |     4
 2024-05-20 |     5
(3 rows)
```

`date_bin` buckets timestamps into intervals of any length. `date_trunc` cannot do 15 minutes:

```sql
SELECT date_bin('15 minutes', event_time, timestamptz '2024-01-01') AS bucket, count(*) AS n
FROM events WHERE user_id = 1 GROUP BY 1 ORDER BY 1;
```
```
         bucket         | n
------------------------+---
 2024-05-18 09:00:00+00 | 3
 2024-05-18 09:15:00+00 | 2
 2024-05-18 14:00:00+00 | 1
(3 rows)
```

### 4.4 Building and parsing dates

```sql
SELECT make_date(2024, 2, 29) AS made,
       to_date('18/05/2024', 'DD/MM/YYYY') AS parsed,
       to_timestamp('2024-05-18 09:30', 'YYYY-MM-DD HH24:MI') AS parsed_ts,
       (date_trunc('month', date '2024-02-10') + interval '1 month - 1 day')::date AS last_day_of_month;
```
```
    made    |   parsed   |       parsed_ts        | last_day_of_month
------------+------------+------------------------+-------------------
 2024-02-29 | 2024-05-18 | 2024-05-18 09:30:00+00 | 2024-02-29
(1 row)
```

---

## 5. Date and time functions (BigQuery)

BigQuery has a separate family of functions for each type: `DATE_*`, `DATETIME_*`, `TIMESTAMP_*` and `TIME_*`. The **part comes last and is unquoted**:

| Task | PostgreSQL | BigQuery |
|---|---|---|
| Truncate | `date_trunc('month', d)` | `DATE_TRUNC(d, MONTH)` |
| Add | `d + interval '7 days'` | `DATE_ADD(d, INTERVAL 7 DAY)` |
| Subtract | `ts - interval '1 hour'` | `TIMESTAMP_SUB(ts, INTERVAL 1 HOUR)` |
| Difference | `d2 - d1` (days) | `DATE_DIFF(d2, d1, DAY)` |
| Extract | `extract(month from d)` | `EXTRACT(MONTH FROM d)` |
| Parse | `to_date(s, 'DD/MM/YYYY')` | `PARSE_DATE('%d/%m/%Y', s)` |
| Format | `to_char(ts, 'YYYY-MM')` | `FORMAT_TIMESTAMP('%Y-%m', ts)` |
| Last day of month | expression above | `LAST_DAY(d)` |

```bigquery
SELECT DATE_TRUNC(order_date, MONTH) AS month, COUNT(*) AS n_orders
FROM shop.orders GROUP BY month ORDER BY month;

SELECT DATE_DIFF(DATE '2024-07-01', DATE '2024-03-01', DAY) AS days,
       DATE_DIFF(DATE '2024-07-01', DATE '2024-03-31', MONTH) AS month_boundaries,
       DATE_ADD(DATE '2024-01-31', INTERVAL 1 MONTH) AS month_later,
       TIMESTAMP_SUB(TIMESTAMP '2024-05-18 09:00:00+00', INTERVAL 90 MINUTE) AS earlier,
       PARSE_DATE('%d/%m/%Y', '18/05/2024') AS parsed,
       FORMAT_TIMESTAMP('%Y-%m-%d %H:%M', TIMESTAMP '2024-05-18 09:30:00+00', 'Asia/Kolkata') AS formatted_ist,
       LAST_DAY(DATE '2024-02-10') AS last_day;
```

`DATE_DIFF(..., MONTH)` counts **month boundaries crossed**, not complete months. From 31 March to 1 July is 3 boundaries, even though only three months and one day have passed. PostgreSQL's `age()` instead returns complete years, months and days. `DATE_TRUNC(d, WEEK)` starts weeks on **Sunday** in BigQuery. Use `WEEK(MONDAY)` or `ISOWEEK` for Monday weeks, to match PostgreSQL.

---

## 6. Series generation

### 6.1 `generate_series` (PostgreSQL)

`generate_series(start, stop[, step])` is a set-returning function. It produces rows of integers, numerics, dates or timestamps:

```sql
SELECT * FROM generate_series(1, 10, 3) AS n;
```
```
 n
----
  1
  4
  7
 10
(4 rows)
```

```sql
SELECT d::date AS day
FROM generate_series(date '2024-05-01', date '2024-05-05', interval '1 day') AS d;
```
```
    day
------------
 2024-05-01
 2024-05-02
 2024-05-03
 2024-05-04
 2024-05-05
(5 rows)
```

Its most important use is **filling gaps**. Real data has no row for a day with no orders, so a plain `GROUP BY` skips those days. Generate the calendar and left join the data onto it:

```sql
SELECT d::date AS day, count(o.order_id) AS n_orders
FROM generate_series(date '2024-03-01', date '2024-03-05', interval '1 day') AS d
LEFT JOIN orders AS o ON o.order_date = d::date
GROUP BY d ORDER BY d;
```
```
    day     | n_orders
------------+----------
 2024-03-01 |        1
 2024-03-02 |        0
 2024-03-03 |        1
 2024-03-04 |        0
 2024-03-05 |        0
(5 rows)
```

It is also the quickest way to make test data:

```sql
SELECT count(*) AS n_rows, min(x) AS min_x, max(x) AS max_x
FROM generate_series(1, 100000) AS x;
```
```
 n_rows | min_x | max_x
--------+-------+--------
 100000 |     1 | 100000
(1 row)
```

### 6.2 `GENERATE_ARRAY` and `GENERATE_DATE_ARRAY` (BigQuery)

BigQuery generates **arrays**, which you `UNNEST` into rows:

```bigquery
SELECT n FROM UNNEST(GENERATE_ARRAY(1, 10, 3)) AS n;

SELECT day, COUNT(o.order_id) AS n_orders
FROM UNNEST(GENERATE_DATE_ARRAY('2024-03-01', '2024-03-05', INTERVAL 1 DAY)) AS day
LEFT JOIN shop.orders AS o ON o.order_date = day
GROUP BY day ORDER BY day;
```

`GENERATE_TIMESTAMP_ARRAY` does the same for timestamps. Generated arrays are limited in size, so build large ranges by cross-joining smaller ones.

---

## 7. Hashing and IDs

### 7.1 Hashes

```sql
SELECT md5('asha@example.com') AS md5_hex,
       encode(sha256(convert_to('asha@example.com', 'UTF8')), 'hex') AS sha256_hex,
       hashtext('asha@example.com') AS internal_hash_int;
```
```
             md5_hex              |                            sha256_hex                            | internal_hash_int
----------------------------------+------------------------------------------------------------------+-------------------
 4a1510e2de119558027b5907568d35a2 | ea4e36a829983d27e865b649cd10fcb61f2f1bcd857b47ab709e7adbe941ab68 |        1431153313
(1 row)
```

`md5` takes text and returns hex text. `sha256` (and `sha224`, `sha384`, `sha512`) take `bytea` and return `bytea`. `hashtext` is an internal, undocumented hash: do not store its values, because they may change between versions.

A hash makes **deterministic sampling** easy. The same customer always lands in the same bucket, so experiments are stable between runs:

```sql
SELECT customer_id, name, ('x' || substr(md5(customer_id::text), 1, 8))::bit(32)::int % 2 = 0 AS in_test_group
FROM customers ORDER BY customer_id LIMIT 4;
```
```
 customer_id |    name     | in_test_group
-------------+-------------+---------------
           1 | Asha Rao    | t
           2 | Ben Carter  | f
           3 | Chen Wei    | t
           4 | Diana Lopez | f
(4 rows)
```

BigQuery's `FARM_FINGERPRINT` returns a signed `INT64` and is the usual tool for bucketing:

```bigquery
SELECT customer_id,
       MOD(ABS(FARM_FINGERPRINT(CAST(customer_id AS STRING))), 2) = 0 AS in_test_group,
       TO_HEX(SHA256('asha@example.com')) AS sha256_hex,
       TO_HEX(MD5('asha@example.com')) AS md5_hex
FROM shop.customers;
```

Hashes are not encryption, and unsalted hashes of emails or phone numbers can be reversed by brute force. See chapter 18 for `pgcrypto`, and Part 2 for anonymisation.

### 7.2 Unique IDs

```sql
SELECT uuid_extract_version(gen_random_uuid()) AS random_v4,
       uuid_extract_version(uuidv7()) AS time_ordered_v7,
       uuid_extract_timestamp(uuidv7()) > now() - interval '1 minute' AS v7_has_timestamp;
```
```
 random_v4 | time_ordered_v7 | v7_has_timestamp
-----------+-----------------+------------------
         4 |               7 | t
(1 row)
```

`uuidv7()` (PostgreSQL 18+) puts a millisecond timestamp in the first bits, so new IDs are close together in a B-tree index. That gives much better insert performance than random v4 UUIDs. BigQuery's `GENERATE_UUID()` returns a random v4 UUID as a `STRING`.

---

## 8. Common mistakes

| # | Mistake | What happens | Fix |
|---|---|---|---|
| 1 | Porting `date_trunc('month', d)` to BigQuery as is | error: wrong argument order | `DATE_TRUNC(d, MONTH)` |
| 2 | Expecting `DATE_DIFF(..., MONTH)` to count full months | it counts boundaries | compare with `age()` / `DATE_ADD` logic |
| 3 | `DATE_TRUNC(d, WEEK)` in BigQuery for Monday weeks | Sunday weeks | `WEEK(MONDAY)` or `ISOWEEK` |
| 4 | Counting by day with `GROUP BY` and expecting every day | missing days are absent | `generate_series` / `GENERATE_DATE_ARRAY` + `LEFT JOIN` |
| 5 | `count(*)` after a gap-filling `LEFT JOIN` | empty days count 1 | `count(o.order_id)` |
| 6 | `split_part` index 0 | error: field position must not be zero | positions start at 1; negative counts from the end |
| 7 | `trunc` vs `floor` on negatives | -2 vs -3 | choose deliberately |
| 8 | Grouping `timestamptz` by `::date` without a zone | days split at UTC midnight | `(ts AT TIME ZONE 'zone')::date` |
| 9 | Treating `md5` of personal data as anonymous | reversible by brute force | salted hashing / tokenisation |
| 10 | Storing `hashtext` values | may change across versions | `md5`, `sha256` |
| 11 | `format('... %s ...', ident)` to build SQL | SQL injection | `%I` / `%L` |

---

## 9. Exercises

1. **Emails.** For every customer with an email, return the local part and the domain, and count customers per domain.
2. **Name formatting.** Produce `RAO, Asha` from `Asha Rao` for every customer (last name in capitals, comma, first name). Assume exactly one space.
3. **Padding.** Format order IDs as `ORD-000101`.
4. **Monthly report.** Count orders and revenue per month for March to July 2024, including months with zero orders. Use `generate_series`.
5. **Weekday.** Which weekday had the most orders? Use `to_char(order_date, 'Day')` and `extract(isodow ...)`, and sort by weekday number.
6. **Tenure.** For each employee, compute tenure in full years on 2024-12-31, and the date of their next work anniversary after that day.
7. **Buckets.** Group events into 10-minute buckets with `date_bin` and count them per bucket for user 6.
8. **Histogram.** Put order-item line totals into 5 equal-width buckets between 0 and 1500, and count lines per bucket.
9. **Deterministic split.** Split customers into 3 stable groups using a hash of `customer_id`, and show the group sizes.
10. **BigQuery port.** Translate exercises 4 and 6 into BigQuery date functions.

---

## 10. Cheat sheet

```
STRINGS     length upper lower initcap trim/ltrim/rtrim(s, chars) substr(s, pos, len) left right
            position('x' in s) strpos(s, 'x') (0 = not found) replace translate lpad rpad repeat reverse
            split_part(s, d, n) (n<0 from end) [PG]   string_to_array / string_to_table [PG]
            BQ: SPLIT(s, d) -> ARRAY, [OFFSET(i)]; STRPOS; FORMAT('%d')
FORMAT      PG format('%s %I %L')   to_char(n, 'FM9,999.00')   to_char(d, 'YYYY-MM-DD')
NUMBERS     round(x, n) (n<0 ok)  trunc (toward 0)  floor  ceil  mod  abs  sign  power  sqrt  random()
            width_bucket(x, lo, hi, n)    BQ: DIV, IEEE_DIVIDE, RAND
PG DATES    current_date  now() (tx start)  clock_timestamp()
            date_trunc('month', x)  extract(dow|isodow|doy|epoch FROM x)  age(a, b)  date_bin('15 min', ts, origin)
            make_date(y, m, d)  to_date(s, fmt)  to_timestamp(s, fmt)  ts AT TIME ZONE 'z'
BQ DATES    DATE_TRUNC(d, MONTH)  DATE_ADD(d, INTERVAL n DAY)  DATE_SUB  DATE_DIFF(a, b, DAY)
            TIMESTAMP_ADD/SUB/DIFF/TRUNC  EXTRACT(DAYOFWEEK FROM d) (Sun=1)
            PARSE_DATE('%d/%m/%Y', s)  FORMAT_DATE / FORMAT_TIMESTAMP(fmt, ts, tz)  LAST_DAY(d)
            WEEK = Sunday weeks; WEEK(MONDAY) / ISOWEEK for Monday
SERIES      PG generate_series(a, b, step) -> rows (ints, dates, timestamps)
            BQ UNNEST(GENERATE_ARRAY(a, b, step)) / GENERATE_DATE_ARRAY / GENERATE_TIMESTAMP_ARRAY
            gap filling: calendar LEFT JOIN facts, count(fact.col)
HASH/ID     PG md5(text) sha256(bytea) gen_random_uuid() uuidv7() uuid_extract_timestamp()
            BQ FARM_FINGERPRINT(s) INT64  SHA256(s) BYTES  MD5  TO_HEX  GENERATE_UUID()
```

---

### Sources

- PostgreSQL 19 documentation: String Functions and Operators, Mathematical Functions, Data Type Formatting Functions (`to_char`, `to_date`), Date/Time Functions (`date_trunc`, `extract`, `age`, `date_bin`, `AT TIME ZONE`), Set Returning Functions (`generate_series`), UUID Functions, Binary String Functions (`sha256`).
- BigQuery GoogleSQL reference: String functions, Mathematical functions, Date / Datetime / Timestamp functions, Array functions (`GENERATE_*_ARRAY`), Hash functions (`FARM_FINGERPRINT`), Utility functions (`GENERATE_UUID`).
- All PostgreSQL outputs and error messages above were produced by running the examples on PostgreSQL 19.0 (PGlite 0.6.1).
