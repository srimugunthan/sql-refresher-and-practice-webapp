-- Sample database used by every chapter (PostgreSQL version).
-- Small on purpose: every result fits on screen.

SET TimeZone = 'UTC';

DROP TABLE IF EXISTS events, order_items, orders, products, customers, employees CASCADE;

CREATE TABLE customers (
    customer_id  integer PRIMARY KEY,
    name         text    NOT NULL,
    email        text,
    city         text,
    country      text    NOT NULL,
    signup_date  date    NOT NULL,
    referred_by  integer REFERENCES customers (customer_id)
);

INSERT INTO customers VALUES
    (1, 'Asha Rao',     'asha@example.com',   'Bengaluru', 'India',     '2024-01-15', NULL),
    (2, 'Ben Carter',   'ben@example.com',    'London',    'UK',        '2024-02-03', 1),
    (3, 'Chen Wei',     'chen@example.com',   'Singapore', 'Singapore', '2024-02-20', 1),
    (4, 'Diana Lopez',  NULL,                 'Madrid',    'Spain',     '2024-03-11', 2),
    (5, 'Emeka Obi',    'emeka@example.com',  'Lagos',     'Nigeria',   '2024-04-02', NULL),
    (6, 'Fatima Khan',  'fatima@example.com', NULL,        'UK',        '2024-05-19', 3),
    (7, 'George Smith', 'george@example.com', 'London',    'UK',        '2024-06-30', NULL),
    (8, 'Hana Sato',    'hana@example.com',   'Tokyo',     'Japan',     '2024-07-07', 5);

CREATE TABLE products (
    product_id  integer       PRIMARY KEY,
    name        text          NOT NULL,
    category    text          NOT NULL,
    price       numeric(10,2) NOT NULL,
    tags        text[]
);

INSERT INTO products VALUES
    (1, 'Laptop Pro 14',  'Electronics', 1299.00, '{computer,portable}'),
    (2, 'Wireless Mouse', 'Electronics',   25.50, '{accessory}'),
    (3, 'USB-C Hub',      'Electronics',   45.00, '{accessory,usb}'),
    (4, 'Desk Lamp',      'Home',          32.00, '{lighting}'),
    (5, 'Office Chair',   'Home',         189.99, '{furniture}'),
    (6, 'Notebook A5',    'Stationery',     4.75, '{paper}'),
    (7, 'Gel Pens (10)',  'Stationery',     8.20, '{}'),
    (8, 'Standing Desk',  'Home',         499.00, NULL);

CREATE TABLE orders (
    order_id     integer PRIMARY KEY,
    customer_id  integer REFERENCES customers (customer_id),   -- NULL = guest checkout
    order_date   date    NOT NULL,
    status       text    NOT NULL
);

INSERT INTO orders VALUES
    (101, 1,    '2024-03-01', 'delivered'),
    (102, 2,    '2024-03-03', 'delivered'),
    (103, 1,    '2024-03-15', 'delivered'),
    (104, 3,    '2024-04-02', 'shipped'),
    (105, 4,    '2024-04-10', 'cancelled'),
    (106, 2,    '2024-04-22', 'delivered'),
    (107, 5,    '2024-05-05', 'delivered'),
    (108, 1,    '2024-05-18', 'shipped'),
    (109, 6,    '2024-06-01', 'pending'),
    (110, 3,    '2024-06-12', 'delivered'),
    (111, NULL, '2024-06-20', 'delivered'),
    (112, 2,    '2024-07-01', 'pending');

CREATE TABLE order_items (
    order_id    integer       REFERENCES orders (order_id),
    product_id  integer       REFERENCES products (product_id),
    quantity    integer       NOT NULL,
    unit_price  numeric(10,2) NOT NULL,
    PRIMARY KEY (order_id, product_id)
);

INSERT INTO order_items VALUES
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

CREATE TABLE employees (
    emp_id      integer       PRIMARY KEY,
    name        text          NOT NULL,
    manager_id  integer       REFERENCES employees (emp_id),
    dept        text          NOT NULL,
    salary      numeric(10,2) NOT NULL,
    hire_date   date          NOT NULL
);

INSERT INTO employees VALUES
    (1, 'Maria', NULL, 'Exec',        250000, '2015-01-10'),
    (2, 'Tom',   1,    'Engineering', 180000, '2016-03-01'),
    (3, 'Priya', 1,    'Sales',       150000, '2017-07-15'),
    (4, 'Liam',  2,    'Engineering', 120000, '2019-02-11'),
    (5, 'Sofia', 2,    'Engineering', 125000, '2020-09-01'),
    (6, 'Raj',   3,    'Sales',        90000, '2021-01-05'),
    (7, 'Emma',  4,    'Engineering',  95000, '2023-06-19'),
    (8, 'Noah',  3,    'Sales',        90000, '2022-11-30');

CREATE TABLE events (
    event_id    integer     PRIMARY KEY,
    user_id     integer     NOT NULL REFERENCES customers (customer_id),
    event_time  timestamptz NOT NULL,
    event_type  text        NOT NULL,   -- page_view, add_to_cart, checkout, purchase
    props       jsonb
);

INSERT INTO events VALUES
    ( 1, 1, '2024-05-18 09:00:00+00', 'page_view',   '{"page": "home", "device": "mobile"}'),
    ( 2, 1, '2024-05-18 09:02:00+00', 'page_view',   '{"page": "product", "device": "mobile", "product_id": 3}'),
    ( 3, 1, '2024-05-18 09:05:00+00', 'add_to_cart', '{"device": "mobile", "product_id": 3}'),
    ( 4, 1, '2024-05-18 09:20:00+00', 'checkout',    '{"device": "mobile"}'),
    ( 5, 1, '2024-05-18 09:21:00+00', 'purchase',    '{"device": "mobile", "order_id": 108}'),
    ( 6, 1, '2024-05-18 14:00:00+00', 'page_view',   '{"page": "home", "device": "desktop"}'),
    ( 7, 2, '2024-05-18 10:00:00+00', 'page_view',   '{"page": "home", "device": "desktop"}'),
    ( 8, 2, '2024-05-18 10:01:00+00', 'add_to_cart', '{"device": "desktop", "product_id": 5}'),
    ( 9, 2, '2024-05-18 10:45:00+00', 'page_view',   '{"page": "cart", "device": "desktop"}'),
    (10, 3, '2024-05-19 08:00:00+00', 'page_view',   '{"page": "home", "device": "tablet"}'),
    (11, 3, '2024-05-19 08:03:00+00', 'add_to_cart', '{"device": "tablet", "product_id": 1}'),
    (12, 3, '2024-05-19 08:04:00+00', 'checkout',    '{"device": "tablet", "coupon": "SPRING10"}'),
    (13, 5, '2024-05-19 11:00:00+00', 'page_view',   '{"page": "home", "device": "mobile"}'),
    (14, 6, '2024-05-20 12:00:00+00', 'page_view',   '{"page": "home", "device": "desktop"}'),
    (15, 6, '2024-05-20 12:01:00+00', 'page_view',   '{"page": "product", "device": "desktop", "product_id": 7}'),
    (16, 6, '2024-05-20 12:02:00+00', 'add_to_cart', '{"device": "desktop", "product_id": 7}'),
    (17, 6, '2024-05-20 12:10:00+00', 'checkout',    '{"device": "desktop"}'),
    (18, 6, '2024-05-20 12:11:00+00', 'purchase',    '{"device": "desktop", "order_id": 109}');
