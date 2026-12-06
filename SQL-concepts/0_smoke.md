## A
```sql
SELECT customer_id, name, email, city FROM customers WHERE customer_id <= 4;
UPDATE products SET price = price WHERE category = 'Home';
DO $$ BEGIN RAISE NOTICE 'hello %', 1; END $$;
SELECT 1/0;
```
```
 customer_id |    name     |      email       |   city
-------------+-------------+------------------+-----------
           1 | Asha Rao    | asha@example.com | Bengaluru
           2 | Ben Carter  | ben@example.com  | London
           3 | Chen Wei    | chen@example.com | Singapore
           4 | Diana Lopez | NULL             | Madrid
(4 rows)

UPDATE 3

NOTICE:  hello 1

ERROR:  division by zero
```

```sql error
SELECT 1/0;
```
```
ERROR:  division by zero
```

```sql
CREATE EXTENSION pgcrypto; CREATE EXTENSION postgis; CREATE EXTENSION pgtap; CREATE EXTENSION tablefunc; CREATE EXTENSION pg_trgm; CREATE EXTENSION btree_gist;
SELECT jsonb_pretty('{"a":1,"b":[1,2]}'), ST_AsText(ST_MakePoint(1,2));
```
```
 jsonb_pretty | st_astext
--------------+------------
 {            | POINT(1 2)
     "a": 1,  |
     "b": [   |
         1,   |
         2    |
     ]        |
 }            |
(1 row)
```
## B
```bigquery
SELECT * EXCEPT (email) FROM shop.customers QUALIFY ROW_NUMBER() OVER (PARTITION BY country ORDER BY signup_date) = 1;
SELECT FROM WHERE;
```
