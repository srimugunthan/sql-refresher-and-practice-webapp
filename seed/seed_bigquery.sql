-- Sample database used by every chapter (BigQuery version).
-- Creates the dataset `shop` in your default project. The BigQuery sandbox (no billing account) is enough.
-- Same rows as seed_postgres.sql. Differences: INT64/STRING/NUMERIC types, ARRAY<STRING> instead of text[]
-- (a BigQuery array cannot be NULL, so product 8 gets an empty array), JSON instead of jsonb,
-- and primary/foreign keys are declared NOT ENFORCED.

CREATE SCHEMA IF NOT EXISTS shop;

CREATE OR REPLACE TABLE shop.customers (
    customer_id  INT64 NOT NULL,
    name         STRING NOT NULL,
    email        STRING,
    city         STRING,
    country      STRING NOT NULL,
    signup_date  DATE NOT NULL,
    referred_by  INT64,
    PRIMARY KEY (customer_id) NOT ENFORCED
);

INSERT INTO shop.customers VALUES
    (1, 'Asha Rao',     'asha@example.com',   'Bengaluru', 'India',     DATE '2024-01-15', NULL),
    (2, 'Ben Carter',   'ben@example.com',    'London',    'UK',        DATE '2024-02-03', 1),
    (3, 'Chen Wei',     'chen@example.com',   'Singapore', 'Singapore', DATE '2024-02-20', 1),
    (4, 'Diana Lopez',  NULL,                 'Madrid',    'Spain',     DATE '2024-03-11', 2),
    (5, 'Emeka Obi',    'emeka@example.com',  'Lagos',     'Nigeria',   DATE '2024-04-02', NULL),
    (6, 'Fatima Khan',  'fatima@example.com', NULL,        'UK',        DATE '2024-05-19', 3),
    (7, 'George Smith', 'george@example.com', 'London',    'UK',        DATE '2024-06-30', NULL),
    (8, 'Hana Sato',    'hana@example.com',   'Tokyo',     'Japan',     DATE '2024-07-07', 5);

CREATE OR REPLACE TABLE shop.products (
    product_id  INT64 NOT NULL,
    name        STRING NOT NULL,
    category    STRING NOT NULL,
    price       NUMERIC NOT NULL,
    tags        ARRAY<STRING>,
    PRIMARY KEY (product_id) NOT ENFORCED
);

INSERT INTO shop.products VALUES
    (1, 'Laptop Pro 14',  'Electronics', 1299.00, ['computer', 'portable']),
    (2, 'Wireless Mouse', 'Electronics',   25.50, ['accessory']),
    (3, 'USB-C Hub',      'Electronics',   45.00, ['accessory', 'usb']),
    (4, 'Desk Lamp',      'Home',          32.00, ['lighting']),
    (5, 'Office Chair',   'Home',         189.99, ['furniture']),
    (6, 'Notebook A5',    'Stationery',     4.75, ['paper']),
    (7, 'Gel Pens (10)',  'Stationery',     8.20, []),
    (8, 'Standing Desk',  'Home',         499.00, []);

CREATE OR REPLACE TABLE shop.orders (
    order_id     INT64 NOT NULL,
    customer_id  INT64,
    order_date   DATE NOT NULL,
    status       STRING NOT NULL,
    PRIMARY KEY (order_id) NOT ENFORCED
);

INSERT INTO shop.orders VALUES
    (101, 1,    DATE '2024-03-01', 'delivered'),
    (102, 2,    DATE '2024-03-03', 'delivered'),
    (103, 1,    DATE '2024-03-15', 'delivered'),
    (104, 3,    DATE '2024-04-02', 'shipped'),
    (105, 4,    DATE '2024-04-10', 'cancelled'),
    (106, 2,    DATE '2024-04-22', 'delivered'),
    (107, 5,    DATE '2024-05-05', 'delivered'),
    (108, 1,    DATE '2024-05-18', 'shipped'),
    (109, 6,    DATE '2024-06-01', 'pending'),
    (110, 3,    DATE '2024-06-12', 'delivered'),
    (111, NULL, DATE '2024-06-20', 'delivered'),
    (112, 2,    DATE '2024-07-01', 'pending');

CREATE OR REPLACE TABLE shop.order_items (
    order_id    INT64 NOT NULL,
    product_id  INT64 NOT NULL,
    quantity    INT64 NOT NULL,
    unit_price  NUMERIC NOT NULL,
    PRIMARY KEY (order_id, product_id) NOT ENFORCED
);

INSERT INTO shop.order_items VALUES
    (101, 1, 1, 1299.00), (101, 2, 1,   25.50),
    (102, 6, 3,    4.75), (102, 7, 2,    8.20),
    (103, 3, 1,   45.00),
    (104, 5, 1,  189.99), (104, 4, 2,   32.00),
    (105, 1, 1, 1299.00),
    (106, 2, 2,   25.50), (106, 6, 10,   4.75),
    (107, 4, 1,   30.00),
    (108, 3, 2,   45.00), (108, 2, 1,   24.00),
    (109, 7, 5,    8.20),
    (110, 1, 1, 1249.00), (110, 3, 1,   45.00),
    (111, 6, 4,    4.75),
    (112, 5, 2,  185.00);

CREATE OR REPLACE TABLE shop.employees (
    emp_id      INT64 NOT NULL,
    name        STRING NOT NULL,
    manager_id  INT64,
    dept        STRING NOT NULL,
    salary      NUMERIC NOT NULL,
    hire_date   DATE NOT NULL,
    PRIMARY KEY (emp_id) NOT ENFORCED
);

INSERT INTO shop.employees VALUES
    (1, 'Maria', NULL, 'Exec',        250000, DATE '2015-01-10'),
    (2, 'Tom',   1,    'Engineering', 180000, DATE '2016-03-01'),
    (3, 'Priya', 1,    'Sales',       150000, DATE '2017-07-15'),
    (4, 'Liam',  2,    'Engineering', 120000, DATE '2019-02-11'),
    (5, 'Sofia', 2,    'Engineering', 125000, DATE '2020-09-01'),
    (6, 'Raj',   3,    'Sales',        90000, DATE '2021-01-05'),
    (7, 'Emma',  4,    'Engineering',  95000, DATE '2023-06-19'),
    (8, 'Noah',  3,    'Sales',        90000, DATE '2022-11-30');

CREATE OR REPLACE TABLE shop.events (
    event_id    INT64 NOT NULL,
    user_id     INT64 NOT NULL,
    event_time  TIMESTAMP NOT NULL,
    event_type  STRING NOT NULL,
    props       JSON
);

INSERT INTO shop.events VALUES
    ( 1, 1, TIMESTAMP '2024-05-18 09:00:00+00', 'page_view',   JSON '{"page": "home", "device": "mobile"}'),
    ( 2, 1, TIMESTAMP '2024-05-18 09:02:00+00', 'page_view',   JSON '{"page": "product", "device": "mobile", "product_id": 3}'),
    ( 3, 1, TIMESTAMP '2024-05-18 09:05:00+00', 'add_to_cart', JSON '{"device": "mobile", "product_id": 3}'),
    ( 4, 1, TIMESTAMP '2024-05-18 09:20:00+00', 'checkout',    JSON '{"device": "mobile"}'),
    ( 5, 1, TIMESTAMP '2024-05-18 09:21:00+00', 'purchase',    JSON '{"device": "mobile", "order_id": 108}'),
    ( 6, 1, TIMESTAMP '2024-05-18 14:00:00+00', 'page_view',   JSON '{"page": "home", "device": "desktop"}'),
    ( 7, 2, TIMESTAMP '2024-05-18 10:00:00+00', 'page_view',   JSON '{"page": "home", "device": "desktop"}'),
    ( 8, 2, TIMESTAMP '2024-05-18 10:01:00+00', 'add_to_cart', JSON '{"device": "desktop", "product_id": 5}'),
    ( 9, 2, TIMESTAMP '2024-05-18 10:45:00+00', 'page_view',   JSON '{"page": "cart", "device": "desktop"}'),
    (10, 3, TIMESTAMP '2024-05-19 08:00:00+00', 'page_view',   JSON '{"page": "home", "device": "tablet"}'),
    (11, 3, TIMESTAMP '2024-05-19 08:03:00+00', 'add_to_cart', JSON '{"device": "tablet", "product_id": 1}'),
    (12, 3, TIMESTAMP '2024-05-19 08:04:00+00', 'checkout',    JSON '{"device": "tablet", "coupon": "SPRING10"}'),
    (13, 5, TIMESTAMP '2024-05-19 11:00:00+00', 'page_view',   JSON '{"page": "home", "device": "mobile"}'),
    (14, 6, TIMESTAMP '2024-05-20 12:00:00+00', 'page_view',   JSON '{"page": "home", "device": "desktop"}'),
    (15, 6, TIMESTAMP '2024-05-20 12:01:00+00', 'page_view',   JSON '{"page": "product", "device": "desktop", "product_id": 7}'),
    (16, 6, TIMESTAMP '2024-05-20 12:02:00+00', 'add_to_cart', JSON '{"device": "desktop", "product_id": 7}'),
    (17, 6, TIMESTAMP '2024-05-20 12:10:00+00', 'checkout',    JSON '{"device": "desktop"}'),
    (18, 6, TIMESTAMP '2024-05-20 12:11:00+00', 'purchase',    JSON '{"device": "desktop", "order_id": 109}');
