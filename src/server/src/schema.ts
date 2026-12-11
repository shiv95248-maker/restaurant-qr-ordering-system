import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const restaurantSettings = sqliteTable("restaurant_settings", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  tagline: text("tagline").notNull().default(""),
  currency: text("currency").notNull().default("₹"),
  counterPin: text("counter_pin").notNull().default("1234"),
  kitchenPin: text("kitchen_pin").notNull().default("0000"),
});

export const STAFF_ROLES = ["counter", "kitchen"] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];

export const staffSessions = sqliteTable("staff_sessions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  token: text("token").notNull().unique(),
  role: text("role", { enum: STAFF_ROLES }).notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const tablesList = sqliteTable("tables_list", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  label: text("label").notNull(),
  token: text("token").notNull().unique(),
  seats: integer("seats").notNull().default(4),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const menuItems = sqliteTable("menu_items", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  price: integer("price").notNull(),
  category: text("category").notNull().default("Main"),
  veg: integer("veg").notNull().default(1),
  available: integer("available").notNull().default(1),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const ORDER_STATUSES = [
  "placed",
  "approved",
  "cooking",
  "ready",
  "served",
  "rejected",
  "cancelled",
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const orders = sqliteTable("orders", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  tableId: integer("table_id").notNull(),
  tableLabel: text("table_label").notNull(),
  customerName: text("customer_name").notNull().default(""),
  note: text("note").notNull().default(""),
  status: text("status", { enum: ORDER_STATUSES }).notNull().default("placed"),
  total: integer("total").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const orderItems = sqliteTable("order_items", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  orderId: integer("order_id").notNull(),
  itemName: text("item_name").notNull(),
  unitPrice: integer("unit_price").notNull(),
  qty: integer("qty").notNull(),
});
