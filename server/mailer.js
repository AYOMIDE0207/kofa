"use strict";

const nodemailer = require("nodemailer");

function smtpSettings(env = process.env) {
  const port = Number(env.SMTP_PORT);
  if (!env.SMTP_HOST || !Number.isInteger(port) || port < 1 || port > 65535 ||
      !env.SMTP_USER || !env.SMTP_PASSWORD || !env.SMTP_FROM) {
    return null;
  }
  return {
    host: env.SMTP_HOST,
    port,
    secure: env.SMTP_SECURE === "true" || port === 465,
    auth: { user: env.SMTP_USER, pass: env.SMTP_PASSWORD }
  };
}

function escapeHtml(text) {
  return text.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#39;"
  })[character]);
}

async function sendPasswordResetEmail(to, resetUrl, createTransport = nodemailer.createTransport) {
  const settings = smtpSettings();
  if (!settings) {
    const error = new Error("SMTP password recovery is not configured.");
    error.code = "MAIL_NOT_CONFIGURED";
    throw error;
  }
  const transporter = createTransport({
    ...settings,
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 20000
  });
  const safeUrl = escapeHtml(resetUrl);
  await transporter.sendMail({
    from: process.env.SMTP_FROM,
    to,
    subject: "Reset your Kofa password",
    text: `We received a request to reset your Kofa password. Use this link within 30 minutes:\n\n${resetUrl}\n\nIf you did not request this, you can ignore this email.`,
    html: `<p>We received a request to reset your Kofa password.</p><p><a href="${safeUrl}">Reset your password</a></p><p>This link expires in 30 minutes and can only be used once. If you did not request this, you can ignore this email.</p>`
  });
}

module.exports = { sendPasswordResetEmail, smtpSettings };
