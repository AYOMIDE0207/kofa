"use strict";

require("dotenv").config();

const crypto = require("node:crypto");
const bcrypt = require("bcryptjs");
const { db } = require("./db");

const demoAccounts = [
  { name: "Maryam Idris", email: "demo.tenant@kofa.local", phone: "08030000000", role: "tenant" },
  { name: "Joseph Danladi", email: "demo.landlord@kofa.local", phone: "08030000001", role: "landlord" },
  { name: "Abubakar Sadiq", email: "demo.agent@kofa.local", phone: "08030000412", role: "agent" }
];

async function main() {
  const findAccount = db.prepare("SELECT id FROM users WHERE lower(email) = ?");
  const existing = demoAccounts.filter((account) => findAccount.get(account.email));
  if (existing.length) {
    throw new Error(`Demo account already exists: ${existing.map((account) => account.email).join(", ")}.`);
  }

  const accountsWithPasswords = await Promise.all(demoAccounts.map(async (account) => {
    const password = crypto.randomBytes(18).toString("base64url");
    const passwordHash = await bcrypt.hash(password, 12);
    return { ...account, password, passwordHash };
  }));

  const insertAccount = db.prepare(`
    INSERT INTO users (name, email, phone, password_hash, role, status, is_demo)
    VALUES (?, ?, ?, ?, ?, 'active', 1)
  `);
  db.transaction(() => {
    accountsWithPasswords.forEach((account) => {
      insertAccount.run(account.name, account.email, account.phone, account.passwordHash, account.role);
    });
  })();

  accountsWithPasswords.forEach((account) => {
    console.log(`${account.role}: ${account.email} | password: ${account.password}`);
  });
}

main()
  .catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  })
  .finally(() => db.close());
