"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { sendPasswordResetEmail, smtpSettings } = require("../server/mailer");

test("SMTP settings require complete sender credentials", () => {
  assert.equal(smtpSettings({
    SMTP_HOST: "smtp.example.test",
    SMTP_PORT: "587",
    SMTP_USER: "kofa",
    SMTP_PASSWORD: "",
    SMTP_FROM: "Kofa <no-reply@example.test>"
  }), null);
});

test("password reset email uses the configured sender and link", async () => {
  const previous = {};
  ["SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASSWORD", "SMTP_FROM", "SMTP_SECURE"].forEach((key) => {
    previous[key] = process.env[key];
  });
  Object.assign(process.env, {
    SMTP_HOST: "smtp.example.test",
    SMTP_PORT: "587",
    SMTP_USER: "kofa-user",
    SMTP_PASSWORD: "private-test-value",
    SMTP_FROM: "Kofa <no-reply@example.test>",
    SMTP_SECURE: "false"
  });

  let transportOptions;
  let message;
  try {
    await sendPasswordResetEmail(
      "tenant@example.test",
      "https://kofa.example.test/reset-password.html?token=abc&next=home",
      (options) => {
        transportOptions = options;
        return { sendMail: async (value) => { message = value; } };
      }
    );
  } finally {
    Object.keys(previous).forEach((key) => {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    });
  }

  assert.equal(transportOptions.host, "smtp.example.test");
  assert.equal(transportOptions.secure, false);
  assert.equal(message.from, "Kofa <no-reply@example.test>");
  assert.equal(message.to, "tenant@example.test");
  assert.match(message.text, /30 minutes/);
  assert.match(message.html, /token=abc&amp;next=home/);
});
