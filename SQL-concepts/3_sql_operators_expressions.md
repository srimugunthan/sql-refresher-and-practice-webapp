# SQL Operators & Expressions: A Hands-On Tutorial

Every PostgreSQL example here was run on **PostgreSQL 19.0** (PGlite 0.6.1) against the sample database in `seed/seed_postgres.sql`, and the outputs shown are real. BigQuery examples (marked **BigQuery**) were **not run**: they follow the GoogleSQL reference and were syntax-checked with SQLGlot. In result tables, `NULL` means SQL NULL.

**Contents**

1. The mental model
2. Arithmetic, comparison, and logical operators
3. `BETWEEN`, `IN`, `LIKE`
4. `ILIKE`, `SIMILAR TO`, and POSIX regular expressions (PostgreSQL)
5. Regular expressions in BigQuery (RE2)
6. `IS NULL`, `IS TRUE`, `IS DISTINCT FROM`
7. `CASE`, `COALESCE`, `NULLIF`, `GREATEST`, `LEAST`
8. `IF`, `IFNULL`, `COUNTIF` (BigQuery) and their PostgreSQL equivalents
9. Concatenation
10. Safe operations
11. Operator precedence
12. Common mistakes
13. Exercises
14. Cheat sheet

---

## 1. The mental model

An **expression** computes one value per row: `price * quantity`, `lower(email)`, `status = 'delivered'`. You can use expressions in `SELECT` (to compute columns), in `WHERE` (to filter), in `ORDER BY`, in `GROUP BY`, and almost anywhere else a value is allowed.

```
SELECT  name, price * 1.2 AS price_with_tax      ← expressions producing columns
FROM    products
WHERE   category = 'Home' AND price < 200        ← a boolean expression deciding which rows survive
```

Two rules explain most surprises:

1. **NULL propagates.** Almost every operator returns NULL if any input is NULL (chapter 2, section 8).
2. **A `WHERE` condition keeps a row only if it is TRUE.** FALSE and NULL both drop the row.

---

## 2. Arithmetic, comparison, and logical operators

```sql
SELECT 7 + 2 AS add, 7 - 2 AS sub, 7 * 2 AS mul, 7 / 2 AS int_div, 7 % 2 AS modulo,
       2 ^ 10 AS power, |/ 16 AS sqrt, @ -5 AS abs_value;
```
```
 add | sub | mul | int_div | modulo | power | sqrt | abs_value
-----+-----+-----+---------+--------+-------+------+-----------
   9 |   5 |  14 |       3 |      1 |  1024 |    4 |         5
(1 row)
```

`^` (power), `|/` (square root) and `@` (absolute value) are PostgreSQL-only. The portable spellings are `power(2, 10)`, `sqrt(16)` and `abs(-5)`, and BigQuery has only those (`POW`, `SQRT`, `ABS`).

Comparison operators are `=`, `<>` (or `!=`), `<`, `<=`, `>`, `>=`. They work on numbers, strings (by collation order), dates, and most other types:

```sql
SELECT name, price
FROM products
WHERE price >= 25.50 AND category <> 'Home'
ORDER BY price;
```
```
      name      |  price
----------------+---------
 Wireless Mouse |   25.50
 USB-C Hub      |   45.00
 Laptop Pro 14  | 1299.00
(3 rows)
```

Logical operators combine booleans: `AND`, `OR`, `NOT`.

```sql
SELECT order_id, status, order_date
FROM orders
WHERE (status = 'shipped' OR status = 'pending')
  AND NOT order_date < '2024-06-01'
ORDER BY order_id;
```
```
 order_id | status  | order_date
----------+---------+------------
      109 | pending | 2024-06-01
      112 | pending | 2024-07-01
(2 rows)
```

SQL does **not** promise left-to-right short-circuit evaluation. The planner may evaluate the parts of `a AND b` in any order. Never rely on `x <> 0 AND 10 / x > 1` to prevent a division by zero. Use `CASE` (section 7) or `NULLIF` (section 10), which do guarantee order.

---

## 3. `BETWEEN`, `IN`, `LIKE`

### 3.1 `BETWEEN` is inclusive on both ends

```sql
SELECT order_id, order_date
FROM orders
WHERE order_date BETWEEN '2024-04-02' AND '2024-04-22'
ORDER BY order_id;
```
```
 order_id | order_date
----------+------------
      104 | 2024-04-02
      105 | 2024-04-10
      106 | 2024-04-22
(3 rows)
```

Both boundary days (orders 104 and 106) are included. With **timestamps** this is a trap: `BETWEEN '2024-05-18' AND '2024-05-19'` means up to `2024-05-19 00:00:00` exactly, so it includes one instant of the next day and misses the rest of it. Use a half-open range instead:

```sql
SELECT count(*) FILTER (WHERE event_time BETWEEN '2024-05-18' AND '2024-05-19') AS with_between,
       count(*) FILTER (WHERE event_time >= '2024-05-18' AND event_time < '2024-05-19') AS half_open
FROM events;
```
```
 with_between | half_open
--------------+-----------
            9 |         9
(1 row)
```

The two counts agree here only because no event happened at exactly midnight. Half-open ranges are correct whatever the data.

`BETWEEN 10 AND 1` matches nothing, because it means `x >= 10 AND x <= 1`. PostgreSQL's `BETWEEN SYMMETRIC` swaps the bounds if needed.

### 3.2 `IN`

`x IN (a, b, c)` is shorthand for `x = a OR x = b OR x = c`:

```sql
SELECT name, city FROM customers WHERE city IN ('London', 'Tokyo', 'Lagos') ORDER BY name;
```
```
     name     |  city
--------------+--------
 Ben Carter   | London
 Emeka Obi    | Lagos
 George Smith | London
 Hana Sato    | Tokyo
(4 rows)
```

`NOT IN` with a NULL in the list returns no rows, because `x <> NULL` is unknown. This is the single most famous SQL trap, and chapter 6 shows it with a subquery:

```sql
SELECT count(*) AS not_in_with_null FROM customers WHERE customer_id NOT IN (1, 2, NULL);
```
```
 not_in_with_null
------------------
                0
(1 row)
```

### 3.3 `LIKE`

`LIKE` matches a whole string against a pattern. `%` means any sequence of characters (including none) and `_` means exactly one character:

```sql
SELECT name FROM products WHERE name LIKE '%Desk%';
SELECT name FROM customers WHERE name LIKE '_e%';
```
```
     name
---------------
 Desk Lamp
 Standing Desk
(2 rows)

     name
--------------
 Ben Carter
 George Smith
(2 rows)
```

To match a literal `%` or `_`, escape it. The default escape character is a backslash:

```sql
SELECT v, v LIKE '100\%%' AS starts_with_100_percent
FROM (VALUES ('100% cotton'), ('1000 units')) AS t(v);
```
```
      v      | starts_with_100_percent
-------------+-------------------------
 100% cotton | t
 1000 units  | f
(2 rows)
```

`LIKE` is case-sensitive in both databases. A pattern with a leading `%` cannot use an ordinary B-tree index (chapter 16).

---

## 4. `ILIKE`, `SIMILAR TO`, and POSIX regular expressions (PostgreSQL)

`ILIKE` is a case-insensitive `LIKE`. PostgreSQL also writes `LIKE` as `~~` and `ILIKE` as `~~*`, which you may see in query plans:

```sql
SELECT name FROM customers WHERE name ILIKE '%CHEN%';
```
```
   name
----------
 Chen Wei
(1 row)
```

`SIMILAR TO` is the SQL standard's hybrid of `LIKE` and regular expressions. It is rarely used, and POSIX regexes are clearer:

```sql
SELECT name FROM products WHERE name SIMILAR TO '%(Lamp|Chair)%';
```
```
     name
--------------
 Desk Lamp
 Office Chair
(2 rows)
```

**POSIX regular expressions** use four operators:

| Operator | Meaning |
|---|---|
| `~` | matches, case-sensitive |
| `~*` | matches, case-insensitive |
| `!~` | does not match |
| `!~*` | does not match, case-insensitive |

Unlike `LIKE`, a regex matches **anywhere** in the string unless you anchor it with `^` and `$`:

```sql
SELECT email, email ~ '^[a-z]+@example\.com$' AS valid_example_email
FROM customers WHERE customer_id IN (1, 4, 5);
```
```
       email       | valid_example_email
-------------------+---------------------
 asha@example.com  | t
 NULL              | NULL
 emeka@example.com | t
(3 rows)
```

The regex functions extract and replace text:

```sql
SELECT regexp_replace('Order #108 shipped', '[0-9]+', 'N') AS replaced,
       substring('Order #108 shipped' from '#([0-9]+)') AS first_group,
       regexp_substr('Gel Pens (10)', '[0-9]+') AS first_match,
       regexp_count('a1b22c333', '[0-9]+') AS n_matches,
       regexp_like('USB-C Hub', 'usb', 'i') AS like_ci;
```
```
     replaced     | first_group | first_match | n_matches | like_ci
------------------+-------------+-------------+-----------+---------
 Order #N shipped | 108         | 10          |         3 | t
(1 row)
```

`regexp_replace` replaces only the **first** match unless you pass the flag `'g'`:

```sql
SELECT regexp_replace('2024-05-18', '-', '/') AS first_only,
       regexp_replace('2024-05-18', '-', '/', 'g') AS all_matches;
```
```
 first_only | all_matches
------------+-------------
 2024/05-18 | 2024/05/18
(1 row)
```

---

## 5. Regular expressions in BigQuery (RE2)

BigQuery has no `~` operators. It uses functions built on Google's **RE2** engine. RE2 guarantees linear-time matching, but it has **no backreferences** (`\1` inside a pattern) and **no lookaround** (`(?=...)`, `(?<!...)`):

```bigquery
SELECT email,
       REGEXP_CONTAINS(email, r'^[a-z]+@example\.com$') AS valid_example_email,
       REGEXP_EXTRACT(email, r'^([^@]+)@') AS local_part,
       REGEXP_REPLACE(email, r'@.*$', '@redacted') AS redacted
FROM shop.customers
WHERE customer_id IN (1, 4, 5);
```

Differences to remember:

- `REGEXP_CONTAINS` is a **partial** match, like PostgreSQL's `~`. Anchor with `^...$` for a full match.
- `REGEXP_EXTRACT` returns the first capturing group if the pattern has one, otherwise the whole match. `REGEXP_EXTRACT_ALL` returns an array.
- `REGEXP_REPLACE` replaces **all** matches by default, the opposite of PostgreSQL without `'g'`.
- Use raw strings `r'...'` so that backslashes reach the regex engine unchanged.
- For case-insensitive matching, start the pattern with `(?i)`. PostgreSQL's ARE syntax accepts the embedded option `(?i)` too.

---

## 6. `IS NULL`, `IS TRUE`, `IS DISTINCT FROM`

`IS` predicates never return NULL. They always answer true or false, which makes them safe in `WHERE`:

```sql
SELECT v,
       v IS NULL AS is_null,
       v IS TRUE AS is_true,
       v IS NOT FALSE AS is_not_false,
       v IS UNKNOWN AS is_unknown
FROM (VALUES (true), (false), (NULL::boolean)) AS t(v);
```
```
  v   | is_null | is_true | is_not_false | is_unknown
------+---------+---------+--------------+------------
 t    | f       | t       | t            | f
 f    | f       | f       | f            | f
 NULL | t       | f       | t            | t
(3 rows)
```

`IS DISTINCT FROM` is `<>` that treats NULL as an ordinary value. Use it whenever either side might be NULL, for example when detecting changed values:

```sql
SELECT a, b, a <> b AS not_equal, a IS DISTINCT FROM b AS distinct_from,
       a IS NOT DISTINCT FROM b AS null_safe_equal
FROM (VALUES (1, 1), (1, 2), (1, NULL), (NULL, NULL)) AS t(a, b);
```
```
  a   |  b   | not_equal | distinct_from | null_safe_equal
------+------+-----------+---------------+-----------------
    1 |    1 | f         | f             | t
    1 |    2 | t         | t             | f
    1 | NULL | NULL      | t             | f
 NULL | NULL | NULL      | f             | t
(4 rows)
```

BigQuery supports `IS DISTINCT FROM` and `IS NOT DISTINCT FROM` with the same meaning:

```bigquery
SELECT name FROM shop.customers WHERE city IS DISTINCT FROM 'London';
```

That query also returns Fatima (city NULL), which `city <> 'London'` would drop.

---

## 7. `CASE`, `COALESCE`, `NULLIF`, `GREATEST`, `LEAST`

### 7.1 `CASE`

The **searched** form tests conditions in order. The first true branch wins, and with no `ELSE` the result is NULL:

```sql
SELECT name, price,
       CASE WHEN price >= 400 THEN 'premium'
            WHEN price >= 30  THEN 'mid'
            ELSE 'budget' END AS tier
FROM products ORDER BY price DESC;
```
```
      name      |  price  |  tier
----------------+---------+---------
 Laptop Pro 14  | 1299.00 | premium
 Standing Desk  |  499.00 | premium
 Office Chair   |  189.99 | mid
 USB-C Hub      |   45.00 | mid
 Desk Lamp      |   32.00 | mid
 Wireless Mouse |   25.50 | budget
 Gel Pens (10)  |    8.20 | budget
 Notebook A5    |    4.75 | budget
(8 rows)
```

The **simple** form compares one expression with values:

```sql
SELECT order_id, status,
       CASE status WHEN 'delivered' THEN 'done'
                   WHEN 'cancelled' THEN 'done'
                   ELSE 'open' END AS lifecycle
FROM orders WHERE order_id BETWEEN 104 AND 109 ORDER BY order_id;
```
```
 order_id |  status   | lifecycle
----------+-----------+-----------
      104 | shipped   | open
      105 | cancelled | done
      106 | delivered | done
      107 | delivered | done
      108 | shipped   | open
      109 | pending   | open
(6 rows)
```

The simple form uses `=`, so `CASE x WHEN NULL THEN ...` never matches. Write `CASE WHEN x IS NULL THEN ...` instead.

All branches must have compatible types. `CASE` evaluates only the branch it chooses, which makes it the safe way to guard an operation:

```sql
SELECT x, CASE WHEN x = 0 THEN NULL ELSE 10 / x END AS guarded
FROM (VALUES (5), (0)) AS t(x);
```
```
 x | guarded
---+---------
 5 |       2
 0 |    NULL
(2 rows)
```

### 7.2 `COALESCE` and `NULLIF`

`COALESCE(a, b, ...)` returns the first non-NULL argument. `NULLIF(a, b)` returns NULL if `a = b`, and otherwise returns `a`. They are opposites, and they often appear together:

```sql
SELECT name, email, COALESCE(email, 'no email') AS email_or_note,
       COALESCE(city, country) AS where_from
FROM customers WHERE customer_id IN (1, 4, 6);
```
```
    name     |       email        |   email_or_note    | where_from
-------------+--------------------+--------------------+------------
 Asha Rao    | asha@example.com   | asha@example.com   | Bengaluru
 Diana Lopez | NULL               | no email           | Madrid
 Fatima Khan | fatima@example.com | fatima@example.com | UK
(3 rows)
```

```sql
SELECT v, NULLIF(v, '') AS empty_as_null, COALESCE(NULLIF(v, ''), 'unknown') AS cleaned
FROM (VALUES ('London'), (''), (NULL)) AS t(v);
```
```
   v    | empty_as_null | cleaned
--------+---------------+---------
 London | London        | London
        | NULL          | unknown
 NULL   | NULL          | unknown
(3 rows)
```

### 7.3 `GREATEST` and `LEAST`: NULL handling differs

```sql
SELECT GREATEST(3, 7, 5) AS greatest, LEAST(3, 7, 5) AS least,
       GREATEST(3, NULL, 5) AS greatest_with_null, LEAST(NULL, NULL) AS all_null;
```
```
 greatest | least | greatest_with_null | all_null
----------+-------+--------------------+----------
        7 |     3 |                  5 | NULL
(1 row)
```

PostgreSQL's `GREATEST` / `LEAST` **ignore NULLs**: they return NULL only if every argument is NULL. BigQuery's (and the SQL standard's) **return NULL if any argument is NULL**:

```bigquery
SELECT GREATEST(3, NULL, 5) AS greatest_with_null;  -- NULL in BigQuery
```

The same query can therefore give different answers on the two databases. To make BigQuery ignore NULLs, wrap the arguments: `GREATEST(COALESCE(a, b), COALESCE(b, a))`.

---

## 8. `IF`, `IFNULL`, `COUNTIF` (BigQuery) and their PostgreSQL equivalents

BigQuery has shortcuts that PostgreSQL spells with standard SQL:

| BigQuery | PostgreSQL |
|---|---|
| `IF(cond, a, b)` | `CASE WHEN cond THEN a ELSE b END` |
| `IFNULL(x, d)` | `COALESCE(x, d)` |
| `COUNTIF(cond)` | `count(*) FILTER (WHERE cond)` |
| `NULLIF(x, y)`, `COALESCE` | the same |

```bigquery
SELECT IF(price >= 100, 'expensive', 'cheap') AS label, IFNULL(tags[SAFE_OFFSET(0)], 'untagged') AS first_tag
FROM shop.products;

SELECT COUNTIF(status = 'delivered') AS delivered, COUNTIF(status = 'pending') AS pending
FROM shop.orders;
```

The PostgreSQL equivalents:

```sql
SELECT name, CASE WHEN price >= 100 THEN 'expensive' ELSE 'cheap' END AS label,
       COALESCE(tags[1], 'untagged') AS first_tag
FROM products ORDER BY product_id;
```
```
      name      |   label   | first_tag
----------------+-----------+-----------
 Laptop Pro 14  | expensive | computer
 Wireless Mouse | cheap     | accessory
 USB-C Hub      | cheap     | accessory
 Desk Lamp      | cheap     | lighting
 Office Chair   | expensive | furniture
 Notebook A5    | cheap     | paper
 Gel Pens (10)  | cheap     | untagged
 Standing Desk  | expensive | untagged
(8 rows)
```

```sql
SELECT count(*) FILTER (WHERE status = 'delivered') AS delivered,
       count(*) FILTER (WHERE status = 'pending') AS pending
FROM orders;
```
```
 delivered | pending
-----------+---------
         7 |       2
(1 row)
```

Chapter 7 covers `FILTER` and `COUNTIF` in more depth.

---

## 9. Concatenation

`||` concatenates in both databases, and it returns NULL if either side is NULL. The `CONCAT` function is where the dialects disagree:

```sql
SELECT 'a' || NULL AS pipe_null,
       concat('a', NULL, 'b') AS concat_skips_null,
       concat_ws(', ', 'London', NULL, 'UK') AS concat_ws_skips_null;
```
```
 pipe_null | concat_skips_null | concat_ws_skips_null
-----------+-------------------+----------------------
 NULL      | ab                | London, UK
(1 row)
```

In PostgreSQL, **`concat()` treats NULL as an empty string**. In BigQuery, **`CONCAT` returns NULL if any argument is NULL**, just like `||`:

```bigquery
SELECT CONCAT('a', NULL, 'b') AS concat_null,                     -- NULL in BigQuery
       CONCAT('a', IFNULL(NULL, ''), 'b') AS concat_fixed,
       ARRAY_TO_STRING(['London', NULL, 'UK'], ', ') AS skip_nulls;  -- NULL elements are skipped
```

A practical example builds a display label with optional parts:

```sql
SELECT name || COALESCE(' (' || city || ')', '') AS label
FROM customers WHERE customer_id IN (1, 6);
```
```
        label
----------------------
 Asha Rao (Bengaluru)
 Fatima Khan
(2 rows)
```

Fatima has no city, so `' (' || city || ')'` is NULL, and `COALESCE` replaces the whole fragment with `''`.

---

## 10. Safe operations

Errors such as division by zero stop the whole query. BigQuery has dedicated safe functions:

```bigquery
SELECT SAFE_DIVIDE(10, 0) AS safe_div,          -- NULL instead of an error
       SAFE.LOG(-1, 10) AS safe_log,            -- the SAFE. prefix works on most functions
       SAFE.PARSE_DATE('%Y-%m-%d', '2024-13-45') AS bad_date,
       SAFE_CAST('abc' AS INT64) AS bad_cast;
```

PostgreSQL has no `SAFE.` prefix. The standard pattern for division is `NULLIF` on the denominator:

```sql error
SELECT 10 / 0;
```
```
ERROR:  division by zero
```

```sql
SELECT 10 / NULLIF(0, 0) AS safe_div, round(100.0 * 3 / NULLIF(4, 0), 1) AS pct;
```
```
 safe_div | pct
----------+------
     NULL | 75.0
(1 row)
```

A real case is the average item price per order, where a guard protects against zero quantities:

```sql
SELECT order_id, sum(quantity * unit_price) / NULLIF(sum(quantity), 0) AS avg_unit_price
FROM order_items GROUP BY order_id ORDER BY order_id LIMIT 3;
```
```
 order_id |    avg_unit_price
----------+----------------------
      101 | 662.2500000000000000
      102 |   6.1300000000000000
      103 |  45.0000000000000000
(3 rows)
```

For bad input text, test with `pg_input_is_valid` (chapter 2). For anything else, wrap the logic in a PL/pgSQL function with an exception handler (chapter 14).

---

## 11. Operator precedence

From tightest to loosest (PostgreSQL, simplified):

```
.  ::  [ ]           member access, cast, subscript
unary -              negation
^                    exponent
* / %                multiplication, division, modulo
+ -                  addition, subtraction
(other operators)    ||, ~, @>, ->> ...
BETWEEN IN LIKE ILIKE SIMILAR
< > = <= >= <>       comparison
IS ISNULL NOTNULL
NOT
AND
OR
```

The trap everyone hits is that **`AND` binds tighter than `OR`**:

```sql
SELECT order_id, status, customer_id FROM orders
WHERE status = 'pending' OR status = 'shipped' AND customer_id = 1
ORDER BY order_id;
```
```
 order_id | status  | customer_id
----------+---------+-------------
      108 | shipped |           1
      109 | pending |           6
      112 | pending |           2
(3 rows)
```

That query read as `pending OR (shipped AND customer 1)`, so pending orders from any customer came back. Parentheses say what was meant:

```sql
SELECT order_id, status, customer_id FROM orders
WHERE (status = 'pending' OR status = 'shipped') AND customer_id = 1
ORDER BY order_id;
```
```
 order_id | status  | customer_id
----------+---------+-------------
      108 | shipped |           1
(1 row)
```

Two PostgreSQL quirks:

```sql
SELECT -2 ^ 2 AS neg_then_square, -(2 ^ 2) AS square_then_neg, 2 ^ 3 ^ 2 AS left_assoc;
```
```
 neg_then_square | square_then_neg | left_assoc
-----------------+-----------------+------------
               4 |              -4 |         64
(1 row)
```

Unary minus binds tighter than `^`, and `^` is **left**-associative in PostgreSQL (`(2^3)^2 = 64`), unlike mathematics. `::` binds tightest of all, so `-1::text` casts `1` first and then fails to negate text:

```sql error
SELECT -1::text;
```
```
ERROR:  operator does not exist: - text
DETAIL:  No operator of that name accepts the given argument type.
HINT:  You might need to add an explicit type cast.
```

When in doubt, add parentheses. They cost nothing.

---

## 12. Common mistakes

| # | Mistake | What happens | Fix |
|---|---|---|---|
| 1 | `a OR b AND c` | parsed as `a OR (b AND c)` | parenthesise |
| 2 | `BETWEEN` on timestamps with date bounds | the end day is mostly excluded | `>= start AND < next_day` |
| 3 | `NOT IN (..., NULL)` | no rows | `NOT EXISTS`, or filter the NULLs |
| 4 | `col = NULL` / `CASE col WHEN NULL` | never true | `IS NULL`, searched `CASE` |
| 5 | `col <> 'x'` to find non-matching rows | NULL rows silently dropped | `IS DISTINCT FROM 'x'` |
| 6 | Relying on `AND` short-circuit to avoid errors | the planner may reorder | `CASE` or `NULLIF` |
| 7 | Assuming `GREATEST` ignores NULL in BigQuery | NULL result | `COALESCE` the arguments |
| 8 | Assuming `CONCAT` skips NULL in BigQuery | NULL result | `IFNULL(x, '')` per argument |
| 9 | `regexp_replace` without `'g'` in PostgreSQL | only the first match replaced | add `'g'` |
| 10 | Unanchored regex used for validation | partial matches pass | `^...$` |
| 11 | Backreferences or lookahead in BigQuery regex | RE2 rejects the pattern | restructure, or several `REGEXP_*` calls |
| 12 | Unescaped `_` in `LIKE 'user_%'` | `_` matches any character | `LIKE 'user\_%'` |

---

## 13. Exercises

1. **Arithmetic.** For every order item, compute the line total, the line total with 18% tax, and the tax rounded to 2 decimal places.
2. **Ranges.** List orders placed in April 2024 using a half-open date range, then with `BETWEEN`, then with `date_trunc('month', order_date) = '2024-04-01'`. Which can use an index on `order_date`?
3. **Patterns.** Find products whose name contains a digit, three ways: `LIKE` (is it possible?), `SIMILAR TO`, and `~`.
4. **Regex extraction.** From the string `'INV-2024-00042'`, extract the year and the number as integers with `substring(... from ...)`, then with `regexp_substr`.
5. **NULL-safe comparison.** Write a query that lists customers whose `city` differs from `'London'`, including those with unknown city, without using `OR`.
6. **CASE.** Label each employee `junior` (< 100k), `mid` (< 160k) or `senior`, and count how many are in each label.
7. **COALESCE/NULLIF.** Given `VALUES (' '), (''), (NULL), ('x')`, return `'missing'` for NULL, empty, or whitespace-only values.
8. **Dialect difference.** Predict the result of `GREATEST(1, NULL)` and `CONCAT('a', NULL)` in both databases, then check the PostgreSQL ones.
9. **Safe division.** Compute the percentage of each order's value that comes from Electronics. Orders with no Electronics should show 0, not NULL, and there must be no division errors.
10. **Precedence.** Predict `2 + 3 * 4 ^ 2`, `-3 ^ 2`, and `true OR false AND false` in PostgreSQL, then check.

---

## 14. Cheat sheet

```
ARITHMETIC   + - * / %    PG extras: ^ power, |/ sqrt, @ abs    portable: POWER SQRT ABS
COMPARISON   = <> != < <= > >=    works on numbers, text (collation), dates
LOGIC        NOT > AND > OR (precedence)    no guaranteed short-circuit -> use CASE
BETWEEN      inclusive both ends; timestamps -> use >= a AND < b
IN           x IN (a, b)    NOT IN + NULL in list -> no rows
LIKE         % any run, _ one char, \ escape    case-sensitive    ILIKE [PG] for case-insensitive
REGEX PG     ~ ~* !~ !~*  (partial match)  regexp_replace(s, p, r, 'g')  substring(s from p)
             regexp_substr regexp_count regexp_like regexp_matches
REGEX BQ     REGEXP_CONTAINS (partial) REGEXP_EXTRACT(_ALL) REGEXP_REPLACE (all matches)
             RE2: no backrefs, no lookaround; r'raw' strings; (?i) for case-insensitive
IS           IS [NOT] NULL | TRUE | FALSE | UNKNOWN    never returns NULL
NULL-SAFE    a IS [NOT] DISTINCT FROM b    (both dialects)
CASE         CASE WHEN c THEN a ... ELSE z END    first true wins; no ELSE -> NULL
             CASE x WHEN v THEN ... (uses =, never matches NULL)
COALESCE     first non-NULL    NULLIF(a, b) -> NULL when a = b
GREATEST     PG ignores NULLs    BQ returns NULL if any arg is NULL
BQ SHORTCUTS IF(c, a, b) = CASE    IFNULL = COALESCE    COUNTIF(c) = count(*) FILTER (WHERE c)
CONCAT       || -> NULL if any NULL (both)    PG concat()/concat_ws() skip NULL    BQ CONCAT -> NULL
SAFE         BQ SAFE_DIVIDE, SAFE.FUNC(), SAFE_CAST    PG: x / NULLIF(y, 0), pg_input_is_valid
PRECEDENCE   :: [] . > unary - > ^ > * / % > + - > other ops > LIKE/IN/BETWEEN > comparison > IS > NOT > AND > OR
             PG: -2^2 = 4, 2^3^2 = 64 (left-assoc)    when unsure: parentheses
```

---

### Sources

- PostgreSQL 19 documentation: Operator Precedence, Comparison Functions and Operators, Pattern Matching (`LIKE`, `SIMILAR TO`, POSIX regular expressions), Conditional Expressions (`CASE`, `COALESCE`, `NULLIF`, `GREATEST`, `LEAST`), String Functions.
- BigQuery GoogleSQL reference: Operators, Conditional expressions, String functions (`REGEXP_*`, `CONCAT`), Mathematical functions (`SAFE_DIVIDE`), `SAFE.` prefix; RE2 syntax.
- All PostgreSQL outputs and error messages above were produced by running the examples on PostgreSQL 19.0 (PGlite 0.6.1).
