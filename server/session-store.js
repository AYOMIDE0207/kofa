"use strict";

const session = require("express-session");

class SQLiteSessionStore extends session.Store {
  constructor(db) {
    super();
    this.getStatement = db.prepare("SELECT sess FROM sessions WHERE sid = ? AND expires_at > ?");
    this.setStatement = db.prepare(`
      INSERT INTO sessions (sid, sess, expires_at) VALUES (?, ?, ?)
      ON CONFLICT(sid) DO UPDATE SET sess = excluded.sess, expires_at = excluded.expires_at
    `);
    this.touchStatement = db.prepare("UPDATE sessions SET expires_at = ? WHERE sid = ?");
    this.destroyStatement = db.prepare("DELETE FROM sessions WHERE sid = ?");
    this.pruneStatement = db.prepare("DELETE FROM sessions WHERE expires_at <= ?");
  }

  get(sid, callback) {
    try {
      this.pruneStatement.run(Date.now());
      const row = this.getStatement.get(sid, Date.now());
      callback(null, row ? JSON.parse(row.sess) : null);
    } catch (error) {
      callback(error);
    }
  }

  set(sid, sess, callback) {
    try {
      const expiresAt = sess.cookie && sess.cookie.expires
        ? new Date(sess.cookie.expires).getTime()
        : Date.now() + (sess.cookie && sess.cookie.maxAge || 86400000);
      this.setStatement.run(sid, JSON.stringify(sess), expiresAt);
      if (callback) callback(null);
    } catch (error) {
      if (callback) callback(error);
    }
  }

  touch(sid, sess, callback) {
    try {
      const expiresAt = sess.cookie && sess.cookie.expires
        ? new Date(sess.cookie.expires).getTime()
        : Date.now() + (sess.cookie && sess.cookie.maxAge || 86400000);
      this.touchStatement.run(expiresAt, sid);
      if (callback) callback(null);
    } catch (error) {
      if (callback) callback(error);
    }
  }

  destroy(sid, callback) {
    try {
      this.destroyStatement.run(sid);
      if (callback) callback(null);
    } catch (error) {
      if (callback) callback(error);
    }
  }
}

module.exports = SQLiteSessionStore;
