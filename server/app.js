"use strict";

require("dotenv").config();

const path = require("node:path");
const express = require("express");
const session = require("express-session");
const helmet = require("helmet");
const { db, dataDir } = require("./db");
const SQLiteSessionStore = require("./session-store");
const { currentUser, requireRole, requireSameOrigin } = require("./middleware");
const publicRoutes = require("./routes/public");
const adminRoutes = require("./routes/admin");

const app = express();
const webRoot = path.resolve(__dirname, "..");
const port = Number(process.env.PORT || 3000);
const sessionSecret = process.env.SESSION_SECRET;

app.set("trust proxy", 1);

if (!sessionSecret || sessionSecret.length < 32) {
  throw new Error("Set SESSION_SECRET to a random value of at least 32 characters.");
}

app.disable("x-powered-by");
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      "img-src": ["'self'", "data:", "blob:", "https:"],
      "frame-src": ["'self'", "https://www.google.com", "https://maps.google.com"],
      "connect-src": ["'self'"]
    }
  }
}));
app.use(express.json({ limit: "100kb" }));
app.use(express.urlencoded({ extended: false, limit: "100kb" }));
app.use(session({
  store: new SQLiteSessionStore(db),
  secret: sessionSecret,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: 1000 * 60 * 60 * 24 * 7
  }
}));

app.get("/api/health", (req, res) => res.json({ status: "ok" }));
app.get("/api/auth/me", (req, res) => res.json({ user: currentUser(req) }));

app.use("/api", requireSameOrigin, publicRoutes);
app.use("/api/admin", requireRole("admin"), adminRoutes);

app.use("/admin", requireRole("admin"), express.static(path.join(webRoot, "admin")));
app.use("/admin", (req, res) => res.sendStatus(404));
app.use("/agent", requireRole("agent"), express.static(path.join(webRoot, "agent")));
app.use("/agent", (req, res) => res.sendStatus(404));
app.use("/landlord", requireRole("landlord"), express.static(path.join(webRoot, "landlord")));
app.use("/landlord", (req, res) => res.sendStatus(404));
app.use("/tenant", requireRole("tenant"), express.static(path.join(webRoot, "tenant")));
app.use("/tenant", (req, res) => res.sendStatus(404));
app.use([
  "/server", "/test", "/node_modules", "/package.json", "/package-lock.json",
  "/.env.example", "/.gitignore", "/README.md"
], (req, res) => res.sendStatus(404));
app.use(express.static(webRoot, { extensions: ["html"] }));

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err.name === "MulterError") {
    return res.status(400).json({ error: err.code === "LIMIT_FILE_SIZE"
      ? "Uploaded files must be no larger than 5 MB."
      : "The uploaded files exceed the allowed limits." });
  }
  if (err.status && err.status < 500) return res.status(err.status).json({ error: err.message });
  console.error(err);
  res.status(500).json({ error: "The server could not complete the request." });
});

if (require.main === module) {
  app.listen(port, () => {
    console.log(`Kofa is running at http://localhost:${port}`);
    console.log(`SQLite database: ${path.join(dataDir, "kofa.sqlite")}`);
  });
}

module.exports = { app, db };
