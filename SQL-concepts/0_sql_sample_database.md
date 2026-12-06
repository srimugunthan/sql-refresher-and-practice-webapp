# The Sample Database

Every PostgreSQL example here was run on **PostgreSQL 19.0** (PGlite 0.6.1) against the sample database in `seed/seed_postgres.sql`, and the outputs shown are real. In result tables, `NULL` means SQL NULL.

**Contents**

1. The shop database
2. Customers
3. Products
4. Orders and order items
5. Employees
6. Events
7. How the practice database works

---

## 1. The shop database

Every chapter uses one small database for an online shop. It is small enough to see every row, and it has the awkward cases real data has: `NULL`s, a guest order with no customer, a cancelled order, ties, an empty array, and a self-referencing hierarchy.

```
customers ──< orders ──< order_items >── products
    │  ▲                                   
    └──┘ referred_by                     employees ──┐
    │                                        ▲       │ manager_id
    └──< events (user_id)                    └───────┘
```

| Table | Rows | One row per |
|---|---|---|
| `customers` | 8 | customer; `referred_by` points at another customer |
| `products` | 8 | product, with a `text[]` of tags |
| `orders` | 12 | order; `customer_id` is `NULL` for a guest checkout |
| `order_items` | 18 | product line in an order; key `(order_id, product_id)` |
| `employees` | 8 | employee; `manager_id` points at another employee |
| `events` | 18 | website event, with `jsonb` properties |

```sql
SELECT table_name, count(*) AS columns
FROM information_schema.columns
WHERE table_schema = 'public'
GROUP BY table_name
ORDER BY table_name;
```
```
 table_name  | columns
-------------+---------
 customers   |       7
 employees   |       6
 events      |       5
 order_items |       4
 orders      |       4
 products    |       5
(6 rows)
```

---

## 2. Customers

```sql
SELECT * FROM customers ORDER BY customer_id;
```
```
 customer_id |     name     |       email        |   city    |  country  | signup_date | referred_by
-------------+--------------+--------------------+-----------+-----------+-------------+-------------
           1 | Asha Rao     | asha@example.com   | Bengaluru | India     | 2024-01-15  |        NULL
           2 | Ben Carter   | ben@example.com    | London    | UK        | 2024-02-03  |           1
           3 | Chen Wei     | chen@example.com   | Singapore | Singapore | 2024-02-20  |           1
           4 | Diana Lopez  | NULL               | Madrid    | Spain     | 2024-03-11  |           2
           5 | Emeka Obi    | emeka@example.com  | Lagos     | Nigeria   | 2024-04-02  |        NULL
           6 | Fatima Khan  | fatima@example.com | NULL      | UK        | 2024-05-19  |           3
           7 | George Smith | george@example.com | London    | UK        | 2024-06-30  |        NULL
           8 | Hana Sato    | hana@example.com   | Tokyo     | Japan     | 2024-07-07  |           5
(8 rows)
```

Worth remembering: Diana (4) has no email, Fatima (6) has no city, and the referral chain is 2 → 1, 3 → 1, 4 → 2, 6 → 3, 8 → 5.

---

## 3. Products

```sql
SELECT * FROM products ORDER BY product_id;
```
```
 product_id |      name      |  category   |  price  |        tags
------------+----------------+-------------+---------+---------------------
          1 | Laptop Pro 14  | Electronics | 1299.00 | {computer,portable}
          2 | Wireless Mouse | Electronics |   25.50 | {accessory}
          3 | USB-C Hub      | Electronics |   45.00 | {accessory,usb}
          4 | Desk Lamp      | Home        |   32.00 | {lighting}
          5 | Office Chair   | Home        |  189.99 | {furniture}
          6 | Notebook A5    | Stationery  |    4.75 | {paper}
          7 | Gel Pens (10)  | Stationery  |    8.20 | {}
          8 | Standing Desk  | Home        |  499.00 | NULL
(8 rows)
```

Product 7 has an **empty** tag array and product 8 has **no** tags (`NULL`); product 8 was never ordered.

---

## 4. Orders and order items

```sql
SELECT * FROM orders ORDER BY order_id;
```
```
 order_id | customer_id | order_date |  status
----------+-------------+------------+-----------
      101 |           1 | 2024-03-01 | delivered
      102 |           2 | 2024-03-03 | delivered
      103 |           1 | 2024-03-15 | delivered
      104 |           3 | 2024-04-02 | shipped
      105 |           4 | 2024-04-10 | cancelled
      106 |           2 | 2024-04-22 | delivered
      107 |           5 | 2024-05-05 | delivered
      108 |           1 | 2024-05-18 | shipped
      109 |           6 | 2024-06-01 | pending
      110 |           3 | 2024-06-12 | delivered
      111 |        NULL | 2024-06-20 | delivered
      112 |           2 | 2024-07-01 | pending
(12 rows)
```

Order 111 is a guest checkout (`customer_id` is `NULL`), 105 is cancelled, 109 and 112 are pending.

```sql
SELECT o.order_id, o.status, count(*) AS lines, sum(oi.quantity * oi.unit_price) AS total
FROM orders AS o JOIN order_items AS oi USING (order_id)
GROUP BY o.order_id, o.status
ORDER BY o.order_id;
```
```
 order_id |  status   | lines |  total
----------+-----------+-------+---------
      101 | delivered |     2 | 1324.50
      102 | delivered |     2 |   30.65
      103 | delivered |     1 |   45.00
      104 | shipped   |     2 |  253.99
      105 | cancelled |     1 | 1299.00
      106 | delivered |     2 |   98.50
      107 | delivered |     1 |   30.00
      108 | shipped   |     2 |  114.00
      109 | pending   |     1 |   41.00
      110 | delivered |     2 | 1294.00
      111 | delivered |     1 |   19.00
      112 | pending   |     1 |  370.00
(12 rows)
```

`unit_price` is the price paid, which sometimes differs from the product's current `price` (discounts and price changes).

---

## 5. Employees

```sql
SELECT * FROM employees ORDER BY emp_id;
```
```
 emp_id | name  | manager_id |    dept     |  salary   | hire_date
--------+-------+------------+-------------+-----------+------------
      1 | Maria |       NULL | Exec        | 250000.00 | 2015-01-10
      2 | Tom   |          1 | Engineering | 180000.00 | 2016-03-01
      3 | Priya |          1 | Sales       | 150000.00 | 2017-07-15
      4 | Liam  |          2 | Engineering | 120000.00 | 2019-02-11
      5 | Sofia |          2 | Engineering | 125000.00 | 2020-09-01
      6 | Raj   |          3 | Sales       |  90000.00 | 2021-01-05
      7 | Emma  |          4 | Engineering |  95000.00 | 2023-06-19
      8 | Noah  |          3 | Sales       |  90000.00 | 2022-11-30
(8 rows)
```

The manager tree is Maria → Tom and Priya; Tom → Liam and Sofia; Liam → Emma; Priya → Raj and Noah. Raj and Noah earn the same salary (a tie for ranking examples).

---

## 6. Events

```sql
SELECT event_id, user_id, event_time, event_type, props FROM events ORDER BY event_id;
```
```
 event_id | user_id |       event_time       | event_type  |                           props
----------+---------+------------------------+-------------+-----------------------------------------------------------
        1 |       1 | 2024-05-18 09:00:00+00 | page_view   | {"page": "home", "device": "mobile"}
        2 |       1 | 2024-05-18 09:02:00+00 | page_view   | {"page": "product", "device": "mobile", "product_id": 3}
        3 |       1 | 2024-05-18 09:05:00+00 | add_to_cart | {"device": "mobile", "product_id": 3}
        4 |       1 | 2024-05-18 09:20:00+00 | checkout    | {"device": "mobile"}
        5 |       1 | 2024-05-18 09:21:00+00 | purchase    | {"device": "mobile", "order_id": 108}
        6 |       1 | 2024-05-18 14:00:00+00 | page_view   | {"page": "home", "device": "desktop"}
        7 |       2 | 2024-05-18 10:00:00+00 | page_view   | {"page": "home", "device": "desktop"}
        8 |       2 | 2024-05-18 10:01:00+00 | add_to_cart | {"device": "desktop", "product_id": 5}
        9 |       2 | 2024-05-18 10:45:00+00 | page_view   | {"page": "cart", "device": "desktop"}
       10 |       3 | 2024-05-19 08:00:00+00 | page_view   | {"page": "home", "device": "tablet"}
       11 |       3 | 2024-05-19 08:03:00+00 | add_to_cart | {"device": "tablet", "product_id": 1}
       12 |       3 | 2024-05-19 08:04:00+00 | checkout    | {"coupon": "SPRING10", "device": "tablet"}
       13 |       5 | 2024-05-19 11:00:00+00 | page_view   | {"page": "home", "device": "mobile"}
       14 |       6 | 2024-05-20 12:00:00+00 | page_view   | {"page": "home", "device": "desktop"}
       15 |       6 | 2024-05-20 12:01:00+00 | page_view   | {"page": "product", "device": "desktop", "product_id": 7}
       16 |       6 | 2024-05-20 12:02:00+00 | add_to_cart | {"device": "desktop", "product_id": 7}
       17 |       6 | 2024-05-20 12:10:00+00 | checkout    | {"device": "desktop"}
       18 |       6 | 2024-05-20 12:11:00+00 | purchase    | {"device": "desktop", "order_id": 109}
(18 rows)
```

Events cover three days for users 1, 2, 3, 5 and 6: page views, add-to-cart, checkout and purchase, with device and other details in `props`.

---

## 7. How the practice database works

- The editor runs your SQL on **PostgreSQL 19** compiled to WebAssembly (PGlite), entirely in your browser. Nothing is sent to a server.
- Each chapter starts with a **fresh copy** of this database. Within a chapter, your changes persist from step to step, like one `psql` session. **Reset DB** brings back the original data at any time.
- Some chapters build on their earlier steps (for example, a table created in step 2 and used in step 5). **Replay earlier steps** runs every example of the chapter's earlier steps, so the database is in the state the current step expects.
- `BigQuery` examples are for reading: they cannot run here.
- Statements run one at a time, like `psql`. Select part of the editor's text to run only that part.

Try a query of your own on the right, for example the five most recent orders with their customer names.
