/**
 * Email Open Tracker — minimal backend
 * ------------------------------------
 * Serves a 1x1 transparent GIF ("tracking pixel"). When a recipient's mail
 * client loads the image (because they opened the email), we log the event.
 *
 * Endpoints:
 *   GET  /pixel/:id.gif   -> public, logs an "open" and returns the pixel
 *   POST /api/register    -> auth required, registers/updates a tracked email
 *   GET  /api/emails      -> auth required, lists tracked emails + open stats
 *   GET  /                -> health check
 *
 * Auth: a single shared secret (API_KEY env var). The Chrome extension sends
 * it in the `x-api-key` header. This is intentionally simple — it's meant
 * for a single user tracking their own outgoing mail, not a multi-tenant SaaS.
 *
 * Storage: a single JSON file on disk (db.json), guarded by an in-process
 * write queue. No native/compiled dependencies, so it deploys anywhere
 * plain Node.js runs. Fine for personal-scale traffic (hundreds/thousands
 * of tracked emails). If you outgrow it, swap `store.js` for a real DB.
 */

const express = require("express");
const cors = require("cors");
const crypto = require("crypto");
const store = require("./store");

const PORT = process.env.PORT || 3000;
const API_KEY = process.env.API_KEY || "change-me";

const app = express();
app.use(cors());
app.use(express.json());

// 1x1 transparent GIF, base64-decoded once at startup.
const PIXEL = Buffer.from(
  "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBTAA7",
  "base64"
);

function requireApiKey(req, res, next) {
  const key = req.header("x-api-key");
  if (key !== API_KEY) {
    return res.status(401).json({ error: "invalid or missing x-api-key" });
  }
  next();
}

// --- Public: the tracking pixel itself ---
app.get("/pixel/:id.gif", async (req, res) => {
  const { id } = req.params;

  try {
    await store.logOpen(id, {
      opened_at: new Date().toISOString(),
      ip: req.ip,
      user_agent: req.header("user-agent") || "",
    });
  } catch (err) {
    console.error("Failed to log open:", err);
  }

  res.set({
    "Content-Type": "image/gif",
    "Cache-Control": "no-store, no-cache, must-revalidate, private",
    Pragma: "no-cache",
    Expires: "0",
  });
  res.send(PIXEL);
});

// --- Register (or update) a tracked email ---
// The extension calls this twice per email: once when the compose window
// opens (so the pixel is valid even for keyboard-shortcut sends), and once
// more with final subject/recipient right when the user hits Send. Passing
// the same `id` both times makes this an upsert.
app.post("/api/register", requireApiKey, async (req, res) => {
  const { id: clientId, subject, recipient } = req.body || {};
  const id = clientId || crypto.randomUUID();

  await store.addEmail({
    id,
    subject: subject || "",
    recipient: recipient || "",
    created_at: new Date().toISOString(),
  });

  res.json({ id });
});

// --- List tracked emails with open stats ---
app.get("/api/emails", requireApiKey, async (req, res) => {
  const rows = await store.listEmailsWithStats();
  res.json(rows);
});

app.get("/", (req, res) => {
  res.json({ status: "ok", service: "email-tracker" });
});

app.listen(PORT, () => {
  console.log(`Email tracker server listening on port ${PORT}`);
  if (API_KEY === "change-me") {
    console.warn(
      "WARNING: API_KEY is not set. Set the API_KEY env var before deploying."
    );
  }
});
