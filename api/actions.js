// Vercel serverless handler: POST /api/actions {action, args} -> {data}.
// All app state lives in the private Vercel Blob store (see ./_lib/store.js);
// staff sessions are HMAC-signed tokens (see ./_lib/session.js).
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createStore } from "./_lib/store.js";
import { handleAction } from "./_lib/handler.js";

const seedPath = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "data",
  "seed.json",
);

const store = createStore({ seedPath });

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.status(405).json({ error: "Method not allowed" });
    return;
  }
  let body = req.body;
  if (typeof body === "string") {
    try {
      body = JSON.parse(body);
    } catch {
      body = {};
    }
  }
  const { status, body: out } = await handleAction(store, seedPath, body ?? {});
  res.status(status).json(out);
}
