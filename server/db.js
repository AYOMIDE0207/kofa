"use strict";

const { Pool, types } = require("pg");
const { AsyncLocalStorage } = require("node:async_hooks");

types.setTypeParser(20, (value) => Number(value));
const context = new AsyncLocalStorage();

if (!process.env.DATABASE_URL) {
  throw new Error("Set DATABASE_URL to the Supabase PostgreSQL connection string.");
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.PGSSLMODE === "disable" ? false : { rejectUnauthorized: false },
  max: Number(process.env.PG_POOL_MAX || 5),
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000
});

function normalizeSql(sql) {
  let index = 0;
  return String(sql)
    .replace(/INSERT\s+OR\s+IGNORE\s+INTO/gi, "INSERT INTO")
    .replace(/\bdate\('now'\)/gi, "CURRENT_DATE")
    .replace(/CURRENT_TIMESTAMP(?!\s*::)/gi, "CURRENT_TIMESTAMP::text")
    .replace(/\?/g, () => "$" + (++index));
}

function prepare(sql) {
  const statement = normalizeSql(sql);
  return {
    async get(...params) {
      const result = await (context.getStore() || pool).query(statement, params);
      return result.rows[0];
    },
    async all(...params) {
      const result = await (context.getStore() || pool).query(statement, params);
      return result.rows;
    },
    async run(...params) {
      let query = statement;
      if (/^\s*INSERT\s/i.test(query) && !/\bRETURNING\b/i.test(query)) {
        query += /\bON\s+CONFLICT\b/i.test(query) ? " RETURNING id" : " RETURNING id";
      }
      const result = await (context.getStore() || pool).query(query, params);
      return { changes: result.rowCount, lastInsertRowid: result.rows[0] && result.rows[0].id };
    }
  };
}

function transaction(callback) {
  return async function runTransaction() {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await context.run(client, callback);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  };
}

const db = {
  prepare,
  transaction,
  query: (sql, params = []) => (context.getStore() || pool).query(sql, params),
  close: () => pool.end()
};

module.exports = { db, pool };
