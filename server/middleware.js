"use strict";

const { query } = require("./postgres");

async function currentUser(req) {
  if (!req.session || !req.session.userId) return null;
  const result = await query(`
    SELECT id, name, email, phone, role, status, is_demo, created_at,
           CASE WHEN id_document IS NULL THEN FALSE ELSE TRUE END AS has_id_document
    FROM public.users WHERE id = $1
  `, [req.session.userId]);
  return result.rows[0] || null;
}

function requireAgentWorkspace(req, res, next) {
  currentUser(req).then((user) => {
    if (!user) return res.redirect("/login.html");
    if (user.status === "suspended" || user.status === "rejected") {
      return res.status(403).json({ error: "This account cannot access the platform." });
    }
    if (user.role !== "agent") {
      const workspace = {
        tenant: "/tenant/index.html",
        landlord: "/landlord/index.html",
        admin: "/admin/index.html"
      }[user.role];
      if (workspace) return res.redirect(workspace);
      return res.status(403).json({ error: "You do not have permission to access this area." });
    }
    if (user.status !== "active" && user.status !== "pending") {
      return res.status(403).json({ error: "Your account is awaiting approval." });
    }
    req.user = user;
    next();
  }).catch(next);
}

function requireAgentReadAccess(req, res, next) {
  currentUser(req).then((user) => {
    if (!user) {
      return res.status(401).json({ error: "Please log in to continue." });
    }
    if (user.status === "suspended" || user.status === "rejected") {
      return res.status(403).json({ error: "This account cannot access the platform." });
    }
    if (user.role !== "agent") {
      return res.status(403).json({ error: "Only agents can access this workspace." });
    }
    if (user.status !== "active" && user.status !== "pending") {
      return res.status(403).json({ error: "Your account is awaiting approval." });
    }
    req.user = user;
    next();
  }).catch(next);
}

function requireAgentPublishAccess(req, res, next) {
  currentUser(req).then((user) => {
    if (!user) {
      return res.status(401).json({ error: "Please log in to continue." });
    }
    if (user.status === "suspended" || user.status === "rejected") {
      return res.status(403).json({ error: "This account cannot access the platform." });
    }
    if (user.role !== "agent") {
      return res.status(403).json({ error: "Only agents can publish property listings." });
    }
    if (user.status === "pending") {
      return res.status(403).json({
        error: "Complete your agent verification before publishing.",
        code: "AGENT_VERIFICATION_REQUIRED"
      });
    }
    if (user.status !== "active") {
      return res.status(403).json({ error: "Your account is awaiting approval." });
    }
    req.user = user;
    next();
  }).catch(next);
}

function requireAgentVerification(req, res, next) {
  currentUser(req).then((user) => {
    if (!user || user.status === "suspended" || user.status === "rejected") {
      return res.status(401).json({ error: "Please log in to continue." });
    }
    if (user.role !== "agent") {
      return res.status(403).json({ error: "Only agents can submit identity documents." });
    }
    if (user.status !== "pending") {
      return res.status(409).json({ error: "Your agent account is already verified." });
    }
    req.user = user;
    next();
  }).catch(next);
}

function requireAuth(req, res, next) {
  currentUser(req).then((user) => {
  if (!user || user.status === "suspended" || user.status === "rejected") {
    return res.status(401).json({ error: "Please log in to continue." });
  }
  req.user = user;
  next();
  }).catch(next);
}

function requireRole(...roles) {
  return function roleGuard(req, res, next) {
    currentUser(req).then((user) => {
    if (!user) {
      if (req.path.endsWith(".html")) return res.redirect("/login.html");
      return res.status(401).json({ error: "Please log in to continue." });
    }
    if (user.status === "suspended" || user.status === "rejected") {
      return res.status(403).json({ error: "This account cannot access the platform." });
    }
    if (!roles.includes(user.role)) {
      const workspace = {
        tenant: "/tenant/index.html",
        landlord: "/landlord/index.html",
        agent: "/agent/index.html",
        admin: "/admin/index.html"
      }[user.role];
      if (workspace && req.path.endsWith(".html")) return res.redirect(workspace);
      return res.status(403).json({ error: "You do not have permission to access this area." });
    }
    if (user.status !== "active") {
      return res.status(403).json({ error: "Your account is awaiting approval." });
    }
    req.user = user;
    next();
    }).catch(next);
  };
}

function requireSameOrigin(req, res, next) {
  const origin = req.get("origin");
  if (origin && origin !== `${req.protocol}://${req.get("host")}`) {
    return res.status(403).json({ error: "Request origin was not accepted." });
  }
  next();
}

module.exports = {
  currentUser,
  requireAgentPublishAccess,
  requireAgentReadAccess,
  requireAgentVerification,
  requireAgentWorkspace,
  requireAuth,
  requireRole,
  requireSameOrigin
};
