"use strict";

const { randomUUID } = require("node:crypto");
const { createClient } = require("@supabase/supabase-js");

const REQUIRED_BUCKETS = ["property-photos", "agent-ids"];
const MIME_EXTENSIONS = Object.freeze({
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "application/pdf": ".pdf"
});
const EXTENSION_MIMES = Object.freeze(Object.fromEntries(
  Object.entries(MIME_EXTENSIONS).map(([mime, extension]) => [extension.slice(1), mime])
));

const supabaseUrl = process.env.SUPABASE_URL;
const secretKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!supabaseUrl || !secretKey) {
  throw new Error("SUPABASE_URL and SUPABASE_SECRET_KEY must be configured for server-side Storage.");
}

let parsedUrl;
try { parsedUrl = new URL(supabaseUrl); } catch {
  throw new Error("SUPABASE_URL must be a valid URL.");
}
if (parsedUrl.protocol !== "https:" && parsedUrl.hostname !== "localhost" && parsedUrl.hostname !== "127.0.0.1") {
  throw new Error("SUPABASE_URL must use HTTPS.");
}

const supabase = createClient(supabaseUrl, secretKey, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
});

function storageError() {
  const error = new Error("Supabase Storage is unavailable.");
  error.status = 503;
  return error;
}

function validObjectName(name, allowPdf = true) {
  const extensions = allowPdf ? "jpg|png|webp|pdf" : "jpg|png|webp";
  return typeof name === "string" && new RegExp(`^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\\.(?:${extensions})$`, "i").test(name);
}

function sniffMime(buffer) {
  if (!Buffer.isBuffer(buffer)) return null;
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "image/png";
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "image/jpeg";
  if (buffer.length >= 12 && buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  if (buffer.length >= 5 && buffer.toString("ascii", 0, 5) === "%PDF-") return "application/pdf";
  return null;
}

function validateUpload(file, kind) {
  const allowed = kind === "identity"
    ? ["image/jpeg", "image/png", "image/webp", "application/pdf"]
    : ["image/jpeg", "image/png", "image/webp"];
  if (!file || !Buffer.isBuffer(file.buffer) || file.buffer.length === 0 ||
      file.buffer.length > 5 * 1024 * 1024 || file.size !== file.buffer.length ||
      !allowed.includes(file.mimetype)) {
    const error = new Error("Uploaded file is invalid or exceeds the 5 MB limit.");
    error.status = 400;
    throw error;
  }
  const detected = sniffMime(file.buffer);
  if (!detected || detected !== file.mimetype) {
    const error = new Error("Uploaded file contents do not match the supported file type.");
    error.status = 400;
    throw error;
  }
  return { contentType: detected, extension: MIME_EXTENSIONS[detected] };
}

async function uploadObject(bucket, file, kind = bucket === "agent-ids" ? "identity" : "image") {
  if (!REQUIRED_BUCKETS.includes(bucket)) throw new Error("Unsupported Storage bucket.");
  const { contentType, extension } = validateUpload(file, kind);
  const objectName = `${randomUUID()}${extension}`;
  let result;
  try {
    result = await supabase.storage.from(bucket).upload(objectName, file.buffer, {
      contentType,
      cacheControl: "3600",
      upsert: false
    });
  } catch {
    throw storageError();
  }
  const { error } = result;
  if (error) throw storageError();
  return objectName;
}

async function downloadObject(bucket, objectName) {
  if (!REQUIRED_BUCKETS.includes(bucket) || !validObjectName(objectName, bucket === "agent-ids")) {
    return null;
  }
  let result;
  try { result = await supabase.storage.from(bucket).download(objectName); } catch { return null; }
  const { data, error } = result;
  if (error || !data) return null;
  try { return Buffer.from(await data.arrayBuffer()); } catch { return null; }
}

async function removeObjects(bucket, objectNames) {
  if (!REQUIRED_BUCKETS.includes(bucket)) return false;
  const names = [...new Set(objectNames.filter((name) => validObjectName(name, bucket === "agent-ids")))];
  if (!names.length) return true;
  try {
    const { error } = await supabase.storage.from(bucket).remove(names);
    return !error;
  } catch {
    return false;
  }
}

async function verifyBuckets() {
  let result;
  try { result = await supabase.storage.listBuckets(); } catch { throw storageError(); }
  const { data, error } = result;
  if (error || !Array.isArray(data)) throw storageError();
  const selected = data.filter((bucket) => REQUIRED_BUCKETS.includes(bucket.name));
  if (REQUIRED_BUCKETS.some((name) => !selected.some((bucket) => bucket.name === name && bucket.public === false))) {
    const failure = new Error("Required private Supabase Storage buckets are missing or public.");
    failure.status = 503;
    throw failure;
  }
  return true;
}

module.exports = {
  REQUIRED_BUCKETS,
  EXTENSION_MIMES,
  downloadObject,
  removeObjects,
  sniffMime,
  uploadObject,
  validateUpload,
  validObjectName,
  verifyBuckets
};
