"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { after, before, test } = require("node:test");
const bcrypt = require("bcryptjs");
const { createClient } = require("@supabase/supabase-js");
require("dotenv").config();
const { pool } = require("../server/postgres");
const { removeObjects } = require("../server/storage");
const storageAuditClient = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SECRET_KEY, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
});
const testTag = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
const testEmail = (name) => `${name}-${testTag}@example.test`;
let fixtureLandlordId;
let fixtureAgentId;
let fixturePropertyId;
let excludedListingIds = [];
let testQueue = Promise.resolve();
function serialTest(name, run) {
  test(name, async (context) => {
    const previous = testQueue;
    let release;
    testQueue = new Promise((resolve) => { release = resolve; });
    await previous;
    try { await run(context); } finally { release(); }
  });
}

const testDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "kofa-backend-test-"));
process.env.KOFA_DATA_DIR = testDataDir;
process.env.SESSION_SECRET = "test-session-secret-with-more-than-32-characters";
process.env.NODE_ENV = "test";

const { app, db } = require("../server/app");
let server;
let baseUrl;
let tenantCookie;

async function listStorageNames(bucket) {
  const names = [];
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await storageAuditClient.storage.from(bucket).list("", { limit: 1000, offset });
    if (error) throw new Error("The test could not inspect its Storage fixture names.");
    names.push(...data.map((item) => item.name));
    if (data.length < 1000) return names.sort();
  }
}

before(async () => {
  const landlordHash = await bcrypt.hash("Fixture-password-1", 4);
  const landlord = await (await (db.prepare(`
    INSERT INTO users (name, email, phone, password_hash, role, status)
    VALUES ('Fixture Landlord', ?, 'N/A', ?, 'landlord', 'active')
  `).run(testEmail("fixture-landlord"), landlordHash)));
  fixtureLandlordId = landlord.lastInsertRowid;
  const agent = await (await (db.prepare(`
    INSERT INTO users (name, email, phone, password_hash, role, status)
    VALUES ('Fixture Agent', ?, 'N/A', ?, 'agent', 'active')
  `).run(testEmail("fixture-agent"), landlordHash)));
  fixtureAgentId = agent.lastInsertRowid;
  const property = await (await (db.prepare(`
    INSERT INTO properties (agent_id, owner_id, title, type, beds, baths, toilets, description,
                            amenities, state, area, address, rent, public_price, status)
    VALUES (?, ?, ?, 'Flat', 2, 2, 2,
            'Development test listing.', '["water","parking"]', 'Kaduna',
            'Ungwan Boro', 'Private address', 1000000, 1100000, 'published')
  `).run(fixtureAgentId, landlord.lastInsertRowid, `2-bedroom flat in Ungwan Boro ${testTag}`)));
  fixturePropertyId = property.lastInsertRowid;
  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  const testProperties = await pool.query(`
    SELECT photos FROM properties
    WHERE id = $1 OR owner_id IN (SELECT id FROM users WHERE email LIKE $2)
       OR agent_id IN (SELECT id FROM users WHERE email LIKE $2)
  `, [fixturePropertyId, `%-${testTag}@example.test`]);
  const testUsers = await pool.query(`
    SELECT id_document FROM users WHERE email LIKE $1 AND id_document IS NOT NULL
  `, [`%-${testTag}@example.test`]);
  const photos = testProperties.rows.flatMap((row) => {
    try { return JSON.parse(row.photos || "[]"); } catch { return []; }
  });
  const identityDocuments = testUsers.rows.map((row) => row.id_document);
  await pool.query("DELETE FROM properties WHERE id = ANY($1::bigint[])", [excludedListingIds]);
  assert.equal(await removeObjects("property-photos", photos), true);
  assert.equal(await removeObjects("agent-ids", identityDocuments), true);
  await pool.query("DELETE FROM property_deletion_requests WHERE owner_id IN (SELECT id FROM users WHERE email LIKE $1)", [`%-${testTag}@example.test`]);
  await pool.query("DELETE FROM saved_homes WHERE user_id IN (SELECT id FROM users WHERE email LIKE $1) OR property_id = $2", [`%-${testTag}@example.test`, fixturePropertyId]);
  await pool.query("DELETE FROM inspections WHERE tenant_id IN (SELECT id FROM users WHERE email LIKE $1) OR property_id = $2", [`%-${testTag}@example.test`, fixturePropertyId]);
  await pool.query("DELETE FROM reports WHERE reporter_id IN (SELECT id FROM users WHERE email LIKE $1) OR contact LIKE $2", [`%-${testTag}@example.test`, `%${testTag}%`]);
  await pool.query("DELETE FROM admin_audit WHERE admin_id IN (SELECT id FROM users WHERE email LIKE $1)", [`%-${testTag}@example.test`]);
  await pool.query("DELETE FROM sessions WHERE (sess::jsonb->>'userId') IN (SELECT id::text FROM users WHERE email LIKE $1)", [`%-${testTag}@example.test`]);
  await pool.query("DELETE FROM properties WHERE id = $1 OR owner_id IN (SELECT id FROM users WHERE email LIKE $2) OR agent_id IN (SELECT id FROM users WHERE email LIKE $2)", [fixturePropertyId, `%-${testTag}@example.test`]);
  await pool.query("DELETE FROM users WHERE email LIKE $1", [`%-${testTag}@example.test`]);
  await pool.end();
  fs.rmSync(testDataDir, { recursive: true, force: true });
});

serialTest("public listings are served from PostgreSQL", async () => {
  const demoLandlord = await (db.prepare(`
    INSERT INTO users (name, email, phone, password_hash, role, status, is_demo)
    VALUES ('Fixture Demo Landlord', ?, 'N/A', 'not-used', 'landlord', 'active', 1)
  `).run(testEmail("demo-landlord")));
  const flaggedDemoProperty = await (db.prepare(`
    INSERT INTO properties (agent_id, owner_id, title, type, beds, baths, toilets, state, area,
                            rent, public_price, status, is_demo)
    VALUES (?, ?, '2-bedroom flat in Ungwan Boro demo fixture', 'Flat', 2, 2, 2,
            'Kaduna', 'Ungwan Boro', 1000000, 1100000, 'published', 1)
  `).run(fixtureAgentId, fixtureLandlordId));
  excludedListingIds.push(flaggedDemoProperty.lastInsertRowid);
  const demoOwnerProperty = await (db.prepare(`
    INSERT INTO properties (agent_id, owner_id, title, type, beds, baths, toilets, state, area,
                            rent, public_price, status)
    VALUES (?, ?, '2-bedroom flat in Ungwan Boro demo owner', 'Flat', 2, 2, 2,
            'Kaduna', 'Ungwan Boro', 1000000, 1100000, 'published')
  `).run(fixtureAgentId, demoLandlord.lastInsertRowid));
  excludedListingIds.push(demoOwnerProperty.lastInsertRowid);
  const orphanProperty = await (db.prepare(`
    INSERT INTO properties (title, type, beds, baths, toilets, state, area,
                            rent, public_price, status)
    VALUES ('2-bedroom flat in Ungwan Boro orphan fixture', 'Flat', 2, 2, 2,
            'Kaduna', 'Ungwan Boro', 1000000, 1100000, 'published')
  `).run());
  excludedListingIds.push(orphanProperty.lastInsertRowid);
  const unassignedProperty = await (db.prepare(`
    INSERT INTO properties (owner_id, title, type, beds, baths, toilets, state, area,
                            rent, public_price, status)
    VALUES (?, '2-bedroom flat in Ungwan Boro unassigned fixture', 'Flat', 2, 2, 2,
            'Kaduna', 'Ungwan Boro', 1000000, 1100000, 'published')
  `).run(fixtureLandlordId));
  excludedListingIds.push(unassignedProperty.lastInsertRowId);

  const response = await fetch(`${baseUrl}/api/listings`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.ok(body.listings.length >= 1);
  assert.equal(typeof body.listings[0].id, "number");

  const filtered = await fetch(`${baseUrl}/api/listings?beds=2&q=${encodeURIComponent(testTag)}`);
  assert.equal(filtered.status, 200);
  const filteredBody = await filtered.json();
  assert.equal(filteredBody.listings.length, 1);
  assert.equal(filteredBody.listings[0].id, fixturePropertyId);
  for (const propertyId of [
    flaggedDemoProperty.lastInsertRowid,
    demoOwnerProperty.lastInsertRowid,
    orphanProperty.lastInsertRowid,
    unassignedProperty.lastInsertRowid
  ]) {
    const hiddenProperty = await fetch(`${baseUrl}/api/listings/${propertyId}`);
    assert.equal(hiddenProperty.status, 404);
  }
});

serialTest("login page does not expose quick access links", async () => {
  const response = await fetch(`${baseUrl}/login.html`);
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.doesNotMatch(html, /Quick access|quick-links|tenant\/index\.html|landlord\/index\.html|agent\/index\.html/);
});

serialTest("sign-in and sign-up provide accessible password visibility toggles", async () => {
  for (const page of ["login.html", "register.html"]) {
    const response = await fetch(`${baseUrl}/${page}`);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /type="password"/);
    assert.match(html, /type="button"[\s\S]*?aria-label="Show password"[\s\S]*?aria-pressed="false"[\s\S]*?data-password-toggle/);
  }
  const loginHtml = await (await fetch(`${baseUrl}/login.html`)).text();
  assert.match(loginHtml, /href="forgot-password\.html">Forgot password\?/);
  assert.match(loginHtml, /class="btn btn-plate btn-block" type="submit">Log in/);
  for (const page of ["forgot-password.html", "reset-password.html"]) {
    assert.equal((await fetch(`${baseUrl}/${page}`)).status, 200);
  }
  const registrationHtml = await (await fetch(`${baseUrl}/register.html`)).text();
  assert.doesNotMatch(registrationHtml, /upload your identity|unverified until|identity document/i);
  const expectedFonts = /fonts\.googleapis\.com\/css2\?family=DM\+Sans:[^"]+family=Space\+Grotesk:/;
  for (const directory of ["..", "../admin", "../agent", "../landlord", "../tenant"]) {
    const root = path.join(__dirname, directory);
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".html")) continue;
      const page = path.join(directory, entry.name);
      const html = fs.readFileSync(path.join(root, entry.name), "utf8");
      assert.match(html, expectedFonts, `${page} does not load the KOFA font system.`);
    }
  }
  const sharedStyles = fs.readFileSync(path.join(__dirname, "..", "css", "style.css"), "utf8");
  assert.match(sharedStyles, /--font-display:\s*"Space Grotesk"/);
  assert.match(sharedStyles, /--font:\s*"DM Sans"/);
  for (const role of ["admin", "agent", "landlord", "tenant"]) {
    const settings = fs.readFileSync(path.join(__dirname, "..", role, "settings.html"), "utf8");
    assert.doesNotMatch(settings, /Change password|name="password2"/i);
  }
});

serialTest("password recovery reports when SMTP is not configured", async () => {
  const keys = ["APP_URL", "SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASSWORD", "SMTP_FROM"];
  const previous = {};
  keys.forEach((key) => { previous[key] = process.env[key]; });
  process.env.APP_URL = baseUrl;
  ["SMTP_HOST", "SMTP_USER", "SMTP_PASSWORD", "SMTP_FROM"].forEach((key) => {
    delete process.env[key];
  });
  try {
    const response = await fetch(`${baseUrl}/api/auth/forgot-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: testEmail("unknown-reset") })
    });
    assert.equal(response.status, 503);
    assert.match((await response.json()).error, /Password recovery is not available/);
  } finally {
    keys.forEach((key) => {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    });
  }
});

serialTest("agent profile pages contain no static demo details", async () => {
  const response = await fetch(`${baseUrl}/agent.html`);
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /data-agent-content/);
  assert.match(html, /data-agent-phone/);
  assert.match(html, /data-agent-rentals/);
  assert.match(html, /data-agent-empty/);
  assert.match(html, /js\/backend\.js/);
  assert.doesNotMatch(html, /Abubakar Sadiq|AGT 0412|3-bedroom duplex in Barnawa/);
});

serialTest("admin HTML and APIs are isolated from anonymous visitors", async () => {
  const page = await fetch(`${baseUrl}/admin/index.html`, { redirect: "manual" });
  assert.equal(page.status, 302);
  assert.equal(page.headers.get("location"), "/login.html");

  const agentPage = await fetch(`${baseUrl}/agent/pool.html`, { redirect: "manual" });
  assert.equal(agentPage.status, 302);

  const apiResponse = await fetch(`${baseUrl}/api/admin/overview`);
  assert.equal(apiResponse.status, 401);
  const sourceResponse = await fetch(`${baseUrl}/server/app.js`);
  assert.equal(sourceResponse.status, 404);
});

serialTest("registration creates a session but cannot grant admin access", async () => {
  const loginPage = await (await fetch(`${baseUrl}/login.html`)).text();
  const registrationPage = await (await fetch(`${baseUrl}/register.html`)).text();
  [loginPage, registrationPage].forEach((html) => {
    assert.match(html, /<button(?=[^>]*data-password-toggle)[^>]*>\s*<svg/);
    assert.doesNotMatch(html, /data-password-toggle[\s\S]{0,300}>Show<\/button>/);
  });
  assert.doesNotMatch(registrationPage, /name="id_file"|name="id_type"/);

  const response = await fetch(`${baseUrl}/api/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "Test Tenant",
      email: testEmail("tenant"),
      phone: "08030000001",
      password: "A-strong-test-password",
      role: "tenant",
      terms: "on"
    })
  });
  assert.equal(response.status, 201);
  tenantCookie = response.headers.get("set-cookie").split(";")[0];
  const body = await response.json();
  assert.equal(body.user.role, "tenant");
  assert.equal(body.user.name, "Test Tenant");
  assert.equal(body.user.is_demo, 0);

  const tenantOverview = await fetch(`${baseUrl}/api/tenant/overview`, {
    headers: { Cookie: tenantCookie }
  });
  assert.deepEqual(await tenantOverview.json(), {
    saved_homes: 0,
    upcoming_inspections: 0,
    payments_due: 0
  });
  const tenantNotifications = await fetch(`${baseUrl}/api/notifications`, {
    headers: { Cookie: tenantCookie }
  });
  assert.equal(tenantNotifications.status, 200);
  assert.ok(Array.isArray((await tenantNotifications.json()).notifications));
  const landlordRegistration = await fetch(`${baseUrl}/api/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Forwarded-For": "198.51.100.42" },
    body: JSON.stringify({
      name: "Notification Landlord",
      email: testEmail("notification-landlord"),
      phone: "08030000009",
      password: "A-strong-test-password",
      role: "landlord",
      terms: "on"
    })
  });
  assert.equal(landlordRegistration.status, 201);
  const landlordCookie = landlordRegistration.headers.get("set-cookie").split(";")[0];
  const landlordNotifications = await fetch(`${baseUrl}/api/notifications`, {
    headers: { Cookie: landlordCookie }
  });
  assert.equal(landlordNotifications.status, 200);
  assert.ok(Array.isArray((await landlordNotifications.json()).notifications));

  const paymentInitialization = await fetch(`${baseUrl}/api/payments/initialize`, {
    method: "POST",
    headers: { Cookie: tenantCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ inspection_id: 1 })
  });
  assert.equal(paymentInitialization.status, 503);
  assert.match((await paymentInitialization.json()).error, /Payments are coming soon/);
  assert.equal((await (db.prepare("SELECT COUNT(*) AS count FROM payments WHERE tenant_id = ?")
    .get(body.user.id))).count, 0);

  const paymentVerification = await fetch(`${baseUrl}/api/payments/verify?reference=test-reference`, {
    headers: { Cookie: tenantCookie }
  });
  assert.equal(paymentVerification.status, 503);

  const emptySavedHomes = await fetch(`${baseUrl}/api/saved-homes`, {
    headers: { Cookie: tenantCookie }
  });
  assert.deepEqual((await emptySavedHomes.json()).listings, []);

  const saveResponse = await fetch(`${baseUrl}/api/saved-homes/${fixturePropertyId}`, {
    method: "PUT",
    headers: { Cookie: tenantCookie }
  });
  assert.equal(saveResponse.status, 200);
  const savedHomes = await fetch(`${baseUrl}/api/saved-homes`, {
    headers: { Cookie: tenantCookie }
  });
  assert.equal((await savedHomes.json()).listings.length, 1);
  const secondTenantResponse = await fetch(`${baseUrl}/api/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "Second Test Tenant",
      email: testEmail("tenant-two"),
      phone: "08030000004",
      password: "A-strong-test-password",
      role: "tenant",
      terms: "on"
    })
  });
  assert.equal(secondTenantResponse.status, 201);
  const secondTenantCookie = secondTenantResponse.headers.get("set-cookie").split(";")[0];
  const secondTenantBody = await secondTenantResponse.clone().json();
  const secondSessions = await pool.query("SELECT sess FROM public.sessions WHERE expires_at > $1", [Date.now()]);
  const secondSessionExists = secondSessions.rows.some((row) =>
    JSON.parse(row.sess).userId === secondTenantBody.user.id);
  assert.ok(secondSessionExists, "Registration did not persist the user's session in PostgreSQL.");
  const secondTenantSavedHomes = await fetch(`${baseUrl}/api/saved-homes`, {
    headers: { Cookie: secondTenantCookie }
  });
  const secondTenantSavedHomesBody = await secondTenantSavedHomes.json();
  assert.equal(secondTenantSavedHomes.status, 200, JSON.stringify(secondTenantSavedHomesBody));
  assert.deepEqual(secondTenantSavedHomesBody.listings, []);
  const removeSavedHome = await fetch(`${baseUrl}/api/saved-homes/${fixturePropertyId}`, {
    method: "DELETE",
    headers: { Cookie: tenantCookie }
  });
  assert.equal(removeSavedHome.status, 200);
  assert.equal((await (await fetch(`${baseUrl}/api/saved-homes`, {
    headers: { Cookie: tenantCookie }
  })).json()).listings.length, 0);

  const proxiedLogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: `https://${new URL(baseUrl).host}`,
      "X-Forwarded-Proto": "https"
    },
    body: JSON.stringify({
      login: testEmail("tenant"),
      password: "A-strong-test-password"
    })
  });
  assert.equal(proxiedLogin.status, 200);
  tenantCookie = proxiedLogin.headers.get("set-cookie").split(";")[0];

  const profileResponse = await fetch(`${baseUrl}/api/auth/me`, {
    headers: { Cookie: tenantCookie }
  });
  assert.equal((await profileResponse.json()).user.name, "Test Tenant");

  const profileUpdate = await fetch(`${baseUrl}/api/auth/profile`, {
    method: "PATCH",
    headers: { Cookie: tenantCookie, "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "Updated Test Tenant",
      email: testEmail("tenant"),
      phone: "08030000001"
    })
  });
  assert.equal(profileUpdate.status, 200);
  assert.equal((await profileUpdate.json()).user.name, "Updated Test Tenant");
  const updatedProfile = await fetch(`${baseUrl}/api/auth/me`, {
    headers: { Cookie: tenantCookie }
  });
  assert.equal((await updatedProfile.json()).user.name, "Updated Test Tenant");

  const invalidProfileUpdate = await fetch(`${baseUrl}/api/auth/profile`, {
    method: "PATCH",
    headers: { Cookie: tenantCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ name: " ", email: testEmail("tenant"), phone: "08030000001" })
  });
  assert.equal(invalidProfileUpdate.status, 400);
  assert.equal((await (await fetch(`${baseUrl}/api/auth/me`, {
    headers: { Cookie: tenantCookie }
  })).json()).user.name, "Updated Test Tenant");

  const adminResponse = await fetch(`${baseUrl}/api/admin/overview`, {
    headers: { Cookie: tenantCookie }
  });
  assert.equal(adminResponse.status, 403);
  const tenantPage = await fetch(`${baseUrl}/tenant/inspections.html`, {
    headers: { Cookie: tenantCookie },
    redirect: "manual"
  });
  assert.equal(tenantPage.status, 200);
  assert.match(await tenantPage.text(), /data-profile-name>Your account/);
  const tenantDashboard = await fetch(`${baseUrl}/tenant/index.html`, {
    headers: { Cookie: tenantCookie },
    redirect: "manual"
  });
  assert.equal(tenantDashboard.status, 200);
  const otherWorkspace = await fetch(`${baseUrl}/landlord/index.html`, {
    headers: { Cookie: tenantCookie },
    redirect: "manual"
  });
  assert.equal(otherWorkspace.status, 302);
  assert.equal(otherWorkspace.headers.get("location"), "/tenant/index.html");
  const agentApi = await fetch(`${baseUrl}/api/agent/pool`, {
    headers: { Cookie: tenantCookie }
  });
  assert.equal(agentApi.status, 403);

  const inspectionResponse = await fetch(`${baseUrl}/api/inspections`, {
    method: "POST",
    headers: { Cookie: tenantCookie, "Content-Type": "application/json" },
    body: JSON.stringify({
      property_id: fixturePropertyId,
      date: new Date(Date.now() + 86400000).toISOString().slice(0, 10),
      time: "10:30"
    })
  });
  assert.equal(inspectionResponse.status, 201);
  assert.equal((await inspectionResponse.json()).inspection.status, "pending");
  const invalidTimeResponse = await fetch(`${baseUrl}/api/inspections`, {
    method: "POST",
    headers: { Cookie: tenantCookie, "Content-Type": "application/json" },
    body: JSON.stringify({
      property_id: fixturePropertyId,
      date: new Date(Date.now() + 86400000).toISOString().slice(0, 10),
      time: "Morning"
    })
  });
  assert.equal(invalidTimeResponse.status, 400);
});

serialTest("an active admin can open the separate workspace and admin API", async () => {
  const hash = await bcrypt.hash("Another-strong-test-password", 4);
  (await (db.prepare(`
    INSERT INTO users (name, email, phone, password_hash, role, status)
    VALUES ('Test Admin', '${testEmail("admin")}', 'N/A', ?, 'admin', 'active')
  `).run(hash)));
  const login = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ login: testEmail("admin"), password: "Another-strong-test-password" })
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const loginBody = await login.json();
  const storedSessions = await pool.query("SELECT sess FROM public.sessions WHERE expires_at > $1", [Date.now()]);
  assert.ok(storedSessions.rows.some((row) => JSON.parse(row.sess).userId === loginBody.user.id),
    "Admin login did not save its user id in the PostgreSQL session store.");
  const sessionCheck = await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: cookie } });
  assert.equal((await sessionCheck.json()).user.role, "admin", "PostgreSQL-backed admin session was not restored.");

  const page = await fetch(`${baseUrl}/admin/index.html`, {
    headers: { Cookie: cookie },
    redirect: "manual"
  });
  assert.equal(page.status, 200, `Admin workspace returned ${page.status} (${page.headers.get("location") || "no redirect"}).`);

  const overview = await fetch(`${baseUrl}/api/admin/overview`, { headers: { Cookie: cookie } });
  assert.equal(overview.status, 200);
  const initialOverview = await overview.json();
  assert.ok(initialOverview.users >= 2);
  assert.equal(initialOverview.reports_open, 0);
  assert.deepEqual(initialOverview.latest_complaints, []);
  assert.deepEqual(initialOverview.pending_agent_preview, []);
  assert.ok(Array.isArray(initialOverview.recent_users));
  assert.ok(initialOverview.recent_users.some((user) => user.name === "Test Tenant"));
  assert.ok(Array.isArray(initialOverview.recent_properties));

  const newUser = await fetch(`${baseUrl}/api/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "Dashboard Signup",
      email: testEmail("dashboard-signup"),
      phone: "08030000007",
      password: "A-strong-test-password",
      role: "tenant",
      terms: "on"
    })
  });
  assert.equal(newUser.status, 201);

  const identityImage = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lWQAAAAASUVORK5CYII=",
    "base64"
  );
  const agentRegistration = new FormData();
  Object.entries({
    name: "Pending Agent",
    email: testEmail("pending-agent"),
    phone: "08030000008",
    password: "A-strong-test-password",
    role: "agent",
    terms: "on",
    property_state: "Kaduna"
  }).forEach(([key, value]) => agentRegistration.set(key, value));
  const agentRegistrationResponse = await fetch(`${baseUrl}/api/auth/register`, {
    method: "POST",
    headers: { "X-Forwarded-For": "198.51.100.41" },
    body: agentRegistration
  });
  assert.equal(agentRegistrationResponse.status, 201);
  const pendingAgentCookie = agentRegistrationResponse.headers.get("set-cookie").split(";")[0];
  (await (db.prepare(`
    INSERT INTO reports (name, contact, message)
    VALUES ('Test Reporter', '${testEmail("reporter")}', 'The property details need review.')
  `).run()));
  const adminPassword = "A-strong-test-password";
  const adminHash = await bcrypt.hash(adminPassword, 4);
  await db.prepare(`
    INSERT INTO users (name, email, phone, password_hash, role, status)
    VALUES ('Notification Admin', ?, '08030000010', ?, 'admin', 'active')
  `).run(testEmail("notification-admin"), adminHash);
  const adminLogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Forwarded-For": "198.51.100.43" },
    body: JSON.stringify({ login: testEmail("notification-admin"), password: adminPassword })
  });
  assert.equal(adminLogin.status, 200);
  const adminCookie = adminLogin.headers.get("set-cookie").split(";")[0];
  const adminNotifications = await fetch(`${baseUrl}/api/notifications`, {
    headers: { Cookie: adminCookie }
  });
  assert.equal(adminNotifications.status, 200);
  const adminNotificationItems = (await adminNotifications.json()).notifications;
  assert.ok(adminNotificationItems.some((item) => item.id.startsWith("agent:")));
  assert.ok(adminNotificationItems.some((item) => item.id.startsWith("report:")));
  const pendingAgentId = (await (db.prepare("SELECT id FROM users WHERE email = ?")
    .get(testEmail("pending-agent")))).id;
  assert.equal((await (db.prepare("SELECT id_document FROM users WHERE id = ?")
    .get(pendingAgentId))).id_document, null);
  assert.equal((await fetch(`${baseUrl}/api/agents/${pendingAgentId}`)).status, 404);
  const pendingProfile = await fetch(`${baseUrl}/api/auth/me`, {
    headers: { Cookie: pendingAgentCookie }
  });
  const pendingUser = (await pendingProfile.json()).user;
  assert.equal(pendingUser.status, "pending");
  assert.equal(pendingUser.has_id_document, false);
  assert.equal(Object.prototype.hasOwnProperty.call(pendingUser, "id_document"), false);
  const pendingAgentNotifications = await fetch(`${baseUrl}/api/notifications`, {
    headers: { Cookie: pendingAgentCookie }
  });
  assert.ok((await pendingAgentNotifications.json()).notifications
    .some((notification) => notification.id === "agent:verification"));
  assert.equal((await fetch(`${baseUrl}/agent/index.html`, {
    headers: { Cookie: pendingAgentCookie }
  })).status, 200);
  assert.equal((await fetch(`${baseUrl}/agent/settings.html`, {
    headers: { Cookie: pendingAgentCookie }
  })).status, 200);
  for (const page of [
    "index.html", "pool.html", "my-listings.html", "inspections.html",
    "commissions.html", "settings.html"
  ]) {
    assert.equal((await fetch(`${baseUrl}/agent/${page}`, {
      headers: { Cookie: pendingAgentCookie }
    })).status, 200);
  }
  const pendingOverview = await fetch(`${baseUrl}/api/agent/overview`, {
    headers: { Cookie: pendingAgentCookie }
  });
  assert.equal(pendingOverview.status, 200);
  assert.equal(typeof (await pendingOverview.json()).live_listings, "number");
  const pendingPool = await fetch(`${baseUrl}/api/agent/pool`, {
    headers: { Cookie: pendingAgentCookie }
  });
  assert.equal(pendingPool.status, 200);
  assert.ok(Array.isArray((await pendingPool.json()).properties));
  assert.equal((await fetch(`${baseUrl}/api/agent/commissions`, {
    headers: { Cookie: pendingAgentCookie }
  })).status, 200);
  assert.equal((await fetch(`${baseUrl}/api/agent/properties`, {
    headers: { Cookie: pendingAgentCookie }
  })).status, 200);
  assert.equal((await fetch(`${baseUrl}/api/inspections`, {
    headers: { Cookie: pendingAgentCookie }
  })).status, 200);
  const pendingPublish = await fetch(`${baseUrl}/api/agent/properties/999999/publish`, {
    method: "POST",
    headers: { Cookie: pendingAgentCookie, "Content-Type": "application/json" },
    body: JSON.stringify({})
  });
  assert.equal(pendingPublish.status, 403);
  assert.equal((await pendingPublish.json()).code, "AGENT_VERIFICATION_REQUIRED");
  const prematureApproval = await fetch(`${baseUrl}/api/admin/users/${pendingAgentId}/status`, {
    method: "PATCH",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ status: "active" })
  });
  assert.equal(prematureApproval.status, 409);

  const identitySubmission = new FormData();
  identitySubmission.set("id_type", "National ID (NIN)");
  identitySubmission.append("id_file", new Blob([identityImage], { type: "image/png" }), "agent-id.png");
  const identitySubmissionResponse = await fetch(`${baseUrl}/api/agent/verification`, {
    method: "POST",
    headers: { Cookie: pendingAgentCookie },
    body: identitySubmission
  });
  assert.equal(identitySubmissionResponse.status, 200);
  assert.equal((await identitySubmissionResponse.json()).user.has_id_document, true);
  assert.equal((await fetch(`${baseUrl}/api/agent/overview`, {
    headers: { Cookie: pendingAgentCookie }
  })).status, 200);
  assert.equal((await fetch(`${baseUrl}/api/agent/properties/999999/publish`, {
    method: "POST",
    headers: { Cookie: pendingAgentCookie, "Content-Type": "application/json" },
    body: JSON.stringify({})
  })).status, 403);
  assert.match((await (db.prepare("SELECT id_document FROM users WHERE id = ?")
    .get(pendingAgentId))).id_document, /^[0-9a-f-]{36}\.png$/i);

  const updatedOverview = await fetch(`${baseUrl}/api/admin/overview`, { headers: { Cookie: cookie } });
  const updatedData = await updatedOverview.json();
  assert.equal(updatedData.users, initialOverview.users + 2);
  assert.equal(updatedData.agents_pending, 1);
  assert.equal(updatedData.reports_open, 1);
  assert.equal(updatedData.pending_agent_preview[0].name, "Pending Agent");
  assert.equal(updatedData.latest_complaints[0].message, "The property details need review.");
  assert.equal(updatedData.recent_users[0].name, "Pending Agent");

  const dashboardHtml = await (await fetch(`${baseUrl}/admin/index.html`, {
    headers: { Cookie: cookie }
  })).text();
  assert.match(dashboardHtml, /data-admin-pending-preview/);
  assert.doesNotMatch(dashboardHtml, /Aminu Tukur|Hauwa Garba|Samuel Dauda/);
  const pendingUsersHtml = await (await fetch(`${baseUrl}/admin/users-pending.html`, {
    headers: { Cookie: cookie }
  })).text();
  assert.match(pendingUsersHtml, /data-admin-pending-tab-count/);
  assert.doesNotMatch(pendingUsersHtml, /Pending review \(3\)|Aminu Tukur|Hauwa Garba|Samuel Dauda/);
  const allUsersHtml = await (await fetch(`${baseUrl}/admin/users.html`, {
    headers: { Cookie: cookie }
  })).text();
  assert.doesNotMatch(allUsersHtml, /Aminu Tukur|Hauwa Garba|Samuel Dauda|Abubakar Sadiq|Yusuf Lawal/);
  const complaintsHtml = await (await fetch(`${baseUrl}/admin/complaints.html`, {
    headers: { Cookie: cookie }
  })).text();
  assert.doesNotMatch(complaintsHtml, /C-1042|C-1041|C-1040|Photos do not match the house/);

  assert.match((await (db.prepare("SELECT id_document FROM users WHERE id = ?")
    .get(pendingAgentId))).id_document, /^[0-9a-f-]{36}\.png$/i);
  const tenantIdDocument = await fetch(`${baseUrl}/api/admin/users/${pendingAgentId}/id-document`, {
    headers: { Cookie: tenantCookie }
  });
  assert.equal(tenantIdDocument.status, 403);
  const idDocument = await fetch(`${baseUrl}/api/admin/users/${pendingAgentId}/id-document`, {
    headers: { Cookie: cookie }
  });
  assert.equal(idDocument.status, 200);
  assert.match(idDocument.headers.get("content-disposition"), /^inline;/);
  assert.equal(idDocument.headers.get("content-type"), "image/png");
  const storedIdentityFilename = (await (db.prepare("SELECT id_document FROM users WHERE id = ?")
    .get(pendingAgentId))).id_document;

  const approval = await fetch(`${baseUrl}/api/admin/users/${pendingAgentId}/status`, {
    method: "PATCH",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ status: "active" })
  });
  assert.equal(approval.status, 200);
  const reviewedOverview = await fetch(`${baseUrl}/api/admin/overview`, { headers: { Cookie: cookie } });
  const reviewedData = await reviewedOverview.json();
  assert.equal(reviewedData.agents_pending, 0);
  assert.deepEqual(reviewedData.pending_agent_preview, []);
  assert.equal((await fetch(`${baseUrl}/api/agent/overview`, {
    headers: { Cookie: pendingAgentCookie }
  })).status, 200);
  assert.equal(await removeObjects("agent-ids", [storedIdentityFilename]), true);
  assert.equal((await fetch(`${baseUrl}/api/admin/users/${pendingAgentId}/id-document`, {
    headers: { Cookie: cookie }
  })).status, 404, "Removed private identity documents must no longer be served.");
  (await (db.prepare(`
    INSERT INTO properties (agent_id, title, type, state, area, address, rent, status)
    VALUES (?, 'Completed rental', 'Flat', 'Kaduna', 'Test area', 'Test address', 900000, 'rented')
  `).run(pendingAgentId)));
  const profileResponse = await fetch(`${baseUrl}/api/agents/${pendingAgentId}`);
  assert.equal(profileResponse.status, 200);
  const profile = await profileResponse.json();
  assert.equal(profile.agent.name, "Pending Agent");
  assert.equal(profile.agent.phone, "08030000008");
  assert.equal(profile.agent.rented_homes, 1);
  assert.deepEqual(profile.listings, []);

  const reviewedPropertyId = (await (db.prepare("SELECT id FROM properties WHERE title = 'Completed rental'")
    .get())).id;
  const propertyDetail = await fetch(`${baseUrl}/api/admin/properties/${reviewedPropertyId}`, {
    headers: { Cookie: cookie }
  });
  assert.equal(propertyDetail.status, 200);
  assert.equal((await propertyDetail.json()).property.title, "Completed rental");
});

serialTest("landlord upload, agent publishing, and tenant inspection persist", async () => {
  const hash = await bcrypt.hash("Another-strong-test-password", 4);
  (await (db.prepare(`
    INSERT INTO users (name, email, phone, password_hash, role, status)
    VALUES ('Test Landlord', '${testEmail("landlord")}', '08030000002', ?, 'landlord', 'active'),
           ('Test Agent', '${testEmail("agent")}', '08030000003', ?, 'agent', 'active'),
           ('Other Landlord', '${testEmail("landlord-two")}', '08030000005', ?, 'landlord', 'active'),
           ('Other Agent', '${testEmail("agent-two")}', '08030000006', ?, 'agent', 'active')
  `).run(hash, hash, hash, hash)));

  let loginIp = 50;
  async function login(email) {
    loginIp += 1;
    const response = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Forwarded-For": `198.51.100.${loginIp}`
      },
      body: JSON.stringify({ login: email, password: "Another-strong-test-password" })
    });
    assert.equal(response.status, 200);
    assert.ok((await response.json()).user);
    return response.headers.get("set-cookie").split(";")[0];
  }

  const landlordCookie = await login(testEmail("landlord"));
  const landlordOverview = await fetch(`${baseUrl}/api/landlord/overview`, {
    headers: { Cookie: landlordCookie }
  });
  assert.deepEqual(await landlordOverview.json(), {
    properties: 0,
    in_pool: 0,
    published: 0,
    rented: 0,
    other: 0,
    rent_received: 0,
    rent_pending: 0,
    recent_properties: []
  });
  const landlordPayments = await fetch(`${baseUrl}/api/landlord/payments`, {
    headers: { Cookie: landlordCookie }
  });
  assert.deepEqual((await landlordPayments.json()).payments, []);

  const uploadForm = new FormData();
  Object.entries({
    title: "Test flat in Kaduna",
    type: "Flat",
    beds: "2",
    baths: "1",
    toilets: "1",
    state: "Kaduna",
    area: "Test area",
    address: "Private test address",
    rent: "900000"
  }).forEach(([key, value]) => uploadForm.set(key, value));
  const testPhoto = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lWQAAAAASUVORK5CYII=",
    "base64"
  );
  const storedPhotosBeforeFailedInsert = await listStorageNames("property-photos");
  const originalPrepare = db.prepare;
  db.prepare = function (sql) {
    if (/^\s*INSERT INTO properties\b/i.test(sql)) {
      return { run: async () => { throw new Error("Intentionally failed property insert for cleanup test."); } };
    }
    return originalPrepare.call(this, sql);
  };
  const failedInsertForm = new FormData();
  Object.entries({
    title: "Storage cleanup verification",
    type: "Flat",
    beds: "1",
    baths: "1",
    toilets: "1",
    state: "Kaduna",
    area: "Test area",
    rent: "500000"
  }).forEach(([key, value]) => failedInsertForm.set(key, value));
  failedInsertForm.append("photos", new Blob([testPhoto], { type: "image/png" }), "cleanup.png");
  let failedInsertResponse;
  const originalConsoleError = console.error;
  console.error = () => {};
  try {
    failedInsertResponse = await fetch(`${baseUrl}/api/properties`, {
      method: "POST",
      headers: { Cookie: landlordCookie },
      body: failedInsertForm
    });
  } finally {
    console.error = originalConsoleError;
    db.prepare = originalPrepare;
  }
  assert.equal(failedInsertResponse.status, 500);
  assert.deepEqual(await listStorageNames("property-photos"), storedPhotosBeforeFailedInsert,
    "A property insert failure must remove its newly uploaded photo objects.");
  const invalidUploadForm = new FormData();
  Object.entries({
    title: "Rejected invalid photo",
    type: "Flat",
    beds: "1",
    baths: "1",
    toilets: "1",
    state: "Kaduna",
    area: "Test area",
    rent: "500000"
  }).forEach(([key, value]) => invalidUploadForm.set(key, value));
  invalidUploadForm.append("photos", new Blob(["not an image"], { type: "image/png" }), "fake.png");
  const invalidUpload = await fetch(`${baseUrl}/api/properties`, {
    method: "POST",
    headers: { Cookie: landlordCookie },
    body: invalidUploadForm
  });
  assert.equal(invalidUpload.status, 400, "Image uploads must be validated from their contents.");
  for (let index = 0; index < 11; index += 1) {
    uploadForm.append("photos", new Blob([testPhoto], { type: "image/png" }), `test-room-${index}.png`);
  }
  const upload = await fetch(`${baseUrl}/api/properties`, {
    method: "POST",
    headers: { Cookie: landlordCookie },
    body: uploadForm
  });
  assert.equal(upload.status, 201);
  const propertyId = (await upload.json()).property.id;
  const landlordOverviewAfterUpload = await fetch(`${baseUrl}/api/landlord/overview`, {
    headers: { Cookie: landlordCookie }
  });
  const landlordOverviewData = await landlordOverviewAfterUpload.json();
  assert.equal(landlordOverviewData.properties, 1);
  assert.equal(landlordOverviewData.in_pool, 1);
  assert.equal(landlordOverviewData.recent_properties[0].id, propertyId);
  assert.equal(landlordOverviewData.recent_properties[0].photos.length, 11);
  const landlordManageProperty = await fetch(`${baseUrl}/api/landlord/properties/${propertyId}`, {
    headers: { Cookie: landlordCookie }
  });
  const landlordManageData = (await landlordManageProperty.json()).property;
  assert.equal(landlordManageData.photos.length, 11);
  assert.match(landlordManageData.photos[0], /^\/api\/media\//);
  assert.equal((await fetch(`${baseUrl}${landlordManageData.photos[0]}`)).status, 404,
    "Unpublished property photos must stay behind the existing access check.");
  const directDeleteUpload = await fetch(`${baseUrl}/api/properties`, {
    method: "POST",
    headers: { Cookie: landlordCookie, "Content-Type": "application/json" },
    body: JSON.stringify({
      title: "Test home to delete before publishing",
      type: "Flat",
      beds: "1",
      baths: "1",
      toilets: "1",
      state: "Kaduna",
      area: "Test area",
      rent: "600000"
    })
  });
  assert.equal(directDeleteUpload.status, 201);
  const directDeletePropertyId = (await directDeleteUpload.json()).property.id;
  const directDelete = await fetch(`${baseUrl}/api/landlord/properties/${directDeletePropertyId}`, {
    method: "DELETE",
    headers: { Cookie: landlordCookie }
  });
  assert.equal(directDelete.status, 200);
  assert.equal((await directDelete.json()).property.status, "deleted");
  const deletedLandlordDetails = await fetch(`${baseUrl}/api/landlord/properties/${directDeletePropertyId}`, {
    headers: { Cookie: landlordCookie }
  });
  assert.equal(deletedLandlordDetails.status, 404);
  const landlordPropertiesAfterDelete = await fetch(`${baseUrl}/api/landlord/properties`, {
    headers: { Cookie: landlordCookie }
  });
  assert.ok(!(await landlordPropertiesAfterDelete.json()).properties
    .some((property) => property.id === directDeletePropertyId));
  assert.equal((await fetch(`${baseUrl}/api/listings/${directDeletePropertyId}`)).status, 404);
  const landlordProperty = await fetch(`${baseUrl}/api/landlord/properties/${propertyId}`, {
    headers: { Cookie: landlordCookie }
  });
  assert.equal((await landlordProperty.json()).property.title, "Test flat in Kaduna");
  const otherLandlordCookie = await login(testEmail("landlord-two"));
  const otherLandlordProperties = await fetch(`${baseUrl}/api/landlord/properties`, {
    headers: { Cookie: otherLandlordCookie }
  });
  assert.deepEqual((await otherLandlordProperties.json()).properties, []);
  const otherLandlordProperty = await fetch(`${baseUrl}/api/landlord/properties/${propertyId}`, {
    headers: { Cookie: otherLandlordCookie }
  });
  assert.equal(otherLandlordProperty.status, 404);
  assert.equal((await fetch(`${baseUrl}${landlordManageData.photos[0]}`, {
    headers: { Cookie: otherLandlordCookie }
  })).status, 404, "A different landlord cannot retrieve another owner's private photo.");

  const agentCookie = await login(testEmail("agent"));
  const poolAfterDelete = await fetch(`${baseUrl}/api/agent/pool`, {
    headers: { Cookie: agentCookie }
  });
  assert.ok(!(await poolAfterDelete.json()).properties
    .some((property) => property.id === directDeletePropertyId));
  const pool = await fetch(`${baseUrl}/api/agent/pool`, {
    headers: { Cookie: agentCookie }
  });
  assert.equal(pool.status, 200);
  const poolProperty = (await pool.json()).properties.find((property) => property.id === propertyId);
  assert.equal(poolProperty.owner_name, "Test Landlord");
  assert.equal(poolProperty.photos.length, 11);
  const uploadedPhoto = await fetch(`${baseUrl}${poolProperty.photos[0]}`, {
    headers: { Cookie: agentCookie }
  });
  assert.equal(uploadedPhoto.status, 200);
  assert.equal(uploadedPhoto.headers.get("content-type"), "image/png");
  const agentOverview = await fetch(`${baseUrl}/api/agent/overview`, {
    headers: { Cookie: agentCookie }
  });
  assert.equal((await agentOverview.json()).live_listings, 0);
  const agentCommissions = await fetch(`${baseUrl}/api/agent/commissions`, {
    headers: { Cookie: agentCookie }
  });
  assert.deepEqual((await agentCommissions.json()).payments, []);
  const publish = await fetch(`${baseUrl}/api/agent/properties/${propertyId}/publish`, {
    method: "POST",
    headers: { Cookie: agentCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ availability: "Weekends", phone: "08030000003" })
  });
  assert.equal(publish.status, 200);
  const agentOverviewAfterPublish = await fetch(`${baseUrl}/api/agent/overview`, {
    headers: { Cookie: agentCookie }
  });
  assert.equal((await agentOverviewAfterPublish.json()).live_listings, 1);
  const agentId = (await (db.prepare("SELECT id FROM users WHERE email = ?").get(testEmail("agent")))).id;
  const agentProfileResponse = await fetch(`${baseUrl}/api/agents/${agentId}`);
  assert.equal(agentProfileResponse.status, 200);
  const agentProfile = await agentProfileResponse.json();
  assert.equal(agentProfile.agent.name, "Test Agent");
  assert.equal(agentProfile.agent.phone, "08030000003");
  assert.equal(agentProfile.agent.agent_code, "AGT " + String(agentId).padStart(4, "0"));
  assert.deepEqual(agentProfile.listings.map((listing) => listing.id), [propertyId]);
  const publicListingResponse = await fetch(`${baseUrl}/api/listings/${propertyId}`);
  const publicListing = (await publicListingResponse.json()).listing;
  assert.equal(publicListing.title, "Test flat in Kaduna");
  assert.equal(publicListing.agent_id, agentId);
  assert.deepEqual(publicListing.photos, landlordManageData.photos);
  const publicPhoto = await fetch(`${baseUrl}${publicListing.photos[0]}`);
  assert.equal(publicPhoto.status, 200);
  assert.equal(publicPhoto.headers.get("content-type"), "image/png");
  const publishedDirectDelete = await fetch(`${baseUrl}/api/landlord/properties/${propertyId}`, {
    method: "DELETE",
    headers: { Cookie: landlordCookie }
  });
  assert.equal(publishedDirectDelete.status, 409);
  const invalidDeletionRequest = await fetch(`${baseUrl}/api/landlord/properties/${propertyId}/deletion-requests`, {
    method: "POST",
    headers: { Cookie: landlordCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ reason: "Mistake." })
  });
  assert.equal(invalidDeletionRequest.status, 400);
  const deletionRequest = await fetch(`${baseUrl}/api/landlord/properties/${propertyId}/deletion-requests`, {
    method: "POST",
    headers: { Cookie: landlordCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ reason: "The listing contains incorrect property details." })
  });
  assert.equal(deletionRequest.status, 201);
  const landlordPropertyPage = await fetch(`${baseUrl}/landlord/property.html?id=${propertyId}`, {
    headers: { Cookie: landlordCookie }
  });
  assert.equal(landlordPropertyPage.status, 200);
  const landlordPropertyHtml = await landlordPropertyPage.text();
  assert.match(landlordPropertyHtml, /data-deletion-request-form/);
  assert.match(landlordPropertyHtml, /data-landlord-property-gallery/);
  const duplicateDeletionRequest = await fetch(`${baseUrl}/api/landlord/properties/${propertyId}/deletion-requests`, {
    method: "POST",
    headers: { Cookie: landlordCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ reason: "Please remove this property from the platform." })
  });
  assert.equal(duplicateDeletionRequest.status, 409);
  assert.equal((await (await fetch(`${baseUrl}/api/listings/${propertyId}`)).json()).listing.title,
    "Test flat in Kaduna");
  const unauthorizedDeletionRequests = await fetch(
    `${baseUrl}/api/landlord/properties/${propertyId}/deletion-requests`,
    {
      method: "POST",
      headers: { Cookie: agentCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ reason: "The agent cannot file this landlord request." })
    }
  );
  assert.equal(unauthorizedDeletionRequests.status, 403);
  const reviewerHash = await bcrypt.hash("Another-strong-test-password", 4);
  (await (db.prepare(`
    INSERT INTO users (name, email, phone, password_hash, role, status)
    VALUES ('Deletion Reviewer', '${testEmail("reviewer")}', 'N/A', ?, 'admin', 'active')
  `).run(reviewerHash)));
  const reviewerCookie = await login(testEmail("reviewer"));
  const forbiddenAdminQueue = await fetch(`${baseUrl}/api/admin/property-deletion-requests`, {
    headers: { Cookie: agentCookie }
  });
  assert.equal(forbiddenAdminQueue.status, 403);
  const adminPropertyPage = await fetch(`${baseUrl}/admin/properties.html`, {
    headers: { Cookie: reviewerCookie }
  });
  assert.equal(adminPropertyPage.status, 200);
  assert.match(await adminPropertyPage.text(), /id="deletion-requests"/);
  const pendingRequests = await fetch(`${baseUrl}/api/admin/property-deletion-requests`, {
    headers: { Cookie: reviewerCookie }
  });
  assert.equal((await pendingRequests.json()).requests[0].status, "pending");
  const adminProperties = await fetch(`${baseUrl}/api/admin/properties`, {
    headers: { Cookie: reviewerCookie }
  });
  assert.ok(!(await adminProperties.json()).properties
    .some((property) => property.id === directDeletePropertyId));
  const approveDeletion = await fetch(
    `${baseUrl}/api/admin/property-deletion-requests/${(await deletionRequest.json()).deletion_request.id}`,
    {
      method: "PATCH",
      headers: { Cookie: reviewerCookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        decision: "approve",
        response: "Approved. The listing has been removed from public view."
      })
    }
  );
  assert.equal(approveDeletion.status, 200);
  assert.equal((await approveDeletion.json()).deletion_request.status, "approved");
  assert.equal((await fetch(`${baseUrl}/api/listings/${propertyId}`)).status, 404);
  const approvedDetails = await fetch(`${baseUrl}/api/landlord/properties/${propertyId}`, {
    headers: { Cookie: landlordCookie }
  });
  const approvedProperty = (await approvedDetails.json()).property;
  assert.equal(approvedProperty.status, "deleted");
  assert.equal(approvedProperty.deletion_request.admin_response,
    "Approved. The listing has been removed from public view.");
  assert.ok(!(await (await fetch(`${baseUrl}/api/landlord/properties`, {
    headers: { Cookie: landlordCookie }
  })).json()).properties.some((property) => property.id === propertyId));
  const restoreApprovedProperty = await fetch(`${baseUrl}/api/admin/properties/${propertyId}/status`, {
    method: "PATCH",
    headers: { Cookie: reviewerCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ status: "published" })
  });
  assert.equal(restoreApprovedProperty.status, 409);

  const rejectUpload = await fetch(`${baseUrl}/api/properties`, {
    method: "POST",
    headers: { Cookie: landlordCookie, "Content-Type": "application/json" },
    body: JSON.stringify({
      title: "Test home deletion to reject",
      type: "Flat",
      beds: "1",
      baths: "1",
      toilets: "1",
      state: "Kaduna",
      area: "Test area",
      rent: "500000"
    })
  });
  const rejectPropertyId = (await rejectUpload.json()).property.id;
  const publishForRejection = await fetch(`${baseUrl}/api/agent/properties/${rejectPropertyId}/publish`, {
    method: "POST",
    headers: { Cookie: agentCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ availability: "Weekends" })
  });
  assert.equal(publishForRejection.status, 200);
  const rejectRequest = await fetch(`${baseUrl}/api/landlord/properties/${rejectPropertyId}/deletion-requests`, {
    method: "POST",
    headers: { Cookie: landlordCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ reason: "I would like to keep the property listed." })
  });
  const rejectRequestId = (await rejectRequest.json()).deletion_request.id;
  const rejectDeletion = await fetch(`${baseUrl}/api/admin/property-deletion-requests/${rejectRequestId}`, {
    method: "PATCH",
    headers: { Cookie: reviewerCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ decision: "reject", response: "Rejected. The listing can remain active." })
  });
  assert.equal(rejectDeletion.status, 200);
  assert.equal((await fetch(`${baseUrl}/api/listings/${rejectPropertyId}`)).status, 200);
  const rejectedProperty = await fetch(`${baseUrl}/api/landlord/properties/${rejectPropertyId}`, {
    headers: { Cookie: landlordCookie }
  });
  assert.equal((await rejectedProperty.json()).property.deletion_request.admin_response,
    "Rejected. The listing can remain active.");
  const otherAgentCookie = await login(testEmail("agent-two"));
  const otherAgentProperties = await fetch(`${baseUrl}/api/agent/properties`, {
    headers: { Cookie: otherAgentCookie }
  });
  assert.deepEqual((await otherAgentProperties.json()).properties, []);
  const otherAgentOverview = await fetch(`${baseUrl}/api/agent/overview`, {
    headers: { Cookie: otherAgentCookie }
  });
  assert.equal((await otherAgentOverview.json()).live_listings, 0);

  const inspection = await fetch(`${baseUrl}/api/inspections`, {
    method: "POST",
    headers: { Cookie: tenantCookie, "Content-Type": "application/json" },
    body: JSON.stringify({
      property_id: rejectPropertyId,
      date: new Date(Date.now() + 86400000).toISOString().slice(0, 10),
      time: "14:15"
    })
  });
  assert.equal(inspection.status, 201);
});
