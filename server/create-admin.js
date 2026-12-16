"use strict";

require("dotenv").config();

const bcrypt = require("bcryptjs");
const { query, pool } = require("./postgres");

async function main() {
  const email = String(process.env.ADMIN_EMAIL || "").trim().toLowerCase();
  const password = String(process.env.ADMIN_PASSWORD || "");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < 12) {
    throw new Error("Set ADMIN_EMAIL and an ADMIN_PASSWORD of at least 12 characters in .env.");
  }
  if ((await query("SELECT id FROM public.users WHERE lower(email) = $1", [email])).rows.length) {
    throw new Error("An account already uses ADMIN_EMAIL.");
  }
  const passwordHash = await bcrypt.hash(password, 12);
  await query(`
    INSERT INTO users (name, email, phone, password_hash, role, status)
    VALUES ('Kofa Administrator', $1, 'N/A', $2, 'admin', 'active')
  `, [email, passwordHash]);
  console.log(`Administrator created for ${email}.`);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
}).finally(() => pool.end());
