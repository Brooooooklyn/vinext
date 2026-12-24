-- The orders database: 10,000 users, 50,000 orders, 150,000 order items. Deterministic: every
-- value is computed from the row number, and the newest order is from 2026-11-30.
--
-- Users 1 to 100 are frequent customers with 100 orders each (the demo user is 42). The other
-- 40,000 orders belong to 7,920 of the other users, and 1,980 users have none.
--
-- pg.sh runs this file once, in the empty database "bench".
\set ON_ERROR_STOP on
BEGIN;

CREATE TABLE users (
  id          integer PRIMARY KEY,
  email       text NOT NULL UNIQUE,
  name        text NOT NULL,
  tier        text NOT NULL CHECK (tier IN ('free', 'plus', 'pro')),
  city        text NOT NULL,
  created_at  timestamptz NOT NULL
);

CREATE TABLE orders (
  id              integer PRIMARY KEY,
  user_id         integer NOT NULL REFERENCES users (id),
  status          text NOT NULL
                  CHECK (status IN ('pending', 'paid', 'shipped', 'delivered', 'refunded')),
  total_cents     integer NOT NULL DEFAULT 0,
  shipping_cents  integer NOT NULL,
  currency        text NOT NULL DEFAULT 'USD',
  created_at      timestamptz NOT NULL
);

CREATE TABLE order_items (
  id                integer PRIMARY KEY,
  order_id          integer NOT NULL REFERENCES orders (id),
  product_id        integer NOT NULL,
  product_name      text NOT NULL,
  sku               text NOT NULL,
  quantity          integer NOT NULL CHECK (quantity > 0),
  unit_price_cents  integer NOT NULL
);

INSERT INTO users (id, email, name, tier, city, created_at)
SELECT
  n,
  CASE WHEN n = 42 THEN 'demo@example.com'
       ELSE lower(first_name) || '.' || lower(replace(last_name, '''', '')) || n || '@example.com' END,
  CASE WHEN n = 42 THEN 'Dana Demo' ELSE first_name || ' ' || last_name END,
  (ARRAY['free', 'free', 'free', 'plus', 'plus', 'pro'])[1 + n % 6],
  (ARRAY['Portland', 'Austin', 'Denver', 'Chicago', 'Seattle', 'Boston', 'Atlanta', 'Oakland',
         'Madison', 'Raleigh'])[1 + n % 10],
  timestamptz '2026-10-01 09:00:00+00' - make_interval(hours => (n * 7919) % 40000)
FROM (
  SELECT
    n,
    (ARRAY['Amara', 'Ben', 'Chloe', 'Daniel', 'Elena', 'Felix', 'Grace', 'Hassan', 'Ingrid',
           'Jonas', 'Keiko', 'Liam', 'Maya', 'Noah', 'Olivia', 'Priya', 'Rosa', 'Samuel',
           'Tessa', 'Zoe'])[1 + n % 20] AS first_name,
    (ARRAY['Adeyemi', 'Baker', 'Castillo', 'Dubois', 'Eriksen', 'Fischer', 'Garcia', 'Hughes',
           'Ivanova', 'Jensen', 'Kaur', 'Moreau', 'Nakamura', 'O''Brien', 'Patel', 'Rossi',
           'Schmidt', 'Tanaka', 'Walker'])[1 + (n / 20) % 19] AS last_name
  FROM generate_series(1, 10000) AS n
) AS people;

-- Order ids grow with time. A frequent customer's orders are 500 ids apart, so n / 500 is what
-- makes them differ from each other.
INSERT INTO orders (id, user_id, status, shipping_cents, created_at)
SELECT
  n,
  CASE WHEN n % 5 = 0 THEN 1 + (n / 5 * 37) % 100 ELSE 101 + (n * 7919) % 9900 END,
  (ARRAY['delivered', 'delivered', 'shipped', 'paid', 'delivered', 'pending', 'delivered',
         'refunded', 'shipped', 'delivered'])[1 + (n / 500 + n * 7) % 10],
  (ARRAY[0, 499, 499, 999])[1 + (n / 500 + n) % 4],
  timestamptz '2026-11-30 12:00:00+00' - make_interval(secs => (50000 - n) * 631)
FROM generate_series(1, 50000) AS n;

-- Orders have 1 to 5 items, 3 on average.
INSERT INTO order_items (id, order_id, product_id, product_name, sku, quantity, unit_price_cents)
SELECT
  row_number() OVER (ORDER BY order_id, position),
  order_id,
  product_id,
  (ARRAY['Trailblazer', 'Summit', 'Harbor', 'Drift', 'Cascade', 'Ember', 'Atlas', 'Juniper',
         'Solstice', 'Ridgeline', 'Tidal', 'Wander'])[1 + product_id % 12] || ' ' ||
    (ARRAY['Running Shoe', 'Rain Jacket', 'Daypack', 'Wireless Headphones', 'Field Watch',
           'Dutch Oven', 'Desk Lamp', 'City Bike'])[1 + (product_id - 1) % 8],
  (ARRAY['SHO', 'JAC', 'BAC', 'HEA', 'WAT', 'COO', 'LAM', 'BIK'])[1 + (product_id - 1) % 8] ||
    '-' || lpad(product_id::text, 5, '0'),
  1 + (order_id + position) % 3,
  1995 + (product_id * 7919) % 28000
FROM (
  SELECT o.id AS order_id, position, 1 + (o.id * 31 + o.id / 500 * 7 + position * 577) % 2000 AS product_id
  FROM orders AS o, generate_series(1, 1 + (o.id / 500 + o.id / 5 + o.id) % 5) AS position
) AS lines;

UPDATE orders AS o
SET total_cents = o.shipping_cents + lines.subtotal_cents
FROM (
  SELECT order_id, sum(quantity * unit_price_cents) AS subtotal_cents
  FROM order_items
  GROUP BY order_id
) AS lines
WHERE lines.order_id = o.id;

-- "The latest orders of a user" and "the items of an order" read only the rows that they return.
CREATE INDEX orders_user_created_idx ON orders (user_id, created_at DESC);
CREATE INDEX orders_created_idx ON orders (created_at DESC);
CREATE INDEX order_items_order_idx ON order_items (order_id);

COMMIT;

-- The UPDATE left dead rows behind. Autovacuum is off, so that it cannot run during a benchmark.
VACUUM (FULL, ANALYZE) users, orders, order_items;
