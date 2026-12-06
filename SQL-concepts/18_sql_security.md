# SQL Security & Access Control: A Hands-On Tutorial

Every PostgreSQL example here was run on **PostgreSQL 19.0** (PGlite 0.6.1) against the sample database in `seed/seed_postgres.sql`, and the outputs shown are real. BigQuery examples (marked **BigQuery**) were **not run**: they follow the GoogleSQL reference and were syntax-checked with SQLGlot. In result tables, `NULL` means SQL NULL.

The session starts as the superuser `postgres`. The examples create roles and use `SET ROLE` to act as them, so you can see exactly what each role may do. Roles created in section 2 are used throughout: run the sections in order.

<!-- sequential -->

**Contents**

1. The mental model
2. Roles
3. `GRANT` and `REVOKE`
4. `SET ROLE` and checking privileges
5. Default privileges
6. Row-level security
7. `SECURITY DEFINER` vs `SECURITY INVOKER`
8. Encryption and hashing with `pgcrypto`
9. Prepared statements and SQL injection
10. BigQuery: IAM, row and column security, AEAD, query parameters
11. Common mistakes
12. Exercises
13. Cheat sheet

---

## 1. The mental model

Database security answers two questions:

| Question | Name | PostgreSQL | BigQuery |
|---|---|---|---|
| Who are you? | **authentication** | passwords, certificates, `pg_hba.conf` rules (Part 2) | Google identities: users, groups, service accounts |
| What may you do? | **authorization** | roles, privileges, row-level security | IAM roles, row access policies, policy tags |

In PostgreSQL every actor is a **role**. A role that can log in is what you would call a user; a role that cannot is usually a **group** whose privileges other roles inherit. Every object (table, view, function, schema) has an **owner**, who can do anything with it. Everyone else needs **privileges** granted to them. Superusers bypass all checks.

The guiding rule is **least privilege**: an application or person gets exactly the access their job needs, through group roles, never by sharing the owner's or superuser's account.

```
group role  reporting  ──SELECT on orders, customers──▶  tables
     ▲
     │ member of
login role  ana  (inherits reporting's privileges)
```

---

## 2. Roles

```sql
SELECT current_user, session_user;

CREATE ROLE reporting NOLOGIN;                        -- a group: holds privileges
CREATE ROLE support NOLOGIN;
CREATE ROLE ana LOGIN PASSWORD 'change-me' IN ROLE reporting;   -- a user in the reporting group
CREATE ROLE app_owner NOLOGIN;

SELECT rolname, rolcanlogin, rolsuper, rolinherit
FROM pg_roles
WHERE rolname IN ('postgres', 'reporting', 'support', 'ana', 'app_owner')
ORDER BY rolname;
```
```
 current_user | session_user
--------------+--------------
 postgres     | postgres
(1 row)

  rolname  | rolcanlogin | rolsuper | rolinherit
-----------+-------------+----------+------------
 ana       | t           | f        | t
 app_owner | f           | f        | t
 postgres  | t           | t        | t
 reporting | f           | f        | t
 support   | f           | f        | t
(5 rows)
```

`CREATE USER` is `CREATE ROLE ... LOGIN`. Role attributes include `LOGIN`, `SUPERUSER`, `CREATEDB`, `CREATEROLE`, `REPLICATION`, `BYPASSRLS` and `CONNECTION LIMIT n`. Membership is managed with `GRANT reporting TO ana` and `REVOKE reporting FROM ana`:

```sql
CREATE ROLE sam LOGIN PASSWORD 'change-me';
GRANT support TO sam;

SELECT r.rolname AS role, m.rolname AS member, am.inherit_option AS inherits
FROM pg_auth_members AS am
JOIN pg_roles AS r ON r.oid = am.roleid
JOIN pg_roles AS m ON m.oid = am.member
WHERE m.rolname IN ('ana', 'sam')
ORDER BY role;
```
```
   role    | member | inherits
-----------+--------+----------
 reporting | ana    | t
 support   | sam    | t
(2 rows)
```

PostgreSQL also has **predefined roles** for common needs, such as `pg_read_all_data`, `pg_write_all_data`, `pg_monitor` and `pg_signal_backend`. `GRANT pg_read_all_data TO auditor` gives read access to every table without listing them.

Roles belong to the whole server (the cluster), not to one database.

---

## 3. `GRANT` and `REVOKE`

Privileges are granted per object:

| Object | Privileges |
|---|---|
| table, view | `SELECT`, `INSERT`, `UPDATE`, `DELETE`, `TRUNCATE`, `REFERENCES`, `TRIGGER`, `MAINTAIN` |
| table column | `SELECT`, `INSERT`, `UPDATE`, `REFERENCES` on listed columns |
| sequence | `USAGE`, `SELECT`, `UPDATE` |
| schema | `USAGE` (look up objects in it), `CREATE` |
| function, procedure | `EXECUTE` |
| database | `CONNECT`, `CREATE`, `TEMPORARY` |

```sql
GRANT USAGE ON SCHEMA public TO reporting, support;
GRANT SELECT ON orders, order_items, products TO reporting;
GRANT SELECT (customer_id, name, city, country) ON customers TO reporting;   -- no email column
GRANT SELECT, UPDATE (email, city) ON customers TO support;

SELECT grantee, table_name, string_agg(privilege_type, ', ' ORDER BY privilege_type) AS privileges
FROM information_schema.role_table_grants
WHERE grantee IN ('reporting', 'support')
GROUP BY grantee, table_name
ORDER BY grantee, table_name;
```
```
  grantee  | table_name  | privileges
-----------+-------------+------------
 reporting | order_items | SELECT
 reporting | orders      | SELECT
 reporting | products    | SELECT
 support   | customers   | SELECT
(4 rows)
```

The column-level grants do not appear in `role_table_grants`, which lists table-level privileges only. They are in `information_schema.column_privileges`:

```sql
SELECT grantee, column_name, string_agg(privilege_type, ', ' ORDER BY privilege_type) AS privileges
FROM information_schema.column_privileges
WHERE table_name = 'customers' AND grantee IN ('reporting', 'support')
GROUP BY grantee, column_name
ORDER BY grantee, column_name;
```
```
  grantee  | column_name |   privileges
-----------+-------------+----------------
 reporting | city        | SELECT
 reporting | country     | SELECT
 reporting | customer_id | SELECT
 reporting | name        | SELECT
 support   | city        | SELECT, UPDATE
 support   | country     | SELECT
 support   | customer_id | SELECT
 support   | email       | SELECT, UPDATE
 support   | name        | SELECT
 support   | referred_by | SELECT
 support   | signup_date | SELECT
(11 rows)
```

`REVOKE` removes privileges. `PUBLIC` means every role, including future ones:

```sql
REVOKE UPDATE (city) ON customers FROM support;
REVOKE ALL ON FUNCTION pg_catalog.pg_sleep(double precision) FROM PUBLIC;
```

Two rules about `PUBLIC`:

- New functions are **executable by `PUBLIC`** by default. Revoke that for anything sensitive.
- Since PostgreSQL 15, `PUBLIC` can no longer **create** objects in the `public` schema of a new database. Applications should get their own schema, owned by an owner role.

`WITH GRANT OPTION` lets the grantee pass a privilege on: `GRANT SELECT ON orders TO reporting WITH GRANT OPTION`. Use it rarely.

---

## 4. `SET ROLE` and checking privileges

`SET ROLE` switches the **current user** for permission checks, while the session user stays the same. It is the easiest way to test grants:

```sql error
SET ROLE ana;
SELECT current_user, session_user;

SELECT count(*) AS orders_visible FROM orders;
SELECT name, country FROM customers WHERE customer_id = 1;
SELECT name, email FROM customers WHERE customer_id = 1;
```
```
 current_user | session_user
--------------+--------------
 ana          | postgres
(1 row)

 orders_visible
----------------
             12
(1 row)

   name   | country
----------+---------
 Asha Rao | India
(1 row)

ERROR:  permission denied for table customers
```

Ana inherits from `reporting`, so she can read orders and the granted customer columns, but `email` is denied. Note that `SELECT *` fails too, because it includes `email`. The same session cannot write:

```sql error
DELETE FROM orders WHERE order_id = 101;
RESET ROLE;
```
```
ERROR:  permission denied for table orders
```

To check without switching, use the `has_*_privilege` functions:

```sql
SELECT has_table_privilege('ana', 'orders', 'SELECT')         AS ana_reads_orders,
       has_table_privilege('ana', 'orders', 'DELETE')         AS ana_deletes_orders,
       has_column_privilege('ana', 'customers', 'email', 'SELECT') AS ana_reads_email,
       has_column_privilege('support', 'customers', 'email', 'UPDATE') AS support_updates_email,
       has_column_privilege('support', 'customers', 'city', 'UPDATE')  AS support_updates_city;
```
```
 ana_reads_orders | ana_deletes_orders | ana_reads_email | support_updates_email | support_updates_city
------------------+--------------------+-----------------+-----------------------+----------------------
 t                | f                  | f               | t                     | f
(1 row)
```

`SET ROLE` can switch only to roles you are a member of (or any role, for a superuser). `SET SESSION AUTHORIZATION` changes the session user too, and only a superuser may use it.

---

## 5. Default privileges

`GRANT` applies to **existing** objects. A table created tomorrow will not be readable by `reporting` unless you grant again. **Default privileges** fix that for objects created later by a given role:

```sql
CREATE SCHEMA analytics AUTHORIZATION app_owner;
GRANT USAGE ON SCHEMA analytics TO reporting;

ALTER DEFAULT PRIVILEGES FOR ROLE app_owner IN SCHEMA analytics
  GRANT SELECT ON TABLES TO reporting;

SET ROLE app_owner;
CREATE TABLE analytics.daily_revenue (day date, revenue numeric);
INSERT INTO analytics.daily_revenue VALUES ('2024-05-01', 1234.50);
RESET ROLE;

SET ROLE ana;
SELECT * FROM analytics.daily_revenue;
RESET ROLE;
```
```
INSERT 0 1

    day     | revenue
------------+---------
 2024-05-01 | 1234.50
(1 row)
```

Ana can read a table that was created **after** the grant, with no further `GRANT`. Default privileges apply to objects created **by the role named in `FOR ROLE`**, which is why migrations should always run as the same owner role. `GRANT SELECT ON ALL TABLES IN SCHEMA analytics TO reporting` covers the tables that already exist.

---

## 6. Row-level security

Privileges decide which **tables and columns** a role may use. **Row-level security** (RLS) decides which **rows**. Each table gets **policies**: a `USING` expression filters the rows a command can see, and a `WITH CHECK` expression validates new or changed rows.

A common pattern is the **multi-tenant** application: one shared table, each customer sees only their own rows. The application sets the tenant in a session setting, and the policy reads it:

```sql
CREATE ROLE web_app NOLOGIN;
GRANT USAGE ON SCHEMA public TO web_app;
GRANT SELECT, INSERT, UPDATE ON orders TO web_app;

ALTER TABLE orders ENABLE ROW LEVEL SECURITY;

CREATE POLICY own_orders ON orders
  FOR ALL
  TO web_app
  USING (customer_id = nullif(current_setting('app.customer_id', true), '')::int)
  WITH CHECK (customer_id = nullif(current_setting('app.customer_id', true), '')::int);

SET ROLE web_app;
SET app.customer_id = '1';
SELECT order_id, customer_id, status FROM orders ORDER BY order_id;

SET app.customer_id = '2';
SELECT order_id, customer_id, status FROM orders ORDER BY order_id;
```
```
 order_id | customer_id |  status
----------+-------------+-----------
      101 |           1 | delivered
      103 |           1 | delivered
      108 |           1 | shipped
(3 rows)

 order_id | customer_id |  status
----------+-------------+-----------
      102 |           2 | delivered
      106 |           2 | delivered
      112 |           2 | pending
(3 rows)
```

The same query returns different rows depending on the tenant. The filter is applied inside the database, so a forgotten `WHERE` in the application cannot leak other tenants' data.

`WITH CHECK` stops a tenant from writing rows for someone else, and `USING` makes other tenants' rows invisible to `UPDATE`, so the second statement changes nothing:

```sql error
INSERT INTO orders (order_id, customer_id, order_date, status) VALUES (300, 3, DATE '2024-08-01', 'pending');
UPDATE orders SET status = 'cancelled' WHERE order_id = 101;
```
```
ERROR:  new row violates row-level security policy for table "orders"

UPDATE 0
```

Without a tenant setting the policy expression is `NULL`, so **no rows** are visible, which is the safe failure. (`current_setting(name, true)` returns `NULL` for a setting that was never set, but an empty string after `RESET`. The `nullif(..., '')` in the policy turns both into `NULL`. Without it, the `::int` cast would fail with an error on every query.)

```sql
RESET app.customer_id;
SELECT count(*) AS visible_without_tenant FROM orders;
RESET ROLE;
```
```
 visible_without_tenant
------------------------
                      0
(1 row)
```

Important details:

- With RLS enabled and **no policy** for a role, that role sees **no rows** (default deny).
- The table **owner** and superusers bypass RLS. `ALTER TABLE ... FORCE ROW LEVEL SECURITY` applies it to the owner too. Roles with `BYPASSRLS` skip it (for backups).
- Several **permissive** policies are combined with `OR`. A `RESTRICTIVE` policy is combined with `AND`, for rules that must always hold.
- Policies can differ per command: `FOR SELECT`, `FOR INSERT`, `FOR UPDATE`, `FOR DELETE`.
- Keep policy expressions simple and indexable (here `customer_id` has to be indexed on a big table): they are added to every query.

```sql
SELECT policyname, roles, cmd, qual, with_check FROM pg_policies WHERE tablename = 'orders';
ALTER TABLE orders DISABLE ROW LEVEL SECURITY;
```
```
 policyname |   roles   | cmd |                                            qual                                             |                                         with_check
------------+-----------+-----+---------------------------------------------------------------------------------------------+---------------------------------------------------------------------------------------------
 own_orders | {web_app} | ALL | (customer_id = (NULLIF(current_setting('app.customer_id'::text, true), ''::text))::integer) | (customer_id = (NULLIF(current_setting('app.customer_id'::text, true), ''::text))::integer)
(1 row)
```

---

## 7. `SECURITY DEFINER` vs `SECURITY INVOKER`

A function normally runs with the privileges of the **caller** (`SECURITY INVOKER`, the default). A `SECURITY DEFINER` function runs with the privileges of its **owner**, like a setuid program. That lets you give controlled access to data the caller cannot read directly.

`support` has no access to `orders`. A definer function lets them look up only an order count:

```sql
CREATE FUNCTION customer_order_count(p_customer_id int)
RETURNS bigint
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public      -- never trust the caller's search_path
AS $$ SELECT count(*) FROM public.orders WHERE customer_id = p_customer_id $$;

REVOKE EXECUTE ON FUNCTION customer_order_count(int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION customer_order_count(int) TO support;

SET ROLE support;
SELECT customer_order_count(1) AS orders_of_customer_1;
```
```
 orders_of_customer_1
----------------------
                    3
(1 row)
```

```sql error
SELECT count(*) FROM orders;
RESET ROLE;
```
```
ERROR:  permission denied for table orders
```

The safety rules for `SECURITY DEFINER`:

1. **Set `search_path`** in the function definition. Otherwise a caller could create their own `orders` table or `count` function in a schema earlier in their search path and make the function use it, with the owner's privileges.
2. **Revoke `EXECUTE` from `PUBLIC`**, then grant it to the roles that need it.
3. Keep the function **narrow**: it should do one thing and validate its inputs. Avoid dynamic SQL built from arguments.
4. Owner should be a dedicated role, not a superuser, when possible.

**Views** are similar. By default a view runs with the privileges of the view's **owner**, which is how a view can expose some columns of a table the user cannot read. `CREATE VIEW v WITH (security_invoker = true)` makes it check the caller's privileges (and RLS policies) instead:

```sql
CREATE VIEW order_summary AS SELECT status, count(*) AS n FROM orders GROUP BY status;
CREATE VIEW order_summary_invoker WITH (security_invoker = true) AS SELECT status, count(*) AS n FROM orders GROUP BY status;
GRANT SELECT ON order_summary, order_summary_invoker TO support;

SET ROLE support;
SELECT * FROM order_summary ORDER BY status;
```
```
  status   | n
-----------+---
 cancelled | 1
 delivered | 7
 pending   | 2
 shipped   | 2
(4 rows)
```

```sql error
SELECT * FROM order_summary_invoker;
RESET ROLE;
```
```
ERROR:  permission denied for table orders
```

---

## 8. Encryption and hashing with `pgcrypto`

The `pgcrypto` extension provides hashing, password hashing, and symmetric and public-key encryption.

```sql
CREATE EXTENSION IF NOT EXISTS pgcrypto;
```

**Hashes** (`digest`) are one-way and deterministic. They suit checksums and fingerprints, not passwords:

```sql
SELECT encode(digest('hello', 'sha256'), 'hex') AS sha256,
       encode(hmac('hello', 'secret-key', 'sha256'), 'hex') AS hmac_sha256;
```
```
                              sha256                              |                           hmac_sha256
------------------------------------------------------------------+------------------------------------------------------------------
 2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824 | 98e7ffb964bb5a3f902db1fc101a5baa98b6f2cd56858210c9d70f26ac762fc7
(1 row)
```

An **HMAC** mixes in a secret key, so only someone with the key can produce or check the value (for example, to sign tokens or pseudonymise ids).

**Password hashing** with `crypt` and `gen_salt`: every hash gets a random salt and a configurable cost, so equal passwords give different hashes and brute force is slow. Store the hash, then check a login by hashing the attempt with the stored hash as the salt:

```sql
CREATE TEMP TABLE app_users (username text PRIMARY KEY, pw_hash text NOT NULL);
INSERT INTO app_users VALUES
  ('asha', crypt('correct horse', gen_salt('bf', 8))),
  ('ben',  crypt('correct horse', gen_salt('bf', 8)));

SELECT username, left(pw_hash, 7) AS algorithm_and_cost, length(pw_hash) AS hash_length,
       pw_hash = crypt('correct horse', pw_hash) AS right_password,
       pw_hash = crypt('wrong guess',  pw_hash) AS wrong_password
FROM app_users ORDER BY username;

SELECT count(DISTINCT pw_hash) AS distinct_hashes_for_same_password FROM app_users;
```
```
INSERT 0 2

 username | algorithm_and_cost | hash_length | right_password | wrong_password
----------+--------------------+-------------+----------------+----------------
 asha     | $2a$08$            |          60 | t              | f
 ben      | $2a$08$            |          60 | t              | f
(2 rows)

 distinct_hashes_for_same_password
-----------------------------------
                                 2
(1 row)
```

`$2a$08$` means bcrypt with cost 8 (2⁸ rounds). Raise the cost as hardware gets faster.

**Symmetric encryption** with OpenPGP functions. The output differs every time (random session key), but decrypts with the right key:

```sql
SELECT pgp_sym_decrypt(pgp_sym_encrypt('4111 1111 1111 1111', 'k3y'), 'k3y') AS round_trip,
       pgp_sym_encrypt('same', 'k3y') = pgp_sym_encrypt('same', 'k3y') AS ciphertexts_equal;
```
```
     round_trip      | ciphertexts_equal
---------------------+-------------------
 4111 1111 1111 1111 | f
(1 row)
```

```sql error
SELECT pgp_sym_decrypt(pgp_sym_encrypt('4111 1111 1111 1111', 'k3y'), 'wrong key');
```
```
ERROR:  Wrong key or corrupt data
```

The weak point of database-side encryption is the **key**: if it travels in the SQL text, it can end up in logs and `pg_stat_statements`. Prefer encrypting in the application or using storage-level encryption, and use `pgcrypto` for hashing and for occasional column encryption with keys kept outside the database.

---

## 9. Prepared statements and SQL injection

`PREPARE` parses and plans a statement once with **parameters** (`$1`, `$2`, ...), and `EXECUTE` runs it with values:

```sql
PREPARE customer_orders(int) AS
  SELECT order_id, status FROM orders WHERE customer_id = $1 ORDER BY order_id;

EXECUTE customer_orders(1);
EXECUTE customer_orders(2);

SELECT name, parameter_types, generic_plans, custom_plans FROM pg_prepared_statements;
DEALLOCATE customer_orders;
```
```
 order_id |  status
----------+-----------
      101 | delivered
      103 | delivered
      108 | shipped
(3 rows)

 order_id |  status
----------+-----------
      102 | delivered
      106 | delivered
      112 | pending
(3 rows)

      name       | parameter_types | generic_plans | custom_plans
-----------------+-----------------+---------------+--------------
 customer_orders | {integer}       |             0 |            2
(1 row)
```

For the first five executions PostgreSQL builds a **custom plan** for the actual values, then switches to a **generic plan** if it is not more expensive on average. `plan_cache_mode` can force either. Prepared statements last for the session. Client drivers create them for you when you pass parameters (unnamed, or named for reuse).

The **security** benefit: a parameter is always a **value**, never SQL. Building SQL by concatenating user input allows **SQL injection**. Below, a function concatenates its argument into dynamic SQL:

```sql
CREATE FUNCTION find_customers_unsafe(p_name text) RETURNS SETOF customers
LANGUAGE plpgsql AS $$
BEGIN
  RETURN QUERY EXECUTE 'SELECT * FROM customers WHERE name = ''' || p_name || '''';
END $$;

SELECT count(*) AS normal_input   FROM find_customers_unsafe('Asha Rao');
SELECT count(*) AS injected_input FROM find_customers_unsafe($$x' OR '1'='1$$);
```
```
 normal_input
--------------
            1
(1 row)

 injected_input
----------------
              8
(1 row)
```

The input `x' OR '1'='1` closed the string literal and added a condition that is always true, so the query returned **every** customer. With a parameter (`USING`), the same input is just an odd name:

```sql
CREATE FUNCTION find_customers_safe(p_name text) RETURNS SETOF customers
LANGUAGE plpgsql AS $$
BEGIN
  RETURN QUERY EXECUTE 'SELECT * FROM customers WHERE name = $1' USING p_name;
END $$;

SELECT count(*) AS normal_input   FROM find_customers_safe('Asha Rao');
SELECT count(*) AS injected_input FROM find_customers_safe($$x' OR '1'='1$$);
```
```
 normal_input
--------------
            1
(1 row)

 injected_input
----------------
              0
(1 row)
```

Rules:

- Pass **values** as parameters: `$1` in `PREPARE`, `USING` in PL/pgSQL `EXECUTE`, placeholders in client drivers.
- **Identifiers** (table and column names) cannot be parameters. Quote them with `format('%I', name)` or `quote_ident`, and better, check them against an allow-list.
- `format('%L', value)` quotes a literal safely when you really must build SQL text.

---

## 10. BigQuery: IAM, row and column security, AEAD, query parameters

### 10.1 IAM and `GRANT`

**BigQuery.** Access is controlled by **IAM roles** granted to Google identities (`user:`, `group:`, `serviceAccount:`, `domain:`) on a project, dataset, table or view. The common predefined roles are `roles/bigquery.dataViewer` (read), `roles/bigquery.dataEditor` (read and write), `roles/bigquery.user` (run jobs, create datasets) and `roles/bigquery.jobUser` (run jobs). Datasets and tables can be granted in SQL:

```bigquery
GRANT `roles/bigquery.dataViewer`
ON SCHEMA shop
TO "group:analysts@example.com";

GRANT `roles/bigquery.dataEditor`
ON TABLE shop.orders
TO "serviceAccount:etl@example-project.iam.gserviceaccount.com";

REVOKE `roles/bigquery.dataViewer`
ON SCHEMA shop
FROM "group:analysts@example.com";
```

Running queries also needs permission to create **jobs** in a project (`roles/bigquery.jobUser`), which is separate from permission to read the data.

**Authorized views** play the role of PostgreSQL's owner-privilege views: a view in one dataset is authorized to read another dataset, so users can query the view without access to the underlying tables.

### 10.2 Row-level security

```bigquery
CREATE ROW ACCESS POLICY uk_only
ON shop.customers
GRANT TO ("group:uk-sales@example.com")
FILTER USING (country = 'UK');

CREATE ROW ACCESS POLICY own_rows
ON shop.orders
GRANT TO ("domain:example.com")
FILTER USING (customer_id IN (SELECT customer_id FROM shop.customers WHERE email = SESSION_USER()));
```

As in PostgreSQL, once a table has any row access policy, users who are not in any policy's grantee list see **no rows**. `DROP ALL ROW ACCESS POLICIES ON shop.customers` removes them.

### 10.3 Column-level security and masking

Columns are protected with **policy tags** from a Data Catalog taxonomy: only principals with the Fine-Grained Reader role on a tag can read tagged columns. **Dynamic data masking** returns a masked value (`NULL`, a hash, the last four characters, and so on) to users with a masked-reader role instead of an error. Both are configured on the table schema and taxonomy, not with SQL statements.

### 10.4 AEAD encryption

BigQuery's **AEAD** functions encrypt values with keysets (authenticated encryption with associated data):

```bigquery
-- sqlglot: skip (SQLGlot does not parse the dotted KEYS./AEAD. function names)
DECLARE keyset BYTES DEFAULT KEYS.NEW_KEYSET('AEAD_AES_GCM_256');

SELECT
  customer_id,
  AEAD.ENCRYPT(keyset, email, CAST(customer_id AS STRING)) AS email_encrypted
FROM shop.customers;

-- decrypt with the same keyset and the same additional data
SELECT AEAD.DECRYPT_STRING(keyset,
         AEAD.ENCRYPT(keyset, 'secret', 'ctx'), 'ctx') AS round_trip;
```

The third argument is **additional data**: it is not encrypted, but decryption fails unless the same value is given, which binds a ciphertext to its row. `DETERMINISTIC_ENCRYPT` gives the same ciphertext for the same input, which allows joins and grouping on encrypted columns at the cost of revealing equal values. In production the keyset is itself encrypted with a Cloud KMS key (`KEYS.KEYSET_CHAIN`) instead of living in a variable. A crypto-deletion pattern (deleting a user's key so their data becomes unreadable) is a common use.

### 10.5 Query parameters

BigQuery's equivalent of prepared statements is **named** (`@name`) or **positional** (`?`) query parameters, supplied by the client library or `bq query --parameter`:

```bigquery
SELECT order_id, status
FROM shop.orders
WHERE customer_id = @customer_id
  AND order_date >= @since;
```

As in PostgreSQL, parameters can hold only values, not table or column names. In scripts, `EXECUTE IMMEDIATE ... USING` passes values safely (chapter 14).

---

## 11. Common mistakes

| # | Mistake | What happens | Fix |
|---|---|---|---|
| 1 | Applications connect as a superuser or the table owner | any bug or injection can do anything; RLS is bypassed | a dedicated login role with only the needed grants |
| 2 | Granting to individual users | access is unmanageable | grant to group roles; add users to groups |
| 3 | `GRANT ... ON ALL TABLES` and expecting it to cover future tables | new tables are not readable | `ALTER DEFAULT PRIVILEGES` |
| 4 | Forgetting `USAGE` on the schema | "permission denied for schema" despite table grants | `GRANT USAGE ON SCHEMA` |
| 5 | `SECURITY DEFINER` without `SET search_path` | privilege escalation through objects in the caller's schemas | always set `search_path`; revoke from `PUBLIC` |
| 6 | Testing RLS as the owner or superuser | policies seem to do nothing | `SET ROLE` to the application role; `FORCE ROW LEVEL SECURITY` |
| 7 | Storing passwords with `md5()` or `digest()` | fast to brute-force; equal passwords visible | `crypt(pw, gen_salt('bf', cost))` |
| 8 | Encryption keys in SQL text | keys end up in logs | encrypt in the application; keep keys in a key manager |
| 9 | Concatenating user input into SQL | SQL injection | parameters (`$1`, `USING`, `@param`); `%I` for identifiers |
| 10 | `SELECT *` in code for a role with column grants | permission denied when a column is hidden | list the columns |
| 11 | BigQuery users given `dataViewer` but no job permission | cannot run queries | `jobUser` on the project where jobs run |

---

## 12. Exercises

1. **Roles.** Create a group role `finance` and a login role `farah` in it. Grant `finance` read access to `orders` and `order_items` only. Show what `farah` can and cannot read with `SET ROLE`.
2. **Column privileges.** Let `support` read every column of `customers` except `email`, and update only `city`. Prove it with three statements.
3. **Default privileges.** Make every table that `app_owner` creates in a new schema `staging` readable by `finance` and writable by `web_app`, and test it.
4. **RLS.** Enable RLS on `events` so that `web_app` sees only events whose `user_id` equals `app.customer_id`. What does a `count(*)` return with no setting? With `app.customer_id = 2`?
5. **Restrictive policy.** Add a `RESTRICTIVE` policy on `orders` for `web_app` that also hides cancelled orders. Show the rows customer 1 sees.
6. **Definer function.** Write a `SECURITY DEFINER` function `customer_email_domain(id)` that returns only the domain part of a customer's email to `reporting`, who cannot read `email` directly.
7. **Passwords.** Write a function `check_login(username, password)` that returns true or false using the `app_users` table and `crypt`.
8. **Injection.** Write a PL/pgSQL function `count_rows(p_table text)` that counts the rows of a table given by name, safely. What happens when you call it with `'customers; DROP TABLE orders'`?
9. **BigQuery.** Write a row access policy so that `group:emea@example.com` sees only customers in the UK, Spain and Nigeria, and a `GRANT` that lets the same group read the `shop` dataset.

---

## 13. Cheat sheet

```
ROLES          CREATE ROLE r [LOGIN] [PASSWORD '..'] [IN ROLE g] [SUPERUSER|CREATEDB|CREATEROLE|BYPASSRLS]
               GRANT g TO r;  REVOKE g FROM r;   pg_roles, pg_auth_members
               predefined: pg_read_all_data, pg_write_all_data, pg_monitor
GRANT          GRANT SELECT, INSERT, UPDATE, DELETE ON t1, t2 TO r;  GRANT SELECT (c1, c2) ON t TO r
               GRANT USAGE ON SCHEMA s TO r;  GRANT EXECUTE ON FUNCTION f(int) TO r
               GRANT .. ON ALL TABLES IN SCHEMA s TO r;   .. WITH GRANT OPTION
REVOKE         REVOKE .. FROM r | PUBLIC;   functions are EXECUTE-able by PUBLIC by default
DEFAULTS       ALTER DEFAULT PRIVILEGES FOR ROLE owner IN SCHEMA s GRANT SELECT ON TABLES TO r
CHECK          SET ROLE r; .. RESET ROLE;   current_user / session_user
               has_table_privilege('r','t','SELECT')  has_column_privilege(..)  role_table_grants, column_privileges
RLS            ALTER TABLE t ENABLE [FORCE] ROW LEVEL SECURITY
               CREATE POLICY p ON t [AS RESTRICTIVE] FOR ALL|SELECT|INSERT|UPDATE|DELETE TO r
                 USING (row visible?) WITH CHECK (new row allowed?)
               tenant: nullif(current_setting('app.tenant', true), '')::int   no policy → no rows; owner/superuser bypass
DEFINER        CREATE FUNCTION .. SECURITY DEFINER SET search_path = pg_catalog, public ..
               REVOKE EXECUTE .. FROM PUBLIC;   views: WITH (security_invoker = true)
PGCRYPTO       digest(x,'sha256')  hmac(x,key,'sha256')  crypt(pw, gen_salt('bf', 8)); check: h = crypt(try, h)
               pgp_sym_encrypt(text, key) / pgp_sym_decrypt(bytea, key)   gen_random_bytes(n)
PREPARED       PREPARE p(int) AS .. $1 ..;  EXECUTE p(42);  DEALLOCATE p;  pg_prepared_statements
INJECTION      values: $1 / USING / @param;  identifiers: format('%I'), allow-list;  literals: format('%L')
BIGQUERY       GRANT `roles/bigquery.dataViewer` ON SCHEMA ds TO "group:x@y";  authorized views
               CREATE ROW ACCESS POLICY p ON t GRANT TO ("user:..") FILTER USING (expr)
               policy tags (column security), dynamic masking
               KEYS.NEW_KEYSET('AEAD_AES_GCM_256'); AEAD.ENCRYPT(ks, x, aad); AEAD.DECRYPT_STRING(ks, c, aad)
               DETERMINISTIC_ENCRYPT; query parameters @name / ?
```

---

### Sources

- PostgreSQL 19 documentation: Database Roles (role attributes, membership, predefined roles), Privileges, `GRANT`, `REVOKE`, `ALTER DEFAULT PRIVILEGES`, `SET ROLE`, Row Security Policies, `CREATE POLICY`, `CREATE FUNCTION` (writing `SECURITY DEFINER` functions safely), `CREATE VIEW` (`security_invoker`), `pgcrypto`, `PREPARE`, `EXECUTE`, `pg_prepared_statements`, PL/pgSQL executing dynamic commands, System Information Functions (`has_table_privilege`), `information_schema.role_table_grants` and `column_privileges`.
- BigQuery documentation: Access control with IAM, BigQuery predefined roles, DCL statements (`GRANT`, `REVOKE`), Authorized views, Row-level security (`CREATE ROW ACCESS POLICY`), Column-level access control and dynamic data masking, AEAD encryption concepts and functions, Running parameterized queries.
- All PostgreSQL outputs and error messages above were produced by running the examples on PostgreSQL 19.0 (PGlite 0.6.1).
