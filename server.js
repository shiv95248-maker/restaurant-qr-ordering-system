// Local dev server for the Vercel package (NOT used on Vercel).
// Serves public/ and routes POST /api/actions to the same handler the
// serverless function uses, backed by local JSON files under ./data-live
// (created on first run from data/seed.json).
//
//   node server.js        ->  http://localhost:3000/
//   PORT=4000 node server.js
import http from "node:http";
import path from "node:path";
import { promises as fs } from "node:fs";
import { fileURLToPath } from "node:url";
import { createStore } from "./api/_lib/store.js";
import { handleAction } from "./api/_lib/handler.js";

const root = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(root, "public");
const seedPath = path.join(root, "data", "seed.json");
const store = createStore({
  seedPath,
  dataDir: path.join(root, "data-live"),
});

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  if (req.method === "POST" && url.pathname === "/api/actions") {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    let body = {};
    try {
      body = JSON.parse(raw);
    } catch {
      body = {};
    }
    const { status, body: out } = await handleAction(store, seedPath, body);
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(out));
    return;
  }
  const file = url.pathname === "/" ? "/index.html" : url.pathname;
  const filePath = path.join(publicDir, decodeURIComponent(file));
  if (!filePath.startsWith(publicDir)) {
    res.writeHead(403);
    res.end();
    return;
  }
  try {
    const data = await fs.readFile(filePath);
    res.writeHead(200, {
      "content-type": MIME[path.extname(filePath)] ?? "application/octet-stream",
    });
    res.end(data);
  } catch {
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("Not found");
  }
});

const port = Number(process.env.PORT ?? 3000);
server.listen(port, () => {
  console.log(
    `Restaurant QR Ordering System (local) at http://localhost:${port}/`,
  );
});
