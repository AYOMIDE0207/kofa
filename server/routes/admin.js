"use strict";

const express = require("express");
const { db } = require("../db");
const { withTransaction } = require("../postgres");
const { EXTENSION_MIMES, downloadObject, validObjectName } = require("../storage");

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

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  throw error;
}

router.get("/overview", async (req, res) => {
  const scalar = async (sql) => (await (db.prepare(sql).get())).count;
  const pendingAgentPreview = (await (db.prepare(`
    SELECT id, name, property_state, created_at
    FROM users WHERE role = 'agent' AND status = 'pending'
    ORDER BY created_at DESC, id DESC LIMIT 3
  `).all()));
  const latestComplaints = (await (db.prepare(`
    SELECT r.id, r.name, r.contact, r.message, r.created_at, p.title AS property_title
    FROM reports r LEFT JOIN properties p ON p.id = r.property_id
    WHERE r.status = 'open'
    ORDER BY r.created_at DESC, r.id DESC LIMIT 3
  `).all()));
  const recentUsers = (await (db.prepare(`
    SELECT id, name, role, status, created_at
    FROM users WHERE role != 'admin'
    ORDER BY created_at DESC, id DESC LIMIT 5
  `).all()));
  const recentProperties = (await (db.prepare(`
    SELECT p.id, p.title, p.area, p.state, p.status, p.created_at, owner.name AS owner_name
    FROM properties p
    LEFT JOIN users owner ON owner.id = p.owner_id
    WHERE p.deleted_at IS NULL
    ORDER BY p.created_at DESC, p.id DESC LIMIT 5
  `).all()));
  res.json({
    users: await scalar("SELECT COUNT(*) AS count FROM users"),
    agents_pending: await scalar("SELECT COUNT(*) AS count FROM users WHERE role = 'agent' AND status = 'pending'"),
    listings_published: await scalar("SELECT COUNT(*) AS count FROM properties WHERE status = 'published'"),
    deletion_requests_pending: await scalar("SELECT COUNT(*) AS count FROM property_deletion_requests WHERE status = 'pending'"),
    reports_open: await scalar("SELECT COUNT(*) AS count FROM reports WHERE status = 'open'"),
    payments_paid: await scalar("SELECT COUNT(*) AS count FROM payments WHERE status = 'paid'"),
    pending_agent_preview: pendingAgentPreview,
    latest_complaints: latestComplaints,
    recent_users: recentUsers,
    recent_properties: recentProperties
  });
});

router.get("/users", async (req, res) => {
  const clauses = ["1 = 1"];
  const params = [];
  const role = String(req.query.role || "");
  const status = String(req.query.status || "");
  const query = String(req.query.q || "").trim();
  if (["tenant", "landlord", "agent", "admin"].includes(role)) {
    clauses.push("role = ?");
    params.push(role);
  }
  if (["active", "pending", "suspended", "rejected"].includes(status)) {
    clauses.push("status = ?");
    params.push(status);
  }
  if (query) {
    clauses.push("(lower(name) LIKE ? OR lower(email) LIKE ? OR phone LIKE ?)");
    const term = `%${query.toLowerCase()}%`;
    params.push(term, term, term);
  }
  const users = (await (db.prepare(`
    SELECT id, name, email, phone, role, status, property_state, agency, id_type, created_at,
           CASE WHEN id_document IS NULL THEN 0 ELSE 1 END AS has_id_document
    FROM users WHERE ${clauses.join(" AND ")}
    ORDER BY created_at DESC, id DESC LIMIT 500
  `).all(...params)));
  res.json({ users });
});

router.get("/users/:id/id-document", async (req, res) => {
  const user = (await (db.prepare("SELECT id_document FROM users WHERE id = ? AND role = 'agent'")
    .get(Number(req.params.id))));
  if (!user || !user.id_document) return fail(404, "Identity document not found.");
  const filename = user.id_document;
  if (!validObjectName(filename, true)) return fail(404, "Identity document is not available.");
  const file = await downloadObject("agent-ids", filename);
  if (!file) return fail(404, "Identity document is not available.");
  const extension = filename.split(".").pop();
  res.set("X-Content-Type-Options", "nosniff");
  res.set("Content-Disposition", `inline; filename="agent-identity-document.${extension}"`);
  res.set("Cache-Control", "private, no-store");
  res.type(EXTENSION_MIMES[extension]);
  res.send(file);
});

router.patch("/users/:id/status", async (req, res) => {
  const status = String(req.body.status || "");
  const user = (await (db.prepare(
    "SELECT id, role, status, id_document FROM users WHERE id = ?"
  ).get(Number(req.params.id))));
  if (!user) return fail(404, "User not found.");
  const allowed = user.role === "agent"
    ? ["active", "pending", "suspended", "rejected"]
    : ["active", "suspended"];
  if (!allowed.includes(status)) return fail(400, "Unsupported status for this user.");
  if (user.role === "agent" && status === "active" && !user.id_document) {
    return fail(409, "An identity document is required before approving this agent.");
  }
  if (user.role === "admin" && user.id === req.user.id && status !== "active") {
    return fail(400, "You cannot suspend your own administrator account.");
  }
  await withTransaction(async (client) => {
    await client.query("UPDATE public.users SET status = $1 WHERE id = $2", [status, user.id]);
    await client.query(`
      INSERT INTO public.admin_audit (admin_id, action, entity_type, entity_id)
      VALUES ($1, $2, 'user', $3)
    `, [req.user.id, `set status to ${status}`, user.id]);
  });
  res.json({ user: { id: user.id, status } });
});

router.get("/properties", async (req, res) => {
  const properties = (await (db.prepare(`
    SELECT p.id, p.title, p.type, p.state, p.area, p.rent, p.public_price, p.status,
           p.deleted_at, p.is_demo,
           p.created_at, p.owner_id, owner.name AS owner_name,
           p.agent_id, agent.name AS agent_name
    FROM properties p
    LEFT JOIN users owner ON owner.id = p.owner_id
    LEFT JOIN users agent ON agent.id = p.agent_id
    WHERE p.deleted_at IS NULL
    ORDER BY p.created_at DESC, p.id DESC LIMIT 500
  `).all()));
  res.json({ properties });
});

router.get("/properties/:id", async (req, res) => {
  const property = (await (db.prepare(`
    SELECT p.id, p.title, p.type, p.available, p.beds, p.baths, p.toilets, p.description,
           p.amenities, p.state, p.area, p.rent, p.public_price, p.photos, p.status,
           p.deleted_at, p.created_at, p.owner_id, p.agent_id,
           owner.name AS owner_name, owner.phone AS owner_phone,
           agent.name AS agent_name, agent.phone AS agent_phone, agent.status AS agent_status
    FROM properties p
    LEFT JOIN users owner ON owner.id = p.owner_id
    LEFT JOIN users agent ON agent.id = p.agent_id
    WHERE p.id = ? AND p.deleted_at IS NULL
  `).get(Number(req.params.id))));
  if (!property) return fail(404, "Property not found.");
  let photos = [];
  let amenities = [];
  try { photos = JSON.parse(property.photos || "[]"); } catch {}
  try { amenities = JSON.parse(property.amenities || "[]"); } catch {}
  res.json({
    property: {
      ...property,
      photos: Array.isArray(photos) ? photos.map((file) => `/api/media/${file}`) : [],
      amenities: Array.isArray(amenities) ? amenities : []
    }
  });
});

router.get("/property-deletion-requests", async (req, res) => {
  const requests = (await (db.prepare(`
    SELECT r.id, r.property_id, r.owner_id, r.reason, r.status, r.admin_response,
           r.created_at, r.reviewed_at, p.title AS property_title, p.area, p.state, p.rent,
           owner.name AS owner_name, owner.email AS owner_email, admin.name AS reviewed_by_name
    FROM property_deletion_requests r
    JOIN properties p ON p.id = r.property_id
    JOIN users owner ON owner.id = r.owner_id
    LEFT JOIN users admin ON admin.id = r.reviewed_by
    ORDER BY CASE r.status WHEN 'pending' THEN 0 ELSE 1 END, r.created_at DESC, r.id DESC
    LIMIT 500
  `).all()));
  res.json({ requests });
});

router.patch("/property-deletion-requests/:id", async (req, res) => {
  const decision = String(req.body.decision || "");
  const response = typeof req.body.response === "string" ? req.body.response.trim() : "";
  if (!["approve", "reject"].includes(decision)) return fail(400, "Choose approve or reject.");
  if (!response || response.length > 2000) {
    return fail(400, "Write a response to the landlord (1 to 2,000 characters).");
  }
  const deletionRequest = await withTransaction(async (client) => {
    const requestResult = await client.query(`
      SELECT id, property_id, status FROM public.property_deletion_requests WHERE id = $1 FOR UPDATE
    `, [Number(req.params.id)]);
    const request = requestResult.rows[0];
    if (!request) return fail(404, "Deletion request not found.");
    if (request.status !== "pending") return fail(409, "This deletion request has already been reviewed.");
    if (decision === "approve") {
      const property = await client.query(`
        UPDATE properties
        SET deleted_at = CURRENT_TIMESTAMP, status = 'unpublished', updated_at = CURRENT_TIMESTAMP
        WHERE id = $1 AND deleted_at IS NULL
      `, [request.property_id]);
      if (!property.rowCount) return fail(409, "This property has already been deleted.");
    }
    const updated = await client.query(`
      UPDATE public.property_deletion_requests
      SET status = $1, admin_response = $2, reviewed_by = $3, reviewed_at = CURRENT_TIMESTAMP
      WHERE id = $4 AND status = 'pending'
      RETURNING id
    `, [decision === "approve" ? "approved" : "rejected", response, req.user.id, request.id]);
    if (!updated.rowCount) return fail(409, "This deletion request has already been reviewed.");
    await client.query(`
      INSERT INTO public.admin_audit (admin_id, action, entity_type, entity_id)
      VALUES ($1, $2, $3, $4)
    `, [req.user.id, `${decision} property deletion request`, "property_deletion_request", request.id]);
    return { id: request.id, status: decision === "approve" ? "approved" : "rejected" };
  });
  res.json({
    deletion_request: deletionRequest,
    note: deletionRequest.status === "approved" ? "Deletion approved; the listing was removed."
      : "Deletion request rejected and the landlord was notified."
  });
});

router.patch("/properties/:id/status", async (req, res) => {
  const status = String(req.body.status || "");
  if (!["pool", "published", "rented", "unpublished", "rejected"].includes(status)) {
    return fail(400, "Unsupported property status.");
  }
  const property = (await (db.prepare("SELECT id, status, deleted_at FROM properties WHERE id = ?").get(Number(req.params.id))));
  if (!property) return fail(404, "Property not found.");
  if (property.deleted_at) return fail(409, "A deleted property cannot be restored or changed here.");
  if (status === "published" && property.status === "pool") {
    return fail(409, "A property must be published by an approved agent.");
  }
  await withTransaction(async (client) => {
    await client.query("UPDATE public.properties SET status = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2", [status, property.id]);
    await client.query(`
      INSERT INTO public.admin_audit (admin_id, action, entity_type, entity_id)
      VALUES ($1, $2, 'property', $3)
    `, [req.user.id, `set status to ${status}`, property.id]);
  });
  res.json({ property: { id: property.id, status } });
});

router.get("/payments", async (req, res) => {
  const payments = (await (db.prepare(`
    SELECT p.id, p.reference, p.rent_amount, p.commission_amount, p.total_amount, p.status,
           p.commission_status, p.paid_at, p.created_at, prop.title AS property_title,
           tenant.name AS tenant_name, agent.name AS agent_name
    FROM payments p
    JOIN properties prop ON prop.id = p.property_id
    JOIN users tenant ON tenant.id = p.tenant_id
    LEFT JOIN users agent ON agent.id = p.agent_id
    ORDER BY p.created_at DESC, p.id DESC LIMIT 500
  `).all()));
  res.json({ payments });
});

router.patch("/payments/:id/commission", async (req, res) => {
  const payment = (await (db.prepare("SELECT id, status, commission_status FROM payments WHERE id = ?")
    .get(Number(req.params.id))));
  if (!payment) return fail(404, "Payment not found.");
  if (payment.status !== "paid") return fail(409, "Commission can only be marked released after payment succeeds.");
  if (payment.commission_status === "released") return res.json({ payment: { id: payment.id, commission_status: "released" } });
  await withTransaction(async (client) => {
    const update = await client.query(`
      UPDATE public.payments SET commission_status = 'released'
      WHERE id = $1 AND status = 'paid' AND commission_status = 'held'
      RETURNING id
    `, [payment.id]);
    if (!update.rowCount) return;
    await client.query(`
      INSERT INTO public.admin_audit (admin_id, action, entity_type, entity_id)
      VALUES ($1, 'marked commission released in the ledger', 'payment', $2)
    `, [req.user.id, payment.id]);
  });
  res.json({
    payment: { id: payment.id, commission_status: "released" },
    note: "Ledger updated only. No bank transfer was initiated."
  });
});

router.get("/reports", async (req, res) => {
  const reports = (await (db.prepare(`
    SELECT r.id, r.name, r.contact, r.message, r.status, r.created_at,
           r.property_id, p.title AS property_title
    FROM reports r LEFT JOIN properties p ON p.id = r.property_id
    ORDER BY r.created_at DESC, r.id DESC LIMIT 500
  `).all()));
  res.json({ reports });
});

router.patch("/reports/:id/status", async (req, res) => {
  const status = String(req.body.status || "");
  if (!["open", "resolved", "dismissed"].includes(status)) return fail(400, "Unsupported report status.");
  const report = (await (db.prepare("SELECT id FROM reports WHERE id = ?").get(Number(req.params.id))));
  if (!report) return fail(404, "Report not found.");
  await withTransaction(async (client) => {
    await client.query("UPDATE public.reports SET status = $1 WHERE id = $2", [status, report.id]);
    await client.query(`
      INSERT INTO public.admin_audit (admin_id, action, entity_type, entity_id)
      VALUES ($1, $2, 'report', $3)
    `, [req.user.id, `set status to ${status}`, report.id]);
  });
  res.json({ report: { id: report.id, status } });
});

module.exports = router;
