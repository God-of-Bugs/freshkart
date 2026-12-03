import { integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const products = sqliteTable("products", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  brand: text("brand").notNull().default("FreshKart"),
  description: text("description").notNull().default(""),
  category: text("category").notNull(),
  price: integer("price").notNull(),
  mrp: integer("mrp").notNull(),
  unit: text("unit").notNull(),
  stock: integer("stock").notNull().default(50),
  rating: real("rating").notNull().default(4.5),
  imageSlug: text("image_slug").notNull().default(""),
  isVeg: integer("is_veg").notNull().default(1),
  featured: integer("featured").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

export const users = sqliteTable("users", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  passwordHash: text("password_hash").notNull().default(""),
  phone: text("phone").notNull().default(""),
  address: text("address").notNull().default(""),
  city: text("city").notNull().default(""),
  // Pan-India delivery location (2026-12-03): the state the customer picked
  // and their 6-digit pincode. `city` keeps the resolved state store city
  // (e.g. "Ranchi" for Jharkhand) that stock is resolved from.
  state: text("state").notNull().default(""),
  pincode: text("pincode").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

export const cartItems = sqliteTable("cart_items", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userKey: text("user_key").notNull(),
  productId: integer("product_id").notNull(),
  qty: integer("qty").notNull().default(1),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

export const wishlistItems = sqliteTable("wishlist_items", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userKey: text("user_key").notNull(),
  productId: integer("product_id").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

export const orders = sqliteTable("orders", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userKey: text("user_key").notNull(),
  customerName: text("customer_name").notNull(),
  phone: text("phone").notNull(),
  address: text("address").notNull(),
  paymentMethod: text("payment_method").notNull().default("COD"),
  paymentStatus: text("payment_status", { enum: ["Paid", "Pay on Delivery", "Pending", "Failed"] }).notNull().default("Pending"),
  paymentRef: text("payment_ref").notNull().default(""),
  // 10–15 minute delivery (2026-12-03): every order is fulfilled from the
  // customer's own state store, so there is a single slot — delivery in
  // 10–15 minutes. NOTE: this drizzle default only applies to rows
  // inserted without a slot; placeOrder always passes the slot
  // explicitly. The live table's column default is still the old
  // "Today, 6–8 PM" (SQLite cannot ALTER a column default, and a table
  // rebuild for a cosmetic default is not worth the risk) — it never
  // fires in practice.
  slot: text("slot").notNull().default("Delivery in 10–15 minutes"),
  total: integer("total").notNull(),
  status: text("status", { enum: ["Placed", "Packed", "Out for Delivery", "Delivered", "Cancelled"] }).notNull().default("Placed"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

export const stores = sqliteTable("stores", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  area: text("area").notNull().default(""),
  city: text("city").notNull().default(""),
  address: text("address").notNull().default(""),
  lat: real("lat").notNull().default(0),
  lng: real("lng").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

// Tracker-ready per-store availability: one row per product per store.
// `status` is maintained from `qty` (out_of_stock / low_stock / in_stock) so a
// future live tracker can read or stream these rows directly.
export const storeStock = sqliteTable("store_stock", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  productId: integer("product_id").notNull(),
  storeId: integer("store_id").notNull(),
  qty: integer("qty").notNull().default(0),
  status: text("status", { enum: ["in_stock", "low_stock", "out_of_stock"] }).notNull().default("out_of_stock"),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

export const orderItems = sqliteTable("order_items", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  orderId: integer("order_id").notNull(),
  productId: integer("product_id").notNull(),
  name: text("name").notNull(),
  price: integer("price").notNull(),
  qty: integer("qty").notNull(),
  unit: text("unit").notNull().default(""),
});

// One-time login codes. Only a hash of the code is stored, with an expiry and
// an attempt counter; a code is invalidated after successful verification.
export const otpCodes = sqliteTable("otp_codes", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  email: text("email").notNull(),
  codeHash: text("code_hash").notNull(),
  name: text("name").notNull().default(""),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  attempts: integer("attempts").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

// Payment attempts processed through the checkout payment step. `reference`
// is the transaction id shown to the customer; `detail` stores only a safe
// descriptor (card last 4 digits or the UPI id) — never full card data.
export const payments = sqliteTable("payments", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userKey: text("user_key").notNull().default(""),
  method: text("method", { enum: ["UPI", "Card"] }).notNull(),
  amount: integer("amount").notNull(),
  status: text("status", { enum: ["success", "failed"] }).notNull().default("success"),
  reference: text("reference").notNull(),
  detail: text("detail").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

// --- Backend security fix (2026-12-01): server-side sessions, admin auth,
// OTP rate limits. See server/src/auth.ts. ---

// Server-issued bearer tokens. One row per customer session (guest or
// signed-in). Only the SHA-256 hash is stored, never the raw token.
export const sessions = sqliteTable("sessions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  tokenHash: text("token_hash").notNull().unique(),
  userId: integer("user_id"),
  guestKey: text("guest_key").notNull().default(""),
  kind: text("kind", { enum: ["guest", "user"] }).notNull().default("guest"),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

// Bearer tokens issued by adminLogin (env credentials). 12-hour expiry.
export const adminSessions = sqliteTable("admin_sessions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  tokenHash: text("token_hash").notNull().unique(),
  email: text("email").notNull(),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

// Rate-limit log for requestOtp (3 codes/hour per email).
export const otpRequests = sqliteTable("otp_requests", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  email: text("email").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

// Tiny key/value store. Holds `otp_hmac_secret` — the per-database HMAC
// secret for OTP hashes (created once on first use when OTP_HMAC_SECRET
// env is unset).
export const appMeta = sqliteTable("app_meta", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});
