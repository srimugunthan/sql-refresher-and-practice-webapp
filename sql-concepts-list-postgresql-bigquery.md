# Exhaustive SQL Programming Concepts (PostgreSQL & BigQuery)

A structured, cumulative list: basics first, then intermediate, advanced, and finally recent features. Covers **PostgreSQL** (19, released Nov 2026) and **BigQuery GoogleSQL**.

**Tags:** **[PG]** PostgreSQL only · **[BQ]** BigQuery only · untagged items exist in both, though syntax or behaviour may differ.

The list has two parts. Section numbers match across them, so a section can appear in both.

- **Part 1: SQL Concepts Practice.** Things you learn by writing and running SQL against a single database.
- **Part 2: Additional Concepts to Know.** Architecture, operations, cloud-platform features, behaviour that needs several concurrent sessions, external services and tooling. Understand these, but you can't practise them in a query editor.

---

# Part 1: SQL Concepts Practice

## 1. Setup & Fundamentals
- Comments (`--`, `/* */`; `#` also in [BQ])
- Identifiers and quoting: `"double quotes"` [PG], `` `backticks` `` [BQ]
- Case sensitivity of identifiers and string comparison
- Schemas and `search_path` [PG]; fully qualified `project.dataset.table` [BQ]

## 2. Data Types
- Integers: `smallint`, `integer`, `bigint` [PG]; `INT64` [BQ]
- Exact numerics: `numeric`/`decimal` [PG]; `NUMERIC`, `BIGNUMERIC` [BQ]
- Floating point: `real`, `double precision` [PG]; `FLOAT64` [BQ]
- Strings: `char`, `varchar`, `text` [PG]; `STRING` [BQ]
- Binary: `bytea` [PG]; `BYTES` [BQ]
- Boolean
- Date and time: `date`, `time`, `timestamp`, `timestamptz`, `interval` [PG]; `DATE`, `TIME`, `DATETIME`, `TIMESTAMP`, `INTERVAL` [BQ]
- `NULL` and three-valued logic
- Arrays: `int[]` [PG]; `ARRAY<T>` [BQ]
- Structured types: composite types [PG]; `STRUCT` [BQ]
- Semi-structured: `json`, `jsonb` [PG]; `JSON` [BQ]
- Range and multirange types [PG]; `RANGE` [BQ]
- `uuid`, `enum`, `domain`, network types (`inet`, `cidr`), `xml` [PG]
- `GEOGRAPHY` [BQ]; `geometry`/`geography` via PostGIS [PG]
- Type casting: `CAST`, `::` [PG], `SAFE_CAST` [BQ]
- Implicit coercion rules

## 3. Operators & Expressions
- Arithmetic, comparison, logical (`AND`, `OR`, `NOT`)
- `BETWEEN`, `IN`, `LIKE`
- `ILIKE`, `SIMILAR TO`, POSIX regex (`~`, `~*`) [PG]
- `REGEXP_CONTAINS`, `REGEXP_EXTRACT` (RE2) [BQ]
- `IS NULL`, `IS TRUE`, `IS DISTINCT FROM`
- `CASE`, `COALESCE`, `NULLIF`, `GREATEST`, `LEAST` (NULL handling differs)
- `IF`, `IFNULL`, `COUNTIF` [BQ]
- Concatenation: `||`, `CONCAT` (NULL handling differs)
- Safe operations: `SAFE_DIVIDE`, `SAFE.` prefix [BQ]
- Operator precedence

## 4. Querying Basics
- `SELECT`, `FROM`, `WHERE`
- Column and table aliases (`AS`)
- `DISTINCT`; `DISTINCT ON` [PG]
- `ORDER BY`, `ASC`/`DESC`, `NULLS FIRST`/`LAST`
- `LIMIT`, `OFFSET`; `FETCH FIRST` [PG]
- `SELECT * EXCEPT`, `SELECT * REPLACE` [BQ]
- `VALUES` lists [PG]; `UNNEST` of array literals [BQ]
- Logical order of evaluation: `FROM → WHERE → GROUP BY → HAVING → window → QUALIFY → SELECT DISTINCT → ORDER BY → LIMIT`

## 5. Built-in Functions
- String: `LENGTH`, `SUBSTR`, `TRIM`, `REPLACE`, `SPLIT`, `split_part` [PG], `FORMAT`
- Numeric: `ROUND`, `TRUNC`, `CEIL`, `FLOOR`, `MOD`, `ABS`
- Date/time: `date_trunc`, `extract`, `age`, `AT TIME ZONE` [PG]
- Date/time: `DATE_TRUNC`, `DATE_DIFF`, `DATE_ADD`, `TIMESTAMP_SUB`, `PARSE_DATE`, `FORMAT_TIMESTAMP` [BQ]
- Series generation: `generate_series` [PG]; `GENERATE_ARRAY`, `GENERATE_DATE_ARRAY` [BQ]
- Hashing and IDs: `md5`, `gen_random_uuid`, `uuidv7` [PG]; `FARM_FINGERPRINT`, `SHA256`, `GENERATE_UUID` [BQ]

## 6. Joins & Set Operations
- `INNER`, `LEFT`, `RIGHT`, `FULL OUTER`, `CROSS`
- Self joins, non-equi joins, range joins
- `USING`; `NATURAL` join [PG]
- `LATERAL` joins [PG]; correlated `UNNEST` [BQ]
- Semi-joins and anti-joins (`EXISTS`, `NOT EXISTS`)
- `NOT IN` pitfall with NULLs
- Join fan-out and row duplication
- `UNION`, `UNION ALL`, `INTERSECT`, `EXCEPT` (`DISTINCT`/`ALL` rules differ)
- `UNION ALL BY NAME`, `CORRESPONDING` [BQ]

## 7. Aggregation & Grouping
- `COUNT`, `SUM`, `AVG`, `MIN`, `MAX`
- `GROUP BY`, `HAVING`
- `GROUP BY ALL` [BQ]
- `ROLLUP`, `CUBE`, `GROUPING SETS`, `GROUPING()`
- `FILTER (WHERE ...)` [PG]; `COUNTIF` and conditional aggregation [BQ]
- `string_agg`, `array_agg`, `jsonb_agg`, `bool_and` [PG]
- `STRING_AGG`, `ARRAY_AGG`, `ANY_VALUE`, `MAX_BY`, `MIN_BY` [BQ]
- Ordered-set aggregates: `percentile_cont`, `mode() WITHIN GROUP` [PG]
- Approximate aggregation: `APPROX_COUNT_DISTINCT`, `APPROX_QUANTILES`, `APPROX_TOP_COUNT`, HLL++ sketches [BQ]

## 8. Subqueries & CTEs
- Scalar, row, and table subqueries
- Correlated subqueries
- `IN`, `ANY`, `ALL`, `EXISTS`
- Common table expressions (`WITH`)
- Recursive CTEs (`WITH RECURSIVE`)
- `MATERIALIZED` / `NOT MATERIALIZED` CTE hints [PG]
- Data-modifying CTEs [PG]

## 9. Window Functions
- `OVER`, `PARTITION BY`, `ORDER BY`
- Ranking: `ROW_NUMBER`, `RANK`, `DENSE_RANK`, `NTILE`, `PERCENT_RANK`, `CUME_DIST`
- Offset: `LAG`, `LEAD`, `FIRST_VALUE`, `LAST_VALUE`, `NTH_VALUE`
- Aggregate windows: running totals, moving averages
- Frames: `ROWS`, `RANGE`, `GROUPS` [PG]; default frame pitfalls
- Frame exclusion (`EXCLUDE`) [PG]
- Named windows (`WINDOW` clause)
- `QUALIFY` [BQ]
- `IGNORE NULLS` / `RESPECT NULLS` ([BQ]; added in PostgreSQL 19)

## 10. Nested & Semi-structured Data
- `array_agg`, `unnest`, array operators (`@>`, `&&`), `ANY(array)` [PG]
- `UNNEST`, `WITH OFFSET`, `ARRAY(SELECT ...)` [BQ]
- `ARRAY<STRUCT<...>>` modelling and repeated fields [BQ]
- `ARRAY_FIRST`, `ARRAY_LAST`, `ARRAY_SLICE` [BQ]
- JSON operators `->`, `->>`, `#>`, `@>` [PG]
- JSONPath, `jsonb_set`, `jsonb_path_query` [PG]
- SQL/JSON: `JSON_TABLE`, `JSON_QUERY`, `JSON_VALUE`, `IS JSON` [PG]
- `JSON_VALUE`, `JSON_QUERY`, `PARSE_JSON`, `TO_JSON`, `JSON_FLATTEN` [BQ]

## 11. Data Definition (DDL)
- `CREATE`, `ALTER`, `DROP`, `TRUNCATE`, `RENAME`
- `CREATE TABLE AS SELECT`, `CREATE OR REPLACE`, `IF NOT EXISTS`
- Temporary tables; unlogged tables [PG]
- Identity columns, sequences, `serial` [PG]
- Default values; generated columns (stored and virtual) [PG]
- Constraints: `NOT NULL`, `UNIQUE`, `PRIMARY KEY`, `FOREIGN KEY`, `CHECK`
- Exclusion constraints, deferrable constraints [PG]
- Temporal keys (`WITHOUT OVERLAPS`) [PG]

## 12. Data Manipulation (DML)
- `INSERT`, `UPDATE`, `DELETE`
- `UPDATE ... FROM`, `DELETE ... USING` [PG]
- `MERGE` (upsert)
- `INSERT ... ON CONFLICT DO NOTHING / DO UPDATE` [PG]
- `RETURNING`, including `OLD` and `NEW` values [PG]
- Idempotent loads and deduplication patterns

## 13. Data Modelling & Design
- Dimensional modelling: star and snowflake schemas, fact and dimension tables (build and query one)
- Slowly changing dimensions (Types 1, 2, 3), implemented with `UPDATE` / `MERGE`

## 14. Views & Programmability
- Views; updatable views [PG]
- Materialized views with manual `REFRESH` [PG]
- SQL functions and user-defined functions
- UDFs in PL/pgSQL [PG]; JavaScript UDFs [BQ]
- Table functions
- Stored procedures, `CALL`
- Procedural language: PL/pgSQL [PG]; GoogleSQL scripting (`DECLARE`, `SET`, `IF`, `LOOP`, `BEGIN...EXCEPTION`) [BQ]
- Dynamic SQL: `EXECUTE` [PG]; `EXECUTE IMMEDIATE` [BQ]
- Triggers, event triggers, rules [PG]
- Cursors [PG]
- Error handling: `RAISE`, `ASSERT`, exception blocks

## 15. Transactions
- `BEGIN`, `COMMIT`, `ROLLBACK`; `SAVEPOINT` [PG]
- Multi-statement transactions (`BEGIN TRANSACTION ... COMMIT TRANSACTION`) [BQ]

## 16. Indexing & Physical Design
- B-tree, Hash, GiST, SP-GiST, GIN, BRIN [PG]
- Composite, partial, expression, covering (`INCLUDE`), unique indexes [PG]
- B-tree skip scan [PG]
- Declarative partitioning: range, list, hash [PG]

## 17. Performance & Query Optimization
- `EXPLAIN`, `EXPLAIN ANALYZE`, `BUFFERS` [PG]
- Scan types and join algorithms: nested loop, hash, merge [PG]
- Statistics, `ANALYZE`, extended statistics, planner cost settings [PG]
- Sargable predicates
- Pagination: offset vs keyset

## 18. Security & Access Control
- Roles, `GRANT`, `REVOKE`, default privileges, `SET ROLE` [PG]
- Row-level security policies [PG]
- `SECURITY DEFINER` vs `SECURITY INVOKER`
- Encryption functions: `pgcrypto` [PG]; AEAD functions [BQ]
- Prepared statements (`PREPARE` / `EXECUTE`) [PG]

## 19. Catalogs & Metadata
- `INFORMATION_SCHEMA`; system catalogs `pg_catalog` [PG]

## 20. Advanced Analytics & Extensions
- Pivoting: `PIVOT`, `UNPIVOT` [BQ]; `crosstab` via `tablefunc` [PG]
- Sampling: `TABLESAMPLE`
- Row pattern matching: `MATCH_RECOGNIZE` [BQ]
- Analytical patterns: gaps and islands, sessionization, cohorts, funnels, retention, top-N per group
- Full-text search: `tsvector`, `tsquery` [PG]; `SEARCH` function [BQ]
- Extensions: PostGIS, `pgvector`, `pg_trgm` [PG]
- Property graphs: BigQuery Graph and GQL [BQ]

## 21. Testing
- Data quality checks: uniqueness, nulls, referential integrity, reconciliation
- Unit testing: pgTAP [PG]; `ASSERT` statements

---

# Part 2: Additional Concepts to Know

## 1. Setup & Fundamentals
- Relational model: tables, rows, columns, relations
- OLTP (PostgreSQL) vs OLAP warehouse (BigQuery)
- Row-oriented heap storage [PG] vs columnar storage with separated compute [BQ]
- Hierarchy: cluster → database → schema → table [PG]; organization → project → dataset → table [BQ]
- Clients: `psql` and meta-commands (`\d`, `\dt`, `\x`, `\timing`) [PG]; console, `bq` CLI, client libraries [BQ]
- Legacy SQL vs GoogleSQL [BQ]
- Sub-languages: DDL, DML, DQL, DCL, TCL
- Style conventions: keyword casing, naming, formatting, linters (SQLFluff)

## 8. Subqueries & CTEs
- Non-recursive CTEs may be re-evaluated per reference [BQ]

## 11. Data Definition (DDL)
- Primary and foreign keys are **not enforced** [BQ]
- External tables, BigLake, Apache Iceberg tables [BQ]
- Table clones and snapshots [BQ]
- Table, partition, and dataset expiration; labels [BQ]

## 12. Data Loading
- Bulk loading: `COPY` [PG]; `LOAD DATA`, `EXPORT DATA`, load jobs [BQ]
- Streaming ingestion: Storage Write API [BQ]
- Data Transfer Service [BQ]
- DML quotas, concurrency, and cost of mutations [BQ]

## 13. Data Modelling & Design
- Entity-relationship modelling; one-to-one, one-to-many, many-to-many
- Normalization: 1NF, 2NF, 3NF, BCNF
- Denormalization, nested and repeated fields [BQ]
- Surrogate vs natural keys
- Data Vault (conceptual)

## 14. Views & Programmability
- Materialized views: automatic incremental refresh and smart tuning [BQ]
- Authorized views and routines [BQ]
- PL/Python UDFs [PG]; Python UDFs, remote functions [BQ]

## 15. Transactions & Concurrency
- ACID properties
- Isolation levels: Read Committed, Repeatable Read, Serializable [PG]
- Anomalies: dirty read, non-repeatable read, phantom, write skew
- MVCC [PG]; snapshot isolation [BQ]
- Row and table locks, `SELECT ... FOR UPDATE`, `SKIP LOCKED` [PG]
- Advisory locks, deadlocks [PG]
- Sessions [BQ]

## 16. Indexing & Physical Design
- `CREATE INDEX CONCURRENTLY` [PG]
- Partitioning: time-unit column, ingestion time, integer range [BQ]
- Clustering [BQ]; `CLUSTER` and `REPACK` [PG]
- Search indexes and vector indexes [BQ]
- Partition pruning and `require_partition_filter` [BQ]
- Tablespaces, TOAST, fillfactor [PG]

## 17. Performance & Query Optimization
- Parallel query, JIT, `pg_stat_statements`, `auto_explain` [PG]
- Query plan stages, execution graph, shuffle, data skew [BQ]
- Slots, reservations, on-demand vs editions pricing [BQ]
- Cost control: dry runs, bytes billed, `maximum_bytes_billed`, avoiding `SELECT *` [BQ]
- Cached results, BI Engine, history-based optimizations [BQ]
- `INFORMATION_SCHEMA.JOBS` analysis [BQ]

## 18. Security & Access Control
- IAM roles and permissions; SQL `GRANT`/`REVOKE` [BQ]
- Row access policies [BQ]
- Column-level security, policy tags, dynamic data masking [BQ]
- Authentication (`pg_hba.conf`, SCRAM, OAuth), SSL [PG]
- CMEK [BQ]
- SQL injection and parameterized queries from application code
- Audit logging and data lineage

## 19. Administration & Operations
- `VACUUM`, autovacuum, bloat, transaction ID wraparound [PG]
- WAL, checkpoints, asynchronous I/O [PG]
- Backup and restore: `pg_dump`, `pg_basebackup`, point-in-time recovery [PG]
- Streaming and logical replication, failover, connection pooling (PgBouncer) [PG]
- Upgrades: `pg_upgrade` [PG]
- Time travel (`FOR SYSTEM_TIME AS OF`), fail-safe, dataset undelete [BQ]
- Scheduled queries, pipelines [BQ]
- Quotas, monitoring, logical vs physical storage billing [BQ]

## 20. Advanced Analytics & Extensions
- Extensions: `pg_cron`, TimescaleDB [PG]
- Foreign data wrappers, `postgres_fdw` [PG]
- Federated queries, external connections, BigQuery Omni [BQ]
- `LISTEN` / `NOTIFY` [PG]
- BigQuery ML: `CREATE MODEL`, `ML.PREDICT`, `AI.FORECAST` [BQ]
- Generative AI in SQL: `AI.GENERATE`, `AI.IF`, `AI.SCORE`, `AI.CLASSIFY`, `AI.AGG` [BQ]
- Embeddings and `VECTOR_SEARCH` [BQ]

## 21. Tooling & Engineering Practice
- Schema migrations: Flyway, Liquibase
- Transformation frameworks: dbt, Dataform [BQ]
- Version control and code review for SQL
- Orchestration: Airflow / Cloud Composer
- Using SQL from applications: drivers, ORMs

---

## Notes on Recent Features

### PostgreSQL 18 (Sep 2025)
Asynchronous I/O, virtual generated columns, `uuidv7()`, `OLD`/`NEW` in `RETURNING`, temporal constraints, B-tree skip scan, OAuth authentication.

### PostgreSQL 19 (Nov 2026)
- `REPACK`, including `CONCURRENTLY`, for online table rebuilds
- `INSERT ... ON CONFLICT DO SELECT ... RETURNING`
- `IGNORE NULLS` / `RESPECT NULLS` for `lead`, `lag`, `first_value`, `last_value`, `nth_value`
- `COPY TO` with `FORMAT json`; `COPY FROM` with `ON_ERROR SET_NULL`
- `WAIT FOR LSN` for read-your-writes on standbys
- `pg_plan_advice` for influencing query plans
- Parallel autovacuum and sequence synchronization in logical replication
- SQL/PGQ property graphs and `GROUP BY ALL` appeared in betas but were reverted before release

### BigQuery (2025–2026)

| Feature | Status | Date |
|---|---|---|
| `UNION ALL BY NAME` | GA | Feb 2025 |
| Pipe syntax (`\|>`) | GA | Apr 2025 |
| `GROUP BY ALL` | GA | May 2025 |
| `WITH(...)` expressions, chained function calls | GA | Aug 2025 |
| `ARRAY_FIRST`, `ARRAY_LAST`, `ARRAY_SLICE` | GA | Sep 2025 |
| `MATCH_RECOGNIZE` | GA | Nov 2025 |
| `AI.IF`, `AI.SCORE`, `AI.CLASSIFY` | GA | Apr 2026 |
| Multi-level aggregation | Preview | Jul 2026 |
| `WHERE` inside aggregate calls | Preview | Sep 2026 |
| Reusable column aliases | GA, opt-in | Oct 2026 |
| `AI.AGG` | GA | Oct 2026 |
| `JSON_FLATTEN` | Recently added | Nov 2026 |

Statuses are as of early December 2026; check the release notes before relying on a Preview feature.
