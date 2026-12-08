"use strict";

const session = require("express-session");
const { pool } = require("./db");

class PostgresSessionStore extends session.Store {
  get(sid, callback) {
    Promise.resolve().then(async () => {
      await pool.query("DELETE FROM sessions WHERE expires_at <= $1", [Date.now()]);
      const result = await pool.query(
        "SELECT sess FROM sessions WHERE sid = $1 AND expires_at > $2",
        [sid, Date.now()]
      );
      return result.rows[0] ? JSON.parse(result.rows[0].sess) : null;
    }).then((value) => callback(null, value)).catch(callback);
  }

  set(sid, sess, callback) {
    const expiresAt = sess.cookie && sess.cookie.expires
      ? new Date(sess.cookie.expires).getTime()
      : Date.now() + (sess.cookie && sess.cookie.maxAge || 86400000);
    pool.query(`
      INSERT INTO sessions (sid, sess, expires_at) VALUES ($1, $2, $3)
      ON CONFLICT (sid) DO UPDATE SET sess = EXCLUDED.sess, expires_at = EXCLUDED.expires_at
    `, [sid, JSON.stringify(sess), expiresAt]).then(() => callback && callback(null)).catch((error) => callback && callback(error));
  }

  touch(sid, sess, callback) {
    const expiresAt = sess.cookie && sess.cookie.expires
      ? new Date(sess.cookie.expires).getTime()
      : Date.now() + (sess.cookie && sess.cookie.maxAge || 86400000);
    pool.query("UPDATE sessions SET expires_at = $1 WHERE sid = $2", [expiresAt, sid])
      .then(() => callback && callback(null)).catch((error) => callback && callback(error));
  }

  destroy(sid, callback) {
    pool.query("DELETE FROM sessions WHERE sid = $1", [sid])
      .then(() => callback && callback(null)).catch((error) => callback && callback(error));
  }
}

module.exports = PostgresSessionStore;
