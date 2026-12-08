"use strict";

const { Pool } = require("pg");

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL is required for the PostgreSQL backend.");
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  // Supabase requires TLS. The pooler certificate is validated by the platform
  // endpoint; credentials remain in the connection string environment variable.
  ssl: { rejectUnauthorized: false },
  max: Number(process.env.PG_POOL_MAX || 5),
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000,
  statement_timeout: 15000
});

pool.on("error", (error) => {
  // Do not log connection strings or environment values.
  console.error("Unexpected idle PostgreSQL client error:", error.message);
});

async function query(text, values = []) {
  return pool.query(text, values);
}

async function withTransaction(work) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackError) {
      console.error("PostgreSQL rollback failed:", rollbackError.message);
    }
    throw error;
  } finally {
    client.release();
  }
}

async function checkDatabase() {
  const result = await query("SELECT 1 AS connected");
  return result.rows[0]?.connected === 1;
}

module.exports = { pool, query, withTransaction, checkDatabase };
