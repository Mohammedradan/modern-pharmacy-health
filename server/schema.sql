PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS users (
 id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
 password TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('customer','agent','admin'))
);
CREATE TABLE IF NOT EXISTS sessions (
 token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS products (
 id INTEGER PRIMARY KEY, name TEXT NOT NULL, english TEXT NOT NULL, category TEXT NOT NULL,
 price INTEGER NOT NULL CHECK(price >= 0), stock INTEGER NOT NULL CHECK(stock >= 0),
 image INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS orders (
 id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL REFERENCES users(id),
 agent_id INTEGER REFERENCES users(id), kind TEXT NOT NULL CHECK(kind IN ('catalog','request')),
 name TEXT NOT NULL, phone TEXT NOT NULL, address TEXT NOT NULL, request TEXT NOT NULL DEFAULT '',
 total INTEGER NOT NULL CHECK(total >= 0), state TEXT NOT NULL DEFAULT 'pending'
 CHECK(state IN ('pending','ready','assigned','delivering','delivered','cancelled')),
 created TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS order_items (
 order_id INTEGER NOT NULL REFERENCES orders(id), product_id INTEGER NOT NULL REFERENCES products(id),
 name TEXT NOT NULL, unit_price INTEGER NOT NULL CHECK(unit_price >= 0), quantity INTEGER NOT NULL CHECK(quantity > 0),
 PRIMARY KEY(order_id, product_id)
);
CREATE TABLE IF NOT EXISTS prescriptions (
 order_id INTEGER PRIMARY KEY REFERENCES orders(id), mime TEXT NOT NULL CHECK(mime IN ('image/png','image/jpeg')),
 image BLOB NOT NULL
);
CREATE TABLE IF NOT EXISTS order_events (
 id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES orders(id),
 actor_id INTEGER NOT NULL REFERENCES users(id), state TEXT NOT NULL, created TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS orders_by_customer ON orders(customer_id,id);
CREATE INDEX IF NOT EXISTS orders_by_agent ON orders(agent_id,id);

CREATE TABLE IF NOT EXISTS support_settings (
 id INTEGER PRIMARY KEY CHECK(id=1), absence INTEGER NOT NULL DEFAULT 0 CHECK(absence IN (0,1)),
 deputy_id INTEGER REFERENCES users(id), CHECK(absence=0 OR deputy_id IS NOT NULL)
);
INSERT OR IGNORE INTO support_settings(id,absence) VALUES(1,0);
CREATE TABLE IF NOT EXISTS support_tickets (
 id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL REFERENCES users(id), order_id INTEGER REFERENCES orders(id),
 category TEXT NOT NULL CHECK(category IN ('delivery','complaint','account','clinical','other')),
 message TEXT NOT NULL, assignee_id INTEGER REFERENCES users(id), created TEXT NOT NULL,
 reply TEXT, replied TEXT, replied_by INTEGER REFERENCES users(id),
 CHECK((reply IS NULL AND replied IS NULL AND replied_by IS NULL) OR
 (reply IS NOT NULL AND replied IS NOT NULL AND replied_by IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS support_by_customer ON support_tickets(customer_id,id);
CREATE INDEX IF NOT EXISTS support_by_assignee ON support_tickets(assignee_id,id);
