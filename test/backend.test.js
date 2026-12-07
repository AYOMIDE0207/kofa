"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { after, before, test } = require("node:test");
const bcrypt = require("bcryptjs");

const testDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "kofa-backend-test-"));
process.env.KOFA_DATA_DIR = testDataDir;
process.env.SESSION_SECRET = "test-session-secret-with-more-than-32-characters";
process.env.NODE_ENV = "test";

const { app, db } = require("../server/app");
let server;
let baseUrl;
let tenantCookie;

before(async () => {
  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  db.close();
  fs.rmSync(testDataDir, { recursive: true, force: true });
});

test("public listings are served from SQLite", async () => {
  const response = await fetch(`${baseUrl}/api/listings`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.ok(body.listings.length >= 1);
  assert.equal(typeof body.listings[0].id, "number");

  const filtered = await fetch(`${baseUrl}/api/listings?beds=2&q=Ungwan%20Boro`);
  assert.equal(filtered.status, 200);
  assert.equal((await filtered.json()).listings.length, 1);
});

test("login page does not expose quick access links", async () => {
  const response = await fetch(`${baseUrl}/login.html`);
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.doesNotMatch(html, /Quick access|quick-links|tenant\/index\.html|landlord\/index\.html|agent\/index\.html/);
});

test("sign-in and sign-up provide accessible password visibility toggles", async () => {
  for (const page of ["login.html", "register.html"]) {
    const response = await fetch(`${baseUrl}/${page}`);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /type="password"/);
    assert.match(html, /type="button"[\s\S]*?aria-label="Show password"[\s\S]*?aria-pressed="false"[\s\S]*?data-password-toggle/);
  }
});

test("agent profile pages contain no static demo details", async () => {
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

test("admin HTML and APIs are isolated from anonymous visitors", async () => {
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

test("registration creates a session but cannot grant admin access", async () => {
  const response = await fetch(`${baseUrl}/api/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "Test Tenant",
      email: "tenant@example.test",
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

  const paymentInitialization = await fetch(`${baseUrl}/api/payments/initialize`, {
    method: "POST",
    headers: { Cookie: tenantCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ inspection_id: 1 })
  });
  assert.equal(paymentInitialization.status, 503);
  assert.match((await paymentInitialization.json()).error, /Payments are coming soon/);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM payments WHERE tenant_id = ?")
    .get(body.user.id).count, 0);

  const paymentVerification = await fetch(`${baseUrl}/api/payments/verify?reference=test-reference`, {
    headers: { Cookie: tenantCookie }
  });
  assert.equal(paymentVerification.status, 503);

  const emptySavedHomes = await fetch(`${baseUrl}/api/saved-homes`, {
    headers: { Cookie: tenantCookie }
  });
  assert.deepEqual((await emptySavedHomes.json()).listings, []);

  const saveResponse = await fetch(`${baseUrl}/api/saved-homes/1`, {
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
      email: "tenant-two@example.test",
      phone: "08030000004",
      password: "A-strong-test-password",
      role: "tenant",
      terms: "on"
    })
  });
  assert.equal(secondTenantResponse.status, 201);
  const secondTenantCookie = secondTenantResponse.headers.get("set-cookie").split(";")[0];
  const secondTenantSavedHomes = await fetch(`${baseUrl}/api/saved-homes`, {
    headers: { Cookie: secondTenantCookie }
  });
  assert.deepEqual((await secondTenantSavedHomes.json()).listings, []);
  const removeSavedHome = await fetch(`${baseUrl}/api/saved-homes/1`, {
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
      login: "tenant@example.test",
      password: "A-strong-test-password"
    })
  });
  assert.equal(proxiedLogin.status, 200);
  tenantCookie = proxiedLogin.headers.get("set-cookie").split(";")[0];

  const profileResponse = await fetch(`${baseUrl}/api/auth/me`, {
    headers: { Cookie: tenantCookie }
  });
  assert.equal((await profileResponse.json()).user.name, "Test Tenant");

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
      property_id: 1,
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
      property_id: 1,
      date: new Date(Date.now() + 86400000).toISOString().slice(0, 10),
      time: "Morning"
    })
  });
  assert.equal(invalidTimeResponse.status, 400);
});

test("an active admin can open the separate workspace and admin API", async () => {
  const hash = await bcrypt.hash("Another-strong-test-password", 4);
  db.prepare(`
    INSERT INTO users (name, email, phone, password_hash, role, status)
    VALUES ('Test Admin', 'admin@example.test', 'N/A', ?, 'admin', 'active')
  `).run(hash);
  const login = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ login: "admin@example.test", password: "Another-strong-test-password" })
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get("set-cookie").split(";")[0];

  const page = await fetch(`${baseUrl}/admin/index.html`, {
    headers: { Cookie: cookie },
    redirect: "manual"
  });
  assert.equal(page.status, 200);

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
      email: "dashboard-signup@example.test",
      phone: "08030000007",
      password: "A-strong-test-password",
      role: "tenant",
      terms: "on"
    })
  });
  assert.equal(newUser.status, 201);

  db.prepare(`
    INSERT INTO users (name, email, phone, password_hash, role, status, property_state)
    VALUES ('Pending Agent', 'pending-agent@example.test', '08030000008', ?, 'agent', 'pending', 'Kaduna')
  `).run(hash);
  db.prepare(`
    INSERT INTO reports (name, contact, message)
    VALUES ('Test Reporter', 'reporter@example.test', 'The property details need review.')
  `).run();
  const pendingAgentId = db.prepare("SELECT id FROM users WHERE email = ?")
    .get("pending-agent@example.test").id;
  assert.equal((await fetch(`${baseUrl}/api/agents/${pendingAgentId}`)).status, 404);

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

  const idDirectory = path.join(testDataDir, "agent-ids");
  fs.mkdirSync(idDirectory, { recursive: true });
  fs.writeFileSync(path.join(idDirectory, "pending-agent-id.png"), Buffer.from("test image"));
  db.prepare("UPDATE users SET id_document = ? WHERE id = ?")
    .run("pending-agent-id.png", pendingAgentId);
  const idDocument = await fetch(`${baseUrl}/api/admin/users/${pendingAgentId}/id-document`, {
    headers: { Cookie: cookie }
  });
  assert.equal(idDocument.status, 200);
  assert.match(idDocument.headers.get("content-disposition"), /^inline;/);
  assert.equal(idDocument.headers.get("content-type"), "image/png");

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
  db.prepare(`
    INSERT INTO properties (agent_id, title, type, state, area, address, rent, status)
    VALUES (?, 'Completed rental', 'Flat', 'Kaduna', 'Test area', 'Test address', 900000, 'rented')
  `).run(pendingAgentId);
  const profileResponse = await fetch(`${baseUrl}/api/agents/${pendingAgentId}`);
  assert.equal(profileResponse.status, 200);
  const profile = await profileResponse.json();
  assert.equal(profile.agent.name, "Pending Agent");
  assert.equal(profile.agent.phone, "08030000008");
  assert.equal(profile.agent.rented_homes, 1);
  assert.deepEqual(profile.listings, []);

  const reviewedPropertyId = db.prepare("SELECT id FROM properties WHERE title = 'Completed rental'")
    .get().id;
  const propertyDetail = await fetch(`${baseUrl}/api/admin/properties/${reviewedPropertyId}`, {
    headers: { Cookie: cookie }
  });
  assert.equal(propertyDetail.status, 200);
  assert.equal((await propertyDetail.json()).property.title, "Completed rental");
});

test("landlord upload, agent publishing, and tenant inspection persist", async () => {
  const hash = await bcrypt.hash("Another-strong-test-password", 4);
  db.prepare(`
    INSERT INTO users (name, email, phone, password_hash, role, status)
    VALUES ('Test Landlord', 'landlord@example.test', '08030000002', ?, 'landlord', 'active'),
           ('Test Agent', 'agent@example.test', '08030000003', ?, 'agent', 'active'),
           ('Other Landlord', 'landlord-two@example.test', '08030000005', ?, 'landlord', 'active'),
           ('Other Agent', 'agent-two@example.test', '08030000006', ?, 'agent', 'active')
  `).run(hash, hash, hash, hash);

  async function login(email) {
    const response = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ login: email, password: "Another-strong-test-password" })
    });
    assert.equal(response.status, 200);
    return response.headers.get("set-cookie").split(";")[0];
  }

  const landlordCookie = await login("landlord@example.test");
  const landlordOverview = await fetch(`${baseUrl}/api/landlord/overview`, {
    headers: { Cookie: landlordCookie }
  });
  assert.deepEqual(await landlordOverview.json(), {
    properties: 0,
    in_pool: 0,
    published: 0,
    rent_received: 0,
    rent_pending: 0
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
  uploadForm.append("photos", new Blob([testPhoto], { type: "image/png" }), "test-home.png");
  const upload = await fetch(`${baseUrl}/api/properties`, {
    method: "POST",
    headers: { Cookie: landlordCookie },
    body: uploadForm
  });
  assert.equal(upload.status, 201);
  const propertyId = (await upload.json()).property.id;
  const landlordManageProperty = await fetch(`${baseUrl}/api/landlord/properties/${propertyId}`, {
    headers: { Cookie: landlordCookie }
  });
  const landlordManageData = (await landlordManageProperty.json()).property;
  assert.equal(landlordManageData.photos.length, 1);
  assert.match(landlordManageData.photos[0], /^\/api\/media\//);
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
  const otherLandlordCookie = await login("landlord-two@example.test");
  const otherLandlordProperties = await fetch(`${baseUrl}/api/landlord/properties`, {
    headers: { Cookie: otherLandlordCookie }
  });
  assert.deepEqual((await otherLandlordProperties.json()).properties, []);
  const otherLandlordProperty = await fetch(`${baseUrl}/api/landlord/properties/${propertyId}`, {
    headers: { Cookie: otherLandlordCookie }
  });
  assert.equal(otherLandlordProperty.status, 404);

  const agentCookie = await login("agent@example.test");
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
  assert.equal(poolProperty.photos.length, 1);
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
  const agentId = db.prepare("SELECT id FROM users WHERE email = ?").get("agent@example.test").id;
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
  db.prepare(`
    INSERT INTO users (name, email, phone, password_hash, role, status)
    VALUES ('Deletion Reviewer', 'reviewer@example.test', 'N/A', ?, 'admin', 'active')
  `).run(reviewerHash);
  const reviewerCookie = await login("reviewer@example.test");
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
  const otherAgentCookie = await login("agent-two@example.test");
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
