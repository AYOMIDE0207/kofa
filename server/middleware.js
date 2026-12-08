"use strict";

const { db } = require("./db");

async function currentUser(req) {
  if (!req.session || !req.session.userId) return null;
  return (await db.prepare(`
    SELECT id, name, email, phone, role, status, is_demo, created_at
    FROM users WHERE id = ?
  `).get(req.session.userId)) || null;
}

function requireAuth(req, res, next) {
  Promise.resolve().then(async () => {
    const user = await currentUser(req);
    if (!user || user.status === "suspended" || user.status === "rejected") {
      return res.status(401).json({ error: "Please log in to continue." });
    }
    req.user = user;
    next();
  }).catch(next);
}

function requireRole(...roles) {
  return function roleGuard(req, res, next) {
    Promise.resolve().then(async () => {
      const user = await currentUser(req);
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

module.exports = { currentUser, requireAuth, requireRole, requireSameOrigin };
