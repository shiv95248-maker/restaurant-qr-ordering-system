// Actions for the Restaurant QR Ordering System — Vercel deployment.
//
// Faithful port of the Muse artifact's `server/src/actions.ts`: same 15
// actions, same request/response shapes, same validation, same role and
// status-transition rules, same Hindi error messages. Only the data layer
// differs: Drizzle/SQLite is replaced by the Blob/file store in
// `./store.js` (catalog document + one object per order), and staff
// sessions are HMAC tokens (`./session.js`) instead of database rows.
//
// Access model (one app, three screens):
//   Customer — no login. Scanning a table QR opens that table's menu; the
//     table token in the QR is the only credential a customer needs.
//   Counter / Owner — PIN login (role "counter"). Sees new orders, approves
//     or rejects them, serves ready orders, and owns the dashboard: tables,
//     QR codes, menu editing, settings and staff PINs.
//   Kitchen — separate PIN login (role "kitchen"). Sees ONLY orders:
//     accepts approved orders (status becomes "cooking" — Pending on both
//     counter and kitchen), then marks them ready ("Ready" on both).
//
// Demo PINs: Counter 1234 / Kitchen 0000, until the owner changes them.
// A fresh deployment auto-seeds "Demo Dhaba" (5 tables, 12-dish menu)
// from data/seed.json the first time the catalog is loaded.
import { z } from "zod";
import { createSessionToken, verifySessionToken } from "./session.js";
import { defaultSettings } from "./store.js";

const defineAction = (def) => def;

const okResponse = z.object({ ok: z.literal(true) });
const tokenField = z.string().trim().min(1).max(200);

const settingsShape = z.object({
  name: z.string(),
  tagline: z.string(),
  currency: z.string(),
});

const tableShape = z.object({
  id: z.number(),
  label: z.string(),
  token: z.string(),
  seats: z.number(),
});

const menuItemShape = z.object({
  id: z.number(),
  name: z.string(),
  description: z.string(),
  price: z.number(),
  category: z.string(),
  veg: z.boolean(),
  available: z.boolean(),
});

const ORDER_STATUSES = [
  "placed",
  "approved",
  "cooking",
  "ready",
  "served",
  "rejected",
  "cancelled",
];

const orderShape = z.object({
  id: z.number(),
  tableId: z.number(),
  tableLabel: z.string(),
  customerName: z.string(),
  note: z.string(),
  status: z.enum(ORDER_STATUSES),
  total: z.number(),
  createdAt: z.string(),
  updatedAt: z.string(),
  items: z.array(
    z.object({
      itemName: z.string(),
      unitPrice: z.number(),
      qty: z.number(),
    }),
  ),
});

const STAFF_ROLES = ["counter", "kitchen"];

function randomToken(length) {
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
  let token = "";
  for (let i = 0; i < length; i += 1) {
    token += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return token;
}

function publicOrder(order) {
  return {
    id: order.id,
    tableId: order.tableId,
    tableLabel: order.tableLabel,
    customerName: order.customerName,
    note: order.note,
    status: order.status,
    total: order.total,
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
    items: order.items.map((i) => ({
      itemName: i.itemName,
      unitPrice: i.unitPrice,
      qty: i.qty,
    })),
  };
}

function requireRole(role, expected) {
  if (role !== expected) {
    throw new Error(
      expected === "counter"
        ? "Iske liye Counter login chahiye. Pehle Counter PIN se login karein."
        : "Iske liye Kitchen login chahiye. Pehle Kitchen PIN se login karein.",
    );
  }
}

// The seed bundled with the deployment (data/seed.json) carries the exact
// demo data: "Demo Dhaba", the 5 tables with their live QR tokens, and the
// 12-dish sample menu. The store auto-seeds it on first load; this action
// only re-seeds when the owner has emptied both tables and menu.
async function seedData(store, seed) {
  const catalog = await store.loadCatalog();
  if (catalog.settings.name === "My Restaurant") {
    catalog.settings = {
      ...catalog.settings,
      name: seed.settings.name,
      tagline: seed.settings.tagline,
    };
  }
  catalog.tables = seed.tables.map((t) => ({ ...t }));
  catalog.menu = seed.menu.map((m) => ({ ...m }));
  catalog.nextIds = { ...seed.nextIds };
  await store.saveCatalog(catalog);
  return { tables: catalog.tables.length, dishes: catalog.menu.length };
}

export const Actions = {
  seedSampleData: defineAction({
    description:
      "One-time sample-data seed: renames the restaurant to 'Demo Dhaba' (only while it still has the untouched default name), adds Table 1 to Table 5 with QR tokens, and a 12-dish sample Indian menu. Runs ONLY when tables and menu are both completely empty, so it never overwrites the owner's own data; every seeded row stays editable and deletable from the dashboard.",
    request: z.object({}),
    response: z.object({
      seeded: z.boolean(),
      tables: z.number(),
      dishes: z.number(),
    }),
    async handler(store, _args, seed) {
      const catalog = await store.loadCatalog();
      if (catalog.tables.length > 0 || catalog.menu.length > 0) {
        return {
          seeded: false,
          tables: catalog.tables.length,
          dishes: catalog.menu.length,
        };
      }
      const counts = await seedData(store, seed);
      return { seeded: true, ...counts };
    },
  }),

  login: defineAction({
    description:
      "Logs a staff screen in with its PIN: role 'counter' (owner/counter dashboard) or 'kitchen'. Returns a session token used by all staff actions. Demo PINs: counter 1234, kitchen 0000, until the owner changes them.",
    request: z.object({
      role: z.enum(STAFF_ROLES),
      pin: z.string().trim().min(1).max(12),
    }),
    response: z.object({ token: z.string(), role: z.enum(STAFF_ROLES) }),
    async handler(store, args) {
      const catalog = await store.loadCatalog();
      const expected =
        args.role === "counter"
          ? catalog.settings.counterPin
          : catalog.settings.kitchenPin;
      if (args.pin !== expected) {
        throw new Error("Galat PIN hai. Dobara try karein.");
      }
      return { token: createSessionToken(args.role), role: args.role };
    },
  }),

  logout: defineAction({
    description:
      "Ends a staff session (counter or kitchen) on this screen. Sessions are self-contained signed tokens, so logout is client-side: the screen discards its token.",
    request: z.object({ token: tokenField }),
    response: okResponse,
    async handler() {
      return { ok: true };
    },
  }),

  getState: defineAction({
    description:
      "Returns the live state for the signed-in screen: settings, tables (with QR tokens) and menu for everyone; the order board only when a valid staff session token is passed (customers never receive other tables' orders).",
    request: z.object({ token: z.string().trim().max(200).default("") }),
    response: z.object({
      settings: settingsShape,
      tables: z.array(tableShape),
      menu: z.array(menuItemShape),
      orders: z.array(orderShape),
      role: z.enum(STAFF_ROLES).nullable(),
    }),
    async handler(store, args) {
      const catalog = await store.loadCatalog();
      const role = verifySessionToken(args.token);
      const orderList = role
        ? (await store.listOrders()).slice(0, 80).map(publicOrder)
        : [];
      return {
        settings: {
          name: catalog.settings.name,
          tagline: catalog.settings.tagline,
          currency: catalog.settings.currency,
        },
        tables: catalog.tables.map((t) => ({
          id: t.id,
          label: t.label,
          token: t.token,
          seats: t.seats,
        })),
        menu: [...catalog.menu]
          .sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id)
          .map((m) => ({
            id: m.id,
            name: m.name,
            description: m.description,
            price: m.price,
            category: m.category,
            veg: m.veg === 1,
            available: m.available === 1,
          })),
        orders: orderList,
        role,
      };
    },
  }),

  getTableOrders: defineAction({
    description:
      "Returns the recent orders of ONE table, identified by its QR token, so a customer can track their order status (placed -> approved -> cooking -> ready -> served) without any login.",
    request: z.object({ tableToken: z.string().trim().min(1).max(40) }),
    response: z.object({ orders: z.array(orderShape) }),
    async handler(store, args) {
      const catalog = await store.loadCatalog();
      const table = catalog.tables.find((t) => t.token === args.tableToken);
      if (!table) return { orders: [] };
      const orders = (await store.listTableOrders(table.id))
        .slice(0, 5)
        .map(publicOrder);
      return { orders };
    },
  }),

  updateSettings: defineAction({
    description:
      "Counter only: updates the restaurant name, tagline and currency symbol.",
    request: z.object({
      token: tokenField,
      name: z.string().trim().min(1).max(80),
      tagline: z.string().trim().max(120),
      currency: z.string().trim().min(1).max(4),
    }),
    response: okResponse,
    async handler(store, args) {
      requireRole(verifySessionToken(args.token), "counter");
      const catalog = await store.loadCatalog();
      catalog.settings = {
        ...catalog.settings,
        name: args.name,
        tagline: args.tagline,
        currency: args.currency,
      };
      await store.saveCatalog(catalog);
      return { ok: true };
    },
  }),

  changePin: defineAction({
    description:
      "Counter only: changes the counter or kitchen login PIN. Demo defaults are counter 1234 and kitchen 0000.",
    request: z.object({
      token: tokenField,
      target: z.enum(STAFF_ROLES),
      newPin: z.string().trim().min(4).max(12),
    }),
    response: okResponse,
    async handler(store, args) {
      requireRole(verifySessionToken(args.token), "counter");
      const catalog = await store.loadCatalog();
      if (args.target === "counter") catalog.settings.counterPin = args.newPin;
      else catalog.settings.kitchenPin = args.newPin;
      await store.saveCatalog(catalog);
      return { ok: true };
    },
  }),

  addTable: defineAction({
    description:
      "Counter only: adds a new table and generates its unique QR token immediately, so its QR code can be printed and put on the table.",
    request: z.object({
      token: tokenField,
      label: z.string().trim().min(1).max(40),
      seats: z.number().int().min(1).max(30),
    }),
    response: z.object({ id: z.number(), tableToken: z.string() }),
    async handler(store, args) {
      requireRole(verifySessionToken(args.token), "counter");
      const catalog = await store.loadCatalog();
      const table = {
        id: catalog.nextIds.table++,
        label: args.label,
        seats: args.seats,
        token: randomToken(10),
      };
      catalog.tables.push(table);
      await store.saveCatalog(catalog);
      return { id: table.id, tableToken: table.token };
    },
  }),

  updateTable: defineAction({
    description:
      "Counter only: renames a table or changes its seat count; its QR code stays the same.",
    request: z.object({
      token: tokenField,
      id: z.number().int().positive(),
      label: z.string().trim().min(1).max(40),
      seats: z.number().int().min(1).max(30),
    }),
    response: okResponse,
    async handler(store, args) {
      requireRole(verifySessionToken(args.token), "counter");
      const catalog = await store.loadCatalog();
      const table = catalog.tables.find((t) => t.id === args.id);
      if (!table) throw new Error("Table not found.");
      table.label = args.label;
      table.seats = args.seats;
      await store.saveCatalog(catalog);
      return { ok: true };
    },
  }),

  deleteTable: defineAction({
    description:
      "Counter only: removes a table and its QR code. Past orders keep their table label.",
    request: z.object({ token: tokenField, id: z.number().int().positive() }),
    response: okResponse,
    async handler(store, args) {
      requireRole(verifySessionToken(args.token), "counter");
      const catalog = await store.loadCatalog();
      catalog.tables = catalog.tables.filter((t) => t.id !== args.id);
      await store.saveCatalog(catalog);
      return { ok: true };
    },
  }),

  addMenuItem: defineAction({
    description:
      "Counter only: adds a dish to the menu with price, category and veg/non-veg flag.",
    request: z.object({
      token: tokenField,
      name: z.string().trim().min(1).max(80),
      description: z.string().trim().max(200),
      price: z.number().int().min(0).max(100000),
      category: z.string().trim().min(1).max(40),
      veg: z.boolean(),
    }),
    response: z.object({ id: z.number() }),
    async handler(store, args) {
      requireRole(verifySessionToken(args.token), "counter");
      const catalog = await store.loadCatalog();
      const dish = {
        id: catalog.nextIds.menu++,
        name: args.name,
        description: args.description,
        price: args.price,
        category: args.category,
        veg: args.veg ? 1 : 0,
        available: 1,
        sortOrder: catalog.menu.length,
      };
      catalog.menu.push(dish);
      await store.saveCatalog(catalog);
      return { id: dish.id };
    },
  }),

  updateMenuItem: defineAction({
    description:
      "Counter only: edits a dish — name, description, price, category, veg flag or availability.",
    request: z.object({
      token: tokenField,
      id: z.number().int().positive(),
      name: z.string().trim().min(1).max(80),
      description: z.string().trim().max(200),
      price: z.number().int().min(0).max(100000),
      category: z.string().trim().min(1).max(40),
      veg: z.boolean(),
      available: z.boolean(),
    }),
    response: okResponse,
    async handler(store, args) {
      requireRole(verifySessionToken(args.token), "counter");
      const catalog = await store.loadCatalog();
      const dish = catalog.menu.find((m) => m.id === args.id);
      if (!dish) throw new Error("Dish not found.");
      dish.name = args.name;
      dish.description = args.description;
      dish.price = args.price;
      dish.category = args.category;
      dish.veg = args.veg ? 1 : 0;
      dish.available = args.available ? 1 : 0;
      await store.saveCatalog(catalog);
      return { ok: true };
    },
  }),

  deleteMenuItem: defineAction({
    description:
      "Counter only: removes a dish from the menu. Orders already placed keep their item snapshot.",
    request: z.object({ token: tokenField, id: z.number().int().positive() }),
    response: okResponse,
    async handler(store, args) {
      requireRole(verifySessionToken(args.token), "counter");
      const catalog = await store.loadCatalog();
      catalog.menu = catalog.menu.filter((m) => m.id !== args.id);
      await store.saveCatalog(catalog);
      return { ok: true };
    },
  }),

  placeOrder: defineAction({
    description:
      "Places a customer order from a table (opened by scanning that table's QR; no login). The order lands on the counter as 'placed', waiting for counter approval.",
    request: z.object({
      tableToken: z.string().trim().min(1).max(40),
      customerName: z.string().trim().max(60),
      note: z.string().trim().max(200),
      items: z
        .array(
          z.object({
            menuItemId: z.number().int().positive(),
            qty: z.number().int().min(1).max(50),
          }),
        )
        .min(1)
        .max(40),
    }),
    response: z.object({ orderId: z.number() }),
    async handler(store, args) {
      const catalog = await store.loadCatalog();
      const table = catalog.tables.find((t) => t.token === args.tableToken);
      if (!table) {
        throw new Error("This table QR is not valid anymore. Please ask the staff.");
      }
      const lines = [];
      let total = 0;
      for (const wanted of args.items) {
        const dish = catalog.menu.find((m) => m.id === wanted.menuItemId);
        if (!dish) throw new Error("One of the dishes is no longer on the menu.");
        if (dish.available !== 1) {
          throw new Error(`${dish.name} is not available right now.`);
        }
        lines.push({ itemName: dish.name, unitPrice: dish.price, qty: wanted.qty });
        total += dish.price * wanted.qty;
      }
      const now = new Date().toISOString();
      const order = {
        id: catalog.nextIds.order++,
        tableId: table.id,
        tableLabel: table.label,
        customerName: args.customerName,
        note: args.note,
        status: "placed",
        total,
        createdAt: now,
        updatedAt: now,
        items: lines,
      };
      await store.saveCatalog(catalog);
      await store.putOrder(order);
      return { orderId: order.id };
    },
  }),

  setOrderStatus: defineAction({
    description:
      "Moves an order one step with role + transition checks. Counter: approve (placed->approved), reject, cancel, serve (ready->served). Kitchen: accept (approved->cooking, shows Pending on both screens), mark ready (cooking->ready, shows Ready on both).",
    request: z.object({
      token: tokenField,
      orderId: z.number().int().positive(),
      next: z.enum(ORDER_STATUSES),
    }),
    response: okResponse,
    async handler(store, args) {
      const role = verifySessionToken(args.token);
      if (!role) throw new Error("Pehle Counter ya Kitchen login karein.");
      const orders = await store.listOrders();
      const order = orders.find((o) => o.id === args.orderId);
      if (!order) throw new Error("Order not found.");
      const allowedByRole = {
        counter: {
          placed: ["approved", "rejected", "cancelled"],
          ready: ["served"],
        },
        kitchen: {
          approved: ["cooking"],
          cooking: ["ready"],
        },
      };
      const nexts = (allowedByRole[role][order.status] ?? []);
      if (!nexts.includes(args.next)) {
        throw new Error(
          role === "kitchen"
            ? `Kitchen is step ko nahi kar sakta — order abhi "${order.status}" hai.`
            : `Counter is step ko nahi kar sakta — order abhi "${order.status}" hai.`,
        );
      }
      order.status = args.next;
      order.updatedAt = new Date().toISOString();
      await store.putOrder(order);
      return { ok: true };
    },
  }),
};

export { defaultSettings };
