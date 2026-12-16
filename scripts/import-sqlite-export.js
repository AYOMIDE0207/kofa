"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const DEVELOPMENT_PROJECT_REF = "wezczlhhzcvthbdyxmwc";
const PRODUCTION_PROJECT_REF = "nsooeygalmujrmpsohaq";
const EXPORT_FORMAT = "kofa-sqlite-export-v1";
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const IDENTITY_BUCKET = "agent-ids";
const PHOTO_BUCKET = "property-photos";
const MIGRATION_LEDGER = "public.kofa_import_ledger";

const TABLE_COLUMNS = Object.freeze({
  users: ["id", "name", "email", "phone", "password_hash", "role", "status", "is_demo", "property_state", "agency", "id_type", "id_document", "created_at"],
  properties: ["id", "owner_id", "agent_id", "title", "type", "available", "beds", "baths", "toilets", "description", "amenities", "state", "area", "address", "rent", "public_price", "availability_note", "agent_phone", "agent_name", "agent_code", "photos", "status", "is_demo", "created_at", "updated_at", "deleted_at"],
  property_deletion_requests: ["id", "property_id", "owner_id", "reason", "status", "admin_response", "reviewed_by", "created_at", "reviewed_at"],
  saved_homes: ["id", "user_id", "property_id", "created_at"],
  inspections: ["id", "property_id", "tenant_id", "agent_id", "visit_date", "visit_time", "note", "status", "created_at"],
  payments: ["id", "property_id", "inspection_id", "tenant_id", "agent_id", "reference", "authorization_url", "rent_amount", "commission_amount", "total_amount", "status", "commission_status", "paid_at", "created_at"],
  reports: ["id", "property_id", "reporter_id", "name", "contact", "message", "status", "created_at"],
  admin_audit: ["id", "admin_id", "action", "entity_type", "entity_id", "created_at"]
});

const IMPORT_ORDER = Object.freeze(Object.keys(TABLE_COLUMNS));
const SOURCE_TABLES = Object.freeze([...IMPORT_ORDER, "sessions"]);
const EXTENSION_MIMES = Object.freeze({
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  pdf: "application/pdf"
});

class ImportFailure extends Error {
  constructor(code, message, options = {}) {
    super(message);
    this.name = "ImportFailure";
    this.code = code;
    this.commitUnknown = Boolean(options.commitUnknown);
  }
}

function failure(code, message, options) {
  return new ImportFailure(code, message, options);
}

function parseArguments(argv) {
  const allowed = new Set(["--apply", "--dry-run", "--production"]);
  for (const arg of argv) {
    if (!allowed.has(arg)) throw failure("ARGUMENTS", "Unsupported importer option.");
  }
  if (argv.includes("--apply") && argv.includes("--dry-run")) {
    throw failure("ARGUMENTS", "Choose either --apply or --dry-run, not both.");
  }
  return { dryRun: !argv.includes("--apply"), production: argv.includes("--production") };
}

function assertTargetProject(config, production = false) {
  const expectedRef = production ? PRODUCTION_PROJECT_REF : DEVELOPMENT_PROJECT_REF;
  const databaseUrl = config.databaseUrl || config.DATABASE_URL;
  const supabaseUrl = config.supabaseUrl || config.SUPABASE_URL;
  let database;
  let supabase;
  try {
    database = new URL(databaseUrl || "");
    supabase = new URL(supabaseUrl || "");
  } catch {
    throw failure("TARGET", "DATABASE_URL and SUPABASE_URL must both be configured as valid URLs.");
  }

  const dbProtocolOk = database.protocol === "postgres:" || database.protocol === "postgresql:";
  let dbUser;
  try { dbUser = decodeURIComponent(database.username); } catch {
    throw failure("TARGET", "Invalid database credentials.");
  }

  const localDatabase = !production && ["127.0.0.1", "localhost"].includes(database.hostname) &&
    database.port === "54322";
  const localStorage = !production && supabase.protocol === "http:" &&
    ["127.0.0.1", "localhost"].includes(supabase.hostname) &&
    supabase.port === "54321";

  const directDatabase = database.hostname === `db.${expectedRef}.supabase.co`;
  const pooledDatabase = database.hostname.endsWith(".pooler.supabase.com") &&
    dbUser.split(".").includes(expectedRef);
  const hostedStorage = supabase.protocol === "https:" &&
    supabase.hostname === `${expectedRef}.supabase.co`;

  if (!dbProtocolOk || !((localDatabase && localStorage) ||
      ((directDatabase || pooledDatabase) && hostedStorage))) {
    throw failure("TARGET", production
      ? "Production import stopped: both database and Supabase URLs must identify the approved KOFA production project."
      : "Import stopped: target must be local Supabase or kofa-development.");
  }
  return true;
}

// Backwards-compatible export for the existing development-only tests and scripts.
function assertDevelopmentProject(config) {
  return assertTargetProject(config, false);
}

function detectMime(buffer) {
  if (!Buffer.isBuffer(buffer)) return null;
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "image/png";
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "image/jpeg";
  if (buffer.length >= 12 && buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  if (buffer.length >= 5 && buffer.toString("ascii", 0, 5) === "%PDF-") return "application/pdf";
  return null;
}

function safeJson(filePath) {
  try {
    const stat = fs.lstatSync(filePath);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("invalid export file");
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    throw failure("EXPORT", "Export JSON is missing or invalid.");
  }
}

function assertDistinctIds(rows, table) {
  const ids = new Set();
  for (const row of rows) {
    if (!Number.isSafeInteger(row.id) || row.id < 1 || ids.has(row.id)) {
      throw failure("EXPORT", `Export contains an invalid or duplicate ID in ${table}.`);
    }
    ids.add(row.id);
  }
  return ids;
}

function assertReference(id, ids, nullable, description) {
  if (nullable && (id === null || id === undefined)) return;
  if (!Number.isSafeInteger(id) || !ids.has(id)) {
    throw failure("RELATIONSHIP", `Export contains a broken ${description} relationship.`);
  }
}

function validateRelationships(tables) {
  const ids = {};
  for (const [table, rows] of Object.entries(tables)) ids[table] = assertDistinctIds(rows, table);

  const emails = new Set();
  for (const user of tables.users) {
    if (typeof user.email !== "string" || emails.has(user.email.toLowerCase())) {
      throw failure("RELATIONSHIP", "Export contains duplicate or invalid user email values.");
    }
    emails.add(user.email.toLowerCase());
  }
  for (const property of tables.properties) {
    assertReference(property.owner_id, ids.users, true, "property owner");
    assertReference(property.agent_id, ids.users, true, "property agent");
  }
  for (const request of tables.property_deletion_requests) {
    assertReference(request.property_id, ids.properties, false, "deletion request property");
    assertReference(request.owner_id, ids.users, false, "deletion request owner");
    assertReference(request.reviewed_by, ids.users, true, "deletion reviewer");
  }
  const savedPairs = new Set();
  for (const saved of tables.saved_homes) {
    assertReference(saved.user_id, ids.users, false, "saved-home user");
    assertReference(saved.property_id, ids.properties, false, "saved-home property");
    const pair = `${saved.user_id}:${saved.property_id}`;
    if (savedPairs.has(pair)) throw failure("RELATIONSHIP", "Export contains duplicate saved-home relationships.");
    savedPairs.add(pair);
  }
  for (const inspection of tables.inspections) {
    assertReference(inspection.property_id, ids.properties, false, "inspection property");
    assertReference(inspection.tenant_id, ids.users, false, "inspection tenant");
    assertReference(inspection.agent_id, ids.users, true, "inspection agent");
  }
  for (const payment of tables.payments) {
    assertReference(payment.property_id, ids.properties, false, "payment property");
    assertReference(payment.inspection_id, ids.inspections, false, "payment inspection");
    assertReference(payment.tenant_id, ids.users, false, "payment tenant");
    assertReference(payment.agent_id, ids.users, true, "payment agent");
  }
  for (const report of tables.reports) {
    assertReference(report.property_id, ids.properties, true, "report property");
    assertReference(report.reporter_id, ids.users, true, "report reporter");
  }
  for (const audit of tables.admin_audit) assertReference(audit.admin_id, ids.users, false, "audit administrator");
}

function readExport(exportDir) {
  const root = path.resolve(exportDir);
  try {
    const rootStat = fs.lstatSync(root);
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw new Error("invalid export directory");
  } catch {
    throw failure("EXPORT", "Export folder is missing or invalid.");
  }
  const dataPath = path.join(root, "database.json");
  const manifestPath = path.join(root, "manifest.json");
  const database = safeJson(dataPath);
  const manifest = safeJson(manifestPath);
  if (database.format !== EXPORT_FORMAT || manifest.format !== EXPORT_FORMAT ||
      !database.tables || !manifest.tables ||
      JSON.stringify(database.tables) !== JSON.stringify(manifest.tables) ||
      JSON.stringify(database.counts) !== JSON.stringify(manifest.counts)) {
    throw failure("EXPORT", "The export files do not describe the same supported KOFA export.");
  }

  const tables = {};
  for (const table of SOURCE_TABLES) {
    if (!Array.isArray(database.tables[table]) || database.counts[table] !== database.tables[table].length ||
        manifest.counts[table] !== database.tables[table].length) {
      throw failure("EXPORT", `The export count for ${table} is missing or inconsistent.`);
    }
    tables[table] = database.tables[table];
  }
  for (const table of IMPORT_ORDER) {
    const expected = new Set(TABLE_COLUMNS[table]);
    for (const row of tables[table]) {
      if (!row || typeof row !== "object" || Object.keys(row).length !== expected.size ||
          Object.keys(row).some((key) => !expected.has(key))) {
        throw failure("EXPORT", `The exported columns for ${table} do not match the PostgreSQL schema.`);
      }
    }
  }

  const assets = [];
  const references = { [IDENTITY_BUCKET]: new Set(), [PHOTO_BUCKET]: new Set() };
  for (const user of tables.users) {
    if (user.id_document !== null && user.id_document !== undefined) {
      if (user.role !== "agent") throw failure("FILE_REFERENCE", "An identity document is linked to a non-agent account.");
      references[IDENTITY_BUCKET].add(user.id_document);
    }
  }
  for (const property of tables.properties) {
    let photos;
    try { photos = JSON.parse(property.photos || "[]"); } catch {
      throw failure("FILE_REFERENCE", "A property photo reference is invalid JSON.");
    }
    if (!Array.isArray(photos) || photos.some((name) => typeof name !== "string")) {
      throw failure("FILE_REFERENCE", "A property photo reference must be a list of filenames.");
    }
    for (const name of photos) references[PHOTO_BUCKET].add(name);
  }

  const databaseHash = crypto.createHash("sha256").update(fs.readFileSync(dataPath)).digest("hex");
  const fingerprint = crypto.createHash("sha256").update(databaseHash);
  const fileHashes = {};
  let totalFileBytes = 0;
  for (const [bucket, directory, kind] of [
    [IDENTITY_BUCKET, "agent-ids", "identity"],
    [PHOTO_BUCKET, "property-photos", "photo"]
  ]) {
    const folderPath = path.join(root, directory);
    let entries;
    try { entries = fs.readdirSync(folderPath, { withFileTypes: true }); } catch {
      throw failure("FILE_MISSING", `The export folder for ${directory} is missing.`);
    }
    if (entries.some((entry) => !entry.isFile())) {
      throw failure("FILE_REFERENCE", `The export folder ${directory} contains an unsupported directory or link.`);
    }
    const actualNames = new Set(entries.map((entry) => entry.name));
    const expectedNames = references[bucket];
    for (const name of expectedNames) {
      if (!actualNames.has(name)) throw failure("FILE_MISSING", `A referenced file is missing from ${directory}.`);
    }
    for (const name of actualNames) {
      if (!expectedNames.has(name)) throw failure("FILE_REFERENCE", `The export folder ${directory} contains an unreferenced file.`);
    }
    if (manifest.fileCounts?.[directory] !== actualNames.size) {
      throw failure("EXPORT", `The manifest file count for ${directory} is inconsistent.`);
    }
    for (const name of expectedNames) {
      const uuidName = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.[a-z0-9]+$/i;
      if (!uuidName.test(name)) throw failure("FILE_REFERENCE", "An upload filename is not a supported UUID-based name.");
      const filePath = path.join(folderPath, name);
      const stat = fs.lstatSync(filePath);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size < 1 || stat.size > MAX_FILE_BYTES) {
        throw failure("INVALID_FILE", "An exported upload is empty, too large, or not a regular file.");
      }
      const buffer = fs.readFileSync(filePath);
      const detectedMime = detectMime(buffer);
      const extension = path.extname(name).slice(1).toLowerCase();
      const declaredMime = EXTENSION_MIMES[extension];
      const allowed = kind === "identity"
        ? ["image/jpeg", "image/png", "image/webp", "application/pdf"]
        : ["image/jpeg", "image/png", "image/webp"];
      if (!detectedMime || detectedMime !== declaredMime || !allowed.includes(detectedMime)) {
        throw failure("INVALID_FILE", "An exported file signature does not match its extension or allowed type.");
      }
      const digest = crypto.createHash("sha256").update(buffer).digest("hex");
      const asset = { bucket, objectName: name, contentType: detectedMime, buffer, digest };
      assets.push(asset);
      fileHashes[`${bucket}/${name}`] = digest;
      totalFileBytes += buffer.length;
      fingerprint.update(`\n${bucket}/${name}:${digest}`);
    }
  }

  validateRelationships(Object.fromEntries(IMPORT_ORDER.map((table) => [table, tables[table]])));
  const fullFingerprint = fingerprint.digest("hex");
  const counts = Object.fromEntries(SOURCE_TABLES.map((table) => [table, tables[table].length]));
  return {
    root,
    tables: Object.fromEntries(IMPORT_ORDER.map((table) => [table, tables[table]])),
    counts,
    assets,
    fileHashes,
    totalFileBytes,
    fingerprint: fullFingerprint,
    ignoredSessions: tables.sessions.length,
  };
}

function assertTargetCanImport(target, fingerprint) {
  if (!target || !target.ledgerReady) {
    throw failure("LEDGER_MISSING", "Import ledger migration is not applied to the development database.");
  }
  if (target.ledgerFingerprints && target.ledgerFingerprints.length) {
    if (target.ledgerFingerprints.includes(fingerprint)) {
      throw failure("DUPLICATE", "This export fingerprint has already been imported.");
    }
    throw failure("LEDGER_EXISTS", "An earlier import ledger entry exists; refusing to import another export.");
  }
  const nonEmpty = Object.entries(target.recordCounts || {}).filter(([, count]) => count > 0);
  if (nonEmpty.length) {
    throw failure("CONFLICT", "Target database contains existing application records; refusing to import.");
  }
}

async function cleanupUploaded(storage, uploaded) {
  const groups = new Map();
  for (const asset of uploaded) {
    if (!groups.has(asset.bucket)) groups.set(asset.bucket, []);
    groups.get(asset.bucket).push(asset.objectName);
  }
  let success = true;
  for (const [bucket, names] of groups) {
    try { if (!(await storage.removeObjects(bucket, names))) success = false; } catch { success = false; }
  }
  return success;
}

async function runImporter({ exportDir, argv = [], env = process.env, db, storage }) {
  const mode = parseArguments(argv);
  assertTargetProject({ databaseUrl: env.DATABASE_URL, supabaseUrl: env.SUPABASE_URL }, mode.production);
  const bundle = readExport(exportDir);
  const target = await db.inspectTarget();
  assertTargetCanImport(target, bundle.fingerprint);
  await storage.verifyPrivateBuckets();

  const existingNames = {};
  for (const bucket of [IDENTITY_BUCKET, PHOTO_BUCKET]) {
    existingNames[bucket] = new Set(await storage.listObjectNames(bucket));
  }
  if (bundle.assets.some((asset) => existingNames[asset.bucket].has(asset.objectName))) {
    throw failure("FILE_CONFLICT", "One or more import object names already exist in Storage; refusing to overwrite.");
  }

  const summary = {
    dryRun: mode.dryRun,
    fingerprint: bundle.fingerprint,
    counts: bundle.counts,
    fileCounts: {
      [IDENTITY_BUCKET]: bundle.assets.filter((asset) => asset.bucket === IDENTITY_BUCKET).length,
      [PHOTO_BUCKET]: bundle.assets.filter((asset) => asset.bucket === PHOTO_BUCKET).length
    },
    totalFileBytes: bundle.totalFileBytes,
    ignoredSessions: bundle.ignoredSessions
  };
  if (mode.dryRun) return summary;

  const uploaded = [];
  try {
    for (const asset of bundle.assets) {
      await storage.uploadAsset(asset);
      uploaded.push(asset);
    }
  } catch {
    const cleaned = await cleanupUploaded(storage, uploaded);
    if (!cleaned) throw failure("CLEANUP", "Upload failed; some newly uploaded objects could not be removed.");
    throw failure("UPLOAD", "A Storage upload failed; previously uploaded import objects were removed.");
  }

  try {
    await db.importTransaction(bundle);
  } catch (error) {
    if (error && error.commitUnknown) {
      throw failure("COMMIT_UNKNOWN", "Database commit outcome is uncertain; Storage objects were retained for safety.");
    }
    const cleaned = await cleanupUploaded(storage, uploaded);
    if (!cleaned) throw failure("CLEANUP", "Database import failed; some uploaded Storage objects could not be removed.");
    throw failure("TRANSACTION", "Database transaction failed and uploaded Storage objects were removed.");
  }
  return { ...summary, dryRun: false, imported: true };
}

function createPostgresAdapter(pool) {
  return {
    async inspectTarget() {
      const ledger = await pool.query("SELECT to_regclass($1) AS table_name", [MIGRATION_LEDGER]);
      if (!ledger.rows[0]?.table_name) return { ledgerReady: false, ledgerFingerprints: [], recordCounts: {} };
      const ledgerRows = await pool.query(`SELECT fingerprint FROM ${MIGRATION_LEDGER}`);
      const recordCounts = {};
      for (const table of IMPORT_ORDER) {
        const result = await pool.query(`SELECT COUNT(*)::integer AS count FROM public.${table}`);
        recordCounts[table] = result.rows[0].count;
      }
      return {
        ledgerReady: true,
        ledgerFingerprints: ledgerRows.rows.map((row) => row.fingerprint.trim()),
        recordCounts
      };
    },

    async importTransaction(bundle) {
      const client = await pool.connect();
      let commitAttempted = false;
      let released = false;
      try {
        await client.query("BEGIN");
        for (const table of IMPORT_ORDER) {
          const columns = TABLE_COLUMNS[table];
          const columnSql = columns.map((column) => `"${column}"`).join(", ");
          const placeholders = columns.map((_, index) => `$${index + 1}`).join(", ");
          const sql = `INSERT INTO public.${table} (${columnSql}) VALUES (${placeholders})`;
          for (const row of bundle.tables[table]) {
            await client.query(sql, columns.map((column) => row[column]));
          }
        }
        for (const table of IMPORT_ORDER) {
          await client.query(`
            SELECT setval(
              pg_get_serial_sequence($1, 'id'),
              COALESCE((SELECT MAX(id) FROM public.${table}), 1),
              EXISTS (SELECT 1 FROM public.${table})
            )
          `, [`public.${table}`]);
        }
        await client.query(`
          INSERT INTO ${MIGRATION_LEDGER} (fingerprint, source_format, record_counts, file_hashes)
          VALUES ($1, $2, $3::jsonb, $4::jsonb)
        `, [bundle.fingerprint, EXPORT_FORMAT, JSON.stringify(bundle.counts), JSON.stringify(bundle.fileHashes)]);
        commitAttempted = true;
        await client.query("COMMIT");
        return true;
      } catch {
        if (!commitAttempted) {
          try { await client.query("ROLLBACK"); } catch {}
          throw failure("TRANSACTION", "Database transaction failed.");
        }
        try { await client.query("ROLLBACK"); } catch {}
        client.release();
        released = true;
        try {
          const marker = await pool.query(`SELECT 1 FROM ${MIGRATION_LEDGER} WHERE fingerprint = $1`, [bundle.fingerprint]);
          if (marker.rowCount > 0) return true;
          throw failure("TRANSACTION", "Database commit failed and the import ledger confirms no import was committed.");
        } catch (error) {
          if (error instanceof ImportFailure) throw error;
          throw failure("COMMIT_UNKNOWN", "Database commit outcome could not be confirmed.", { commitUnknown: true });
        }
      } finally {
        if (!released) client.release();
      }
    }
  };
}

function createStorageAdapter(client) {
  return {
    async verifyPrivateBuckets() {
      let result;
      try { result = await client.storage.listBuckets(); } catch {
        throw failure("STORAGE", "Required Storage buckets could not be verified.");
      }
      if (result.error || !Array.isArray(result.data)) throw failure("STORAGE", "Required Storage buckets could not be verified.");
      for (const name of [IDENTITY_BUCKET, PHOTO_BUCKET]) {
        if (!result.data.some((bucket) => bucket.name === name && bucket.public === false)) {
          throw failure("STORAGE", "Required Storage buckets must both exist and be private.");
        }
      }
    },

    async listObjectNames(bucket) {
      const names = [];
      for (let offset = 0; ; offset += 1000) {
        let result;
        try { result = await client.storage.from(bucket).list("", { limit: 1000, offset }); } catch {
          throw failure("STORAGE", "Existing Storage objects could not be checked.");
        }
        if (result.error || !Array.isArray(result.data)) throw failure("STORAGE", "Existing Storage objects could not be checked.");
        names.push(...result.data.map((item) => item.name));
        if (result.data.length < 1000) return names;
      }
    },

    async uploadAsset(asset) {
      let result;
      try {
        result = await client.storage.from(asset.bucket).upload(asset.objectName, asset.buffer, {
          contentType: asset.contentType,
          cacheControl: "3600",
          upsert: false
        });
      } catch {
        throw failure("UPLOAD", "A Storage upload failed.");
      }
      if (result.error) throw failure("UPLOAD", "A Storage upload failed.");
    },

    async removeObjects(bucket, names) {
      let result;
      try { result = await client.storage.from(bucket).remove(names); } catch { return false; }
      return !result.error;
    }
  };
}

async function main(argv = process.argv.slice(2)) {
  require("dotenv").config();
  const mode = parseArguments(argv);
  assertTargetProject({ databaseUrl: process.env.DATABASE_URL, supabaseUrl: process.env.SUPABASE_URL }, mode.production);
  const storageSecret = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!storageSecret) throw failure("CONFIG", "A Supabase server-side secret key is required for Storage.");
  const exportDir = path.resolve(__dirname, "..", "..", "kofa-export");
  const { Pool } = require("pg");
  const { createClient } = require("@supabase/supabase-js");
  const localDb = ["127.0.0.1", "localhost"].includes(new URL(process.env.DATABASE_URL).hostname);
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: localDb ? false : { rejectUnauthorized: false }, max: 1, connectionTimeoutMillis: 10000 });
  const storageClient = createClient(process.env.SUPABASE_URL, storageSecret, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
  });
  try {
    const result = await runImporter({
      exportDir,
      argv: [...(mode.dryRun ? ["--dry-run"] : ["--apply"]), ...(mode.production ? ["--production"] : [])],
      env: process.env,
      db: createPostgresAdapter(pool),
      storage: createStorageAdapter(storageClient)
    });
    console.log(result.dryRun
      ? "Dry run passed. No database or Storage changes were made."
      : "Import completed successfully.");
    console.log(`Fingerprint: ${result.fingerprint}`);
    console.log(`Records: ${IMPORT_ORDER.map((table) => `${table}=${result.counts[table]}`).join(", ")}`);
    console.log(`Files: ${IDENTITY_BUCKET}=${result.fileCounts[IDENTITY_BUCKET]}, ${PHOTO_BUCKET}=${result.fileCounts[PHOTO_BUCKET]}`);
    console.log(`Sessions skipped: ${result.ignoredSessions}`);
    console.log(`Total upload bytes: ${result.totalFileBytes}`);
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  main().catch((error) => {
    const safeMessage = error instanceof ImportFailure
      ? error.message
      : "Importer stopped because a required operation failed; details were suppressed to protect connection credentials and personal data.";
    console.error(`Importer stopped: ${safeMessage}`);
    process.exitCode = 1;
  });
}

module.exports = {
  DEVELOPMENT_PROJECT_REF,
  PRODUCTION_PROJECT_REF,
  EXPORT_FORMAT,
  IMPORT_ORDER,
  ImportFailure,
  assertDevelopmentProject,
  assertTargetProject,
  assertTargetCanImport,
  detectMime,
  parseArguments,
  readExport,
  runImporter
};
