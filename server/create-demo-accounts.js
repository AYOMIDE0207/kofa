"use strict";

require("dotenv").config();

const crypto = require("node:crypto");
const bcrypt = require("bcryptjs");
const { query, withTransaction, pool } = require("./postgres");

const demoAccounts = [
  { name: "Maryam Idris", email: "demo.tenant@kofa.local", phone: "08030000000", role: "tenant" },
  { name: "Joseph Danladi", email: "demo.landlord@kofa.local", phone: "08030000001", role: "landlord" },
  { name: "Abubakar Sadiq", email: "demo.agent@kofa.local", phone: "08030000412", role: "agent" }
];

async function main() {
  const existing = [];
  for (const account of demoAccounts) {
    if ((await query("SELECT id FROM public.users WHERE lower(email) = $1", [account.email])).rows.length) existing.push(account);
  }
  if (existing.length) {
    throw new Error(`Demo account already exists: ${existing.map((account) => account.email).join(", ")}.`);
  }

  const accountsWithPasswords = await Promise.all(demoAccounts.map(async (account) => {
    const password = crypto.randomBytes(18).toString("base64url");
    const passwordHash = await bcrypt.hash(password, 12);
    return { ...account, password, passwordHash };
  }));

  await withTransaction(async (client) => {
    for (const account of accountsWithPasswords) {
      await client.query(`
        INSERT INTO public.users (name, email, phone, password_hash, role, status, is_demo)
        VALUES ($1, $2, $3, $4, $5, 'active', 1)
      `, [account.name, account.email, account.phone, account.passwordHash, account.role]);
    }
  });

  accountsWithPasswords.forEach((account) => {
    console.log(`${account.role}: ${account.email} | password: ${account.password}`);
  });
}

main()
  .catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
