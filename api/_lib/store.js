// Storage for the Vercel deployment of the Restaurant QR Ordering System.
//
// Two backends behind one interface:
//   - Blob backend (production on Vercel): private Vercel Blob objects,
//     read/written with BLOB_READ_WRITE_TOKEN. One small catalog document
//     (settings + tables + menu) and one object per order, so two customers
//     ordering at the same time never clobber each other.
//   - File backend (local dev only, when no Blob token is set): the same
//     layout as JSON files under a data directory.
//
// Layout (same keys in both backends):
//   data/catalog.json                  { settings, tables, menu, nextIds }
//   data/orders/<tableId>/<id>.json    one order, items embedded
//
// The catalog is auto-seeded from data/seed.json the first time it is
// loaded and nothing exists yet, so a fresh deployment comes up as
// "Demo Dhaba" with 5 tables and the 12-dish sample menu. Seeding never
// overwrites existing data.
import { promises as fs } from "node:fs";
import path from "node:path";
import { list as blobList, put as blobPut } from "@vercel/blob";

const CATALOG_KEY = "data/catalog.json";
const ORDERS_PREFIX = "data/orders/";

function orderKey(tableId, orderId) {
  return `data/orders/${tableId}/${orderId}.json`;
}

function defaultSettings() {
  return {
    id: 1,
    name: "My Restaurant",
    tagline: "Scan • Order • Enjoy",
    currency: "₹",
    counterPin: "1234",
    kitchenPin: "0000",
  };
}

// ---------------------------------------------------------------------------
// Blob backend
// ---------------------------------------------------------------------------
function createBlobStore(token, seedPath) {
  const opts = { token };

  async function blobUrlFor(key) {
    const { blobs } = await blobList({ ...opts, prefix: key, limit: 1 });
    const found = blobs.find((b) => b.pathname === key);
    return found ? found.url : null;
  }

  async function blobGet(key) {
    const url = await blobUrlFor(key);
    if (!url) return null;
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Blob read failed (${res.status}) for ${key}`);
    return res.json();
  }

  async function blobPutJson(key, value) {
    await blobPut(key, JSON.stringify(value), {
      ...opts,
      access: "private",
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType: "application/json",
    });
  }

  async function blobListKeys(prefix) {
    const keys = [];
    let cursor;
    do {
      const page = await blobList({ ...opts, prefix, limit: 1000, cursor });
      for (const b of page.blobs) keys.push(b.pathname);
      cursor = page.hasMore ? page.cursor : undefined;
    } while (cursor);
    return keys;
  }

  return {
    kind: "blob",
    async loadCatalog() {
      const doc = await blobGet(CATALOG_KEY);
      if (doc) return doc;
      const seed = JSON.parse(await fs.readFile(seedPath, "utf8"));
      const catalog = {
        settings: seed.settings,
        tables: seed.tables,
        menu: seed.menu,
        nextIds: seed.nextIds,
      };
      await blobPutJson(CATALOG_KEY, catalog);
      return catalog;
    },
    async saveCatalog(catalog) {
      await blobPutJson(CATALOG_KEY, catalog);
    },
    async putOrder(order) {
      await blobPutJson(orderKey(order.tableId, order.id), order);
    },
    async listOrders() {
      const keys = await blobListKeys(ORDERS_PREFIX);
      const orders = [];
      for (const key of keys) {
        const order = await blobGet(key);
        if (order) orders.push(order);
      }
      orders.sort((a, b) => b.id - a.id);
      return orders;
    },
    async listTableOrders(tableId) {
      const keys = await blobListKeys(`${ORDERS_PREFIX}${tableId}/`);
      const orders = [];
      for (const key of keys) {
        const order = await blobGet(key);
        if (order) orders.push(order);
      }
      orders.sort((a, b) => b.id - a.id);
      return orders;
    },
  };
}

// ---------------------------------------------------------------------------
// File backend (local dev only)
// ---------------------------------------------------------------------------
function createFileStore(dataDir, seedPath) {
  const catalogPath = path.join(dataDir, "catalog.json");
  const ordersDir = path.join(dataDir, "orders");

  async function readJson(file) {
    try {
      return JSON.parse(await fs.readFile(file, "utf8"));
    } catch {
      return null;
    }
  }

  async function writeJson(file, value) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}`;
    await fs.writeFile(tmp, JSON.stringify(value, null, 2), "utf8");
    await fs.rename(tmp, file);
  }

  return {
    kind: "file",
    async loadCatalog() {
      const doc = await readJson(catalogPath);
      if (doc) return doc;
      const seed = JSON.parse(await fs.readFile(seedPath, "utf8"));
      const catalog = {
        settings: seed.settings,
        tables: seed.tables,
        menu: seed.menu,
        nextIds: seed.nextIds,
      };
      await writeJson(catalogPath, catalog);
      return catalog;
    },
    async saveCatalog(catalog) {
      await writeJson(catalogPath, catalog);
    },
    async putOrder(order) {
      await writeJson(
        path.join(ordersDir, String(order.tableId), `${order.id}.json`),
        order,
      );
    },
    async listOrders() {
      const orders = [];
      try {
        for (const tableDir of await fs.readdir(ordersDir)) {
          const dir = path.join(ordersDir, tableDir);
          for (const file of await fs.readdir(dir)) {
            if (!file.endsWith(".json")) continue;
            const order = await readJson(path.join(dir, file));
            if (order) orders.push(order);
          }
        }
      } catch {
        // No orders yet.
      }
      orders.sort((a, b) => b.id - a.id);
      return orders;
    },
    async listTableOrders(tableId) {
      const orders = [];
      try {
        const dir = path.join(ordersDir, String(tableId));
        for (const file of await fs.readdir(dir)) {
          if (!file.endsWith(".json")) continue;
          const order = await readJson(path.join(dir, file));
          if (order) orders.push(order);
        }
      } catch {
        // No orders for this table yet.
      }
      orders.sort((a, b) => b.id - a.id);
      return orders;
    },
  };
}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------
let seedCache = null;

export async function readSeed(seedPath) {
  if (!seedCache) {
    seedCache = JSON.parse(await fs.readFile(seedPath, "utf8"));
  }
  return seedCache;
}

export function createStore({ seedPath, dataDir }) {
  const token = process.env.BLOB_READ_WRITE_TOKEN;
  if (token) return createBlobStore(token, seedPath);
  return createFileStore(
    dataDir ?? path.join(process.cwd(), "data-live"),
    seedPath,
  );
}

export { defaultSettings };
