"use strict";

const fs = require("node:fs");
const path = require("node:path");
const Database = require("better-sqlite3");

const dataDir = process.env.KOFA_DATA_DIR
  ? path.resolve(process.env.KOFA_DATA_DIR)
  : path.resolve(__dirname, "..", "..", "kofa-data");
fs.mkdirSync(dataDir, { recursive: true });

const db = new Database(path.join(dataDir, "kofa.sqlite"));
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    phone TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('tenant', 'landlord', 'agent', 'admin')),
    status TEXT NOT NULL DEFAULT 'active'
      CHECK (status IN ('active', 'pending', 'suspended', 'rejected')),
    is_demo INTEGER NOT NULL DEFAULT 0,
    property_state TEXT,
    agency TEXT,
    id_type TEXT,
    id_document TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS properties (
    id INTEGER PRIMARY KEY,
    owner_id INTEGER REFERENCES users(id),
    agent_id INTEGER REFERENCES users(id),
    title TEXT NOT NULL,
    type TEXT NOT NULL,
    available TEXT,
    beds INTEGER NOT NULL DEFAULT 0,
    baths INTEGER NOT NULL DEFAULT 0,
    toilets INTEGER NOT NULL DEFAULT 0,
    description TEXT NOT NULL DEFAULT '',
    amenities TEXT NOT NULL DEFAULT '[]',
    state TEXT NOT NULL,
    area TEXT NOT NULL,
    address TEXT NOT NULL DEFAULT '',
    rent INTEGER NOT NULL CHECK (rent >= 0),
    public_price INTEGER,
    availability_note TEXT,
    agent_phone TEXT,
    agent_name TEXT,
    agent_code TEXT,
    photos TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'pool'
      CHECK (status IN ('pool', 'published', 'rented', 'unpublished', 'rejected')),
    is_demo INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS property_deletion_requests (
    id INTEGER PRIMARY KEY,
    property_id INTEGER NOT NULL REFERENCES properties(id),
    owner_id INTEGER NOT NULL REFERENCES users(id),
    reason TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending'
      CHECK (status IN ('pending', 'approved', 'rejected')),
    admin_response TEXT,
    reviewed_by INTEGER REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    reviewed_at TEXT
  );

  CREATE TABLE IF NOT EXISTS saved_homes (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    property_id INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (user_id, property_id)
  );

  CREATE TABLE IF NOT EXISTS inspections (
    id INTEGER PRIMARY KEY,
    property_id INTEGER NOT NULL REFERENCES properties(id),
    tenant_id INTEGER NOT NULL REFERENCES users(id),
    agent_id INTEGER REFERENCES users(id),
    visit_date TEXT NOT NULL,
    visit_time TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending'
      CHECK (status IN ('pending', 'confirmed', 'done', 'declined', 'cancelled')),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS payments (
    id INTEGER PRIMARY KEY,
    property_id INTEGER NOT NULL REFERENCES properties(id),
    inspection_id INTEGER NOT NULL REFERENCES inspections(id),
    tenant_id INTEGER NOT NULL REFERENCES users(id),
    agent_id INTEGER REFERENCES users(id),
    reference TEXT NOT NULL UNIQUE,
    authorization_url TEXT,
    rent_amount INTEGER NOT NULL,
    commission_amount INTEGER NOT NULL,
    total_amount INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'initialized'
      CHECK (status IN ('initialized', 'paid', 'failed')),
    commission_status TEXT NOT NULL DEFAULT 'held'
      CHECK (commission_status IN ('held', 'released')),
    paid_at TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS reports (
    id INTEGER PRIMARY KEY,
    property_id INTEGER REFERENCES properties(id),
    reporter_id INTEGER REFERENCES users(id),
    name TEXT NOT NULL,
    contact TEXT NOT NULL,
    message TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open'
      CHECK (status IN ('open', 'resolved', 'dismissed')),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS admin_audit (
    id INTEGER PRIMARY KEY,
    admin_id INTEGER NOT NULL REFERENCES users(id),
    action TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS sessions (
    sid TEXT PRIMARY KEY,
    sess TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_properties_status ON properties(status);
  CREATE INDEX IF NOT EXISTS idx_property_deletion_requests_owner
    ON property_deletion_requests(owner_id, created_at);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_property_deletion_requests_pending
    ON property_deletion_requests(property_id) WHERE status = 'pending';
  CREATE INDEX IF NOT EXISTS idx_inspections_tenant ON inspections(tenant_id);
  CREATE INDEX IF NOT EXISTS idx_inspections_agent ON inspections(agent_id);
  CREATE INDEX IF NOT EXISTS idx_payments_tenant ON payments(tenant_id);
  CREATE INDEX IF NOT EXISTS idx_users_role_status ON users(role, status);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_one_active_attempt
    ON payments(inspection_id) WHERE status IN ('initialized', 'paid');
`);

const paymentColumns = db.pragma("table_info(payments)");
if (!paymentColumns.some((column) => column.name === "authorization_url")) {
  db.exec("ALTER TABLE payments ADD COLUMN authorization_url TEXT");
}

const userColumns = db.pragma("table_info(users)");
if (!userColumns.some((column) => column.name === "is_demo")) {
  db.exec("ALTER TABLE users ADD COLUMN is_demo INTEGER NOT NULL DEFAULT 0");
}

const propertyColumns = db.pragma("table_info(properties)");
if (!propertyColumns.some((column) => column.name === "deleted_at")) {
  db.exec("ALTER TABLE properties ADD COLUMN deleted_at TEXT");
}

db.prepare(`
  UPDATE users
  SET is_demo = 1,
      name = CASE lower(email)
        WHEN 'demo.tenant@kofa.local' THEN 'Maryam Idris'
        WHEN 'demo.landlord@kofa.local' THEN 'Joseph Danladi'
        WHEN 'demo.agent@kofa.local' THEN 'Abubakar Sadiq'
        ELSE name
      END,
      phone = CASE lower(email)
        WHEN 'demo.tenant@kofa.local' THEN '08030000000'
        WHEN 'demo.landlord@kofa.local' THEN '08030000001'
        WHEN 'demo.agent@kofa.local' THEN '08030000412'
        ELSE phone
      END
  WHERE lower(email) IN ('demo.tenant@kofa.local', 'demo.landlord@kofa.local', 'demo.agent@kofa.local')
`).run();

const demoCount = db.prepare("SELECT COUNT(*) AS count FROM properties WHERE is_demo = 1").get().count;
if (demoCount === 0) {
  const insertDemo = db.prepare(`
    INSERT INTO properties
      (title, type, beds, baths, toilets, description, amenities, state, area,
       address, rent, public_price, agent_name, agent_code, status, is_demo)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'published', 1)
  `);
  const addDemos = db.transaction(() => {
    [
      ["2-bedroom flat in Ungwan Boro", "Flat", 2, 2, 2, "A bright home in a quiet compound.", ["water", "parking"], "Kaduna", "Ungwan Boro", "Ungwan Boro, Kaduna", 1000000, "Aisha Mohammed", "AGT 0412"],
      ["3-bedroom duplex in Barnawa", "Duplex", 3, 3, 4, "A spacious duplex close to local shops.", ["water", "parking", "security"], "Kaduna", "Barnawa", "Barnawa, Kaduna", 1650000, "Abubakar Sadiq", "AGT 0517"],
      ["Mini flat in Ungwan Sarki", "Mini flat", 1, 1, 1, "A well-kept mini flat with a fitted kitchen.", ["water", "kitchen"], "Kaduna", "Ungwan Sarki", "Ungwan Sarki, Kaduna", 700000, "Aisha Mohammed", "AGT 0517"]
    ].forEach((row) => insertDemo.run(
      row[0], row[1], row[2], row[3], row[4], row[5],
      JSON.stringify(row[6]), row[7], row[8], row[9], row[10],
      Math.round(row[10] * 1.1), row[11], row[12]
    ));
  });
  addDemos();
}

module.exports = { db, dataDir };
