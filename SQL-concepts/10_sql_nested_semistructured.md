# SQL Nested & Semi-structured Data: A Hands-On Tutorial

Every PostgreSQL example here was run on **PostgreSQL 19.0** (PGlite 0.6.1) against the sample database in `seed/seed_postgres.sql`, and the outputs shown are real. BigQuery examples (marked **BigQuery**) were **not run**: they follow the GoogleSQL reference and were syntax-checked with SQLGlot. In result tables, `NULL` means SQL NULL.

**Contents**

1. The mental model
2. Arrays in PostgreSQL
3. Arrays in BigQuery
4. Nested and repeated records: `ARRAY<STRUCT<...>>`
5. Array slicing helpers: `ARRAY_FIRST`, `ARRAY_LAST`, `ARRAY_SLICE`
6. JSON operators in PostgreSQL
7. JSONPath and modifying `jsonb`
8. SQL/JSON: `JSON_TABLE`, `JSON_QUERY`, `JSON_VALUE`, `IS JSON` (PostgreSQL)
9. JSON in BigQuery
10. Common mistakes
11. Exercises
12. Cheat sheet

---

## 1. The mental model

A relational table is **flat**: one value per cell. Real data is often **nested**: an order holds a list of items, and an event carries a bag of properties. There are three ways to store nested data:

```
 normalised (two tables)          array column                    JSON column
 orders      order_items          products.tags                   events.props
 ┌─────┐     ┌─────┬──────┐       ┌───────────┬────────────────┐  ┌──────────────────────────────┐
 │ 101 │──┬──│ 101 │ 1    │       │ USB-C Hub │ {accessory,usb}│  │ {"device": "mobile",         │
 └─────┘  └──│ 101 │ 2    │       └───────────┴────────────────┘  │  "product_id": 3}            │
             └─────┴──────┘                                       └──────────────────────────────┘
 joins, constraints, indexes      one type, ordered, compact      flexible schema, any shape
```

Two operations cover most work with nested data:

- **Flatten** (unnest): turn the elements of an array, or the keys of a JSON document, into rows, so normal SQL can filter, join and aggregate them.
- **Nest** (aggregate): turn rows back into an array or a JSON document with `array_agg`, `jsonb_agg`, `ARRAY_AGG`, `ARRAY(SELECT ...)`.

PostgreSQL is mainly normalised, with arrays and `jsonb` used as tools. In BigQuery, nested and repeated fields are the **recommended** design for one-to-many data, because they avoid joins on huge tables.

---

## 2. Arrays in PostgreSQL

### 2.1 Unnesting and nesting

`unnest` turns an array into rows. `WITH ORDINALITY` adds each element's 1-based position:

```sql
SELECT p.name, t.tag, t.pos
FROM products AS p
CROSS JOIN LATERAL unnest(p.tags) WITH ORDINALITY AS t(tag, pos)
WHERE p.product_id IN (1, 3)
ORDER BY p.name, t.pos;
```
```
     name      |    tag    | pos
---------------+-----------+-----
 Laptop Pro 14 | computer  |   1
 Laptop Pro 14 | portable  |   2
 USB-C Hub     | accessory |   1
 USB-C Hub     | usb       |   2
(4 rows)
```

`array_agg` is the inverse: it collects rows into an array. Unnest, change, and re-aggregate is the general way to transform arrays:

```sql
SELECT p.name, array_agg(upper(t.tag) ORDER BY t.tag) AS upper_tags
FROM products AS p
CROSS JOIN LATERAL unnest(p.tags) AS t(tag)
GROUP BY p.name ORDER BY p.name LIMIT 3;
```
```
     name      |     upper_tags
---------------+---------------------
 Desk Lamp     | {LIGHTING}
 Laptop Pro 14 | {COMPUTER,PORTABLE}
 Notebook A5   | {PAPER}
(3 rows)
```

The `ARRAY(subquery)` constructor nests the result of a subquery for each row:

```sql
SELECT c.name, ARRAY(SELECT o.order_id FROM orders AS o WHERE o.customer_id = c.customer_id ORDER BY o.order_id) AS order_ids
FROM customers AS c WHERE c.customer_id IN (1, 7);
```
```
     name     |   order_ids
--------------+---------------
 Asha Rao     | {101,103,108}
 George Smith | {}
(2 rows)
```

### 2.2 Searching arrays

| Operator / function | Meaning |
|---|---|
| `x = ANY(arr)` | `arr` contains element `x` |
| `arr @> ARRAY[..]` | `arr` contains all of these |
| `arr <@ ARRAY[..]` | `arr` is contained in these |
| `arr && ARRAY[..]` | they overlap (share at least one element) |
| `array_position(arr, x)` | first position of `x`, or NULL |

```sql
SELECT name, tags,
       'accessory' = ANY(tags) AS is_accessory,
       tags @> ARRAY['accessory', 'usb'] AS has_both,
       tags && ARRAY['usb', 'paper'] AS has_either,
       array_position(tags, 'usb') AS usb_pos
FROM products WHERE product_id IN (2, 3, 6);
```
```
      name      |      tags       | is_accessory | has_both | has_either | usb_pos
----------------+-----------------+--------------+----------+------------+---------
 Wireless Mouse | {accessory}     | t            | f        | f          |    NULL
 USB-C Hub      | {accessory,usb} | t            | t        | t          |       2
 Notebook A5    | {paper}         | f            | f        | t          |    NULL
(3 rows)
```

`@>`, `<@` and `&&` can use a **GIN index** on the array column (chapter 16), which makes tag searches fast on large tables.

### 2.3 Modifying arrays

```sql
SELECT array_append(ARRAY['a', 'b'], 'c') AS appended,
       array_prepend('z', ARRAY['a']) AS prepended,
       ARRAY['a', 'b'] || ARRAY['c', 'd'] AS concatenated,
       array_remove(ARRAY['a', 'b', 'a'], 'a') AS removed,
       array_replace(ARRAY[1, 2, 1], 1, 9) AS replaced,
       array_sort(ARRAY[3, 1, 2]) AS sorted,
       array_reverse(ARRAY[1, 2, 3]) AS reversed,
       trim_array(ARRAY[1, 2, 3, 4], 2) AS trimmed;
```
```
 appended | prepended | concatenated | removed | replaced | sorted  | reversed | trimmed
----------+-----------+--------------+---------+----------+---------+----------+---------
 {a,b,c}  | {z,a}     | {a,b,c,d}    | {b}     | {9,2,9}  | {1,2,3} | {3,2,1}  | {1,2}
(1 row)
```

`array_sort` and `array_reverse` arrived in PostgreSQL 18. Before that, you had to unnest, sort and re-aggregate.

Multidimensional arrays exist (`int[][]`), but they must be rectangular and are rarely the right tool. Use JSON or a child table for ragged nesting.

---

## 3. Arrays in BigQuery

BigQuery arrays are called **repeated fields** when they are stored in a table. Remember from chapter 2: no NULL elements, and `OFFSET` (0-based) or `ORDINAL` (1-based) access.

```bigquery
-- flatten: one row per tag, with its 0-based position
SELECT p.name, tag, pos
FROM shop.products AS p, UNNEST(p.tags) AS tag WITH OFFSET AS pos
WHERE p.product_id IN (1, 3)
ORDER BY p.name, pos;

-- membership test, without flattening
SELECT name FROM shop.products WHERE 'accessory' IN UNNEST(tags);

-- transform an array per row with ARRAY(SELECT ... FROM UNNEST(...))
SELECT name, ARRAY(SELECT UPPER(t) FROM UNNEST(tags) AS t ORDER BY t) AS upper_tags
FROM shop.products;

-- does the array contain both values?
SELECT name FROM shop.products
WHERE (SELECT COUNT(DISTINCT t) FROM UNNEST(tags) AS t WHERE t IN ('accessory', 'usb')) = 2;
```

`ARRAY(SELECT ... FROM UNNEST(arr))` is BigQuery's general array transformer. It is a correlated subquery that runs per row, without flattening the outer query. Other useful functions are `ARRAY_LENGTH`, `ARRAY_CONCAT`, `ARRAY_TO_STRING`, `ARRAY_REVERSE`, and `ARRAY_INCLUDES` / `ARRAY_INCLUDES_ANY` / `ARRAY_INCLUDES_ALL`.

The same "transform per row" pattern in PostgreSQL is `ARRAY(SELECT ... FROM unnest(arr) ...)`:

```sql
SELECT name, ARRAY(SELECT upper(t) FROM unnest(tags) AS t ORDER BY t) AS upper_tags
FROM products WHERE product_id IN (1, 3, 8);
```
```
     name      |     upper_tags
---------------+---------------------
 Laptop Pro 14 | {COMPUTER,PORTABLE}
 USB-C Hub     | {ACCESSORY,USB}
 Standing Desk | {}
(3 rows)
```

The NULL array of product 8 unnests to zero rows, so the result is an **empty** array, not NULL.

---

## 4. Nested and repeated records: `ARRAY<STRUCT<...>>`

In BigQuery, the idiomatic way to store orders is **one row per order**, with the items nested inside it:

```bigquery
CREATE OR REPLACE TABLE shop.orders_nested AS
SELECT o.order_id, o.customer_id, o.order_date, o.status,
       ARRAY_AGG(STRUCT(oi.product_id, p.name AS product, oi.quantity, oi.unit_price)
                 ORDER BY oi.product_id) AS items
FROM shop.orders AS o
JOIN shop.order_items AS oi USING (order_id)
JOIN shop.products AS p USING (product_id)
GROUP BY o.order_id, o.customer_id, o.order_date, o.status;

-- order totals: no join needed, the items are inside the row
SELECT order_id,
       (SELECT SUM(i.quantity * i.unit_price) FROM UNNEST(items) AS i) AS total,
       ARRAY_LENGTH(items) AS n_lines
FROM shop.orders_nested;

-- flatten when you need item-level rows
SELECT o.order_id, i.product, i.quantity
FROM shop.orders_nested AS o, UNNEST(o.items) AS i
WHERE i.quantity > 1;
```

Why this design suits BigQuery:

- Each order's items are stored together, so the "join" is free.
- Columnar storage reads only the nested fields a query uses.
- Aggregating per order needs no shuffle.

The trade-offs: updating one item rewrites the row, and queries need `UNNEST` to reach the items. Chapter 13 discusses when to denormalise.

PostgreSQL can mimic this with an array of a composite type, or more often with `jsonb_agg`:

```sql
CREATE TYPE order_line AS (product_id int, product text, quantity int, unit_price numeric);

CREATE TEMP TABLE orders_nested AS
SELECT o.order_id, o.customer_id,
       array_agg(ROW(oi.product_id, p.name, oi.quantity, oi.unit_price)::order_line ORDER BY oi.product_id) AS items
FROM orders AS o
JOIN order_items AS oi USING (order_id)
JOIN products AS p USING (product_id)
GROUP BY o.order_id, o.customer_id;

SELECT o.order_id, i.product, i.quantity, i.quantity * i.unit_price AS line_total
FROM orders_nested AS o, unnest(o.items) AS i
WHERE o.order_id IN (101, 104)
ORDER BY o.order_id, i.product;
```
```
 order_id |    product     | quantity | line_total
----------+----------------+----------+------------
      101 | Laptop Pro 14  |        1 |    1299.00
      101 | Wireless Mouse |        1 |      25.50
      104 | Desk Lamp      |        2 |      64.00
      104 | Office Chair   |        1 |     189.99
(4 rows)
```

`unnest` of an array of composites expands into one column per field. In PostgreSQL, the normalised `order_items` table is still the better primary design: it has constraints, indexes, and cheap updates.

---

## 5. Array slicing helpers: `ARRAY_FIRST`, `ARRAY_LAST`, `ARRAY_SLICE`

BigQuery (2025) added helpers that avoid offset arithmetic:

```bigquery
SELECT ARRAY_FIRST(['a', 'b', 'c', 'd']) AS first_elem,
       ARRAY_LAST(['a', 'b', 'c', 'd']) AS last_elem,
       ARRAY_SLICE(['a', 'b', 'c', 'd'], 1, 2) AS middle,       -- offsets 1..2 inclusive: ['b', 'c']
       ARRAY_SLICE(['a', 'b', 'c', 'd'], -2, -1) AS last_two;   -- negative offsets count from the end
```

`ARRAY_FIRST` / `ARRAY_LAST` raise an error on an empty array. Guard them with `ARRAY_LENGTH(arr) > 0`, or use `arr[SAFE_OFFSET(0)]`.

The PostgreSQL equivalents use subscripts and slices, which are 1-based, inclusive, and return NULL or empty instead of erroring:

```sql
SELECT a[1] AS first_elem,
       a[cardinality(a)] AS last_elem,
       a[2:3] AS middle,
       a[cardinality(a) - 1:] AS last_two,
       (ARRAY[]::text[])[1] AS first_of_empty
FROM (SELECT ARRAY['a', 'b', 'c', 'd'] AS a) AS t;
```
```
 first_elem | last_elem | middle | last_two | first_of_empty
------------+-----------+--------+----------+----------------
 a          | d         | {b,c}  | {c,d}    | NULL
(1 row)
```

---

## 6. JSON operators in PostgreSQL

| Operator | Returns | Example |
|---|---|---|
| `->` | `jsonb` field or element | `props -> 'device'` → `"mobile"` |
| `->>` | **text** | `props ->> 'device'` → `mobile` |
| `#>` | `jsonb` at a path | `doc #> '{a,b}'` |
| `#>>` | text at a path | `doc #>> '{items,0,qty}'` |
| `@>` | contains | `props @> '{"device": "mobile"}'` |
| `?` / `?|` / `?&` | key exists / any / all | `props ? 'coupon'` |

```sql
SELECT event_id,
       props -> 'device' AS device_json,
       props ->> 'device' AS device_text,
       (props ->> 'product_id')::int AS product_id,
       props ? 'coupon' AS has_coupon
FROM events WHERE event_id IN (2, 4, 12);
```
```
 event_id | device_json | device_text | product_id | has_coupon
----------+-------------+-------------+------------+------------
        2 | "mobile"    | mobile      |          3 | f
        4 | "mobile"    | mobile      |       NULL | f
       12 | "tablet"    | tablet      |       NULL | t
(3 rows)
```

`->` keeps JSON (with quotes for strings), and `->>` extracts text. Use `->>` and then cast to compare with numbers or dates. A missing key gives NULL, not an error.

Containment `@>` matches documents that include the given structure. Like array `@>`, it can use a GIN index:

```sql
SELECT event_id, event_type, props
FROM events
WHERE props @> '{"device": "tablet"}'
ORDER BY event_id;
```
```
 event_id | event_type  |                   props
----------+-------------+--------------------------------------------
       10 | page_view   | {"page": "home", "device": "tablet"}
       11 | add_to_cart | {"device": "tablet", "product_id": 1}
       12 | checkout    | {"coupon": "SPRING10", "device": "tablet"}
(3 rows)
```

Paths reach into nested documents and arrays (array indexes in JSON are **0-based**):

```sql
SELECT doc #> '{customer,address}' AS address_json,
       doc #>> '{customer,address,city}' AS city,
       doc -> 'items' -> 1 ->> 'sku' AS second_sku,
       jsonb_array_length(doc -> 'items') AS n_items
FROM (SELECT '{"customer": {"name": "Asha", "address": {"city": "Bengaluru"}},
               "items": [{"sku": "A1", "qty": 2}, {"sku": "B7", "qty": 1}]}'::jsonb AS doc) AS t;
```
```
     address_json      |   city    | second_sku | n_items
-----------------------+-----------+------------+---------
 {"city": "Bengaluru"} | Bengaluru | B7         |       2
(1 row)
```

Set-returning functions flatten JSON into rows:

```sql
SELECT e.event_id, kv.key, kv.value
FROM events AS e, jsonb_each_text(e.props) AS kv
WHERE e.event_id = 12
ORDER BY kv.key;
```
```
 event_id |  key   |  value
----------+--------+----------
       12 | coupon | SPRING10
       12 | device | tablet
(2 rows)
```

```sql
SELECT item ->> 'sku' AS sku, (item ->> 'qty')::int AS qty
FROM jsonb_array_elements('[{"sku": "A1", "qty": 2}, {"sku": "B7", "qty": 1}]'::jsonb) AS item;
```
```
 sku | qty
-----+-----
 A1  |   2
 B7  |   1
(2 rows)
```

A typical analytics query groups by a JSON field:

```sql
SELECT props ->> 'device' AS device, count(*) AS n_events, count(DISTINCT user_id) AS n_users
FROM events GROUP BY 1 ORDER BY n_events DESC;
```
```
 device  | n_events | n_users
---------+----------+---------
 desktop |        9 |       3
 mobile  |        6 |       2
 tablet  |        3 |       1
(3 rows)
```

---

## 7. JSONPath and modifying `jsonb`

### 7.1 JSONPath queries

**JSONPath** is a small query language for JSON documents. It is written as a string: `$` is the document root, `.key` reads a field, `[*]` reads all array elements, and `? (...)` filters:

```sql
SELECT jsonb_path_query_array(doc, '$.items[*].sku') AS all_skus,
       jsonb_path_query_array(doc, '$.items[*] ? (@.qty > 1).sku') AS skus_qty_gt_1,
       jsonb_path_exists(doc, '$.items[*] ? (@.sku == "B7")') AS has_b7,
       jsonb_path_query_first(doc, '$.customer.address.city') AS city
FROM (SELECT '{"customer": {"address": {"city": "Bengaluru"}},
               "items": [{"sku": "A1", "qty": 2}, {"sku": "B7", "qty": 1}]}'::jsonb AS doc) AS t;
```
```
   all_skus   | skus_qty_gt_1 | has_b7 |    city
--------------+---------------+--------+-------------
 ["A1", "B7"] | ["A1"]        | t      | "Bengaluru"
(1 row)
```

The operators `@?` (path exists) and `@@` (path predicate) can use a GIN index:

```sql
SELECT event_id FROM events WHERE props @? '$.product_id ? (@ > 3)' ORDER BY event_id;
```
```
 event_id
----------
        8
       15
       16
(3 rows)
```

### 7.2 Modifying `jsonb`

`jsonb` values are immutable. These functions **return a new value**, which you then `UPDATE` into the column:

```sql
SELECT '{"a": 1, "b": 2}'::jsonb || '{"c": 3}' AS merged,
       '{"a": 1, "b": 2}'::jsonb - 'b' AS key_removed,
       jsonb_set('{"a": {"b": 1}}', '{a,b}', '42') AS set_nested,
       jsonb_set('{"a": 1}', '{new}', '"x"', true) AS set_creates_key,
       jsonb_insert('{"tags": ["x", "z"]}', '{tags,1}', '"y"') AS inserted_into_array,
       '{"a": 1, "b": {"c": 2}}'::jsonb #- '{b,c}' AS path_removed;
```
```
          merged          | key_removed |    set_nested    |   set_creates_key    |    inserted_into_array    |   path_removed
--------------------------+-------------+------------------+----------------------+---------------------------+-------------------
 {"a": 1, "b": 2, "c": 3} | {"a": 1}    | {"a": {"b": 42}} | {"a": 1, "new": "x"} | {"tags": ["x", "y", "z"]} | {"a": 1, "b": {}}
(1 row)
```

`||` merges only the **top level**. Nested objects are replaced, not deep-merged. Here is a typical update, adding a field to a set of events:

```sql
CREATE TEMP TABLE ev AS SELECT * FROM events;
UPDATE ev SET props = props || '{"reviewed": true}' WHERE event_type = 'purchase';
SELECT event_id, props FROM ev WHERE event_type = 'purchase' ORDER BY event_id;
```
```
UPDATE 2

 event_id |                          props
----------+----------------------------------------------------------
        5 | {"device": "mobile", "order_id": 108, "reviewed": true}
       18 | {"device": "desktop", "order_id": 109, "reviewed": true}
(2 rows)
```

---

## 8. SQL/JSON: `JSON_TABLE`, `JSON_QUERY`, `JSON_VALUE`, `IS JSON` (PostgreSQL)

PostgreSQL 16 and 17 added the **SQL-standard** JSON functions, the same family that Oracle, SQL Server and BigQuery (partly) use. They take JSONPath strings.

```sql
SELECT event_id,
       JSON_VALUE(props, '$.device') AS device,
       JSON_VALUE(props, '$.product_id' RETURNING int) AS product_id,
       JSON_QUERY(props, '$') IS NOT NULL AS has_doc,
       JSON_EXISTS(props, '$.coupon') AS has_coupon
FROM events WHERE event_id IN (2, 12);
```
```
 event_id | device | product_id | has_doc | has_coupon
----------+--------+------------+---------+------------
        2 | mobile |          3 | t       | f
       12 | tablet |       NULL | t       | t
(2 rows)
```

- `JSON_VALUE` returns a **scalar** (text by default, or `RETURNING type`).
- `JSON_QUERY` returns JSON (an object or an array).
- `JSON_EXISTS` tests a path.
- `ON EMPTY` / `ON ERROR` clauses control the result when the path is missing or the value is the wrong type.

`IS JSON` validates text before parsing it, which is useful for cleaning raw input:

```sql
SELECT v, v IS JSON AS valid, v IS JSON OBJECT AS is_object, v IS JSON ARRAY AS is_array
FROM (VALUES ('{"a": 1}'), ('[1, 2]'), ('{bad json}'), ('42')) AS t(v);
```
```
     v      | valid | is_object | is_array
------------+-------+-----------+----------
 {"a": 1}   | t     | t         | f
 [1, 2]     | t     | f         | t
 {bad json} | f     | f         | f
 42         | t     | f         | f
(4 rows)
```

**`JSON_TABLE`** turns JSON into a relational table in one step. You give a row path and column definitions, and nested arrays can be expanded with `NESTED PATH`:

```sql
SELECT jt.*
FROM JSON_TABLE(
    '{"order": 101, "items": [{"sku": "A1", "qty": 2, "tags": ["new", "sale"]},
                              {"sku": "B7", "qty": 1, "tags": []}]}'::jsonb,
    '$.items[*]'
    COLUMNS (
        line FOR ORDINALITY,
        sku text PATH '$.sku',
        qty int PATH '$.qty',
        NESTED PATH '$.tags[*]' COLUMNS (tag text PATH '$')
    )
) AS jt;
```
```
 line | sku | qty | tag
------+-----+-----+------
    1 | A1  |   2 | new
    1 | A1  |   2 | sale
    2 | B7  |   1 | NULL
(3 rows)
```

Line B7 has no tags, so it appears once, with a NULL tag (`NESTED PATH` behaves like an outer join). Here is `JSON_TABLE` against a real column, with one row per event and typed columns:

```sql
SELECT e.event_id, jt.device, jt.page, jt.product_id
FROM events AS e,
     JSON_TABLE(e.props, '$' COLUMNS (device text PATH '$.device',
                                      page text PATH '$.page',
                                      product_id int PATH '$.product_id')) AS jt
WHERE e.user_id = 1
ORDER BY e.event_id;
```
```
 event_id | device  |  page   | product_id
----------+---------+---------+------------
        1 | mobile  | home    |       NULL
        2 | mobile  | product |          3
        3 | mobile  | NULL    |          3
        4 | mobile  | NULL    |       NULL
        5 | mobile  | NULL    |       NULL
        6 | desktop | home    |       NULL
(6 rows)
```

Constructors build JSON: `JSON_OBJECT('k': v)`, `JSON_ARRAY(...)`, `JSON_ARRAYAGG`, `JSON_OBJECTAGG`, and the older `jsonb_build_object` / `jsonb_build_array`.

PostgreSQL 19 does **not** support dot notation on `jsonb` columns (`props.device`). Use `->>` or `JSON_VALUE`:

```sql error
SELECT props.device FROM events;
```
```
ERROR:  missing FROM-clause entry for table "props"
```

---

## 9. JSON in BigQuery

BigQuery's `JSON` type supports **dot and subscript notation** directly, as well as the standard functions:

```bigquery
SELECT event_id,
       props.device AS device_json,                          -- JSON value
       JSON_VALUE(props, '$.device') AS device_text,         -- STRING
       LAX_INT64(props.product_id) AS product_id,            -- typed extraction, NULL if not convertible
       JSON_QUERY(props, '$') AS whole_doc,
       props['coupon'] IS NOT NULL AS has_coupon
FROM shop.events
WHERE event_id IN (2, 12);

-- parse and serialise
SELECT PARSE_JSON('{"a": [1, 2]}') AS parsed,
       TO_JSON(STRUCT('Asha' AS name, [1, 2] AS ids)) AS from_struct,
       TO_JSON_STRING(STRUCT('Asha' AS name)) AS as_text;

-- flatten a JSON array into rows
SELECT JSON_VALUE(item, '$.sku') AS sku, INT64(item.qty) AS qty
FROM UNNEST(JSON_QUERY_ARRAY(JSON '{"items": [{"sku": "A1", "qty": 2}, {"sku": "B7", "qty": 1}]}', '$.items')) AS item;
```

Points to remember:

- `JSON_VALUE` returns `STRING` (or NULL for objects and arrays). `JSON_QUERY` returns JSON. Typed converters `INT64()`, `FLOAT64()`, `BOOL()` and `STRING()` are strict, while `LAX_*` versions return NULL instead of failing.
- `JSON_EXTRACT*` functions are the older (legacy) names. Prefer `JSON_VALUE` / `JSON_QUERY`.
- Since November 2026 there is also `JSON_FLATTEN` for flattening nested JSON. It is recent, so check the function reference for its exact signature before using it.
- For heavy analytics on stable fields, extract them into typed columns or a `STRUCT` when loading. Columnar pruning then works, and queries get cheaper.

---

## 10. Common mistakes

| # | Mistake | What happens | Fix |
|---|---|---|---|
| 1 | `props -> 'price' > 10` [PG] | compares `jsonb` with a number: error or wrong | `(props ->> 'price')::numeric > 10` |
| 2 | Expecting JSON array index 1 to be the first element | JSON arrays are 0-based (PG arrays 1-based!) | `-> 0` |
| 3 | `jsonb ||` to deep-merge | nested objects replaced | `jsonb_set` per path |
| 4 | `CROSS JOIN unnest(...)` on NULL or empty arrays | the row disappears | `LEFT JOIN LATERAL unnest(..) ON true` [PG], `LEFT JOIN UNNEST` [BQ] |
| 5 | `ARRAY_AGG` with NULLs in BigQuery | error | `IGNORE NULLS` |
| 6 | `ARRAY_FIRST` on an empty array [BQ] | error | check `ARRAY_LENGTH` or use `SAFE_OFFSET(0)` |
| 7 | Flattening, aggregating, and joining back, causing fan-out | inflated totals | aggregate inside `ARRAY(SELECT ..)` or a subquery per row |
| 8 | `json` instead of `jsonb` | no `@>`, no indexes, duplicate keys kept | `jsonb` |
| 9 | Using JSON for core, always-present fields | no types, no constraints, slower | real columns; JSON for the long tail |
| 10 | `props.device` in PostgreSQL | error | `props ->> 'device'` / `JSON_VALUE` |
| 11 | `JSON_EXTRACT` on scalars in BigQuery | quoted JSON strings | `JSON_VALUE` |

---

## 11. Exercises

1. **Tags.** Count how many products carry each tag, including a row for products with no tags (empty or NULL).
2. **Contains.** Find products tagged both `accessory` and `usb` with `@>`, and products with any tag in `{paper, lighting}` with `&&`.
3. **Re-aggregate.** For each order, build an array of product names in alphabetical order, then a `jsonb` array of `{product, qty, line_total}` objects.
4. **Positions.** Unnest `products.tags` with ordinality and return only the second tag of each product.
5. **JSON fields.** List every distinct key used in `events.props` and how many events use it (`jsonb_object_keys`).
6. **Devices.** For each user, find the device they used most often (from `props ->> 'device'`).
7. **JSONPath.** Return events whose `props.product_id` is greater than 3, using `@?`, then `JSON_VALUE(... RETURNING int)`.
8. **JSON_TABLE.** Turn `events.props` into columns `device`, `page`, `product_id`, `order_id`, `coupon` for all events, and count events per device and page.
9. **Update.** In a temp copy of `events`, add `"campaign": "spring"` to every event with a coupon, and remove the `page` key from `add_to_cart` events.
10. **BigQuery nesting.** Build `shop.orders_nested` as in section 4, then compute the number of distinct products per customer without any join.

---

## 12. Cheat sheet

```
FLATTEN PG   CROSS JOIN LATERAL unnest(arr) WITH ORDINALITY AS t(x, pos)  (1-based)
             LEFT JOIN LATERAL unnest(arr) AS t(x) ON true  (keep empty/NULL)
FLATTEN BQ   FROM t, UNNEST(t.arr) AS x WITH OFFSET AS pos (0-based)    LEFT JOIN UNNEST(..)
NEST         array_agg(x ORDER BY y)  ARRAY(SELECT ..)  jsonb_agg  |  BQ ARRAY_AGG(STRUCT(..) ORDER BY ..)
ARRAY OPS PG x = ANY(a)  a @> b  a <@ b  a && b  array_position  array_append/prepend/remove/replace
             a || b  array_sort  array_reverse  trim_array  cardinality  a[i]  a[i:j]
ARRAY OPS BQ x IN UNNEST(a)  ARRAY_LENGTH  ARRAY_CONCAT  ARRAY_TO_STRING  ARRAY_REVERSE
             ARRAY_FIRST/LAST (error if empty)  ARRAY_SLICE(a, i, j) (offsets, negatives from end)
             ARRAY(SELECT f(x) FROM UNNEST(a) AS x)  = per-row transform
NESTED BQ    ARRAY<STRUCT<..>> one row per parent; (SELECT SUM(i.q) FROM UNNEST(items) AS i)
JSON PG      -> json   ->> text   #> path json   #>> path text   @> contains   ? key exists
             jsonb_each(_text)  jsonb_array_elements  jsonb_object_keys  jsonb_typeof
             JSONPath: jsonb_path_query(_array/_first)  jsonb_path_exists  @?  @@
             modify: || (top-level merge)  - key  #- path  jsonb_set  jsonb_insert
SQL/JSON PG  JSON_VALUE(j, '$.a' RETURNING int)  JSON_QUERY  JSON_EXISTS  x IS JSON [OBJECT|ARRAY]
             JSON_TABLE(j, '$.items[*]' COLUMNS (c type PATH '$.c', NESTED PATH '$.t[*]' COLUMNS (..)))
JSON BQ      j.field  j['k']  JSON_VALUE -> STRING  JSON_QUERY -> JSON  INT64()/LAX_INT64()
             PARSE_JSON  TO_JSON  TO_JSON_STRING  JSON_QUERY_ARRAY + UNNEST  JSON_FLATTEN (new)
```

---

### Sources

- PostgreSQL 19 documentation: Arrays, Array Functions and Operators (`array_sort`, `array_reverse` added in 18), JSON Types, JSON Functions and Operators (operators, processing functions, SQL/JSON path language, SQL/JSON query functions, `JSON_TABLE`), `IS JSON`.
- BigQuery GoogleSQL reference: Working with arrays, Array functions (`ARRAY_FIRST`, `ARRAY_LAST`, `ARRAY_SLICE`), JSON functions (`JSON_VALUE`, `JSON_QUERY`, `LAX_*` converters, `JSON_FLATTEN`), Nested and repeated fields.
- All PostgreSQL outputs and error messages above were produced by running the examples on PostgreSQL 19.0 (PGlite 0.6.1).
