"use strict";

const express = require("express");
const multer = require("multer");
const bcrypt = require("bcryptjs");
const crypto = require("node:crypto");
const { rateLimit } = require("express-rate-limit");
const { db } = require("../db");
const {
  requireAgentPublishAccess,
  requireAgentReadAccess,
  requireAgentVerification,
  requireAuth,
  requireRole
} = require("../middleware");
const { query, withTransaction } = require("../postgres");
const { sendPasswordResetEmail, smtpSettings } = require("../mailer");
const { EXTENSION_MIMES, downloadObject, removeObjects, uploadObject, validateUpload } = require("../storage");

const router = express.Router();
for (const method of ["get", "post", "put", "patch", "delete"]) {
  const register = router[method].bind(router);
  router[method] = (...args) => {
    const index = args.length - 1;
    const handler = args[index];
    if (handler && handler.constructor && handler.constructor.name === "AsyncFunction") {
      args[index] = (req, res, next) => handler(req, res, next).catch(next);
    }
    return register(...args);
  };
}
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many account requests. Try again later." }
});
const passwordResetLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many password reset requests. Try again later." }
});
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter(req, file, done) {
    const allowed = file.fieldname === "id_file"
      ? ["image/jpeg", "image/png", "image/webp", "application/pdf"]
      : ["image/jpeg", "image/png", "image/webp"];
    if (!allowed.includes(file.mimetype)) {
      const error = new Error("Unsupported upload file type.");
      error.status = 400;
      return done(error);
    }
    done(null, true);
  }
});

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  throw error;
}

function value(input) {
  return typeof input === "string" ? input.trim() : "";
}

function amount(input) {
  const parsed = Number(String(input || "").replace(/[^\d]/g, ""));
  return Number.isSafeInteger(parsed) ? parsed : NaN;
}

async function cleanupObjects(bucket, names) {
  if (names.length && !(await removeObjects(bucket, names))) {
    console.warn(`Supabase Storage cleanup failed for ${bucket}.`);
  }
}

function publicProperty(row) {
  return {
    id: row.id,
    title: row.title,
    type: row.type,
    available: row.available,
    beds: row.beds,
    baths: row.baths,
    toilets: row.toilets,
    description: row.description,
    amenities: JSON.parse(row.amenities || "[]"),
    state: row.state,
    area: row.area,
    rent: row.rent,
    public_price: row.public_price,
    agent_id: row.agent_id || null,
    agent_name: row.agent_name || "Registered Kofa agent",
    agent_code: row.agent_code || "",
    agent_phone: row.agent_phone || "",
    photos: JSON.parse(row.photos || "[]").map((file) => `/api/media/${file}`),
    created_at: row.created_at
  };
}

const nonDemoPropertyOwnerFilter = `
  p.is_demo = 0
  AND EXISTS (
    SELECT 1 FROM users owner_account
    WHERE owner_account.id = p.owner_id AND owner_account.role = 'landlord'
      AND owner_account.status = 'active' AND owner_account.is_demo = 0
  )
`;

const nonDemoPropertyFilter = `
  ${nonDemoPropertyOwnerFilter}
  AND EXISTS (
    SELECT 1 FROM users agent_account
    WHERE agent_account.id = p.agent_id AND agent_account.role = 'agent'
      AND agent_account.status = 'active' AND agent_account.is_demo = 0
  )
`;

const userById = db.prepare(`
  SELECT id, name, email, phone, role, status, is_demo, created_at,
         CASE WHEN id_document IS NULL THEN FALSE ELSE TRUE END AS has_id_document
  FROM users WHERE id = ?
`);

router.post("/auth/register", authLimiter, upload.fields([
  { name: "id_file", maxCount: 1 },
  { name: "photos" }
]), asyncRoute(async (req, res) => {
  const name = value(req.body.name);
  const email = value(req.body.email).toLowerCase();
  const phone = value(req.body.phone);
  const password = value(req.body.password);
  const role = value(req.body.role);
  const idFile = req.files && req.files.id_file ? req.files.id_file[0] : null;
  const registrationPhotos = (req.files && req.files.photos) || [];

  if (!name || name.length > 120 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      email.length > 254 || !phone || phone.length > 40 || password.length < 8 ||
      !["tenant", "landlord", "agent"].includes(role) || req.body.terms !== "on") {
    return fail(400, "Check the required fields and accept the terms before registering.");
  }
  if (idFile) validateUpload(idFile, "identity");
  for (const file of registrationPhotos) validateUpload(file, "image");
  if ((await (db.prepare("SELECT id FROM users WHERE email = ?").get(email)))) {
    return fail(409, "An account with that email already exists.");
  }

  const uploadedIdDocuments = [];
  let idDocument = null;
  if (role === "agent" && idFile) {
    idDocument = await uploadObject("agent-ids", idFile, "identity");
    uploadedIdDocuments.push(idDocument);
  }
  let result;
  try {
    const passwordHash = await bcrypt.hash(password, 12);
    const status = role === "agent" ? "pending" : "active";
    result = await db.prepare(`
      INSERT INTO users (name, email, phone, password_hash, role, status,
                         property_state, agency, id_type, id_document)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      name, email, phone, passwordHash, role, status,
      value(req.body.property_state) || null,
      value(req.body.agency) || null,
      value(req.body.id_type) || null,
      role === "agent" ? idDocument : null
    );
  } catch (error) {
    await cleanupObjects("agent-ids", uploadedIdDocuments);
    if (error.code === "23505") return fail(409, "That email is already registered.");
    throw error;
  }
  const user = await userById.get(result.lastInsertRowid);
  await new Promise((resolve, reject) => {
    req.session.regenerate((error) => error ? reject(error) : resolve());
  });
  req.session.userId = user.id;
  res.status(201).json({ user });
}));

router.post("/auth/login", authLimiter, asyncRoute(async (req, res) => {
  const login = value(req.body.login).toLowerCase();
  const password = value(req.body.password);
  const user = (await (db.prepare(`
    SELECT id, name, email, phone, password_hash, role, status, is_demo, created_at
    FROM users WHERE lower(email) = ? OR phone = ?
  `).get(login, value(req.body.login))));
  if (!user || !(await bcrypt.compare(password, user.password_hash))) {
    return fail(401, "The email/phone or password is incorrect.");
  }
  if (user.status === "suspended" || user.status === "rejected") {
    return fail(403, "This account cannot log in. Contact Kofa support.");
  }
  await new Promise((resolve, reject) => {
    req.session.regenerate((error) => error ? reject(error) : resolve());
  });
  req.session.userId = user.id;
  delete user.password_hash;
  res.json({ user });
}));

router.patch("/auth/profile", requireAuth, asyncRoute(async (req, res) => {
  const body = req.body || {};
  const name = value(body.name);
  const email = value(body.email).toLowerCase();
  const phone = value(body.phone);
  if (!name || name.length > 120 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      email.length > 254 || !phone || phone.length > 40) {
    return fail(400, "Enter a valid name, email address, and phone number.");
  }

  const existing = await db.prepare(
    "SELECT id FROM users WHERE lower(email) = ? AND id <> ?"
  ).get(email, req.user.id);
  if (existing) return fail(409, "An account with that email already exists.");

  try {
    await db.prepare("UPDATE users SET name = ?, email = ?, phone = ? WHERE id = ?")
      .run(name, email, phone, req.user.id);
  } catch (error) {
    if (error.code === "23505") return fail(409, "An account with that email already exists.");
    throw error;
  }
  res.json({ user: await userById.get(req.user.id) });
}));

router.post("/auth/forgot-password", passwordResetLimiter, asyncRoute(async (req, res) => {
  const appUrl = process.env.APP_URL;
  let resetOrigin;
  try {
    resetOrigin = new URL(appUrl);
  } catch {
    return res.status(503).json({ error: "Password recovery is not available right now." });
  }
  const secureOrigin = resetOrigin.protocol === "https:" ||
    (process.env.NODE_ENV !== "production" && resetOrigin.protocol === "http:");
  if (!smtpSettings() || !secureOrigin || !resetOrigin.hostname ||
      resetOrigin.username || resetOrigin.password) {
    return res.status(503).json({ error: "Password recovery is not available right now." });
  }

  const email = value(req.body.email).toLowerCase();
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254) {
    const user = await db.prepare("SELECT id, email FROM users WHERE lower(email) = ?").get(email);
    if (user) {
      const token = crypto.randomBytes(32).toString("base64url");
      const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
      await withTransaction(async (client) => {
        await client.query("DELETE FROM public.password_reset_tokens WHERE expires_at <= NOW()");
        await client.query("DELETE FROM public.password_reset_tokens WHERE user_id = $1", [user.id]);
        await client.query(`
          INSERT INTO public.password_reset_tokens (token_hash, user_id, expires_at)
          VALUES ($1, $2, NOW() + INTERVAL '30 minutes')
        `, [tokenHash, user.id]);
      });

      const resetUrl = new URL("/reset-password.html", resetOrigin);
      resetUrl.searchParams.set("token", token);
      try {
        await sendPasswordResetEmail(user.email, resetUrl.toString());
      } catch (error) {
        await query("DELETE FROM public.password_reset_tokens WHERE token_hash = $1", [tokenHash]);
        console.error("Password reset email delivery failed:", error.code || error.name || "unknown");
      }
    }
  }
  res.json({
    message: "If an account exists for that email, a password reset link will be sent shortly."
  });
}));

router.post("/auth/reset-password", passwordResetLimiter, asyncRoute(async (req, res) => {
  const token = value(req.body.token);
  const password = value(req.body.password);
  if (!/^[A-Za-z0-9_-]{43}$/.test(token) || password.length < 8 || password.length > 200) {
    return fail(400, "The reset link or new password is invalid.");
  }
  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
  const storedToken = await query(`
    SELECT user_id FROM public.password_reset_tokens
    WHERE token_hash = $1 AND expires_at > NOW()
  `, [tokenHash]);
  if (!storedToken.rowCount) {
    return fail(400, "This password reset link is invalid or expired. Request a new one.");
  }

  const passwordHash = await bcrypt.hash(password, 12);
  const userId = await withTransaction(async (client) => {
    const reset = await client.query(`
      SELECT user_id FROM public.password_reset_tokens
      WHERE token_hash = $1 AND expires_at > NOW()
      FOR UPDATE
    `, [tokenHash]);
    if (!reset.rowCount) return null;
    const id = reset.rows[0].user_id;
    await client.query("UPDATE public.users SET password_hash = $1 WHERE id = $2", [passwordHash, id]);
    await client.query("DELETE FROM public.password_reset_tokens WHERE user_id = $1", [id]);
    await client.query("DELETE FROM public.sessions WHERE sess::jsonb->>'userId' = $1::text", [id]);
    return id;
  });
  if (!userId) {
    return fail(400, "This password reset link is invalid or expired. Request a new one.");
  }
  res.json({ message: "Password updated. Sign in with your new password." });
}));

router.post("/auth/logout", (req, res, next) => {
  if (!req.session) return res.json({ ok: true });
  req.session.destroy((error) => {
    if (error) return next(error);
    res.clearCookie("connect.sid");
    res.json({ ok: true });
  });
});

router.get("/notifications", requireAuth, asyncRoute(async (req, res) => {
  const notifications = [];
  const add = (id, title, message, href, createdAt) => {
    notifications.push({
      id: String(id),
      title,
      message,
      href,
      created_at: createdAt || null
    });
  };
  const inspectionTitle = {
    pending: "Inspection request sent",
    confirmed: "Inspection confirmed",
    done: "Inspection completed",
    declined: "Inspection declined",
    cancelled: "Inspection cancelled"
  };
  const paymentTitle = {
    initialized: "Payment awaiting completion",
    paid: "Payment confirmed",
    failed: "Payment unsuccessful"
  };

  if (req.user.role === "tenant") {
    const inspections = await db.prepare(`
      SELECT i.id, i.visit_date, i.visit_time, i.status, i.created_at, p.title
      FROM inspections i JOIN properties p ON p.id = i.property_id
      WHERE i.tenant_id = ?
      ORDER BY i.created_at DESC, i.id DESC
    `).all(req.user.id);
    inspections.forEach((item) => add(
      `inspection:${item.id}:${item.status}`,
      inspectionTitle[item.status] || "Inspection update",
      `${item.title} · ${item.visit_date} at ${item.visit_time}`,
      "inspections.html",
      item.created_at
    ));
    const payments = await db.prepare(`
      SELECT pay.id, pay.status, pay.created_at, prop.title
      FROM payments pay JOIN properties prop ON prop.id = pay.property_id
      WHERE pay.tenant_id = ?
      ORDER BY pay.created_at DESC, pay.id DESC
    `).all(req.user.id);
    payments.forEach((item) => add(
      `payment:${item.id}:${item.status}`,
      paymentTitle[item.status] || "Payment update",
      item.title,
      "payments.html",
      item.created_at
    ));
  } else if (req.user.role === "agent") {
    const inspections = await db.prepare(`
      SELECT i.id, i.visit_date, i.visit_time, i.status, i.created_at, p.title, t.name AS tenant_name
      FROM inspections i
      JOIN properties p ON p.id = i.property_id
      JOIN users t ON t.id = i.tenant_id
      WHERE i.agent_id = ?
      ORDER BY i.created_at DESC, i.id DESC
    `).all(req.user.id);
    inspections.forEach((item) => add(
      `inspection:${item.id}:${item.status}`,
      item.status === "pending" ? "New inspection request"
        : inspectionTitle[item.status] || "Inspection update",
      `${item.title} · ${item.tenant_name} · ${item.visit_date} at ${item.visit_time}`,
      "inspections.html",
      item.created_at
    ));
    const payments = await db.prepare(`
      SELECT id, status, commission_status, created_at
      FROM payments WHERE agent_id = ?
      ORDER BY created_at DESC, id DESC
    `).all(req.user.id);
    payments.forEach((item) => add(
      `commission:${item.id}:${item.status}:${item.commission_status}`,
      item.status !== "paid" ? "Commission awaiting tenant payment"
        : item.commission_status === "released" ? "Commission released" : "Commission held",
      "View your commission activity.",
      "commissions.html",
      item.created_at
    ));
    if (req.user.status === "pending") {
      add("agent:verification", "Complete your agent verification",
        "Your account remains unverified until an admin approves your identity.",
        "settings.html#verification", req.user.created_at);
    }
  } else if (req.user.role === "landlord") {
    const payments = await db.prepare(`
      SELECT pay.id, pay.status, pay.created_at, prop.title
      FROM payments pay
      JOIN properties prop ON prop.id = pay.property_id
      WHERE prop.owner_id = ?
      ORDER BY pay.created_at DESC, pay.id DESC
    `).all(req.user.id);
    payments.forEach((item) => add(
      `payment:${item.id}:${item.status}`,
      paymentTitle[item.status] || "Rent payment update",
      `${item.title} · ${item.status === "paid" ? "Rent received" : "Payment activity"}`,
      "payments.html",
      item.created_at
    ));
    const deletionRequests = await db.prepare(`
      SELECT dr.id, dr.status, dr.created_at, dr.reviewed_at,
             dr.admin_response, p.title
      FROM property_deletion_requests dr
      JOIN properties p ON p.id = dr.property_id
      WHERE dr.owner_id = ?
      ORDER BY COALESCE(dr.reviewed_at, dr.created_at) DESC, dr.id DESC
    `).all(req.user.id);
    deletionRequests.forEach((item) => add(
      `deletion:${item.id}:${item.status}`,
      item.status === "pending" ? "Property deletion request under review" : "Deletion request update",
      item.admin_response || `${item.title} · ${item.status}`,
      "properties.html",
      item.reviewed_at || item.created_at
    ));
  } else if (req.user.role === "admin") {
    const agents = await db.prepare(`
      SELECT id, name, created_at FROM users
      WHERE role = 'agent' AND status = 'pending'
      ORDER BY created_at DESC, id DESC
    `).all();
    agents.forEach((item) => add(
      `agent:${item.id}`,
      "Agent awaiting verification",
      `${item.name} submitted an agent account for review.`,
      "users-pending.html",
      item.created_at
    ));
    const reports = await db.prepare(`
      SELECT id, name, message, created_at FROM reports
      WHERE status = 'open'
      ORDER BY created_at DESC, id DESC
    `).all();
    reports.forEach((item) => add(
      `report:${item.id}`,
      "New report to review",
      `${item.name} · ${item.message}`,
      "complaints.html",
      item.created_at
    ));
    const deletions = await db.prepare(`
      SELECT dr.id, dr.created_at, p.title, owner.name AS owner_name
      FROM property_deletion_requests dr
      JOIN properties p ON p.id = dr.property_id
      JOIN users owner ON owner.id = dr.owner_id
      WHERE dr.status = 'pending'
      ORDER BY dr.created_at DESC, dr.id DESC
    `).all();
    deletions.forEach((item) => add(
      `deletion:${item.id}`,
      "Property deletion request",
      `${item.owner_name} · ${item.title}`,
      "properties.html",
      item.created_at
    ));
  }

  notifications.sort((left, right) =>
    String(right.created_at || "").localeCompare(String(left.created_at || "")));
  res.json({ notifications });
}));

router.post("/agent/verification", requireAgentVerification, upload.fields([
  { name: "id_file", maxCount: 1 }
]), asyncRoute(async (req, res) => {
  const idFile = req.files && req.files.id_file ? req.files.id_file[0] : null;
  const idType = value(req.body.id_type);
  const supportedIdTypes = [
    "National ID (NIN)",
    "International passport",
    "Driver's licence",
    "Voter's card"
  ];
  if (!idFile) return fail(400, "Choose an identity document to upload.");
  if (!supportedIdTypes.includes(idType)) return fail(400, "Choose a supported identity document type.");
  validateUpload(idFile, "identity");

  const current = await db.prepare(
    "SELECT id_document FROM users WHERE id = ? AND role = 'agent' AND status = 'pending'"
  ).get(req.user.id);
  if (!current) return fail(409, "Only pending agent accounts can submit identity documents.");

  const uploadedDocument = await uploadObject("agent-ids", idFile, "identity");
  let update;
  try {
    update = await db.prepare(`
      UPDATE users SET id_type = ?, id_document = ?
      WHERE id = ? AND role = 'agent' AND status = 'pending'
    `).run(idType, uploadedDocument, req.user.id);
  } catch (error) {
    await cleanupObjects("agent-ids", [uploadedDocument]);
    throw error;
  }
  if (update.changes !== 1) {
    await cleanupObjects("agent-ids", [uploadedDocument]);
    return fail(409, "Your account changed while the document was uploading. Please try again.");
  }
  if (current.id_document && current.id_document !== uploadedDocument) {
    await cleanupObjects("agent-ids", [current.id_document]);
  }
  res.json({ user: { status: "pending", has_id_document: true } });
}));

router.get("/listings", async (req, res) => {
  const clauses = ["p.status = 'published'", "p.deleted_at IS NULL", nonDemoPropertyFilter];
  const params = [];
  const q = value(req.query.q);
  const type = value(req.query.type);
  const min = amount(req.query.min);
  const max = amount(req.query.max);
  const beds = amount(req.query.beds);
  const requestedAmenities = Array.isArray(req.query.am) ? req.query.am : [req.query.am];
  if (q) {
    clauses.push("(lower(title) LIKE ? OR lower(area) LIKE ? OR lower(state) LIKE ?)");
    const term = `%${q.toLowerCase()}%`;
    params.push(term, term, term);
  }
  if (type) { clauses.push("lower(type) = lower(?)"); params.push(type); }
  if (Number.isSafeInteger(min) && min > 0) { clauses.push("public_price >= ?"); params.push(min); }
  if (Number.isSafeInteger(max) && max > 0) { clauses.push("public_price <= ?"); params.push(max); }
  if (Number.isSafeInteger(beds) && beds > 0) {
    const more = /more/i.test(value(req.query.beds));
    clauses.push(more ? "beds >= ?" : "beds = ?");
    params.push(beds);
  }
  requestedAmenities.filter((item) => ["power", "water", "parking", "meter", "fence", "kitchen", "security"].includes(item))
    .forEach((item) => {
      clauses.push("amenities LIKE ?");
      params.push(`%\"${item}\"%`);
    });
  const rows = (await (db.prepare(`
    SELECT p.id, p.title, p.type, p.available, p.beds, p.baths, p.toilets, p.description, p.amenities,
           p.state, p.area, p.rent, p.public_price, p.agent_id, p.agent_name, p.agent_code,
           p.agent_phone, p.photos, p.created_at
    FROM properties p WHERE ${clauses.join(" AND ")}
    ORDER BY p.created_at DESC, p.id DESC
  `).all(...params)));
  res.json({ listings: rows.map(publicProperty) });
});

router.get("/listings/:id", async (req, res) => {
  const row = (await (db.prepare(`
    SELECT p.id, p.title, p.type, p.available, p.beds, p.baths, p.toilets, p.description, p.amenities,
           p.state, p.area, p.rent, p.public_price, p.agent_id, p.agent_name, p.agent_code,
           p.agent_phone, p.photos, p.created_at
    FROM properties p
    WHERE p.id = ? AND p.status IN ('published', 'rented') AND p.deleted_at IS NULL
      AND ${nonDemoPropertyFilter}
  `).get(Number(req.params.id))));
  if (!row) return res.status(404).json({ error: "Listing not found." });
  res.json({ listing: publicProperty(row) });
});

router.get("/agents/:id", async (req, res) => {
  const agentId = Number(req.params.id);
  if (!Number.isSafeInteger(agentId) || agentId <= 0) return fail(404, "Agent profile not found.");
  const agent = (await (db.prepare(`
    SELECT id, name, phone, property_state, agency, created_at,
           (SELECT COUNT(*) FROM properties
            WHERE agent_id = users.id AND status = 'rented' AND is_demo = 0) AS rented_homes
    FROM users
    WHERE id = ? AND role = 'agent' AND status = 'active' AND is_demo = 0
  `).get(agentId)));
  if (!agent) return fail(404, "Agent profile not found.");
  const listings = (await (db.prepare(`
    SELECT p.id, p.title, p.type, p.available, p.beds, p.baths, p.toilets, p.description, p.amenities,
           p.state, p.area, p.rent, p.public_price, p.agent_id, p.agent_name, p.agent_code,
           p.agent_phone, p.photos, p.created_at
    FROM properties p
    WHERE p.agent_id = ? AND p.status = 'published' AND p.deleted_at IS NULL
      AND ${nonDemoPropertyFilter}
    ORDER BY p.created_at DESC, p.id DESC
  `).all(agent.id)));
  res.json({
    agent: {
      ...agent,
      agent_code: `AGT ${String(agent.id).padStart(4, "0")}`
    },
    listings: listings.map(publicProperty)
  });
});

router.get("/saved-homes", requireRole("tenant"), async (req, res) => {
  const rows = (await (db.prepare(`
    SELECT p.id, p.title, p.type, p.available, p.beds, p.baths, p.toilets, p.description,
           p.amenities, p.state, p.area, p.rent, p.public_price, p.agent_id, p.agent_name, p.agent_code,
           p.agent_phone, p.photos, p.created_at
    FROM saved_homes s
    JOIN properties p ON p.id = s.property_id
    WHERE s.user_id = ? AND p.status = 'published' AND p.deleted_at IS NULL
      AND ${nonDemoPropertyFilter}
    ORDER BY s.created_at DESC, s.id DESC
  `).all(req.user.id)));
  res.json({ listings: rows.map(publicProperty) });
});

router.put("/saved-homes/:propertyId", requireRole("tenant"), async (req, res) => {
  const propertyId = Number(req.params.propertyId);
  if (!Number.isSafeInteger(propertyId) || propertyId <= 0 ||
      !(await (db.prepare(`SELECT p.id FROM properties p
        WHERE p.id = ? AND p.status = 'published' AND p.deleted_at IS NULL
          AND ${nonDemoPropertyFilter}`).get(propertyId)))) {
    return fail(404, "This home is not available to save.");
  }
  (await (db.prepare(`INSERT INTO saved_homes (user_id, property_id) VALUES (?, ?)
    ON CONFLICT (user_id, property_id) DO NOTHING`)
    .run(req.user.id, propertyId)));
  res.json({ saved: true });
});

router.delete("/saved-homes/:propertyId", requireRole("tenant"), async (req, res) => {
  const propertyId = Number(req.params.propertyId);
  if (!Number.isSafeInteger(propertyId) || propertyId <= 0) {
    return fail(400, "Invalid saved home.");
  }
  (await (db.prepare("DELETE FROM saved_homes WHERE user_id = ? AND property_id = ?")
    .run(req.user.id, propertyId)));
  res.json({ saved: false });
});

router.get("/tenant/overview", requireRole("tenant"), async (req, res) => {
  const saved = (await (db.prepare("SELECT COUNT(*) AS count FROM saved_homes WHERE user_id = ?").get(req.user.id))).count;
  const inspections = (await (db.prepare(`
    SELECT COUNT(*) AS count FROM inspections
    WHERE tenant_id = ? AND status IN ('pending', 'confirmed')
      AND visit_date >= TO_CHAR(CURRENT_DATE, 'YYYY-MM-DD')
  `).get(req.user.id))).count;
  const paymentsDue = (await (db.prepare(`
    SELECT COALESCE(SUM(total_amount), 0) AS amount FROM payments
    WHERE tenant_id = ? AND status = 'initialized'
  `).get(req.user.id))).amount;
  res.json({ saved_homes: saved, upcoming_inspections: inspections, payments_due: paymentsDue });
});

router.get("/landlord/overview", requireRole("landlord"), async (req, res) => {
  const properties = (await (db.prepare(`
    SELECT COUNT(*) AS total,
           SUM(CASE WHEN status = 'pool' THEN 1 ELSE 0 END) AS in_pool,
           SUM(CASE WHEN status = 'published' THEN 1 ELSE 0 END) AS published,
           SUM(CASE WHEN status = 'rented' THEN 1 ELSE 0 END) AS rented,
           SUM(CASE WHEN status NOT IN ('pool', 'published', 'rented') THEN 1 ELSE 0 END) AS other
    FROM properties WHERE owner_id = ? AND deleted_at IS NULL
  `).get(req.user.id)));
  const recentProperties = (await (db.prepare(`
    SELECT id, title, type, state, area, rent, public_price, agent_name, agent_code,
           agent_phone, agent_id, photos, status, created_at
    FROM properties
    WHERE owner_id = ? AND deleted_at IS NULL
    ORDER BY created_at DESC, id DESC
    LIMIT 3
  `).all(req.user.id)));
  const payments = (await (db.prepare(`
    SELECT COALESCE(SUM(CASE WHEN pay.status = 'paid' THEN pay.rent_amount ELSE 0 END), 0) AS received,
           COALESCE(SUM(CASE WHEN pay.status = 'initialized' THEN pay.rent_amount ELSE 0 END), 0) AS pending
    FROM payments pay
    JOIN properties prop ON prop.id = pay.property_id
    WHERE prop.owner_id = ?
  `).get(req.user.id)));
  res.json({
    properties: properties.total || 0,
    in_pool: properties.in_pool || 0,
    published: properties.published || 0,
    rented: properties.rented || 0,
    other: properties.other || 0,
    rent_received: payments.received,
    rent_pending: payments.pending,
    recent_properties: recentProperties.map((property) => ({
      ...publicProperty(property),
      status: property.status,
      agent_id: property.agent_id,
      agent_name: property.agent_name || null
    }))
  });
});

router.get("/landlord/payments", requireRole("landlord"), async (req, res) => {
  const payments = (await (db.prepare(`
    SELECT pay.id, pay.rent_amount, pay.total_amount, pay.status, pay.paid_at, pay.created_at,
           prop.title AS property_title, prop.area, prop.state, tenant.name AS tenant_name
    FROM payments pay
    JOIN properties prop ON prop.id = pay.property_id
    JOIN users tenant ON tenant.id = pay.tenant_id
    WHERE prop.owner_id = ?
    ORDER BY pay.created_at DESC, pay.id DESC
  `).all(req.user.id)));
  res.json({ payments });
});

router.get("/agent/overview", requireAgentReadAccess, async (req, res) => {
  const listings = (await (db.prepare(`
    SELECT COUNT(*) AS total,
           SUM(CASE WHEN status = 'published' THEN 1 ELSE 0 END) AS live
    FROM properties WHERE agent_id = ? AND deleted_at IS NULL
  `).get(req.user.id)));
  const inspections = (await (db.prepare(`
    SELECT COUNT(*) AS count FROM inspections
    WHERE agent_id = ? AND status = 'pending'
  `).get(req.user.id))).count;
  const commissions = (await (db.prepare(`
    SELECT COALESCE(SUM(CASE WHEN commission_status = 'held' THEN commission_amount ELSE 0 END), 0) AS held,
           COALESCE(SUM(CASE WHEN commission_status = 'released' THEN commission_amount ELSE 0 END), 0) AS released,
           COALESCE(SUM(CASE WHEN status = 'initialized' THEN commission_amount ELSE 0 END), 0) AS pending
    FROM payments WHERE agent_id = ?
  `).get(req.user.id)));
  res.json({
    listings: listings.total || 0,
    live_listings: listings.live || 0,
    new_inspections: inspections,
    commission_held: commissions.held,
    commission_released: commissions.released,
    commission_pending: commissions.pending
  });
});

router.get("/agent/commissions", requireAgentReadAccess, async (req, res) => {
  const payments = (await (db.prepare(`
    SELECT pay.id, pay.rent_amount, pay.commission_amount, pay.commission_status, pay.status,
           pay.paid_at, pay.created_at, prop.title AS property_title,
           tenant.name AS tenant_name
    FROM payments pay
    JOIN properties prop ON prop.id = pay.property_id
    JOIN users tenant ON tenant.id = pay.tenant_id
    WHERE pay.agent_id = ?
    ORDER BY pay.created_at DESC, pay.id DESC
  `).all(req.user.id)));
  res.json({ payments });
});

router.get("/media/:filename", async (req, res) => {
  const filename = value(req.params.filename);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(jpg|png|webp)$/i.test(filename)) return res.sendStatus(404);
  const property = (await (db.prepare("SELECT owner_id, agent_id, status, photos FROM properties WHERE deleted_at IS NULL").all()))
    .find((row) => JSON.parse(row.photos || "[]").includes(filename));
  if (!property) return res.sendStatus(404);
  const user = req.session && req.session.userId ? (await (userById.get(req.session.userId))) : null;
  const isOwner = user && (user.id === property.owner_id || user.id === property.agent_id ||
    user.role === "admin" || (user.role === "agent" &&
      (user.status === "active" || user.status === "pending") && property.status === "pool"));
  if (property.status !== "published" && !isOwner) return res.sendStatus(404);
  const file = await downloadObject("property-photos", filename);
  if (!file) return res.sendStatus(404);
  res.set("X-Content-Type-Options", "nosniff");
  res.type(EXTENSION_MIMES[filename.split(".").pop()]);
  res.set("Cache-Control", "private, no-store");
  res.send(file);
});

router.post("/properties", requireRole("landlord"), upload.fields([
  { name: "photos" }
]), async (req, res) => {
  const title = value(req.body.title);
  const propertyType = value(req.body.type);
  const state = value(req.body.state);
  const area = value(req.body.area);
  const rent = amount(req.body.rent);
  const beds = amount(req.body.beds);
  const baths = amount(req.body.baths);
  const toilets = amount(req.body.toilets);
  if (!title || !propertyType || !state || !area || !Number.isSafeInteger(rent) || rent <= 0 ||
      !Number.isSafeInteger(beds) || !Number.isSafeInteger(baths) || !Number.isSafeInteger(toilets)) {
    return fail(400, "Enter a title, location, rent, and valid room counts.");
  }
  const photoFiles = (req.files && req.files.photos) || [];
  for (const file of photoFiles) validateUpload(file, "image");
  const photos = [];
  try {
    for (const file of photoFiles) photos.push(await uploadObject("property-photos", file, "image"));
  } catch (error) {
    await cleanupObjects("property-photos", photos);
    throw error;
  }
  try {
    const amenities = Array.isArray(req.body.am) ? req.body.am : req.body.am ? [req.body.am] : [];
    const result = (await (db.prepare(`
      INSERT INTO properties
        (owner_id, title, type, available, beds, baths, toilets, description, amenities,
         state, area, address, rent, photos, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pool')
    `).run(
      req.user.id, title, propertyType, value(req.body.available) || null,
      beds, baths, toilets, value(req.body.description), JSON.stringify(amenities),
      state, area, value(req.body.address), rent, JSON.stringify(photos)
    )));
    res.status(201).json({ property: { id: result.lastInsertRowid, status: "pool" } });
  } catch (error) {
    await cleanupObjects("property-photos", photos);
    throw error;
  }
});

router.get("/agent/pool", requireAgentReadAccess, async (req, res) => {
  const rows = (await (db.prepare(`
    SELECT p.id, p.title, p.type, p.available, p.beds, p.baths, p.toilets, p.description,
           p.amenities, p.state, p.area, p.rent, p.public_price, p.photos, p.created_at,
           owner.name AS owner_name
    FROM properties p LEFT JOIN users owner ON owner.id = p.owner_id
    WHERE p.status = 'pool' AND p.deleted_at IS NULL AND ${nonDemoPropertyOwnerFilter}
    ORDER BY p.created_at DESC, p.id DESC
  `).all()));
  res.json({ properties: rows.map((row) => ({
    ...publicProperty({ ...row, agent_name: null, agent_code: null, agent_phone: null }),
    owner_name: row.owner_name || "Landlord",
    address: "Private address available to agents"
  })) });
});

router.get("/landlord/properties", requireRole("landlord"), async (req, res) => {
  const rows = (await (db.prepare(`
    SELECT p.id, p.title, p.type, p.available, p.beds, p.baths, p.toilets, p.description,
           p.amenities, p.state, p.area, p.rent, p.public_price, p.agent_name, p.agent_code,
           p.agent_phone, p.agent_id, p.photos, p.status, p.deleted_at, p.created_at,
           owner.name AS owner_name, dr.id AS deletion_request_id,
           dr.reason AS deletion_request_reason, dr.status AS deletion_request_status,
           dr.admin_response AS deletion_request_response
    FROM properties p LEFT JOIN users owner ON owner.id = p.owner_id
    LEFT JOIN property_deletion_requests dr ON dr.id = (
      SELECT id FROM property_deletion_requests
      WHERE property_id = p.id AND owner_id = p.owner_id
      ORDER BY created_at DESC, id DESC LIMIT 1
    )
    WHERE p.owner_id = ? AND p.deleted_at IS NULL ORDER BY p.created_at DESC, p.id DESC
  `).all(req.user.id)));
  res.json({ properties: rows.map((row) => ({
    ...publicProperty(row),
    status: row.deleted_at ? "deleted" : row.status,
    agent_id: row.agent_id,
    agent_name: row.agent_name || null,
    deletion_request: row.deletion_request_id ? {
      id: row.deletion_request_id,
      reason: row.deletion_request_reason,
      status: row.deletion_request_status,
      admin_response: row.deletion_request_response
    } : null
  })) });
});

router.get("/landlord/properties/:id", requireRole("landlord"), async (req, res) => {
  const row = (await (db.prepare(`
    SELECT p.id, p.title, p.type, p.available, p.beds, p.baths, p.toilets, p.description,
           p.amenities, p.state, p.area, p.rent, p.public_price, p.agent_name, p.agent_code,
           p.agent_phone, p.agent_id, p.photos, p.status, p.deleted_at, p.created_at,
           dr.id AS deletion_request_id, dr.reason AS deletion_request_reason,
           dr.status AS deletion_request_status, dr.admin_response AS deletion_request_response
    FROM properties p LEFT JOIN property_deletion_requests dr ON dr.id = (
      SELECT id FROM property_deletion_requests
      WHERE property_id = p.id AND owner_id = p.owner_id
      ORDER BY created_at DESC, id DESC LIMIT 1
    )
    WHERE p.id = ? AND p.owner_id = ? AND (
      p.deleted_at IS NULL OR EXISTS (
        SELECT 1 FROM property_deletion_requests approved
        WHERE approved.property_id = p.id AND approved.owner_id = p.owner_id
          AND approved.status = 'approved'
      )
    )
  `).get(Number(req.params.id), req.user.id)));
  if (!row) return fail(404, "Property not found.");
  res.json({ property: {
    ...publicProperty(row),
    status: row.deleted_at ? "deleted" : row.status,
    agent_id: row.agent_id,
    deletion_request: row.deletion_request_id ? {
      id: row.deletion_request_id,
      reason: row.deletion_request_reason,
      status: row.deletion_request_status,
      admin_response: row.deletion_request_response
    } : null
  } });
});

router.delete("/landlord/properties/:id", requireRole("landlord"), async (req, res) => {
  const property = (await (db.prepare(`
    SELECT id, agent_id, deleted_at FROM properties WHERE id = ? AND owner_id = ?
  `).get(Number(req.params.id), req.user.id)));
  if (!property || property.deleted_at) return fail(404, "Property not found.");
  if (property.agent_id !== null) {
    return fail(409, "An agent has published this property. Submit a deletion request for admin review.");
  }
  const result = (await (db.prepare(`
    UPDATE properties
    SET deleted_at = CURRENT_TIMESTAMP, status = 'unpublished', updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND owner_id = ? AND agent_id IS NULL AND deleted_at IS NULL
  `).run(property.id, req.user.id)));
  if (!result.changes) return fail(409, "This property could not be deleted. Refresh and try again.");
  res.json({ property: { id: property.id, status: "deleted" }, note: "Property deleted." });
});

router.post("/landlord/properties/:id/deletion-requests", requireRole("landlord"), async (req, res) => {
  const reason = value(req.body.reason);
  if (reason.length < 10 || reason.length > 2000) {
    return fail(400, "Explain why you want to delete this listing (10 to 2,000 characters).");
  }
  const requestId = await withTransaction(async (client) => {
    const propertyResult = await client.query(`
      SELECT id, agent_id, deleted_at FROM public.properties WHERE id = $1 AND owner_id = $2 FOR UPDATE
    `, [Number(req.params.id), req.user.id]);
    const property = propertyResult.rows[0];
    if (!property || property.deleted_at) return fail(404, "Property not found.");
    if (property.agent_id === null) {
      return fail(409, "This property has not been published by an agent. You can delete it directly.");
    }
    const pending = await client.query(`
      SELECT id FROM public.property_deletion_requests WHERE property_id = $1 AND status = 'pending'
    `, [property.id]);
    if (pending.rowCount) return fail(409, "A deletion request for this property is already awaiting review.");
    const result = await client.query(`
      INSERT INTO public.property_deletion_requests (property_id, owner_id, reason)
      VALUES ($1, $2, $3) RETURNING id
    `, [property.id, req.user.id, reason]);
    return result.rows[0].id;
  });
  res.status(201).json({ deletion_request: { id: requestId, status: "pending" } });
});

router.get("/agent/properties", requireAgentReadAccess, async (req, res) => {
  const rows = (await (db.prepare(`
    SELECT id, title, type, available, beds, baths, toilets, description, amenities,
           state, area, rent, public_price, agent_name, agent_code, agent_phone, photos,
           status, created_at
    FROM properties WHERE agent_id = ? AND deleted_at IS NULL ORDER BY created_at DESC, id DESC
  `).all(req.user.id)));
  res.json({ properties: rows.map((row) => ({
    ...publicProperty(row),
    status: row.status
  })) });
});

router.post("/agent/properties/:id/publish", requireAgentPublishAccess, async (req, res) => {
  const property = (await (db.prepare("SELECT id, rent, status, owner_id FROM properties WHERE id = ?").get(Number(req.params.id))));
  if (!property || property.status !== "pool") return fail(404, "This property is not available in the agent pool.");
  const agent = (await (db.prepare("SELECT name, phone FROM users WHERE id = ?").get(req.user.id)));
  const result = (await (db.prepare(`
    UPDATE properties
    SET agent_id = ?, agent_name = ?, agent_code = ?, agent_phone = ?,
        availability_note = ?, public_price = ?, status = 'published',
        updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND status = 'pool'
  `).run(
    req.user.id, agent.name, `AGT ${String(req.user.id).padStart(4, "0")}`,
    value(req.body.phone) || agent.phone, value(req.body.availability),
    Math.round(property.rent * 1.1), property.id
  )));
  if (!result.changes) return fail(409, "This property has already been published.");
  res.json({ property: { id: property.id, status: "published" } });
});

router.patch("/agent/properties/:id/status", requireRole("agent"), async (req, res) => {
  if (value(req.body.status) !== "unpublished") return fail(400, "Unsupported property status.");
  const result = (await (db.prepare(`
    UPDATE properties SET status = 'unpublished', updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND agent_id = ? AND status = 'published'
  `).run(Number(req.params.id), req.user.id)));
  if (!result.changes) return fail(404, "Published listing not found.");
  res.json({ property: { id: Number(req.params.id), status: "unpublished" } });
});

router.get("/inspections", requireAuth, async (req, res) => {
  const column = req.user.role === "agent" ? "i.agent_id" : "i.tenant_id";
  if (!["tenant", "agent"].includes(req.user.role)) return fail(403, "Only tenants and agents can view inspections.");
  const rows = (await (db.prepare(`
    SELECT i.id, i.property_id, i.tenant_id, i.agent_id, i.visit_date, i.visit_time, i.note,
           i.status, i.created_at, p.title, p.area, p.state, p.rent, p.public_price,
           t.name AS tenant_name, t.phone AS tenant_phone,
           a.name AS agent_name
    FROM inspections i
    JOIN properties p ON p.id = i.property_id
    JOIN users t ON t.id = i.tenant_id
    LEFT JOIN users a ON a.id = i.agent_id
    WHERE ${column} = ?
    ORDER BY i.visit_date DESC, i.id DESC
  `).all(req.user.id)));
  res.json({ inspections: rows });
});

router.get("/payments", requireRole("tenant"), async (req, res) => {
  const payments = (await (db.prepare(`
    SELECT p.id, p.reference, p.rent_amount, p.commission_amount, p.total_amount, p.status,
           p.commission_status, p.paid_at, p.created_at, prop.title AS property_title
    FROM payments p
    JOIN properties prop ON prop.id = p.property_id
    WHERE p.tenant_id = ?
    ORDER BY p.created_at DESC, p.id DESC
  `).all(req.user.id)));
  res.json({ payments });
});

router.post("/inspections", requireRole("tenant"), async (req, res) => {
  const propertyId = Number(req.body.property_id);
  const visitDate = value(req.body.date);
  const visitTime = value(req.body.time);
  const property = (await (db.prepare(`
    SELECT id, agent_id FROM properties WHERE id = ? AND status = 'published'
  `).get(propertyId)));
  if (!property) return fail(404, "This home is no longer available for inspection.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(visitDate) || visitDate < new Date().toISOString().slice(0, 10)) {
    return fail(400, "Choose a valid future inspection date.");
  }
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(visitTime)) {
    return fail(400, "Choose a valid inspection time.");
  }
  const result = (await (db.prepare(`
    INSERT INTO inspections (property_id, tenant_id, agent_id, visit_date, visit_time, note)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(property.id, req.user.id, property.agent_id, visitDate, visitTime, value(req.body.note))));
  res.status(201).json({ inspection: { id: result.lastInsertRowid, status: "pending" } });
});

router.patch("/agent/inspections/:id", requireRole("agent"), async (req, res) => {
  const status = value(req.body.status);
  if (!["confirmed", "declined", "done"].includes(status)) return fail(400, "Unsupported inspection status.");
  const inspection = (await (db.prepare("SELECT id, status FROM inspections WHERE id = ? AND agent_id = ?")
    .get(Number(req.params.id), req.user.id)));
  if (!inspection) return fail(404, "Inspection not found.");
  if (status === "done" && inspection.status !== "confirmed") {
    return fail(409, "Only a confirmed inspection can be marked done.");
  }
  (await (db.prepare("UPDATE inspections SET status = ? WHERE id = ?").run(status, inspection.id)));
  res.json({ inspection: { id: inspection.id, status } });
});

router.patch("/inspections/:id/cancel", requireRole("tenant"), async (req, res) => {
  const result = (await (db.prepare(`
    UPDATE inspections SET status = 'cancelled'
    WHERE id = ? AND tenant_id = ? AND status IN ('pending', 'confirmed')
  `).run(Number(req.params.id), req.user.id)));
  if (!result.changes) return fail(404, "This inspection cannot be cancelled.");
  res.json({ inspection: { id: Number(req.params.id), status: "cancelled" } });
});

router.post("/payments/initialize", requireRole("tenant"), async (req, res) => {
  res.status(503).json({ error: "Payments are coming soon. You will not be charged." });
});

router.get("/payments/verify", requireRole("tenant"), async (req, res) => {
  res.status(503).json({ error: "Payments are coming soon. You will not be charged." });
});

router.post("/reports", asyncRoute(async (req, res) => {
  const name = value(req.body.name);
  const contact = value(req.body.contact);
  const message = value(req.body.message);
  const propertyId = req.body.property_id ? Number(req.body.property_id) : null;
  if (!name || !contact || message.length < 10 || message.length > 4000) {
    return fail(400, "Enter your name, a contact method, and a report of at least 10 characters.");
  }
  if (propertyId && !(await (db.prepare("SELECT id FROM properties WHERE id = ?").get(propertyId)))) {
    return fail(404, "The reported listing was not found.");
  }
  const result = (await (db.prepare(`
    INSERT INTO reports (property_id, reporter_id, name, contact, message)
    VALUES (?, ?, ?, ?, ?)
  `).run(propertyId, req.session.userId || null, name, contact, message)));
  res.status(201).json({ report: { id: result.lastInsertRowid, status: "open" } });
}));

module.exports = router;
