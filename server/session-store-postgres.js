"use strict";

const session = require("express-session");
const { query } = require("./postgres");

class PostgresSessionStore extends session.Store {
  get(sid, callback) {
    query(
      "SELECT sess FROM public.sessions WHERE sid = $1 AND expires_at > $2",
      [sid, Date.now()]
    ).then((result) => {
      if (!result.rows.length) return callback(null, null);
      const value = result.rows[0].sess;
      callback(null, typeof value === "string" ? JSON.parse(value) : value);
    }).catch(callback);
  }

  set(sid, sess, callback) {
    const expiresAt = sess.cookie && sess.cookie.expires
      ? new Date(sess.cookie.expires).getTime()
      : Date.now() + (sess.cookie && sess.cookie.maxAge || 86400000);
    query(
      `INSERT INTO public.sessions (sid, sess, expires_at)
       VALUES ($1, $2, $3)
       ON CONFLICT (sid) DO UPDATE
       SET sess = EXCLUDED.sess, expires_at = EXCLUDED.expires_at`,
      [sid, JSON.stringify(sess), expiresAt]
    ).then(() => callback && callback(null)).catch((error) => callback && callback(error));
  }

  touch(sid, sess, callback) {
    const expiresAt = sess.cookie && sess.cookie.expires
      ? new Date(sess.cookie.expires).getTime()
      : Date.now() + (sess.cookie && sess.cookie.maxAge || 86400000);
    query(
      "UPDATE public.sessions SET expires_at = $1 WHERE sid = $2",
      [expiresAt, sid]
    ).then(() => callback && callback(null)).catch((error) => callback && callback(error));
  }

  destroy(sid, callback) {
    query("DELETE FROM public.sessions WHERE sid = $1", [sid])
      .then(() => callback && callback(null))
      .catch((error) => callback && callback(error));
  }

  clear(callback) {
    query("DELETE FROM public.sessions")
      .then(() => callback && callback(null))
      .catch((error) => callback && callback(error));
  }
}

module.exports = PostgresSessionStore;
