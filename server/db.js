"use strict";

// Asynchronous PostgreSQL query facade used by route modules. SQLite is only
// referenced by scripts/export-sqlite.js, which preserves the existing export.
const path = require("node:path");
const { query } = require("./postgres");

const dataDir = process.env.KOFA_DATA_DIR
  ? path.resolve(process.env.KOFA_DATA_DIR)
  : path.resolve(__dirname, "..", "..", "kofa-data");

function postgresSql(sql) {
  let index = 0;
  return sql.replace(/\?/g, () => `$${++index}`);
}

const db = {
  prepare(sql) {
    const statement = postgresSql(sql);
    return {
      async get(...values) {
        const result = await query(statement, values);
        return result.rows[0];
      },
      async all(...values) {
        const result = await query(statement, values);
        return result.rows;
      },
      async run(...values) {
        let insert = statement;
        if (/^\s*INSERT\b/i.test(insert) && !/\bRETURNING\b/i.test(insert) &&
            !/\bON\s+CONFLICT\b/i.test(insert)) {
          insert = `${insert.trimEnd()} RETURNING id`;
        }
        const result = await query(insert, values);
        return {
          changes: result.rowCount,
          lastInsertRowid: result.rows[0] && result.rows[0].id
        };
      }
    };
  }
};

module.exports = { db, dataDir };
