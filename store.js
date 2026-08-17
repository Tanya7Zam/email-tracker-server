/**
 * Tiny JSON-file-backed store. All writes go through a single in-process
 * promise chain so concurrent requests don't clobber each other's writes.
 * Not built for high concurrency — fine for one person's outgoing email.
 */

const fs = require("fs/promises");
const path = require("path");

const DB_PATH = path.join(__dirname, "db.json");

let writeQueue = Promise.resolve();

async function readDb() {
  try {
    const raw = await fs.readFile(DB_PATH, "utf8");
    return JSON.parse(raw);
  } catch (err) {
    if (err.code === "ENOENT") {
      return { emails: [], opens: [] };
    }
    throw err;
  }
}

async function writeDb(data) {
  const tmpPath = `${DB_PATH}.tmp`;
  await fs.writeFile(tmpPath, JSON.stringify(data, null, 2));
  await fs.rename(tmpPath, DB_PATH);
}

// Runs `fn(db)` exclusively, persists the result of mutating `db`, and
// returns whatever `fn` returns.
function withDb(fn) {
  const result = writeQueue.then(async () => {
    const db = await readDb();
    const ret = await fn(db);
    await writeDb(db);
    return ret;
  });
  // Keep the queue alive even if this particular write fails.
  writeQueue = result.catch(() => {});
  return result;
}

async function addEmail(email) {
  return withDb((db) => {
    const idx = db.emails.findIndex((e) => e.id === email.id);
    if (idx >= 0) {
      // Upsert: keep the original created_at (first time we saw this id),
      // but let later calls (e.g. at Send time) fill in subject/recipient.
      db.emails[idx] = {
        ...db.emails[idx],
        subject: email.subject || db.emails[idx].subject,
        recipient: email.recipient || db.emails[idx].recipient,
      };
    } else {
      db.emails.push(email);
    }
  });
}

async function logOpen(emailId, open) {
  return withDb((db) => {
    // Log the open regardless of whether the email row exists yet — the
    // "register" call and the pixel hit race each other, and we'd rather
    // not silently drop a real open. Unmatched opens just won't show up
    // in listEmailsWithStats (which is keyed off known emails).
    db.opens.push({ email_id: emailId, ...open });
  });
}

async function listEmailsWithStats() {
  const db = await readDb();
  const opensByEmail = new Map();
  for (const o of db.opens) {
    const list = opensByEmail.get(o.email_id) || [];
    list.push(o.opened_at);
    opensByEmail.set(o.email_id, list);
  }

  return [...db.emails]
    .sort((a, b) => (a.created_at < b.created_at ? 1 : -1))
    .slice(0, 200)
    .map((e) => {
      const opens = opensByEmail.get(e.id) || [];
      return {
        id: e.id,
        subject: e.subject,
        recipient: e.recipient,
        created_at: e.created_at,
        open_count: opens.length,
        last_opened_at: opens.length ? opens.sort().at(-1) : null,
      };
    });
}

module.exports = { addEmail, logOpen, listEmailsWithStats };
