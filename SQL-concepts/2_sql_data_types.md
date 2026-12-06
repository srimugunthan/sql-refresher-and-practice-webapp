# SQL Data Types: A Hands-On Tutorial

Every PostgreSQL example here was run on **PostgreSQL 19.0** (PGlite 0.6.1) against the sample database in `seed/seed_postgres.sql`, and the outputs shown are real. BigQuery examples (marked **BigQuery**) were **not run**: they follow the GoogleSQL reference and were syntax-checked with SQLGlot. In result tables, `NULL` means SQL NULL.

**Contents**

1. The mental model
2. Integers
3. Exact numerics vs floating point
4. Strings
5. Binary data
6. Boolean
7. Date and time
8. `NULL` and three-valued logic
9. Arrays
10. Composite types and `STRUCT`
11. JSON
12. Range and multirange types
13. More PostgreSQL types: `uuid`, `enum`, `domain`, network, `xml`
14. Geospatial types
15. Casting
16. Implicit coercion
17. Common mistakes
18. Exercises
19. Cheat sheet

---

## 1. The mental model

Every column, literal and expression has exactly one type, and the type decides what operators mean (`+` on numbers vs dates), how values sort, and what is legal to store. PostgreSQL has many fine-grained types. BigQuery has a few broad ones.

| Kind | PostgreSQL | BigQuery |
|---|---|---|
| Integer | `smallint` (2 B), `integer` (4 B), `bigint` (8 B) | `INT64` |
| Exact decimal | `numeric(p, s)` / `decimal` | `NUMERIC` (38 digits, 9 after the point), `BIGNUMERIC` (76 digits, 38 after the point) |
| Floating point | `real` (4 B), `double precision` (8 B) | `FLOAT64` |
| Text | `text`, `varchar(n)`, `char(n)` | `STRING` |
| Binary | `bytea` | `BYTES` |
| Boolean | `boolean` | `BOOL` |
| Date and time | `date`, `time`, `timestamp`, `timestamptz`, `interval` | `DATE`, `TIME`, `DATETIME`, `TIMESTAMP`, `INTERVAL` |
| Arrays | `int[]`, `text[]`, … | `ARRAY<T>` |
| Records | composite types | `STRUCT<...>` |
| Semi-structured | `json`, `jsonb` | `JSON` |
| Ranges | `int4range`, `daterange`, `tstzrange`, multiranges | `RANGE<DATE>`, `RANGE<DATETIME>`, `RANGE<TIMESTAMP>` |
| Geospatial | PostGIS `geometry` / `geography` | `GEOGRAPHY` |

`pg_typeof()` in PostgreSQL shows the type of any expression. It is the quickest way to answer "what type is this?":

```sql
SELECT pg_typeof(1) AS a, pg_typeof(1.5) AS b, pg_typeof('x') AS c,
       pg_typeof(now()) AS d, pg_typeof(price) AS e
FROM products LIMIT 1;
```
```
    a    |    b    |    c    |            d             |    e
---------+---------+---------+--------------------------+---------
 integer | numeric | unknown | timestamp with time zone | numeric
(1 row)
```

The literal `'x'` is of type `unknown` until context gives it one. Section 16 shows why that matters.

---

## 2. Integers

```sql
SELECT 32767::smallint AS max_smallint,
       2147483647::integer AS max_integer,
       9223372036854775807::bigint AS max_bigint;
```
```
 max_smallint | max_integer |     max_bigint
--------------+-------------+---------------------
        32767 |  2147483647 | 9223372036854775807
(1 row)
```

Overflow is an **error**, not a silent wrap-around:

```sql error
SELECT 2147483647::integer + 1;
```
```
ERROR:  integer out of range
```

The result type is the type of the operands, so two `integer` values overflow even when the answer would fit in a `bigint`. Cast one side up first:

```sql
SELECT 2147483647::bigint + 1 AS fine;
```
```
    fine
------------
 2147483648
(1 row)
```

Integer division **truncates toward zero**:

```sql
SELECT 7 / 2 AS int_div, -7 / 2 AS neg_int_div, 7 % 3 AS remainder, -7 % 3 AS neg_remainder;
```
```
 int_div | neg_int_div | remainder | neg_remainder
---------+-------------+-----------+---------------
       3 |          -3 |         1 |            -1
(1 row)
```

BigQuery has one integer type, `INT64`. Its `/` always returns `FLOAT64`, so `7 / 2` is `3.5` there. Use `DIV(7, 2)` for integer division. This is one of the most common surprises when porting queries:

```bigquery
SELECT 7 / 2 AS float_div, DIV(7, 2) AS int_div, MOD(-7, 3) AS remainder;
```

Pick `integer` for counts and IDs that will stay under 2.1 billion, and `bigint` for anything that might grow (event IDs, byte counts). `smallint` rarely saves anything because of row alignment.

---

## 3. Exact numerics vs floating point

`numeric` stores decimal digits exactly. `real` and `double precision` are binary floating point (IEEE 754), so many decimal fractions cannot be stored exactly:

```sql
SELECT 0.1 + 0.2 = 0.3 AS numeric_equal,
       0.1::float8 + 0.2::float8 = 0.3::float8 AS float_equal,
       0.1::float8 + 0.2::float8 AS float_sum;
```
```
 numeric_equal | float_equal |      float_sum
---------------+-------------+---------------------
 t             | f           | 0.30000000000000004
(1 row)
```

An unadorned decimal literal such as `0.1` is `numeric` in PostgreSQL, so the first comparison is exact. **Use `numeric` for money** and anything that must add up exactly. Use floats for measurements, statistics and science, where speed matters and tiny errors don't.

`numeric(p, s)` has precision `p` (total digits) and scale `s` (digits after the point). Values are **rounded** to the scale, and too many digits before the point is an error:

```sql
SELECT 12.345::numeric(5,2) AS rounded, 12.344::numeric(5,2) AS rounded_down;
```
```
 rounded | rounded_down
---------+--------------
   12.35 |        12.34
(1 row)
```

```sql error
SELECT 1234.5::numeric(5,2);
```
```
ERROR:  numeric field overflow
DETAIL:  A field with precision 5, scale 2 must round to an absolute value less than 10^3.
```

Rounding differs between the two kinds. `numeric` rounds halves away from zero; `double precision` rounds halves to even (banker's rounding):

```sql
SELECT round(2.5) AS numeric_25, round(3.5) AS numeric_35,
       round(2.5::float8) AS float_25, round(3.5::float8) AS float_35;
```
```
 numeric_25 | numeric_35 | float_25 | float_35
------------+------------+----------+----------
          3 |          4 |        2 |        4
(1 row)
```

Both kinds have special values. `numeric` and the float types accept `'NaN'` and `'Infinity'`:

```sql
SELECT 'NaN'::numeric AS nan, 'Infinity'::float8 AS inf, 1 / 'Infinity'::float8 AS tiny;
```
```
 nan |   inf    | tiny
-----+----------+------
 NaN | Infinity |    0
(1 row)
```

In BigQuery, `NUMERIC` has a fixed scale of 9 and `BIGNUMERIC` a scale of 38. Their literals need a prefix, otherwise the literal is `FLOAT64`:

```bigquery
SELECT NUMERIC '0.1' + NUMERIC '0.2' = NUMERIC '0.3' AS numeric_equal,
       0.1 + 0.2 = 0.3 AS float_equal,
       BIGNUMERIC '1.000000000000000000000000000000000001' AS big;
```

---

## 4. Strings

PostgreSQL has three string types. Use **`text`** unless you need a length limit.

```sql
CREATE TEMP TABLE str_demo (c char(5), v varchar(5), t text);
INSERT INTO str_demo VALUES ('ab', 'ab', 'ab');
SELECT c, length(c) AS len_c, c || '|' AS c_concat, v || '|' AS v_concat, octet_length(c) AS bytes_c
FROM str_demo;
```
```
INSERT 0 1

   c   | len_c | c_concat | v_concat | bytes_c
-------+-------+----------+----------+---------
 ab    |     2 | ab|      | ab|      |       5
(1 row)
```

`char(n)` pads with spaces to `n` and then ignores trailing spaces in most operations, which is confusing. Avoid it. `varchar(n)` rejects longer values:

```sql error
INSERT INTO str_demo (v) VALUES ('toolong');
```
```
ERROR:  value too long for type character varying(5)
```

`text` and `varchar` perform identically in PostgreSQL. A `CHECK (length(col) <= n)` constraint is easier to change later than a `varchar(n)`.

Length is counted in **characters**, not bytes. Strings are UTF-8, so the two can differ:

```sql
SELECT length('café') AS chars, octet_length('café') AS bytes, left('café', 3) AS first_3_chars;
```
```
 chars | bytes | first_3_chars
-------+-------+---------------
     4 |     5 | caf
(1 row)
```

BigQuery has one type, `STRING` (UTF-8, with no length limit apart from the row size). `STRING(10)` is allowed in table definitions as a length constraint. `LENGTH` counts characters and `BYTE_LENGTH` counts bytes:

```bigquery
SELECT LENGTH('café') AS chars, BYTE_LENGTH('café') AS bytes;
```

---

## 5. Binary data

`bytea` holds raw bytes and displays them in hex by default. Convert between text and bytes with `convert_to` / `convert_from`, and between bytes and hex or base64 with `encode` / `decode`:

```sql
SELECT convert_to('hi', 'UTF8') AS bytes,
       encode(convert_to('hi', 'UTF8'), 'base64') AS b64,
       convert_from(decode('6869', 'hex'), 'UTF8') AS back_to_text,
       '\x6869'::bytea = convert_to('hi', 'UTF8') AS same;
```
```
 bytes  | b64  | back_to_text | same
--------+------+--------------+------
 \x6869 | aGk= | hi           | t
(1 row)
```

BigQuery's `BYTES` literals use a `b` prefix:

```bigquery
SELECT b'hi' AS bytes, TO_BASE64(b'hi') AS b64, SAFE_CONVERT_BYTES_TO_STRING(FROM_HEX('6869')) AS back_to_text;
```

Store large files in object storage and keep only the path in the database. `bytea` suits small blobs: hashes, keys, thumbnails.

---

## 6. Boolean

PostgreSQL accepts several spellings of booleans as input, and prints `t` / `f`:

```sql
SELECT 'yes'::boolean AS yes, 'off'::boolean AS off, '1'::boolean AS one, 't'::boolean AS t,
       true AND NULL AS and_null, true OR NULL AS or_null;
```
```
 yes | off | one | t | and_null | or_null
-----+-----+-----+---+----------+---------
 t   | f   | t   | t | NULL     | t
(1 row)
```

A boolean column can be used directly as a condition. There is no need for `= true`:

```sql
CREATE TEMP TABLE flags (name text, active boolean);
INSERT INTO flags VALUES ('a', true), ('b', false), ('c', NULL);
SELECT name FROM flags WHERE active;
SELECT name FROM flags WHERE NOT active;
SELECT name FROM flags WHERE active IS NOT TRUE;
```
```
INSERT 0 3

 name
------
 a
(1 row)

 name
------
 b
(1 row)

 name
------
 b
 c
(2 rows)
```

Row `c` (NULL) is in neither of the first two results, because `NULL` and `NOT NULL` are both unknown. `IS NOT TRUE` treats NULL as "not true" and catches it. Section 8 explains why.

BigQuery's `BOOL` accepts only `TRUE` and `FALSE` literals. `CAST('yes' AS BOOL)` is an error; only `'true'` and `'false'` convert.

---

## 7. Date and time

### 7.1 The types

| PostgreSQL | BigQuery | Meaning |
|---|---|---|
| `date` | `DATE` | calendar day |
| `time` | `TIME` | time of day |
| `timestamp` (without time zone) | `DATETIME` | wall-clock date and time, with no zone ("a meeting at 9:00") |
| `timestamptz` (with time zone) | `TIMESTAMP` | an absolute instant ("the moment the payment cleared") |
| `interval` | `INTERVAL` | a duration (months, days, and microseconds kept separately) |

Watch the naming trap. **PostgreSQL `timestamp` ≈ BigQuery `DATETIME`**, and **PostgreSQL `timestamptz` ≈ BigQuery `TIMESTAMP`**.

### 7.2 `timestamptz` stores an instant and displays it in the session time zone

`timestamptz` does **not** store a time zone. It converts the input to UTC, stores that, and converts back to the session's `TimeZone` for display:

```sql
SET TimeZone = 'UTC';
SELECT '2024-05-18 09:00:00+05:30'::timestamptz AS stored_instant;
SET TimeZone = 'Asia/Kolkata';
SELECT '2024-05-18 09:00:00+05:30'::timestamptz AS same_instant_shown_in_india;
SET TimeZone = 'UTC';
```
```
     stored_instant
------------------------
 2024-05-18 03:30:00+00
(1 row)

 same_instant_shown_in_india
-----------------------------
 2024-05-18 09:00:00+05:30
(1 row)
```

Plain `timestamp` ignores any offset in the input, which silently loses information:

```sql
SELECT '2024-05-18 09:00:00+05:30'::timestamp AS offset_dropped;
```
```
   offset_dropped
---------------------
 2024-05-18 09:00:00
(1 row)
```

`AT TIME ZONE` converts between the two. Applied to a `timestamptz`, it gives the local wall-clock time in that zone as a `timestamp`. Applied to a `timestamp`, it reads the value as local time in that zone and gives the instant as a `timestamptz`:

```sql
SELECT event_time,
       event_time AT TIME ZONE 'Asia/Tokyo' AS tokyo_wall_clock,
       (event_time AT TIME ZONE 'Asia/Tokyo') AT TIME ZONE 'Asia/Tokyo' AS round_trip
FROM events WHERE event_id = 1;
```
```
       event_time       |  tokyo_wall_clock   |       round_trip
------------------------+---------------------+------------------------
 2024-05-18 09:00:00+00 | 2024-05-18 18:00:00 | 2024-05-18 09:00:00+00
(1 row)
```

Store instants as `timestamptz` (PostgreSQL) or `TIMESTAMP` (BigQuery). Convert to local time only for display or for grouping by local day.

### 7.3 Arithmetic

```sql
SELECT date '2024-03-01' + 30 AS date_plus_days,
       date '2024-03-31' - date '2024-03-01' AS days_between,
       timestamp '2024-01-31 10:00' + interval '1 month' AS month_later,
       interval '90 minutes' * 2 AS doubled,
       age(date '2024-07-07', date '2024-01-15') AS age_result;
```
```
 date_plus_days | days_between |     month_later     | doubled  |   age_result
----------------+--------------+---------------------+----------+----------------
 2024-03-31     |           30 | 2024-02-29 10:00:00 | 03:00:00 | 5 mons 23 days
(1 row)
```

`date - date` gives an integer number of days. Adding `interval '1 month'` to 31 January clamps to the last day of February (2024 is a leap year). `age()` returns years, months and days, rather than a plain day count.

BigQuery uses functions instead of operators for date arithmetic (chapter 5 covers them):

```bigquery
SELECT DATE_ADD(DATE '2024-03-01', INTERVAL 30 DAY) AS date_plus_days,
       DATE_DIFF(DATE '2024-03-31', DATE '2024-03-01', DAY) AS days_between,
       DATETIME_ADD(DATETIME '2024-01-31 10:00:00', INTERVAL 1 MONTH) AS month_later,
       TIMESTAMP '2024-05-18 09:00:00+05:30' AS ts_in_utc;
```

### 7.4 Special values and current time

```sql
SELECT 'infinity'::date > date '9999-12-31' AS infinity_is_later,
       pg_typeof(now()) AS now_type, pg_typeof(current_date) AS current_date_type;
```
```
 infinity_is_later |         now_type         | current_date_type
-------------------+--------------------------+-------------------
 t                 | timestamp with time zone | date
(1 row)
```

`now()` and `current_timestamp` return the **start time of the current transaction**, so they stay fixed inside a transaction. `clock_timestamp()` keeps moving. In BigQuery, `CURRENT_TIMESTAMP()` is fixed for the whole query.

---

## 8. `NULL` and three-valued logic

`NULL` means "unknown" or "missing". It is not zero, not the empty string, and not equal to anything, **including another NULL**. Comparisons with NULL return **NULL** (unknown), so SQL logic has three values: true, false, unknown.

```sql
SELECT NULL = NULL AS eq, NULL <> 1 AS ne, NULL IS NULL AS is_null,
       1 + NULL AS arith, 'a' || NULL AS concat;
```
```
  eq  |  ne  | is_null | arith | concat
------+------+---------+-------+--------
 NULL | NULL | t       |  NULL | NULL
(1 row)
```

`WHERE` keeps a row only when the condition is **true**. Unknown is dropped just like false:

```sql
SELECT name, email FROM customers WHERE email = NULL;
SELECT name, email FROM customers WHERE email IS NULL;
```
```
 name | email
------+-------
(0 rows)

    name     | email
-------------+-------
 Diana Lopez | NULL
(1 row)
```

The first query returns nothing, because `email = NULL` is never true. Always write `IS NULL` / `IS NOT NULL`.

The truth tables follow one rule: **if the answer could change depending on what the unknown is, the result is unknown**:

```sql
SELECT a, b, a AND b AS a_and_b, a OR b AS a_or_b, NOT a AS not_a
FROM (VALUES (true, NULL::boolean), (false, NULL), (NULL, NULL)) AS t(a, b);
```
```
  a   |  b   | a_and_b | a_or_b | not_a
------+------+---------+--------+-------
 t    | NULL | NULL    | t      | f
 f    | NULL | f       | NULL   | t
 NULL | NULL | NULL    | NULL   | NULL
(3 rows)
```

`false AND unknown` is false (it is false either way), and `true OR unknown` is true. Everything else involving unknown stays unknown.

NULL-related traps appear throughout this course: `NOT IN` with a NULL (chapter 6), `COUNT(col)` skipping NULLs (chapter 7), NULLs in `ORDER BY` (chapter 4), and `UNIQUE` allowing several NULLs (chapter 11).

---

## 9. Arrays

PostgreSQL arrays are **1-based**. Index them with `[]` and slice them with `[a:b]`. Out-of-range access returns NULL, not an error:

```sql
SELECT name, tags, tags[1] AS first_tag, tags[2] AS second_tag, cardinality(tags) AS n_tags
FROM products WHERE product_id IN (1, 3, 7, 8);
```
```
     name      |        tags         | first_tag | second_tag | n_tags
---------------+---------------------+-----------+------------+--------
 Laptop Pro 14 | {computer,portable} | computer  | portable   |      2
 USB-C Hub     | {accessory,usb}     | accessory | usb        |      2
 Gel Pens (10) | {}                  | NULL      | NULL       |      0
 Standing Desk | NULL                | NULL      | NULL       |   NULL
(4 rows)
```

Products 7 and 8 show the difference between an **empty array** `{}` and a **NULL array**. `cardinality` returns 0 for one and NULL for the other.

```sql
SELECT ARRAY[10, 20, 30] AS arr, (ARRAY[10, 20, 30])[2] AS second,
       (ARRAY[10, 20, 30])[2:3] AS slice, ARRAY[1, 2] || 3 AS appended,
       '{a,b}'::text[] AS from_literal;
```
```
    arr     | second |  slice  | appended | from_literal
------------+--------+---------+----------+--------------
 {10,20,30} |     20 | {20,30} | {1,2,3}  | {a,b}
(1 row)
```

A constructor needs parentheses before it can be indexed: `(ARRAY[...])[2]`, not `ARRAY[...][2]`.

BigQuery arrays are **0-based** with `OFFSET`, or 1-based with `ORDINAL`. Out-of-range is an **error** unless you use the `SAFE_` variants. A BigQuery array **cannot contain NULL elements**, and a NULL array is written to a table as an empty array, which is why the BigQuery seed gives product 8 `[]`:

```bigquery
SELECT name, tags[SAFE_OFFSET(0)] AS first_tag, tags[SAFE_ORDINAL(2)] AS second_tag, ARRAY_LENGTH(tags) AS n_tags
FROM shop.products WHERE product_id IN (1, 3, 7);
```

Chapter 10 covers unnesting, searching and aggregating arrays.

---

## 10. Composite types and `STRUCT`

A composite type is a named record of fields. Every table also defines a composite type with the same name, so a whole row can be a value:

```sql
CREATE TYPE address AS (city text, country text);
SELECT ROW('London', 'UK')::address AS addr,
       (ROW('London', 'UK')::address).city AS city_field;
SELECT c AS whole_row FROM customers AS c WHERE customer_id = 1;
```
```
    addr     | city_field
-------------+------------
 (London,UK) | London
(1 row)

                          whole_row
-------------------------------------------------------------
 (1,"Asha Rao",asha@example.com,Bengaluru,India,2024-01-15,)
(1 row)
```

Composite columns are uncommon in PostgreSQL designs: separate columns or `jsonb` are usually simpler. In BigQuery, **`STRUCT` is central**, because nested and repeated records (`ARRAY<STRUCT<...>>`) are the recommended way to model one-to-many data (chapter 10):

```bigquery
SELECT STRUCT('London' AS city, 'UK' AS country) AS addr,
       STRUCT('London' AS city, 'UK' AS country).city AS city_field;
```

---

## 11. JSON

PostgreSQL has two JSON types:

- `json` stores the text exactly as given: whitespace, key order, and duplicate keys.
- `jsonb` stores a parsed binary form. It drops insignificant whitespace, sorts keys by length and then by name, keeps only the **last** duplicate key, and can be indexed.

```sql
SELECT '{"b": 1, "a": 2, "a": 3}'::json  AS as_json,
       '{"b": 1, "a": 2, "a": 3}'::jsonb AS as_jsonb;
```
```
         as_json          |     as_jsonb
--------------------------+------------------
 {"b": 1, "a": 2, "a": 3} | {"a": 3, "b": 1}
(1 row)
```

Use **`jsonb`** unless you need the exact original text. The `props` column in `events` is `jsonb`:

```sql
SELECT event_id, props, props ->> 'device' AS device, jsonb_typeof(props -> 'product_id') AS pid_type
FROM events WHERE event_id IN (2, 12);
```
```
 event_id |                          props                           | device | pid_type
----------+----------------------------------------------------------+--------+----------
        2 | {"page": "product", "device": "mobile", "product_id": 3} | mobile | number
       12 | {"coupon": "SPRING10", "device": "tablet"}               | tablet | NULL
(2 rows)
```

BigQuery has one `JSON` type, which is parsed like `jsonb`. Chapter 10 covers the operators and functions for both databases.

---

## 12. Range and multirange types

A **range** is an interval of values with inclusive `[` or exclusive `)` bounds. Ranges make overlap and containment questions trivial:

```sql
SELECT int4range(1, 5) AS r,
       int4range(1, 5) @> 4 AS contains_4,
       int4range(1, 5) @> 5 AS contains_5,
       daterange('2024-03-01', '2024-04-01') && daterange('2024-03-31', '2024-05-01') AS overlaps,
       int4range(1, 5) * int4range(3, 9) AS intersection,
       upper(int4range(1, 5)) AS upper_bound;
```
```
   r   | contains_4 | contains_5 | overlaps | intersection | upper_bound
-------+------------+------------+----------+--------------+-------------
 [1,5) | t          | f          | t        | [3,5)        |           5
(1 row)
```

Discrete ranges are normalised to `[a, b)` form, so `int4range(1, 5, '[]')` displays as `[1,6)`. A **multirange** is an ordered set of non-overlapping ranges. It can represent results that a single range cannot, such as a range with a hole cut out of it:

```sql
SELECT int4multirange(int4range(1, 10)) - int4multirange(int4range(4, 6)) AS with_hole,
       '{[1,3), [2,5), [8,9)}'::int4multirange AS merged;
```
```
   with_hole    |    merged
----------------+---------------
 {[1,4),[6,10)} | {[1,5),[8,9)}
(1 row)
```

Chapter 11 uses ranges for exclusion constraints and `WITHOUT OVERLAPS` keys. BigQuery has `RANGE<DATE>`, `RANGE<DATETIME>` and `RANGE<TIMESTAMP>`, with functions instead of operators:

```bigquery
SELECT RANGE(DATE '2024-03-01', DATE '2024-04-01') AS r,
       RANGE_CONTAINS(RANGE(DATE '2024-03-01', DATE '2024-04-01'), DATE '2024-03-15') AS contains_day,
       RANGE_OVERLAPS(RANGE(DATE '2024-03-01', DATE '2024-04-01'), RANGE(DATE '2024-03-31', DATE '2024-05-01')) AS overlaps;
```

---

## 13. More PostgreSQL types: `uuid`, `enum`, `domain`, network, `xml`

### 13.1 `uuid`

`gen_random_uuid()` makes random version-4 UUIDs. `uuidv7()` (PostgreSQL 18+) makes time-ordered UUIDs, which index far better as primary keys because new values sort at the end:

```sql
SELECT pg_typeof(gen_random_uuid()) AS t,
       uuid_extract_version(gen_random_uuid()) AS v4,
       uuid_extract_version(uuidv7()) AS v7,
       uuidv7() < uuidv7() AS v7_sorts_by_time;
```
```
  t   | v4 | v7 | v7_sorts_by_time
------+----+----+------------------
 uuid |  4 |  7 | t
(1 row)
```

### 13.2 `enum`

An enum is a fixed, ordered list of labels. Values sort in **declaration order**, not alphabetically:

```sql
CREATE TYPE order_status AS ENUM ('pending', 'shipped', 'delivered', 'cancelled');
SELECT order_id, status::order_status AS status
FROM orders WHERE order_id IN (101, 104, 105, 109)
ORDER BY status::order_status;
```
```
 order_id |  status
----------+-----------
      109 | pending
      104 | shipped
      101 | delivered
      105 | cancelled
(4 rows)
```

```sql error
SELECT 'lost'::order_status;
```
```
ERROR:  invalid input value for enum order_status: "lost"
```

You can add labels with `ALTER TYPE ... ADD VALUE`, but you cannot easily remove them. If the list changes often, a lookup table with a foreign key is more flexible.

### 13.3 `domain`

A domain is an existing type plus constraints, defined once and reused:

```sql
CREATE DOMAIN email_address AS text CHECK (VALUE ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$');
SELECT 'asha@example.com'::email_address AS ok;
```
```
        ok
------------------
 asha@example.com
(1 row)
```

```sql error
SELECT 'not-an-email'::email_address;
```
```
ERROR:  value for domain email_address violates check constraint "email_address_check"
```

### 13.4 Network types

```sql
SELECT '192.168.1.17/24'::inet AS host_with_mask,
       '192.168.1.0/24'::cidr AS network,
       '192.168.1.17'::inet << '192.168.1.0/24'::cidr AS in_network,
       host('192.168.1.17/24'::inet) AS host_only;
```
```
 host_with_mask  |    network     | in_network |  host_only
-----------------+----------------+------------+--------------
 192.168.1.17/24 | 192.168.1.0/24 | t          | 192.168.1.17
(1 row)
```

### 13.5 `xml`

```sql
SELECT xpath('/order/item/text()', '<order><item>Lamp</item><item>Pens</item></order>'::xml) AS items;
```
```
    items
-------------
 {Lamp,Pens}
(1 row)
```

BigQuery has none of these as separate types. UUIDs are `STRING` (from `GENERATE_UUID()`), enum-like columns are `STRING` with application-side checks, IP addresses are `BYTES` (with `NET.IP_FROM_STRING`), and XML has no native support.

---

## 14. Geospatial types

PostgreSQL gets geospatial types from the **PostGIS** extension. `geography` works on the earth's surface in metres. `geometry` works on a flat plane in the units of its coordinate system:

```sql
CREATE EXTENSION IF NOT EXISTS postgis;
SELECT round(ST_Distance('SRID=4326;POINT(-0.1278 51.5074)'::geography,
                         'SRID=4326;POINT(2.3522 48.8566)'::geography) / 1000) AS london_paris_km,
       ST_AsText(ST_MakePoint(-0.1278, 51.5074)) AS wkt;
```
```
 london_paris_km |          wkt
-----------------+------------------------
             344 | POINT(-0.1278 51.5074)
(1 row)
```

Points are written **longitude first, then latitude**, in both systems. BigQuery's `GEOGRAPHY` type is built in:

```bigquery
SELECT ROUND(ST_DISTANCE(ST_GEOGPOINT(-0.1278, 51.5074), ST_GEOGPOINT(2.3522, 48.8566)) / 1000) AS london_paris_km;
```

---

## 15. Casting

There are three ways to convert a value to another type in PostgreSQL:

```sql
SELECT CAST('42' AS integer) AS standard_cast,
       '42'::integer AS pg_shorthand,
       integer '42' AS typed_literal,
       '2024-05-18'::date + 1 AS date_math;
```
```
 standard_cast | pg_shorthand | typed_literal | date_math
---------------+--------------+---------------+------------
            42 |           42 |            42 | 2024-05-19
(1 row)
```

`CAST(x AS t)` is standard SQL and works in BigQuery too. `::` is PostgreSQL-only. A failed cast is an error that stops the whole query:

```sql error
SELECT '12abc'::integer;
```
```
ERROR:  invalid input syntax for type integer: "12abc"
```

To test before casting, PostgreSQL 16+ has `pg_input_is_valid`. Combine it with `CASE` to get a "safe cast":

```sql
SELECT v, pg_input_is_valid(v, 'integer') AS valid,
       CASE WHEN pg_input_is_valid(v, 'integer') THEN v::integer END AS safe_value
FROM (VALUES ('42'), ('12abc'), (NULL)) AS t(v);
```
```
   v   | valid | safe_value
-------+-------+------------
 42    | t     |         42
 12abc | f     |       NULL
 NULL  | NULL  |       NULL
(3 rows)
```

BigQuery has **`SAFE_CAST`**, which returns NULL instead of failing. It is essential when cleaning raw data:

```bigquery
SELECT SAFE_CAST('12abc' AS INT64) AS bad, SAFE_CAST('42' AS INT64) AS good, CAST('42' AS INT64) AS strict;
```

Casting **numbers to integers rounds** in PostgreSQL. It does not truncate:

```sql
SELECT 2.5::integer AS half_up, 2.4::integer AS down, (-2.5)::integer AS neg_half, trunc(2.9)::integer AS truncated;
```
```
 half_up | down | neg_half | truncated
---------+------+----------+-----------
       3 |    2 |       -3 |         2
(1 row)
```

---

## 16. Implicit coercion

PostgreSQL converts types automatically only in a few safe directions, such as `integer` → `bigint` → `numeric` → `double precision`. Mixing integer and decimal promotes the result:

```sql
SELECT 7 / 2 AS int_int, 7 / 2.0 AS int_numeric, 7 / 2::float8 AS int_float,
       pg_typeof(1 + 1.5) AS int_plus_numeric, pg_typeof(1 + 1.5::float8) AS int_plus_float;
```
```
 int_int |    int_numeric     | int_float | int_plus_numeric |  int_plus_float
---------+--------------------+-----------+------------------+------------------
       3 | 3.5000000000000000 |       3.5 | numeric          | double precision
(1 row)
```

A quoted literal starts as type `unknown` and takes the type its context needs. That is why `WHERE order_date > '2024-06-01'` works with no cast:

```sql
SELECT order_id, order_date FROM orders WHERE order_date > '2024-06-01' ORDER BY order_id;
```
```
 order_id | order_date
----------+------------
      110 | 2024-06-12
      111 | 2024-06-20
      112 | 2024-07-01
(3 rows)
```

But a value that is **already text** is not converted implicitly to a number:

```sql error
SELECT name FROM customers WHERE customer_id = '1'::text;
```
```
ERROR:  operator does not exist: integer = text
DETAIL:  No operator of that name accepts the given argument types.
HINT:  You might need to add explicit type casts.
```

`||` concatenation is an exception: it accepts any non-array type on one side as long as the other side is text:

```sql
SELECT 'order ' || 101 AS label, 'total: ' || 12.50 AS label2;
```
```
   label   |    label2
-----------+--------------
 order 101 | total: 12.50
(1 row)
```

BigQuery coerces `INT64` → `NUMERIC` → `BIGNUMERIC` → `FLOAT64`, and coerces string literals to dates and timestamps in comparisons. It never converts `STRING` columns to numbers, and `||` / `CONCAT` require strings, so `'order ' || 101` is an error there. Write `CONCAT('order ', CAST(101 AS STRING))`.

---

## 17. Common mistakes

| # | Mistake | What happens | Fix |
|---|---|---|---|
| 1 | `float` for money | `0.1 + 0.2 <> 0.3`; totals drift | `numeric` [PG], `NUMERIC` [BQ] |
| 2 | Expecting `7 / 2 = 3.5` in PostgreSQL | `3`: integer division | `7 / 2.0` or a cast |
| 3 | Expecting `7 / 2 = 3` in BigQuery | `3.5` | `DIV(7, 2)` |
| 4 | `int + int` overflowing | `integer out of range` | cast to `bigint` first |
| 5 | `timestamp` for event times | the offset is dropped silently | `timestamptz` [PG], `TIMESTAMP` [BQ] |
| 6 | Confusing PG `timestamp` with BQ `TIMESTAMP` | wrong zone handling | PG `timestamp` ≈ BQ `DATETIME` |
| 7 | `WHERE col = NULL` | never true; no rows | `IS NULL` |
| 8 | `ARRAY[1,2][1]` | syntax error | `(ARRAY[1,2])[1]` |
| 9 | Off-by-one between dialects | PG arrays are 1-based; BQ `OFFSET` is 0-based | `ORDINAL` in BQ for 1-based |
| 10 | `char(n)` | trailing spaces appear and vanish | `text` |
| 11 | Using `CAST` on dirty data | the whole query fails on one bad row | `SAFE_CAST` [BQ], `pg_input_is_valid` [PG] |
| 12 | `json` instead of `jsonb` | no indexing; duplicate keys kept | `jsonb` |
| 13 | `latitude, longitude` order in points | points land in the wrong place | `ST_MakePoint(lon, lat)` |

---

## 18. Exercises

1. **Types.** Use `pg_typeof` to find the types of `1`, `1.0`, `1e0`, `'1'`, `true`, `NULL`, `now()`, `current_date`, and `price * quantity` from a join of `products` and `order_items`.
2. **Money.** Sum `0.1` ten times as `numeric` and as `double precision` (use `generate_series(1, 10)`). Compare each total with `1`.
3. **Overflow.** Find the smallest expression with two `integer` operands that overflows. Fix it two ways.
4. **Time zones.** Show events 1 to 5 in `America/New_York` local time. Then group all events by their **Tokyo local date** and count them.
5. **Interval math.** For each customer, compute the age of their account on `2024-12-31` with `age()`, and the number of days with date subtraction.
6. **Three-valued logic.** Predict, then check, the result of `NULL AND false`, `NULL OR true`, `NOT NULL`, `NULL = NULL`, and `NULL IS DISTINCT FROM NULL`.
7. **Arrays.** For every product, return the first tag, the last tag (use `cardinality`), and whether the array is NULL, empty, or non-empty.
8. **Enum.** Create an enum `size` with `S`, `M`, `L`, `XL`. Sort `VALUES ('XL'), ('S'), ('L')` by it, then by text, and compare the orders.
9. **Ranges.** Using `daterange`, check whether the ranges `[2024-03-01, 2024-03-15)` and `[2024-03-15, 2024-03-31)` overlap. Then make the first inclusive and check again.
10. **Safe cast.** From `VALUES ('10'), ('ten'), ('3.7'), (''), (NULL)`, return the integer value or NULL for each, without errors.
11. **BigQuery.** Rewrite exercise 10 for BigQuery with `SAFE_CAST`, and explain why `'3.7'` behaves differently from PostgreSQL's `'3.7'::numeric::integer`.

---

## 19. Cheat sheet

```
INTEGERS    PG smallint/integer/bigint, overflow = ERROR    BQ INT64 only
DIVISION    PG 7/2 = 3 (truncates)        BQ 7/2 = 3.5, DIV(7,2) = 3
EXACT       PG numeric(p,s): round half away from zero    BQ NUMERIC (scale 9), BIGNUMERIC (scale 38)
FLOAT       PG real/double precision (round half even)    BQ FLOAT64   never for money
TEXT        PG text (use it), varchar(n) errors when too long, avoid char(n)   BQ STRING
            length() = characters, octet_length() [PG] / BYTE_LENGTH() [BQ] = bytes
BINARY      PG bytea '\x..', encode/decode, convert_to/from    BQ BYTES b'..', TO_BASE64, FROM_HEX
BOOLEAN     PG accepts 't','yes','on','1'    BQ TRUE/FALSE only
TIME        PG timestamptz = BQ TIMESTAMP (instant)    PG timestamp = BQ DATETIME (wall clock)
            ts AT TIME ZONE 'zone'    now() = start of transaction    date - date = integer days
NULL        unknown, not equal to anything; WHERE keeps TRUE only; use IS [NOT] NULL
            false AND NULL = false    true OR NULL = true    everything else with NULL -> NULL
ARRAYS      PG 1-based arr[1], (ARRAY[..])[i], slices [a:b], out of range -> NULL
            BQ arr[OFFSET(0)] / [ORDINAL(1)] / SAFE_OFFSET; no NULL elements
RECORDS     PG composite types, ROW(..)::t, (rec).field    BQ STRUCT(a AS x).x  (central in BQ)
JSON        PG jsonb (parsed, indexable) > json (exact text)    BQ JSON
RANGES      PG int4range/daterange/tstzrange: @> && * - upper() lower(); multiranges
            BQ RANGE<DATE|DATETIME|TIMESTAMP>, RANGE_CONTAINS, RANGE_OVERLAPS
PG EXTRAS   uuid (gen_random_uuid, uuidv7) enum domain inet/cidr xml
GEO         PostGIS geography/geometry [PG]   GEOGRAPHY [BQ]   points are (lon, lat)
CASTING     CAST(x AS t)   x::t [PG]   type 'literal' [PG]   SAFE_CAST [BQ]   pg_input_is_valid [PG]
            numeric -> integer ROUNDS in PG
COERCION    PG: int -> bigint -> numeric -> float; 'literal' is unknown until context; text never -> number
            BQ: INT64 -> NUMERIC -> BIGNUMERIC -> FLOAT64; string literals -> dates; no STRING -> number
```

---

### Sources

- PostgreSQL 19 documentation: Data Types (numeric, character, binary, date/time, boolean, enum, network, uuid, xml, json, arrays, composite, range and multirange), Type Conversion, `pg_input_is_valid`, UUID functions (`uuidv7`).
- PostGIS documentation: `geography` type, `ST_Distance`.
- BigQuery GoogleSQL reference: Data types, Conversion rules, `SAFE_CAST`, Range functions, Geography functions.
- All PostgreSQL outputs and error messages above were produced by running the examples on PostgreSQL 19.0 (PGlite 0.6.1).
