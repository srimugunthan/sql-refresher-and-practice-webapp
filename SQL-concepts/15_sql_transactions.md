# SQL Transactions: A Hands-On Tutorial

Every PostgreSQL example here was run on **PostgreSQL 19.0** (PGlite 0.6.1) against the sample database in `seed/seed_postgres.sql`, and the outputs shown are real. BigQuery examples (marked **BigQuery**) were **not run**: they follow the GoogleSQL reference and were syntax-checked with SQLGlot. In result tables, `NULL` means SQL NULL.

All examples run in a **single session**, so this chapter covers what a transaction does for *one* connection: grouping, undoing and error handling. What happens when *several* sessions run at once (isolation anomalies, locks, deadlocks, MVCC) is covered in Part 2, "Transactions & Concurrency".

**Contents**

1. The mental model
2. `BEGIN` and `COMMIT`
3. `ROLLBACK`
4. An error aborts the whole transaction
5. `SAVEPOINT`, `ROLLBACK TO`, `RELEASE`
6. What is (and is not) transactional
7. Transaction options: isolation level, `READ ONLY`, `SET LOCAL`
8. Transactions inside functions and procedures
9. BigQuery multi-statement transactions
10. Common mistakes
11. Exercises
12. Cheat sheet

---

## 1. The mental model

A **transaction** is a group of statements that succeed or fail **as one unit**. The classic example is a transfer: take 100 from account A and add 100 to account B. If the program crashes between the two updates, money must not disappear.

Transactions give four guarantees, **ACID**:

| Letter | Guarantee | Meaning in practice |
|---|---|---|
| **A**tomicity | all or nothing | after `ROLLBACK` or an error, none of the transaction's changes remain |
| **C**onsistency | constraints hold | every committed state satisfies the `CHECK`, `UNIQUE` and foreign-key constraints |
| **I**solation | sessions do not see each other's unfinished work | other sessions see your changes only after `COMMIT` |
| **D**urability | committed means saved | after `COMMIT` returns, the change survives a crash |

**Autocommit.** Without an explicit `BEGIN`, PostgreSQL wraps **every statement in its own transaction**. A single `UPDATE` that touches 1,000 rows is still atomic: it changes all of them or none. You only need `BEGIN ... COMMIT` when **several statements** must succeed together.

```
autocommit:     [UPDATE a]  [UPDATE b]         two transactions; a crash in between leaves half the transfer
explicit:       BEGIN [UPDATE a  UPDATE b] COMMIT    one transaction; all or nothing
```

BigQuery also runs each statement atomically. Its **multi-statement transactions** (section 9) group several DML statements, but there are no savepoints.

---

## 2. `BEGIN` and `COMMIT`

The examples use a small `accounts` table. Each section starts by recreating it, so every section can be run on its own.

```sql
DROP TABLE IF EXISTS accounts;
CREATE TEMP TABLE accounts (
  id      int PRIMARY KEY,
  owner   text NOT NULL,
  balance numeric(10,2) NOT NULL CHECK (balance >= 0)
);
INSERT INTO accounts VALUES (1, 'Alice', 500), (2, 'Bob', 100);
```
```
NOTICE:  table "accounts" does not exist, skipping

INSERT 0 2
```

A transfer of 150 from Alice to Bob, as one transaction:

```sql
BEGIN;
UPDATE accounts SET balance = balance - 150 WHERE id = 1;
UPDATE accounts SET balance = balance + 150 WHERE id = 2;
COMMIT;

SELECT * FROM accounts ORDER BY id;
```
```
UPDATE 1

UPDATE 1

COMMIT

 id | owner | balance
----+-------+---------
  1 | Alice |  350.00
  2 | Bob   |  250.00
(2 rows)
```

`BEGIN` and `START TRANSACTION` are the same. `COMMIT` and `END` are the same. Inside the transaction your own session already sees its changes. Other sessions see them only after `COMMIT`.

`now()` (also `current_timestamp`) returns the **start time of the transaction**, so it is the same for every statement inside it. `clock_timestamp()` is the real time and changes on each call:

```sql
BEGIN;
CREATE TEMP TABLE stamps (step int, tx_time timestamptz, real_time timestamptz);
INSERT INTO stamps VALUES (1, now(), clock_timestamp());
SELECT pg_sleep(0.05);
INSERT INTO stamps VALUES (2, now(), clock_timestamp());
SELECT count(DISTINCT tx_time) AS distinct_now, count(DISTINCT real_time) AS distinct_clock FROM stamps;
ROLLBACK;
```
```
INSERT 0 1

 pg_sleep
----------

(1 row)

INSERT 0 1

 distinct_now | distinct_clock
--------------+----------------
            1 |              2
(1 row)

ROLLBACK
```

Both inserts got the **same** `now()` even though 50 ms passed between them, while `clock_timestamp()` differs. That is why every row inserted in one transaction gets the same `DEFAULT now()` timestamp. Use `clock_timestamp()` to time steps inside a transaction. (The `ROLLBACK` also removes the `stamps` table: DDL is transactional, see section 6.)

---

## 3. `ROLLBACK`

`ROLLBACK` throws away **everything** done since `BEGIN`.

```sql
DROP TABLE IF EXISTS accounts;
CREATE TEMP TABLE accounts (id int PRIMARY KEY, owner text NOT NULL, balance numeric(10,2) NOT NULL CHECK (balance >= 0));
INSERT INTO accounts VALUES (1, 'Alice', 500), (2, 'Bob', 100);

BEGIN;
DELETE FROM accounts;
SELECT count(*) AS inside_transaction FROM accounts;
ROLLBACK;

SELECT count(*) AS after_rollback FROM accounts;
```
```
INSERT 0 2

DELETE 2

 inside_transaction
--------------------
                  0
(1 row)

ROLLBACK

 after_rollback
----------------
              2
(1 row)
```

This is the safest way to try out a risky `UPDATE` or `DELETE`: run it inside `BEGIN`, check the result (`RETURNING`, or a `SELECT`), then decide between `COMMIT` and `ROLLBACK`.

```sql
BEGIN;
UPDATE accounts SET balance = balance * 1.10 RETURNING id, owner, balance;
ROLLBACK;
```
```
 id | owner | balance
----+-------+---------
  1 | Alice |  550.00
  2 | Bob   |  110.00
(2 rows)

UPDATE 2

ROLLBACK
```

---

## 4. An error aborts the whole transaction

In PostgreSQL, **any error inside a transaction block puts the transaction into the aborted state**. Every later statement is refused until the transaction ends, and the only possible outcome is a rollback, even if you type `COMMIT`.

Here the transfer of 600 fails because Alice would go below zero (the `CHECK` constraint):

```sql error
DROP TABLE IF EXISTS accounts;
CREATE TEMP TABLE accounts (id int PRIMARY KEY, owner text NOT NULL, balance numeric(10,2) NOT NULL CHECK (balance >= 0));
INSERT INTO accounts VALUES (1, 'Alice', 500), (2, 'Bob', 100);

BEGIN;
UPDATE accounts SET balance = balance + 600 WHERE id = 2;
UPDATE accounts SET balance = balance - 600 WHERE id = 1;
SELECT * FROM accounts;
COMMIT;
```
```
INSERT 0 2

UPDATE 1

ERROR:  new row for relation "accounts" violates check constraint "accounts_balance_check"
DETAIL:  Failing row contains (1, Alice, -100.00).

ERROR:  current transaction is aborted, commands ignored until end of transaction block

ROLLBACK
```

Three things to notice:

1. The **first** `UPDATE` succeeded (Bob +600), but it is undone with the rest. Atomicity means Bob does not get money that Alice never paid.
2. The `SELECT` is **refused** with "current transaction is aborted".
3. `COMMIT` on an aborted transaction reports **`ROLLBACK`**: nothing is saved.

```sql
SELECT * FROM accounts ORDER BY id;
```
```
 id | owner | balance
----+-------+---------
  1 | Alice |  500.00
  2 | Bob   |  100.00
(2 rows)
```

Other databases (and BigQuery scripts) may only fail the one statement and let you continue. PostgreSQL's rule is stricter, and the way to recover from an expected error without losing the whole transaction is a **savepoint**.

---

## 5. `SAVEPOINT`, `ROLLBACK TO`, `RELEASE`

A **savepoint** marks a point inside a transaction. `ROLLBACK TO SAVEPOINT name` undoes only the work after that mark (and clears the aborted state), while the work before it stays. `RELEASE SAVEPOINT name` forgets the mark and keeps the work.

```sql
DROP TABLE IF EXISTS accounts;
CREATE TEMP TABLE accounts (id int PRIMARY KEY, owner text NOT NULL, balance numeric(10,2) NOT NULL CHECK (balance >= 0));
INSERT INTO accounts VALUES (1, 'Alice', 500), (2, 'Bob', 100);

BEGIN;
INSERT INTO accounts VALUES (3, 'Carol', 50);
SAVEPOINT before_bonus;
UPDATE accounts SET balance = balance + 1000 WHERE id = 3;
SELECT owner, balance FROM accounts WHERE id = 3;
ROLLBACK TO SAVEPOINT before_bonus;
SELECT owner, balance FROM accounts WHERE id = 3;
COMMIT;
```
```
INSERT 0 2

INSERT 0 1

UPDATE 1

 owner | balance
-------+---------
 Carol | 1050.00
(1 row)

ROLLBACK

 owner | balance
-------+---------
 Carol |   50.00
(1 row)

COMMIT
```

Carol's insert (before the savepoint) is committed, and the bonus (after it) is gone.

### 5.1 Recovering from an error

The main use of savepoints is to **survive an expected error** without losing earlier work. Below, a batch of three inserts is loaded and the duplicate is skipped:

```sql error
DROP TABLE IF EXISTS accounts;
CREATE TEMP TABLE accounts (id int PRIMARY KEY, owner text NOT NULL, balance numeric(10,2) NOT NULL CHECK (balance >= 0));
INSERT INTO accounts VALUES (1, 'Alice', 500), (2, 'Bob', 100);

BEGIN;
SAVEPOINT row_a;
INSERT INTO accounts VALUES (3, 'Carol', 50);
RELEASE SAVEPOINT row_a;

SAVEPOINT row_b;
INSERT INTO accounts VALUES (1, 'Duplicate Alice', 10);
ROLLBACK TO SAVEPOINT row_b;

SAVEPOINT row_c;
INSERT INTO accounts VALUES (4, 'Dan', 75);
RELEASE SAVEPOINT row_c;
COMMIT;

SELECT * FROM accounts ORDER BY id;
```
```
INSERT 0 2

INSERT 0 1

ERROR:  duplicate key value violates unique constraint "accounts_pkey"
DETAIL:  Key (id)=(1) already exists.

ROLLBACK

INSERT 0 1

COMMIT

 id | owner | balance
----+-------+---------
  1 | Alice |  500.00
  2 | Bob   |  100.00
  3 | Carol |   50.00
  4 | Dan   |   75.00
(4 rows)
```

This is exactly what client libraries do when they offer "retry this statement" inside a transaction, and what psql's `\set ON_ERROR_ROLLBACK on` does automatically for every statement. A savepoint is a **subtransaction**: it has a cost, so use one per risky step, not one per row in a million-row load. For bulk loads, `INSERT ... ON CONFLICT DO NOTHING` (chapter 12) avoids the error entirely.

Savepoints nest. Rolling back to an earlier savepoint also discards every savepoint created after it:

```sql error
BEGIN;
SAVEPOINT s1;
SAVEPOINT s2;
ROLLBACK TO SAVEPOINT s1;
RELEASE SAVEPOINT s2;
ROLLBACK;
```
```
ROLLBACK

ERROR:  savepoint "s2" does not exist

ROLLBACK
```

---

## 6. What is (and is not) transactional

### 6.1 DDL is transactional in PostgreSQL

`CREATE TABLE`, `ALTER TABLE`, `DROP TABLE` and most other DDL can be rolled back. This makes schema migrations safe: if step 3 of 5 fails, the first two steps disappear too.

```sql
BEGIN;
CREATE TABLE migration_test (id int);
ALTER TABLE customers ADD COLUMN loyalty_tier text;
SELECT count(*) AS new_column_exists FROM information_schema.columns
WHERE table_name = 'customers' AND column_name = 'loyalty_tier';
ROLLBACK;

SELECT to_regclass('migration_test') AS table_after_rollback,
       (SELECT count(*) FROM information_schema.columns
        WHERE table_name = 'customers' AND column_name = 'loyalty_tier') AS column_after_rollback;
```
```
 new_column_exists
-------------------
                 1
(1 row)

ROLLBACK

 table_after_rollback | column_after_rollback
----------------------+-----------------------
 NULL                 |                     0
(1 row)
```

A few commands cannot run inside a transaction block at all, because they manage their own transactions: `CREATE DATABASE`, `VACUUM`, `CREATE INDEX CONCURRENTLY`, and `ALTER SYSTEM`.

```sql error
BEGIN;
VACUUM accounts;
ROLLBACK;
```
```
ERROR:  VACUUM cannot run inside a transaction block

ROLLBACK
```

### 6.2 Sequences are not rolled back

`nextval()` is **never undone**. If it were, two concurrent transactions could be handed the same number. The cost is **gaps** in identity and serial columns after a rollback or a failed insert:

```sql
DROP TABLE IF EXISTS tickets;
CREATE TEMP TABLE tickets (id int GENERATED ALWAYS AS IDENTITY, note text);

INSERT INTO tickets (note) VALUES ('first');
BEGIN;
INSERT INTO tickets (note) VALUES ('rolled back');
ROLLBACK;
INSERT INTO tickets (note) VALUES ('second');

SELECT * FROM tickets ORDER BY id;
```
```
NOTICE:  table "tickets" does not exist, skipping

INSERT 0 1

INSERT 0 1

ROLLBACK

INSERT 0 1

 id |  note
----+--------
  1 | first
  3 | second
(2 rows)
```

Id 2 was used by the rolled-back insert and is gone. Never rely on identity values being gapless. If you need a gapless invoice number, keep a counter row and `UPDATE ... RETURNING` it in the same transaction (which serialises every writer on that row).

---

## 7. Transaction options: isolation level, `READ ONLY`, `SET LOCAL`

`BEGIN` takes options that apply only to that transaction:

```sql error
BEGIN ISOLATION LEVEL REPEATABLE READ, READ ONLY;
SHOW transaction_isolation;
SHOW transaction_read_only;
UPDATE customers SET city = 'Paris' WHERE customer_id = 1;
ROLLBACK;
```
```
 transaction_isolation
-----------------------
 repeatable read
(1 row)

 transaction_read_only
-----------------------
 on
(1 row)

ERROR:  cannot execute UPDATE in a read-only transaction

ROLLBACK
```

The four standard isolation levels are `READ UNCOMMITTED` (treated as `READ COMMITTED` in PostgreSQL), `READ COMMITTED` (the default), `REPEATABLE READ` and `SERIALIZABLE`. They only matter when other sessions write at the same time. Part 2 explains the anomalies each level prevents. A `READ ONLY` transaction is a cheap safety net for reports and ad-hoc queries.

`SET LOCAL` changes a setting **until the end of the current transaction**, which is the safe way to change a setting for one risky operation:

```sql
SHOW statement_timeout;
BEGIN;
SET LOCAL statement_timeout = '5s';
SHOW statement_timeout;
COMMIT;
SHOW statement_timeout;
```
```
 statement_timeout
-------------------
 0
(1 row)

 statement_timeout
-------------------
 5s
(1 row)

COMMIT

 statement_timeout
-------------------
 0
(1 row)
```

Plain `SET` inside a transaction also lasts beyond `COMMIT` (but is undone by `ROLLBACK`). `SET LOCAL` is the one to use in transactions and in pooled connections, where a leftover session setting would leak to the next user.

`COMMIT AND CHAIN` (and `ROLLBACK AND CHAIN`) end the transaction and immediately start a new one with the same options, which is handy in batch jobs:

```sql
BEGIN READ ONLY;
SELECT count(*) AS orders FROM orders;
COMMIT AND CHAIN;
SHOW transaction_read_only;
COMMIT;
```
```
 orders
--------
     12
(1 row)

COMMIT

 transaction_read_only
-----------------------
 on
(1 row)

COMMIT
```

---

## 8. Transactions inside functions and procedures

A **function** always runs inside the caller's transaction. It cannot `COMMIT` or `ROLLBACK`. A PL/pgSQL `BEGIN ... EXCEPTION ... END` block (chapter 14) is an implicit **savepoint**: when the exception is caught, only the work inside that block is undone.

```sql
DROP TABLE IF EXISTS accounts;
CREATE TEMP TABLE accounts (id int PRIMARY KEY, owner text NOT NULL, balance numeric(10,2) NOT NULL CHECK (balance >= 0));
INSERT INTO accounts VALUES (1, 'Alice', 500), (2, 'Bob', 100);

CREATE OR REPLACE FUNCTION pg_temp.try_transfer(p_from int, p_to int, p_amount numeric)
RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  UPDATE accounts SET balance = balance + p_amount WHERE id = p_to;
  UPDATE accounts SET balance = balance - p_amount WHERE id = p_from;
  RETURN 'ok';
EXCEPTION WHEN check_violation THEN
  RETURN 'refused: insufficient funds';
END $$;

SELECT pg_temp.try_transfer(1, 2, 600) AS big, pg_temp.try_transfer(1, 2, 50) AS small;
SELECT * FROM accounts ORDER BY id;
```
```
INSERT 0 2

             big             | small
-----------------------------+-------
 refused: insufficient funds | ok
(1 row)

 id | owner | balance
----+-------+---------
  1 | Alice |  450.00
  2 | Bob   |  150.00
(2 rows)
```

The failed transfer's first `UPDATE` (Bob +600) was undone by the exception block. The successful one went through, and the outer statement was not aborted.

A **procedure** called with `CALL` outside an explicit transaction block **can** `COMMIT` and `ROLLBACK`, which lets a long batch job commit in chunks:

```sql
DROP TABLE IF EXISTS batch_log;
CREATE TEMP TABLE batch_log (batch int, rows_done int);

CREATE OR REPLACE PROCEDURE pg_temp.process_in_batches(p_batches int)
LANGUAGE plpgsql AS $$
BEGIN
  FOR b IN 1..p_batches LOOP
    INSERT INTO batch_log VALUES (b, b * 1000);
    IF b = 2 THEN
      ROLLBACK;          -- pretend batch 2 failed validation: undo only batch 2
    ELSE
      COMMIT;            -- make this batch permanent before starting the next
    END IF;
  END LOOP;
END $$;

CALL pg_temp.process_in_batches(3);
SELECT * FROM batch_log ORDER BY batch;
```
```
NOTICE:  table "batch_log" does not exist, skipping

CALL

 batch | rows_done
-------+-----------
     1 |      1000
     3 |      3000
(2 rows)
```

If the same procedure is called inside `BEGIN ... COMMIT`, its `COMMIT` fails with "invalid transaction termination": the caller owns the transaction.

---

## 9. BigQuery multi-statement transactions

**BigQuery.** Every DML statement is atomic on its own. To make several statements atomic together, wrap them in `BEGIN TRANSACTION ... COMMIT TRANSACTION` inside a script:

```bigquery
BEGIN TRANSACTION;

INSERT INTO shop.orders (order_id, customer_id, order_date, status)
VALUES (113, 2, DATE '2024-06-01', 'pending');

INSERT INTO shop.order_items (order_id, product_id, quantity, unit_price)
VALUES (113, 1, 2, 25.00), (113, 3, 1, 89.99);

COMMIT TRANSACTION;
```

To roll back on any error, put the transaction in a block with an exception handler:

```bigquery
BEGIN
  BEGIN TRANSACTION;

  UPDATE shop.products SET price = price * 1.10 WHERE category = 'Stationery';
  DELETE FROM shop.order_items WHERE order_id = 105;
  DELETE FROM shop.orders WHERE order_id = 105;

  COMMIT TRANSACTION;
EXCEPTION WHEN ERROR THEN
  SELECT @@error.message AS failed_because;
  ROLLBACK TRANSACTION;
END;
```

How BigQuery transactions differ from PostgreSQL's:

| | PostgreSQL | BigQuery |
|---|---|---|
| Start / end | `BEGIN` / `COMMIT` / `ROLLBACK` | `BEGIN TRANSACTION` / `COMMIT TRANSACTION` / `ROLLBACK TRANSACTION`, in a script or across the queries of a **session** |
| Savepoints | yes | no |
| Isolation | `READ COMMITTED` by default, configurable | **snapshot isolation**: the transaction reads the tables as of its start |
| Concurrent writers | row locks; the second writer waits | conflicting DML on the same table: one transaction **fails at commit** and must be retried |
| DDL | transactional | only on temporary tables and functions; DDL on permanent tables is not allowed inside the transaction |
| After an error | transaction aborted, everything rolled back | the statement fails; without a handler the script stops and the transaction rolls back |
| Limits | none that matter here | a maximum duration and a maximum number of tables per transaction (see the current quotas page) |

Because BigQuery DML rewrites storage in large units, **batch your changes**: one `MERGE` per table per run is far better than thousands of small transactions.

---

## 10. Common mistakes

| # | Mistake | What happens | Fix |
|---|---|---|---|
| 1 | Two related updates without `BEGIN` | a crash between them leaves half the change | one transaction |
| 2 | Continuing after an error in a PostgreSQL transaction | "current transaction is aborted" on every statement | `ROLLBACK`, or use a savepoint around the risky step |
| 3 | Typing `COMMIT` after an error and assuming it saved | it reports `ROLLBACK`; nothing is saved | check the command tag; handle the error |
| 4 | Leaving a session "idle in transaction" | holds locks, blocks `VACUUM`, bloats tables | keep transactions short; set `idle_in_transaction_session_timeout` |
| 5 | Expecting identity values with no gaps | rolled-back inserts burn numbers | treat ids as opaque; use a counter row for gapless numbers |
| 6 | Using `now()` to time steps inside a transaction | it never changes | `clock_timestamp()` |
| 7 | One savepoint per row in a huge load | subtransaction overhead | `ON CONFLICT`, or validate in a staging table first |
| 8 | `SET` instead of `SET LOCAL` in pooled connections | settings leak to the next user | `SET LOCAL` inside the transaction |
| 9 | `COMMIT` inside a function | not allowed | use a procedure called outside a transaction block |
| 10 | Many tiny BigQuery transactions on the same table | commit conflicts and slow DML | batch into one `MERGE` per run |

---

## 11. Exercises

Use the `accounts` table from section 2 unless an exercise says otherwise.

1. **Transfer.** Move 200 from Bob to Alice in one transaction and show the balances. Then try to move 1000 from Bob to Alice. What does `COMMIT` report, and what are the balances afterwards?
2. **Preview.** Inside a transaction, cancel every pending order in `orders` with `RETURNING`. Count how many orders are still pending inside the transaction, roll back, and count again.
3. **Savepoints.** In one transaction, insert three new accounts, where the second one breaks the `CHECK` constraint. Use savepoints so that the first and third are committed.
4. **Nested savepoints.** Create savepoints `a` then `b`, update a balance after each, and `ROLLBACK TO a`. Which updates survive? Can you still `RELEASE b`?
5. **Transactional DDL.** In a transaction, add a `NOT NULL` column with a default to `products`, update it for one product, and roll back. Show that the column is gone.
6. **Gaps.** Create a table with an identity column. Insert a row, then insert a row that violates a `CHECK` constraint (outside any explicit transaction), then insert a valid row. Which ids exist?
7. **Read only.** Start a `READ ONLY` transaction and try `CREATE TEMP TABLE`. Is it allowed? (Read the error message carefully, then check the documentation for which commands a read-only transaction permits.)
8. **Function savepoint.** Write a function `safe_insert_customer(id, name, country)` that returns `'inserted'` or `'duplicate'` by catching `unique_violation`, and call it twice with the same id in one `SELECT`.
9. **Procedure.** Write a procedure that marks pending orders as shipped one at a time, committing after each, and logs each order id to a table.
10. **BigQuery.** Write a transaction that moves all of customer 6's orders to customer 3 and deletes customer 6, rolling back if any statement fails.

---

## 12. Cheat sheet

```
START          BEGIN [ISOLATION LEVEL READ COMMITTED|REPEATABLE READ|SERIALIZABLE] [, READ ONLY|READ WRITE]
               START TRANSACTION ...  (same)
END            COMMIT (= END)          ROLLBACK          COMMIT AND CHAIN / ROLLBACK AND CHAIN
AUTOCOMMIT     each statement outside BEGIN is its own transaction
ERROR          any error -> transaction aborted; later statements refused; COMMIT reports ROLLBACK
SAVEPOINT      SAVEPOINT s;  ROLLBACK TO [SAVEPOINT] s;  RELEASE [SAVEPOINT] s
               ROLLBACK TO keeps work before s, clears the aborted state; nested savepoints after s vanish
DDL            transactional in PG (CREATE/ALTER/DROP can roll back)
               not in a transaction block: VACUUM, CREATE DATABASE, CREATE INDEX CONCURRENTLY, ALTER SYSTEM
SEQUENCES      nextval() is never rolled back -> gaps
TIME           now()/current_timestamp = transaction start; clock_timestamp() = real time
SETTINGS       SET LOCAL x = .. (until end of transaction)   SHOW transaction_isolation
FUNCTIONS      run in caller's transaction; no COMMIT; EXCEPTION block = implicit savepoint
PROCEDURES     CALL p() outside BEGIN may COMMIT / ROLLBACK inside
BIGQUERY       BEGIN TRANSACTION; .. COMMIT TRANSACTION;   ROLLBACK TRANSACTION
               BEGIN .. EXCEPTION WHEN ERROR THEN ROLLBACK TRANSACTION; END;
               snapshot isolation; no savepoints; DDL only on temp objects; conflicts fail at commit
```

---

### Sources

- PostgreSQL 19 documentation: Transactions (tutorial), `BEGIN`, `COMMIT`, `ROLLBACK`, `SAVEPOINT`, `ROLLBACK TO SAVEPOINT`, `RELEASE SAVEPOINT`, `SET TRANSACTION`, `SET` (`LOCAL`), Transaction Isolation, Date/Time Functions (current date/time), Sequence Manipulation Functions, PL/pgSQL Trapping Errors, Transaction Management in procedures.
- BigQuery GoogleSQL reference: Multi-statement transactions, Procedural language (`BEGIN TRANSACTION`, `COMMIT TRANSACTION`, `ROLLBACK TRANSACTION`, exception handling), Sessions, DML quotas and limits.
- All PostgreSQL outputs and error messages above were produced by running the examples on PostgreSQL 19.0 (PGlite 0.6.1).
