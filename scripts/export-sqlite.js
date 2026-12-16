"use strict";

// Creates a portable, private export of the existing KOFA SQLite data.
// Run from the repository root: npm run migration:export
// The export directory is outside the repository by default and must never be committed.

const fs = require("node:fs");
const path = require("node:path");
const Database = require("better-sqlite3");

const dataDir = path.resolve(process.env.KOFA_DATA_DIR || path.join(process.cwd(), "..", "kofa-data"));
const exportDir = path.resolve(process.env.KOFA_EXPORT_DIR || path.join(process.cwd(), "..", "kofa-export"));
const databasePath = path.join(dataDir, "kofa.sqlite");
const tables = [
  "users",
  "properties",
  "property_deletion_requests",
  "saved_homes",
  "inspections",
  "payments",
  "reports",
  "admin_audit"
];

if (!fs.existsSync(databasePath)) {
  throw new Error(`SQLite database not found: ${databasePath}`);
}
if (fs.existsSync(exportDir)) {
  throw new Error(`Export folder already exists: ${exportDir}. Rename or move it before exporting again; this prevents accidental overwrite.`);
}

const db = new Database(databasePath, { readonly: true, fileMustExist: true });
try {
  const knownTables = new Set(
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name)
  );
  for (const table of tables) {
    if (!knownTables.has(table)) throw new Error(`Required table is missing: ${table}`);
  }

  fs.mkdirSync(exportDir, { recursive: true });
  const manifest = {
    format: "kofa-sqlite-export-v1",
    createdAt: new Date().toISOString(),
    sourceDatabase: path.basename(databasePath),
    counts: {},
    tables: {}
  };

  for (const table of tables) {
    const orderColumn = table === "sessions" ? "sid" : "id";
    const rows = db.prepare(`SELECT * FROM "${table}" ORDER BY "${orderColumn}"`).all();
    manifest.counts[table] = rows.length;
    manifest.tables[table] = rows;
  }

  const sessionRows = knownTables.has("sessions")
    ? db.prepare("SELECT * FROM sessions ORDER BY sid").all()
    : [];
  manifest.counts.sessions = sessionRows.length;
  manifest.tables.sessions = sessionRows;

  fs.writeFileSync(
    path.join(exportDir, "database.json"),
    JSON.stringify(manifest),
    { flag: "wx" }
  );

  for (const folder of ["agent-ids", "property-photos"]) {
    const source = path.join(dataDir, folder);
    if (fs.existsSync(source)) {
      fs.cpSync(source, path.join(exportDir, folder), { recursive: true, errorOnExist: true });
    } else {
      fs.mkdirSync(path.join(exportDir, folder), { recursive: true });
    }
  }

  const fileCounts = {};
  for (const folder of ["agent-ids", "property-photos"]) {
    fileCounts[folder] = fs.readdirSync(path.join(exportDir, folder), { withFileTypes: true })
      .filter((entry) => entry.isFile()).length;
  }
  manifest.fileCounts = fileCounts;
  fs.writeFileSync(path.join(exportDir, "manifest.json"), JSON.stringify(manifest, null, 2), { flag: "wx" });

  console.log("KOFA export completed in read-only mode.");
  console.log(JSON.stringify({ exportDir, counts: manifest.counts, fileCounts }, null, 2));
  console.log("Keep this folder private. It contains personal information and identity documents.");
} finally {
  db.close();
}
