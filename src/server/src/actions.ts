// Actions for the Restaurant QR Ordering System.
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
// Demo PINs ship as Counter 1234 / Kitchen 0000 and are shown on the login
// screen; the owner can change both from the dashboard.

import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { asc, desc, eq, inArray } from "drizzle-orm";
import * as schema from "./schema";

const okResponse = z.object({ ok: z.literal(true) });
const tokenField = z.string().trim().min(1).max(80);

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

const orderShape = z.object({
  id: z.number(),
  tableId: z.number(),
  tableLabel: z.string(),
  customerName: z.string(),
  note: z.string(),
  status: z.enum(schema.ORDER_STATUSES),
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
type OrderShape = z.infer<typeof orderShape>;

type SettingsRow = typeof schema.restaurantSettings.$inferSelect;

async function loadSettings(ctx: Ctx): Promise<SettingsRow> {
  const db = ctx.db<typeof schema>();
  const rows = await db.select().from(schema.restaurantSettings).limit(1);
  const existing = rows[0];
  if (existing) return existing;
  const [inserted] = await db
    .insert(schema.restaurantSettings)
    .values({
      name: "My Restaurant",
      tagline: "Scan • Order • Enjoy",
      currency: "₹",
      counterPin: "1234",
      kitchenPin: "0000",
    })
    .returning();
  if (!inserted) throw new Error("Could not initialise restaurant settings.");
  return inserted;
}

function randomToken(length: number): string {
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
  let token = "";
  for (let i = 0; i < length; i += 1) {
    token += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return token;
}

async function sessionRole(ctx: Ctx, token: string): Promise<schema.StaffRole | null> {
  if (!token) return null;
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.staffSessions)
    .where(eq(schema.staffSessions.token, token))
    .limit(1);
  return rows[0]?.role ?? null;
}

async function requireRole(
  ctx: Ctx,
  token: string,
  role: schema.StaffRole,
): Promise<void> {
  const actual = await sessionRole(ctx, token);
  if (actual !== role) {
    throw new Error(
      role === "counter"
        ? "Iske liye Counter login chahiye. Pehle Counter PIN se login karein."
        : "Iske liye Kitchen login chahiye. Pehle Kitchen PIN se login karein.",
    );
  }
}

async function ordersWithItems(ctx: Ctx, limit: number): Promise<OrderShape[]> {
  const db = ctx.db<typeof schema>();
  const orderRows = await db
    .select()
    .from(schema.orders)
    .orderBy(desc(schema.orders.id))
    .limit(limit);
  return attachItems(ctx, orderRows);
}

async function attachItems(
  ctx: Ctx,
  orderRows: (typeof schema.orders.$inferSelect)[],
): Promise<OrderShape[]> {
  const db = ctx.db<typeof schema>();
  const orderIds = orderRows.map((o) => o.id);
  const itemRows = orderIds.length
    ? await db
        .select()
        .from(schema.orderItems)
        .where(inArray(schema.orderItems.orderId, orderIds))
        .orderBy(asc(schema.orderItems.id))
    : [];
  return orderRows.map((o) => ({
    id: o.id,
    tableId: o.tableId,
    tableLabel: o.tableLabel,
    customerName: o.customerName,
    note: o.note,
    status: o.status,
    total: o.total,
    createdAt: o.createdAt.toISOString(),
    updatedAt: o.updatedAt.toISOString(),
    items: itemRows
      .filter((i) => i.orderId === o.id)
      .map((i) => ({ itemName: i.itemName, unitPrice: i.unitPrice, qty: i.qty })),
  }));
}

export const Actions = {
  seedSampleData: defineAction({
    description:
      "One-time sample-data seed the owner asked for: renames the restaurant to 'Demo Dhaba' (only while it still has the untouched default name), adds Table 1 to Table 5 with QR tokens, and a 12-dish sample Indian menu (Starters, Main Course, Breads, Beverages). Runs ONLY when tables and menu are both completely empty, so it never overwrites the owner's own data; every seeded row stays editable and deletable from the dashboard.",
    request: z.object({}),
    response: z.object({ seeded: z.boolean(), tables: z.number(), dishes: z.number() }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const settings = await loadSettings(ctx);
      const [tableRows, menuRows] = await Promise.all([
        db.select({ id: schema.tablesList.id }).from(schema.tablesList),
        db.select({ id: schema.menuItems.id }).from(schema.menuItems),
      ]);
      if (tableRows.length > 0 || menuRows.length > 0) {
        return { seeded: false, tables: tableRows.length, dishes: menuRows.length };
      }
      if (settings.name === "My Restaurant") {
        await db
          .update(schema.restaurantSettings)
          .set({ name: "Demo Dhaba", tagline: "Sample Menu — Test Karne Ke Liye" })
          .where(eq(schema.restaurantSettings.id, settings.id));
      }
      await db.insert(schema.tablesList).values([
        { label: "Table 1", seats: 4, token: randomToken(10) },
        { label: "Table 2", seats: 4, token: randomToken(10) },
        { label: "Table 3", seats: 2, token: randomToken(10) },
        { label: "Table 4", seats: 6, token: randomToken(10) },
        { label: "Table 5", seats: 4, token: randomToken(10) },
      ]);
      const dishes: {
        name: string;
        description: string;
        price: number;
        category: string;
        veg: boolean;
      }[] = [
        { name: "Paneer Tikka", description: "Smoky tandoor-grilled paneer, mint chutney ke saath", price: 220, category: "Starters", veg: true },
        { name: "Veg Pakora", description: "Crispy mixed-veg fritters, imli chutney ke saath", price: 120, category: "Starters", veg: true },
        { name: "Chicken 65", description: "Spicy South-Indian style fried chicken, curry leaves ke saath", price: 260, category: "Starters", veg: false },
        { name: "Butter Chicken", description: "Creamy tomato-makhani gravy mein tender chicken", price: 320, category: "Main Course", veg: false },
        { name: "Paneer Butter Masala", description: "Rich makhani gravy mein soft paneer cubes", price: 260, category: "Main Course", veg: true },
        { name: "Dal Tadka", description: "Ghee-garlic tadka wali yellow dal", price: 180, category: "Main Course", veg: true },
        { name: "Veg Biryani", description: "Dum-style basmati, seasonal sabzi aur raita ke saath", price: 220, category: "Main Course", veg: true },
        { name: "Chicken Biryani", description: "Dum-style basmati, chicken pieces aur mirchi ka salan", price: 280, category: "Main Course", veg: false },
        { name: "Butter Naan", description: "Tandoor-fresh naan, upar makkhan", price: 50, category: "Breads", veg: true },
        { name: "Tandoori Roti", description: "Gehun ki tandoori roti", price: 30, category: "Breads", veg: true },
        { name: "Masala Chai", description: "Adrak-elaichi wali kadak chai", price: 40, category: "Beverages", veg: true },
        { name: "Sweet Lassi", description: "Dahi ki meethi lassi, malai topping ke saath", price: 80, category: "Beverages", veg: true },
      ];
      await db.insert(schema.menuItems).values(
        dishes.map((d, i) => ({
          name: d.name,
          description: d.description,
          price: d.price,
          category: d.category,
          veg: d.veg ? 1 : 0,
          available: 1,
          sortOrder: i,
        })),
      );
      ctx.invalidateQueries();
      return { seeded: true, tables: 5, dishes: dishes.length };
    },
  }),

  login: defineAction({
    description:
      "Logs a staff screen in with its PIN: role 'counter' (owner/counter dashboard) or 'kitchen'. Returns a session token used by all staff actions. Demo PINs: counter 1234, kitchen 0000, until the owner changes them.",
    request: z.object({
      role: z.enum(schema.STAFF_ROLES),
      pin: z.string().trim().min(1).max(12),
    }),
    response: z.object({ token: z.string(), role: z.enum(schema.STAFF_ROLES) }),
    async handler(ctx, args) {
      const settings = await loadSettings(ctx);
      const expected = args.role === "counter" ? settings.counterPin : settings.kitchenPin;
      if (args.pin !== expected) {
        throw new Error("Galat PIN hai. Dobara try karein.");
      }
      const db = ctx.db<typeof schema>();
      const token = randomToken(24);
      await db.insert(schema.staffSessions).values({ token, role: args.role });
      return { token, role: args.role };
    },
  }),

  logout: defineAction({
    description: "Ends a staff session (counter or kitchen) on this screen.",
    request: z.object({ token: tokenField }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      await db.delete(schema.staffSessions).where(eq(schema.staffSessions.token, args.token));
      return { ok: true as const };
    },
  }),

  getState: defineAction({
    description:
      "Returns the live state for the signed-in screen: settings, tables (with QR tokens) and menu for everyone; the order board only when a valid staff session token is passed (customers never receive other tables' orders).",
    request: z.object({ token: z.string().trim().max(80).default("") }),
    response: z.object({
      settings: settingsShape,
      tables: z.array(tableShape),
      menu: z.array(menuItemShape),
      orders: z.array(orderShape),
      role: z.enum(schema.STAFF_ROLES).nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const settings = await loadSettings(ctx);
      const role = await sessionRole(ctx, args.token);
      const [tableRows, menuRows] = await Promise.all([
        db.select().from(schema.tablesList).orderBy(asc(schema.tablesList.id)),
        db
          .select()
          .from(schema.menuItems)
          .orderBy(asc(schema.menuItems.sortOrder), asc(schema.menuItems.id)),
      ]);
      const orderList = role ? await ordersWithItems(ctx, 80) : [];
      return {
        settings: {
          name: settings.name,
          tagline: settings.tagline,
          currency: settings.currency,
        },
        tables: tableRows.map((t) => ({
          id: t.id,
          label: t.label,
          token: t.token,
          seats: t.seats,
        })),
        menu: menuRows.map((m) => ({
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
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const tableRows = await db
        .select()
        .from(schema.tablesList)
        .where(eq(schema.tablesList.token, args.tableToken))
        .limit(1);
      const table = tableRows[0];
      if (!table) return { orders: [] };
      const orderRows = await db
        .select()
        .from(schema.orders)
        .where(eq(schema.orders.tableId, table.id))
        .orderBy(desc(schema.orders.id))
        .limit(5);
      return { orders: await attachItems(ctx, orderRows) };
    },
  }),

  updateSettings: defineAction({
    description: "Counter only: updates the restaurant name, tagline and currency symbol.",
    request: z.object({
      token: tokenField,
      name: z.string().trim().min(1).max(80),
      tagline: z.string().trim().max(120),
      currency: z.string().trim().min(1).max(4),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      await requireRole(ctx, args.token, "counter");
      const db = ctx.db<typeof schema>();
      const settings = await loadSettings(ctx);
      await db
        .update(schema.restaurantSettings)
        .set({ name: args.name, tagline: args.tagline, currency: args.currency })
        .where(eq(schema.restaurantSettings.id, settings.id));
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  changePin: defineAction({
    description:
      "Counter only: changes the counter or kitchen login PIN. Demo defaults are counter 1234 and kitchen 0000.",
    request: z.object({
      token: tokenField,
      target: z.enum(schema.STAFF_ROLES),
      newPin: z.string().trim().min(4).max(12),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      await requireRole(ctx, args.token, "counter");
      const db = ctx.db<typeof schema>();
      const settings = await loadSettings(ctx);
      await db
        .update(schema.restaurantSettings)
        .set(args.target === "counter" ? { counterPin: args.newPin } : { kitchenPin: args.newPin })
        .where(eq(schema.restaurantSettings.id, settings.id));
      ctx.invalidateQueries();
      return { ok: true as const };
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
    async handler(ctx, args) {
      await requireRole(ctx, args.token, "counter");
      const db = ctx.db<typeof schema>();
      const [inserted] = await db
        .insert(schema.tablesList)
        .values({ label: args.label, seats: args.seats, token: randomToken(10) })
        .returning();
      if (!inserted) throw new Error("Could not add the table.");
      ctx.invalidateQueries();
      return { id: inserted.id, tableToken: inserted.token };
    },
  }),

  updateTable: defineAction({
    description: "Counter only: renames a table or changes its seat count; its QR code stays the same.",
    request: z.object({
      token: tokenField,
      id: z.number().int().positive(),
      label: z.string().trim().min(1).max(40),
      seats: z.number().int().min(1).max(30),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      await requireRole(ctx, args.token, "counter");
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.tablesList)
        .set({ label: args.label, seats: args.seats })
        .where(eq(schema.tablesList.id, args.id));
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  deleteTable: defineAction({
    description: "Counter only: removes a table and its QR code. Past orders keep their table label.",
    request: z.object({ token: tokenField, id: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      await requireRole(ctx, args.token, "counter");
      const db = ctx.db<typeof schema>();
      await db.delete(schema.tablesList).where(eq(schema.tablesList.id, args.id));
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  addMenuItem: defineAction({
    description: "Counter only: adds a dish to the menu with price, category and veg/non-veg flag.",
    request: z.object({
      token: tokenField,
      name: z.string().trim().min(1).max(80),
      description: z.string().trim().max(200),
      price: z.number().int().min(0).max(100000),
      category: z.string().trim().min(1).max(40),
      veg: z.boolean(),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      await requireRole(ctx, args.token, "counter");
      const db = ctx.db<typeof schema>();
      const existing = await db.select({ id: schema.menuItems.id }).from(schema.menuItems);
      const [inserted] = await db
        .insert(schema.menuItems)
        .values({
          name: args.name,
          description: args.description,
          price: args.price,
          category: args.category,
          veg: args.veg ? 1 : 0,
          available: 1,
          sortOrder: existing.length,
        })
        .returning();
      if (!inserted) throw new Error("Could not add the dish.");
      ctx.invalidateQueries();
      return { id: inserted.id };
    },
  }),

  updateMenuItem: defineAction({
    description: "Counter only: edits a dish — name, description, price, category, veg flag or availability.",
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
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      await requireRole(ctx, args.token, "counter");
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.menuItems)
        .set({
          name: args.name,
          description: args.description,
          price: args.price,
          category: args.category,
          veg: args.veg ? 1 : 0,
          available: args.available ? 1 : 0,
        })
        .where(eq(schema.menuItems.id, args.id));
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  deleteMenuItem: defineAction({
    description: "Counter only: removes a dish from the menu. Orders already placed keep their item snapshot.",
    request: z.object({ token: tokenField, id: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      await requireRole(ctx, args.token, "counter");
      const db = ctx.db<typeof schema>();
      await db.delete(schema.menuItems).where(eq(schema.menuItems.id, args.id));
      ctx.invalidateQueries();
      return { ok: true as const };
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
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const tableRows = await db
        .select()
        .from(schema.tablesList)
        .where(eq(schema.tablesList.token, args.tableToken))
        .limit(1);
      const table = tableRows[0];
      if (!table) throw new Error("This table QR is not valid anymore. Please ask the staff.");
      const ids = args.items.map((i) => i.menuItemId);
      const menuRows = await db
        .select()
        .from(schema.menuItems)
        .where(inArray(schema.menuItems.id, ids));
      const lines: { itemName: string; unitPrice: number; qty: number }[] = [];
      let total = 0;
      for (const wanted of args.items) {
        const dish = menuRows.find((m) => m.id === wanted.menuItemId);
        if (!dish) throw new Error("One of the dishes is no longer on the menu.");
        if (dish.available !== 1) throw new Error(`${dish.name} is not available right now.`);
        lines.push({ itemName: dish.name, unitPrice: dish.price, qty: wanted.qty });
        total += dish.price * wanted.qty;
      }
      const now = new Date();
      const [order] = await db
        .insert(schema.orders)
        .values({
          tableId: table.id,
          tableLabel: table.label,
          customerName: args.customerName,
          note: args.note,
          status: "placed",
          total,
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      if (!order) throw new Error("Could not place the order.");
      await db.insert(schema.orderItems).values(lines.map((l) => ({ orderId: order.id, ...l })));
      ctx.invalidateQueries();
      return { orderId: order.id };
    },
  }),

  setOrderStatus: defineAction({
    description:
      "Moves an order one step with role + transition checks. Counter: approve (placed->approved), reject, cancel, serve (ready->served). Kitchen: accept (approved->cooking, shows Pending on both screens), mark ready (cooking->ready, shows Ready on both).",
    request: z.object({
      token: tokenField,
      orderId: z.number().int().positive(),
      next: z.enum(schema.ORDER_STATUSES),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const role = await sessionRole(ctx, args.token);
      if (!role) throw new Error("Pehle Counter ya Kitchen login karein.");
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.orders)
        .where(eq(schema.orders.id, args.orderId))
        .limit(1);
      const order = rows[0];
      if (!order) throw new Error("Order not found.");
      const allowedByRole: Record<schema.StaffRole, Record<string, string[]>> = {
        counter: {
          placed: ["approved", "rejected", "cancelled"],
          ready: ["served"],
        },
        kitchen: {
          approved: ["cooking"],
          cooking: ["ready"],
        },
      };
      const nexts = allowedByRole[role][order.status] ?? [];
      if (!nexts.includes(args.next)) {
        throw new Error(
          role === "kitchen"
            ? `Kitchen is step ko nahi kar sakta — order abhi "${order.status}" hai.`
            : `Counter is step ko nahi kar sakta — order abhi "${order.status}" hai.`,
        );
      }
      await db
        .update(schema.orders)
        .set({ status: args.next, updatedAt: new Date() })
        .where(eq(schema.orders.id, args.orderId));
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),
} satisfies ActionsModule;
