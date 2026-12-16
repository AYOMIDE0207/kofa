"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { afterEach, test } = require("node:test");
const {
  EXPORT_FORMAT,
  IMPORT_ORDER,
  ImportFailure,
  assertDevelopmentProject,
  parseArguments,
  readExport,
  runImporter
} = require("../scripts/import-sqlite-export");

const developmentEnv = {
  DATABASE_URL: "postgresql://postgres.wezczlhhzcvthbdyxmwc:test-password@aws-0-eu-west-1.pooler.supabase.com:5432/postgres",
  SUPABASE_URL: "https://wezczlhhzcvthbdyxmwc.supabase.co"
};
const temporaryExports = new Set();

afterEach(() => {
  for (const directory of temporaryExports) fs.rmSync(directory, { recursive: true, force: true });
  temporaryExports.clear();
});

function user(id, role, email, idDocument = null) {
  return {
    id, name: `Test User ${id}`, email, phone: `000${id}`, password_hash: "hash-only-fixture",
    role, status: role === "agent" ? "pending" : "active", is_demo: 0,
    property_state: null, agency: null, id_type: idDocument ? "National ID" : null,
    id_document: idDocument, created_at: "2026-01-01 00:00:00"
  };
}

function property(id, photos) {
  return {
    id, owner_id: 2, agent_id: 3, title: `Fixture property ${id}`, type: "Flat", available: null,
    beds: 1, baths: 1, toilets: 1, description: "Fixture", amenities: "[]", state: "State",
    area: "Area", address: "Address", rent: 1000, public_price: null, availability_note: null,
    agent_phone: null, agent_name: null, agent_code: null, photos: JSON.stringify(photos),
    status: "pool", is_demo: 0, created_at: "2026-01-01 00:00:00",
    updated_at: "2026-01-01 00:00:00", deleted_at: null
  };
}

const pngBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
const jpegBytes = Buffer.from([255, 216, 255, 0, 1, 2]);
const identityName = "10000000-0000-4000-8000-000000000001.jpg";
const photoOne = "20000000-0000-4000-8000-000000000001.jpg";
const photoTwo = "30000000-0000-4000-8000-000000000001.png";

function fixtureTables() {
  return {
    users: [
      user(1, "admin", "admin@example.test"),
      user(2, "landlord", "landlord@example.test"),
      user(3, "agent", "agent@example.test", identityName),
      user(4, "tenant", "tenant@example.test")
    ],
    properties: [property(10, [photoOne]), property(11, [photoTwo])],
    property_deletion_requests: [],
    saved_homes: [{ id: 20, user_id: 4, property_id: 10, created_at: "2026-01-01 00:00:00" }],
    inspections: [{ id: 30, property_id: 10, tenant_id: 4, agent_id: 3, visit_date: "2026-02-01", visit_time: "Evening", note: "", status: "pending", created_at: "2026-01-01 00:00:00" }],
    payments: [],
    reports: [],
    admin_audit: [{ id: 40, admin_id: 1, action: "reviewed fixture", entity_type: "property", entity_id: 10, created_at: "2026-01-01 00:00:00" }],
    sessions: [{ sid: "old-session", sess: "{}", expires_at: 1 }]
  };
}

function createExport(options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kofa-import-fixture-"));
  temporaryExports.add(root);
  fs.mkdirSync(path.join(root, "agent-ids"));
  fs.mkdirSync(path.join(root, "property-photos"));
  const tables = fixtureTables();
  const database = {
    format: EXPORT_FORMAT,
    createdAt: "2026-01-01T00:00:00.000Z",
    sourceDatabase: "fixture.sqlite",
    counts: Object.fromEntries(Object.entries(tables).map(([name, rows]) => [name, rows.length])),
    tables
  };
  const assetFiles = [
    ["agent-ids", identityName, jpegBytes],
    ["property-photos", photoOne, jpegBytes],
    ["property-photos", photoTwo, pngBytes]
  ];
  for (const [folder, name, contents] of assetFiles) {
    if (options.missing !== name) fs.writeFileSync(path.join(root, folder, name), contents);
  }
  if (options.invalid === "property-photos/" + photoTwo) {
    fs.writeFileSync(path.join(root, "property-photos", photoTwo), Buffer.from("not a png"));
  }
  const manifest = {
    ...database,
    fileCounts: {
      "agent-ids": 1,
      "property-photos": 2
    }
  };
  fs.writeFileSync(path.join(root, "database.json"), JSON.stringify(database));
  fs.writeFileSync(path.join(root, "manifest.json"), JSON.stringify(manifest, null, 2));
  return root;
}

function fakeAdapters(options = {}) {
  const calls = { databaseReads: 0, storageReads: 0, databaseWrites: 0, storageWrites: 0, removed: [], uploads: [] };
  const db = {
    async inspectTarget() {
      calls.databaseReads += 1;
      return {
        ledgerReady: true,
        ledgerFingerprints: options.ledgerFingerprints || [],
        recordCounts: options.recordCounts || Object.fromEntries(IMPORT_ORDER.map((table) => [table, 0]))
      };
    },
    async importTransaction(bundle) {
      calls.databaseWrites += 1;
      if (options.databaseFailure) throw new ImportFailure("TRANSACTION", "simulated transaction failure");
      calls.importedTables = Object.keys(bundle.tables);
      calls.importedRows = bundle.tables;
      return true;
    }
  };
  const storage = {
    async verifyPrivateBuckets() { calls.storageReads += 1; },
    async listObjectNames() { calls.storageReads += 1; return options.existingObjectNames || []; },
    async uploadAsset(asset) {
      calls.storageWrites += 1;
      if (options.failUploadAt === calls.storageWrites) throw new ImportFailure("UPLOAD", "simulated upload failure");
      calls.uploads.push(`${asset.bucket}/${asset.objectName}`);
    },
    async removeObjects(bucket, names) {
      calls.removed.push({ bucket, names });
      return !options.failCleanup;
    }
  };
  return { calls, db, storage };
}

function isFailureCode(code) {
  return (error) => error instanceof ImportFailure && error.code === code;
}

test("import defaults to dry-run and requires an explicit apply flag", () => {
  assert.deepEqual(parseArguments([]), { dryRun: true, production: false });
  assert.deepEqual(parseArguments(["--dry-run"]), { dryRun: true, production: false });
  assert.deepEqual(parseArguments(["--apply"]), { dryRun: false, production: false });
  assert.deepEqual(parseArguments(["--apply", "--production"]), { dryRun: false, production: true });
  assert.deepEqual(parseArguments(["--dry-run", "--production"]), { dryRun: true, production: true });
  assert.throws(() => parseArguments(["--apply", "--dry-run"]), isFailureCode("ARGUMENTS"));
  assert.throws(() => parseArguments(["--allow-nonempty"]), isFailureCode("ARGUMENTS"));
  assert.throws(() => parseArguments(["--production", "--unknown"]), isFailureCode("ARGUMENTS"));
});

test("both target URLs must identify kofa-development", () => {
  assert.equal(assertDevelopmentProject(developmentEnv), true);
  assert.throws(() => assertDevelopmentProject({
    ...developmentEnv,
    SUPABASE_URL: "https://another-project.supabase.co"
  }), isFailureCode("TARGET"));
  assert.throws(() => assertDevelopmentProject({
    ...developmentEnv,
    DATABASE_URL: "postgresql://postgres@db.another-project.supabase.co/postgres"
  }), isFailureCode("TARGET"));
});


test("production mode accepts only the exact KOFA production database and Storage project", () => {
  const productionEnv = {
    DATABASE_URL: "postgresql://postgres.nsooeygalmujrmpsohaq:test-password@aws-0-eu-west-1.pooler.supabase.com:5432/postgres",
    SUPABASE_URL: "https://nsooeygalmujrmpsohaq.supabase.co"
  };
  const { assertTargetProject } = require("../scripts/import-sqlite-export");
  assert.equal(assertTargetProject(productionEnv, true), true);
  assert.throws(() => assertTargetProject(developmentEnv, true), isFailureCode("TARGET"));
  assert.throws(() => assertTargetProject({
    ...productionEnv,
    SUPABASE_URL: "https://another-project.supabase.co"
  }, true), isFailureCode("TARGET"));
  assert.throws(() => assertTargetProject({
    ...productionEnv,
    DATABASE_URL: "postgresql://postgres:test@db.another-project.supabase.co/postgres"
  }, true), isFailureCode("TARGET"));
});

test("project mismatch aborts before reading the export or contacting database and Storage", async () => {
  const { calls, db, storage } = fakeAdapters();
  await assert.rejects(runImporter({
    exportDir: "this-export-does-not-exist",
    env: { ...developmentEnv, DATABASE_URL: "postgresql://user:password@db.production.supabase.co/postgres" },
    db,
    storage
  }), isFailureCode("TARGET"));
  assert.equal(calls.databaseReads, 0);
  assert.equal(calls.storageReads, 0);
  assert.equal(calls.databaseWrites, 0);
  assert.equal(calls.storageWrites, 0);
});

test("dry-run validates the export without database or Storage writes", async () => {
  const exportDir = createExport();
  const { calls, db, storage } = fakeAdapters();
  const result = await runImporter({ exportDir, env: developmentEnv, db, storage });
  assert.equal(result.dryRun, true);
  assert.equal(result.ignoredSessions, 1);
  assert.deepEqual(result.fileCounts, { "agent-ids": 1, "property-photos": 2 });
  assert.equal(calls.databaseWrites, 0);
  assert.equal(calls.storageWrites, 0);
  assert.ok(calls.databaseReads > 0);
  assert.ok(calls.storageReads > 0);
  assert.deepEqual(calls.removed, []);
});

test("apply preserves source IDs and relationship references while skipping sessions", async () => {
  const exportDir = createExport();
  const { calls, db, storage } = fakeAdapters();
  const result = await runImporter({ exportDir, argv: ["--apply"], env: developmentEnv, db, storage });
  assert.equal(result.imported, true);
  assert.deepEqual(calls.importedTables, IMPORT_ORDER);
  assert.equal(calls.importedRows.sessions, undefined);
  assert.deepEqual(calls.importedRows.users.map((row) => row.id), [1, 2, 3, 4]);
  assert.deepEqual(calls.importedRows.properties.map((row) => [row.id, row.owner_id, row.agent_id]), [
    [10, 2, 3], [11, 2, 3]
  ]);
  assert.deepEqual(calls.importedRows.saved_homes.map((row) => [row.id, row.user_id, row.property_id]), [[20, 4, 10]]);
  assert.deepEqual(calls.importedRows.inspections.map((row) => [row.id, row.tenant_id, row.agent_id, row.property_id]), [[30, 4, 3, 10]]);
  assert.equal(calls.importedRows.users[2].id_document, identityName);
  assert.deepEqual(JSON.parse(calls.importedRows.properties[0].photos), [photoOne]);
  assert.equal(calls.storageWrites, 3);
  assert.equal(calls.databaseWrites, 1);
});

test("duplicate import fingerprints are refused before Storage access or writes", async () => {
  const exportDir = createExport();
  const { fingerprint } = readExport(exportDir);
  const { calls, db, storage } = fakeAdapters({ ledgerFingerprints: [fingerprint] });
  await assert.rejects(runImporter({ exportDir, argv: ["--apply"], env: developmentEnv, db, storage }), isFailureCode("DUPLICATE"));
  assert.equal(calls.databaseWrites, 0);
  assert.equal(calls.storageWrites, 0);
});

test("missing referenced files are rejected before contacting database or Storage", async () => {
  const exportDir = createExport({ missing: photoTwo });
  const { calls, db, storage } = fakeAdapters();
  await assert.rejects(runImporter({ exportDir, env: developmentEnv, db, storage }), isFailureCode("FILE_MISSING"));
  assert.equal(calls.databaseWrites, 0);
  assert.equal(calls.storageWrites, 0);
});

test("invalid file signatures are rejected before contacting database or Storage", async () => {
  const exportDir = createExport({ invalid: `property-photos/${photoTwo}` });
  const { calls, db, storage } = fakeAdapters();
  await assert.rejects(runImporter({ exportDir, env: developmentEnv, db, storage }), isFailureCode("INVALID_FILE"));
  assert.equal(calls.databaseWrites, 0);
  assert.equal(calls.storageWrites, 0);
});

test("existing application records block import without a nonempty override", async () => {
  const exportDir = createExport();
  const { calls, db, storage } = fakeAdapters({ recordCounts: { users: 1 } });
  await assert.rejects(runImporter({ exportDir, argv: ["--apply"], env: developmentEnv, db, storage }), isFailureCode("CONFLICT"));
  assert.equal(calls.databaseWrites, 0);
  assert.equal(calls.storageWrites, 0);
});

test("failed uploads remove objects uploaded earlier in the same run", async () => {
  const exportDir = createExport();
  const { calls, db, storage } = fakeAdapters({ failUploadAt: 2 });
  await assert.rejects(runImporter({ exportDir, argv: ["--apply"], env: developmentEnv, db, storage }), isFailureCode("UPLOAD"));
  assert.equal(calls.databaseWrites, 0);
  assert.equal(calls.storageWrites, 2);
  assert.equal(calls.removed.length, 1);
  assert.equal(calls.removed[0].names.length, 1);
});

test("a failed database transaction cleans all files uploaded by that import", async () => {
  const exportDir = createExport();
  const { calls, db, storage } = fakeAdapters({ databaseFailure: true });
  await assert.rejects(runImporter({ exportDir, argv: ["--apply"], env: developmentEnv, db, storage }), isFailureCode("TRANSACTION"));
  assert.equal(calls.databaseWrites, 1);
  assert.equal(calls.storageWrites, 3);
  assert.equal(calls.removed.length, 2);
  assert.equal(calls.removed.reduce((count, group) => count + group.names.length, 0), 3);
});

test("pre-existing Storage object names are refused without overwriting", async () => {
  const exportDir = createExport();
  const { calls, db, storage } = fakeAdapters({ existingObjectNames: [photoOne] });
  await assert.rejects(runImporter({ exportDir, argv: ["--apply"], env: developmentEnv, db, storage }), isFailureCode("FILE_CONFLICT"));
  assert.equal(calls.databaseWrites, 0);
  assert.equal(calls.storageWrites, 0);
});
