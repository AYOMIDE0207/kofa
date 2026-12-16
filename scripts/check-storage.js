"use strict";

require("dotenv").config();

const DEVELOPMENT_PROJECT_REF = "wezczlhhzcvthbdyxmwc";
const configuredUrl = process.env.SUPABASE_URL;
if (!configuredUrl) {
  console.error("Storage check failed: SUPABASE_URL is not configured.");
  process.exitCode = 1;
} else {
  let isDevelopmentProject = false;
  try {
    const url = new URL(configuredUrl);
    isDevelopmentProject = url.protocol === "https:" && url.hostname === `${DEVELOPMENT_PROJECT_REF}.supabase.co`;
  } catch {}

  if (!isDevelopmentProject) {
    console.error("Storage check stopped: SUPABASE_URL does not match the verified kofa-development project.");
    process.exitCode = 1;
  } else {
    const { verifyBuckets } = require("../server/storage");
    verifyBuckets().then(() => {
      console.log("kofa-development Storage access verified: both required buckets exist and are private.");
    }).catch(() => {
      console.error("Storage check failed: the required private buckets could not be verified.");
      process.exitCode = 1;
    });
  }
}
