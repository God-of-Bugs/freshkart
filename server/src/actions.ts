import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { privileged } from "@space/privileged";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import * as schema from "./schema";
import {
  adminCredentialsConfigured,
  checkOtpRateLimit,
  createAdminSession,
  createSession,
  generateOtpCode,
  hashOtpCode,
  newGuestKey,
  otpCodeMatches,
  recordOtpRequest,
  registerFailedOtpAttempt,
  requireAdmin,
  requireSession,
  resolveSession,
  revokeAdminSession,
  revokeSession,
  verifyAdminPassword,
} from "./auth";

const availabilityEnum = z.enum(["in_stock", "low_stock", "out_of_stock"]);
type Availability = z.infer<typeof availabilityEnum>;
function productAvailability(stock: number): Availability { return stock <= 0 ? "out_of_stock" : stock <= 30 ? "low_stock" : "in_stock"; }
function storeAvailability(qty: number): Availability { return qty <= 0 ? "out_of_stock" : qty <= 5 ? "low_stock" : "in_stock"; }

const productOut = z.object({
  id: z.number(), name: z.string(), brand: z.string(), description: z.string(),
  category: z.string(), price: z.number(), mrp: z.number(), unit: z.string(),
  stock: z.number(), rating: z.number(), imageSlug: z.string(),
  isVeg: z.boolean(), featured: z.boolean(),
  availability: availabilityEnum,
  // Availability at the store serving the signed-in customer's own city.
  // Null when the customer has not set a city yet.
  localQty: z.number().nullable(), localStoreName: z.string(),
  // State store city serving this customer (e.g. "Ranchi") — shown on the
  // card as "· in Ranchi", like the approved static site. Empty when no
  // location is set.
  localCity: z.string(),
});
type ProductRow = typeof schema.products.$inferSelect;
function toProduct(r: ProductRow, local?: { qty: number; storeName: string; storeCity: string } | null) {
  return {
    id: r.id, name: r.name, brand: r.brand, description: r.description, category: r.category,
    price: r.price, mrp: r.mrp, unit: r.unit, stock: r.stock, rating: r.rating, imageSlug: r.imageSlug,
    isVeg: r.isVeg === 1, featured: r.featured === 1,
    availability: local ? storeAvailability(local.qty) : productAvailability(r.stock),
    localQty: local ? local.qty : null, localStoreName: local?.storeName ?? "",
    localCity: local?.storeCity ?? "",
  };
}

// Pan-India delivery locations (2026-12-03): 24 states, each with its OWN
// store and its OWN stock — no nearest-hub sharing, so an order placed in
// Ranchi is fulfilled from the Ranchi store (10–15 minute delivery). The
// store city is the city of that state's store: "New Delhi" is the store
// city for the Delhi state (the state itself is called Delhi). Pincode
// prefixes are the first TWO digits; they only suggest a state (prefixes
// overlap, e.g. 40 is Maharashtra 40-44 and Goa 40), so the state the
// customer picks is always authoritative. This is the server-side authority
// for the mapping (the client keeps a copy for instant pincode suggestions
// while typing); resolveLocation validates and resolves it.
const STATE_STORES: Array<{ name: string; pinRanges: Array<[number, number]>; storeCity: string }> = [
  { name: "Maharashtra", pinRanges: [[40, 44]], storeCity: "Mumbai" },
  { name: "Karnataka", pinRanges: [[56, 59]], storeCity: "Bengaluru" },
  { name: "Delhi", pinRanges: [[11, 11]], storeCity: "New Delhi" },
  { name: "West Bengal", pinRanges: [[70, 74]], storeCity: "Kolkata" },
  { name: "Tamil Nadu", pinRanges: [[60, 64]], storeCity: "Chennai" },
  { name: "Telangana", pinRanges: [[50, 51]], storeCity: "Hyderabad" },
  { name: "Gujarat", pinRanges: [[36, 39]], storeCity: "Ahmedabad" },
  { name: "Rajasthan", pinRanges: [[30, 34]], storeCity: "Jaipur" },
  { name: "Uttar Pradesh", pinRanges: [[20, 28]], storeCity: "Lucknow" },
  { name: "Madhya Pradesh", pinRanges: [[45, 48]], storeCity: "Bhopal" },
  { name: "Punjab", pinRanges: [[14, 16]], storeCity: "Ludhiana" },
  { name: "Haryana", pinRanges: [[12, 13]], storeCity: "Gurugram" },
  { name: "Kerala", pinRanges: [[67, 69]], storeCity: "Kochi" },
  { name: "Andhra Pradesh", pinRanges: [[52, 53]], storeCity: "Visakhapatnam" },
  { name: "Bihar", pinRanges: [[80, 85]], storeCity: "Patna" },
  { name: "Odisha", pinRanges: [[75, 77]], storeCity: "Bhubaneswar" },
  { name: "Assam", pinRanges: [[78, 78]], storeCity: "Guwahati" },
  { name: "Jharkhand", pinRanges: [[81, 83]], storeCity: "Ranchi" },
  { name: "Chhattisgarh", pinRanges: [[49, 49]], storeCity: "Raipur" },
  { name: "Uttarakhand", pinRanges: [[24, 26]], storeCity: "Dehradun" },
  { name: "Himachal Pradesh", pinRanges: [[17, 17]], storeCity: "Shimla" },
  { name: "Jammu & Kashmir", pinRanges: [[18, 19]], storeCity: "Srinagar" },
  { name: "Goa", pinRanges: [[40, 40]], storeCity: "Panaji" },
  { name: "Tripura", pinRanges: [[79, 79]], storeCity: "Agartala" },
];
function stateInfoByName(name: string) {
  const n = name.trim().toLowerCase();
  if (!n) return null;
  return STATE_STORES.find((s) => s.name.toLowerCase() === n) ?? null;
}
/** 3-digit PIN overrides for prefixes shared by two states (see the
 *  client copy in client/src/location.ts): 403 is Goa, not Maharashtra;
 *  246/248/249/263 is Uttarakhand, not UP; 826-829 and 83x is Jharkhand,
 *  not Bihar — incl. Ranchi 834001. */
const PIN3_OVERRIDES: Record<string, string> = {
  "403": "Goa",
  "246": "Uttarakhand",
  "248": "Uttarakhand",
  "249": "Uttarakhand",
  "263": "Uttarakhand",
  "826": "Jharkhand",
  "827": "Jharkhand",
  "828": "Jharkhand",
  "829": "Jharkhand",
};

/** Suggest a state from a pincode: 3-digit overrides first, then the
 *  first 2-digit range match. Only a suggestion — the dropdown is the
 *  authority. */
function suggestStateForPincode(pin: string): string | null {
  const digits = pin.trim().replace(/\D/g, "");
  if (digits.length < 2) return null;
  if (digits.length >= 3) {
    const override = PIN3_OVERRIDES[digits.slice(0, 3)];
    if (override) return override;
    if (digits.slice(0, 2) === "83") return "Jharkhand";
  }
  const prefix = parseInt(digits.slice(0, 2), 10);
  if (Number.isNaN(prefix)) return null;
  for (const s of STATE_STORES) {
    for (const [lo, hi] of s.pinRanges) {
      if (prefix >= lo && prefix <= hi) return s.name;
    }
  }
  return null;
}

// Finds the store serving a city name (case-insensitive), or null.
// "Delhi" is an alias for the "New Delhi" store (kept for profiles saved
// before per-state stores, when the Delhi state resolved to "Delhi").
function storeForCity<T extends { city: string }>(stores: T[], city: string): T | null {
  const c = city.trim().toLowerCase();
  if (!c) return null;
  const resolved = c === "delhi" ? "new delhi" : c;
  return stores.find((s) => s.city.trim().toLowerCase() === resolved) ?? null;
}

// productId -> qty at one specific store
async function localStockMap(ctx: Ctx, storeId: number): Promise<Map<number, number>> {
  const db = ctx.db<typeof schema>();
  const rows = await db.select().from(schema.storeStock).where(eq(schema.storeStock.storeId, storeId));
  return new Map(rows.map((r) => [r.productId, r.qty]));
}

// The store's own fulfilment locations — one store per state (24).
// Coordinates are approximate city centroids kept for the future
// availability tracker (not live tracking yet). The first 4 stores are
// the original hub stores, unchanged: they are now the Maharashtra,
// Karnataka, Delhi and West Bengal state stores. Punjab's store is in
// Ludhiana (Chandigarh is the shared capital of Punjab and Haryana, so a
// single city there would be ambiguous between the two states).
const STORES: Array<{ name: string; area: string; city: string; address: string; lat: number; lng: number }> = [
  { name: "FreshKart Mega Store", area: "Andheri West", city: "Mumbai", address: "Linking Road, Andheri West, Mumbai 400053", lat: 19.1364, lng: 72.8296 },
  { name: "FreshKart City Center", area: "Koramangala", city: "Bengaluru", address: "80 Feet Road, Koramangala, Bengaluru 560034", lat: 12.9352, lng: 77.6245 },
  { name: "FreshKart Green Park", area: "Green Park", city: "New Delhi", address: "Green Park Main Market, New Delhi 110016", lat: 28.5679, lng: 77.2095 },
  { name: "FreshKart Lake Town", area: "Salt Lake", city: "Kolkata", address: "Sector V, Salt Lake, Kolkata 700091", lat: 22.58, lng: 88.42 },
  { name: "FreshKart Chennai", area: "T. Nagar", city: "Chennai", address: "Usman Road, T. Nagar, Chennai 600017", lat: 13.0827, lng: 80.2707 },
  { name: "FreshKart Hyderabad", area: "Banjara Hills", city: "Hyderabad", address: "Road No. 12, Banjara Hills, Hyderabad 500034", lat: 17.385, lng: 78.4867 },
  { name: "FreshKart Ahmedabad", area: "Satellite", city: "Ahmedabad", address: "Satellite Road, Ahmedabad 380015", lat: 23.0225, lng: 72.5714 },
  { name: "FreshKart Jaipur", area: "Malviya Nagar", city: "Jaipur", address: "Malviya Nagar, Jaipur 302017", lat: 26.9124, lng: 75.7873 },
  { name: "FreshKart Lucknow", area: "Gomti Nagar", city: "Lucknow", address: "Gomti Nagar, Lucknow 226010", lat: 26.8467, lng: 80.9462 },
  { name: "FreshKart Bhopal", area: "Arera Colony", city: "Bhopal", address: "Arera Colony, Bhopal 462016", lat: 23.2599, lng: 77.4126 },
  { name: "FreshKart Ludhiana", area: "Civil Lines", city: "Ludhiana", address: "Civil Lines, Ludhiana 141001", lat: 30.901, lng: 75.8573 },
  { name: "FreshKart Gurugram", area: "Sector 56", city: "Gurugram", address: "Sector 56, Gurugram 122011", lat: 28.4595, lng: 77.0266 },
  { name: "FreshKart Kochi", area: "Kadavanthra", city: "Kochi", address: "Kadavanthra, Kochi 682020", lat: 9.9312, lng: 76.2673 },
  { name: "FreshKart Visakhapatnam", area: "Dwaraka Nagar", city: "Visakhapatnam", address: "Dwaraka Nagar, Visakhapatnam 530016", lat: 17.6868, lng: 83.2185 },
  { name: "FreshKart Patna", area: "Boring Road", city: "Patna", address: "Boring Road, Patna 800001", lat: 25.5941, lng: 85.1376 },
  { name: "FreshKart Bhubaneswar", area: "Patia", city: "Bhubaneswar", address: "Patia, Bhubaneswar 751024", lat: 20.2961, lng: 85.8245 },
  { name: "FreshKart Guwahati", area: "Christian Basti", city: "Guwahati", address: "Christian Basti, Guwahati 781005", lat: 26.1445, lng: 91.7362 },
  { name: "FreshKart Ranchi", area: "Harmu Road", city: "Ranchi", address: "Harmu Road, Ranchi 834001", lat: 23.3441, lng: 85.3094 },
  { name: "FreshKart Raipur", area: "Shankar Nagar", city: "Raipur", address: "Shankar Nagar, Raipur 492007", lat: 21.2514, lng: 81.6296 },
  { name: "FreshKart Dehradun", area: "Rajpur Road", city: "Dehradun", address: "Rajpur Road, Dehradun 248001", lat: 30.3165, lng: 78.0322 },
  { name: "FreshKart Shimla", area: "Mall Road", city: "Shimla", address: "Mall Road, Shimla 171001", lat: 31.1048, lng: 77.1734 },
  { name: "FreshKart Srinagar", area: "Lal Chowk", city: "Srinagar", address: "Lal Chowk, Srinagar 190001", lat: 34.0837, lng: 74.7973 },
  { name: "FreshKart Panaji", area: "Miramar", city: "Panaji", address: "Miramar, Panaji 403001", lat: 15.4909, lng: 73.8278 },
  { name: "FreshKart Agartala", area: "Kunjaban", city: "Agartala", address: "Kunjaban, Agartala 799006", lat: 23.8315, lng: 91.2868 },
];

// Deterministically split a product's total stock across stores (sum stays
// equal to the total). Roughly one store per product ends up out of stock so
// per-store availability data is meaningful for the future tracker.
function distributeStock(productId: number, total: number, storeCount: number): number[] {
  if (storeCount <= 0) return [];
  const weights = Array.from({ length: storeCount }, (_, i) => ((productId * 3 + i * 5) % 4) + 1);
  const sumW = weights.reduce((a, b) => a + b, 0);
  const qtys = weights.map((w) => Math.floor((total * w) / sumW));
  let remainder = total - qtys.reduce((a, b) => a + b, 0);
  for (let i = 0; remainder > 0; i = (i + 1) % storeCount) { qtys[i] = (qtys[i] ?? 0) + 1; remainder--; }
  if (storeCount > 1 && total >= 8) {
    const zeroIdx = productId % storeCount;
    const moved = qtys[zeroIdx] ?? 0;
    if (moved > 0) { qtys[zeroIdx] = 0; qtys[(zeroIdx + 1) % storeCount] = (qtys[(zeroIdx + 1) % storeCount] ?? 0) + moved; }
  }
  return qtys;
}

// Makes sure every store in STORES exists in the database. The live
// database was seeded when there were only 4 stores, so a plain
// "insert when empty" would never add the other 20. Instead, insert any
// store whose NAME is missing (idempotent, never deletes or renames an
// existing store — a store the owner renamed in the admin panel keeps
// its name and is not duplicated).
async function ensureStores(ctx: Ctx) {
  const db = ctx.db<typeof schema>();
  let stores = await db.select().from(schema.stores).orderBy(asc(schema.stores.id));
  const have = new Set(stores.map((s) => s.name));
  const missing = STORES.filter((s) => !have.has(s.name));
  if (missing.length > 0) {
    await db.insert(schema.stores).values(missing);
    stores = await db.select().from(schema.stores).orderBy(asc(schema.stores.id));
  }
  return stores;
}

// (Re)build the per-store stock rows for one product from its total stock.
async function syncStoreStockForStores(ctx: Ctx, productId: number, total: number, stores: Array<typeof schema.stores.$inferSelect>) {
  const db = ctx.db<typeof schema>();
  await db.delete(schema.storeStock).where(eq(schema.storeStock.productId, productId));
  const qtys = distributeStock(productId, total, stores.length);
  for (let i = 0; i < stores.length; i++) {
    const st = stores[i]; if (!st) continue;
    const qty = qtys[i] ?? 0;
    await db.insert(schema.storeStock).values({ productId, storeId: st.id, qty, status: storeAvailability(qty) });
  }
}

// (Re)build the per-store stock rows for one product from its total stock.
async function syncStoreStock(ctx: Ctx, productId: number, total: number) {
  const stores = await ensureStores(ctx);
  await syncStoreStockForStores(ctx, productId, total, stores);
}

// Ensures every product has one stock row per store, with the per-product
// qty totals preserved. A product is rebuilt (via syncStoreStock) only
// when it is missing rows for some store or its rows no longer sum to the
// product total — e.g. the first run after new state stores were added,
// when each product only has rows for the old 4 stores. A repeat run is a
// no-op: rows already complete and summing to the total are left alone,
// so order fulfilment decrements are never undone.
async function ensureStoreStock(ctx: Ctx) {
  const db = ctx.db<typeof schema>();
  const stores = await ensureStores(ctx);
  const prods = await db.select().from(schema.products);
  if (prods.length === 0) return;
  const rows = await db.select().from(schema.storeStock);
  const byProduct = new Map<number, { count: number; sum: number }>();
  for (const r of rows) {
    const e = byProduct.get(r.productId) ?? { count: 0, sum: 0 };
    e.count++; e.sum += r.qty;
    byProduct.set(r.productId, e);
  }
  for (const prod of prods) {
    const e = byProduct.get(prod.id);
    if (e && e.count === stores.length && e.sum === prod.stock) continue;
    await syncStoreStockForStores(ctx, prod.id, prod.stock, stores);
  }
}



const CATALOG: Array<{ name: string; brand: string; description: string; category: string; price: number; mrp: number; unit: string; stock: number; rating: number; imageSlug: string; isVeg: boolean; featured: boolean }> = [
  { name: "Robusta Banana", brand: "FreshKart Farms", description: "Naturally ripened, sweet and energy-packed bananas. Perfect for breakfast, shakes and snacking.", category: "Fruits & Vegetables", price: 58, mrp: 72, unit: "1 dozen", stock: 120, rating: 4.6, imageSlug: "banana", isVeg: true, featured: true },
  { name: "Shimla Apple", brand: "FreshKart Farms", description: "Crisp, juicy Himachali apples, hand-picked and wax-free. Rich in fibre and Vitamin C.", category: "Fruits & Vegetables", price: 179, mrp: 220, unit: "1 kg", stock: 80, rating: 4.7, imageSlug: "apple", isVeg: true, featured: true },
  { name: "Alphonso Mango", brand: "Ratnagiri Orchards", description: "The king of mangoes — fragrant, saffron-fleshed Alphonso from Ratnagiri. Seasonal special.", category: "Fruits & Vegetables", price: 499, mrp: 650, unit: "1 kg", stock: 40, rating: 4.9, imageSlug: "mango", isVeg: true, featured: true },
  { name: "Desi Tomato", brand: "FreshKart Farms", description: "Tangy, firm desi tomatoes — the base of every great curry, rasam and salad.", category: "Fruits & Vegetables", price: 32, mrp: 45, unit: "500 g", stock: 150, rating: 4.4, imageSlug: "tomato", isVeg: true, featured: false },
  { name: "Red Onion", brand: "Nashik Fresh", description: "Pungent Nashik onions with tight skins and long shelf life. Kitchen essential.", category: "Fruits & Vegetables", price: 38, mrp: 52, unit: "1 kg", stock: 200, rating: 4.3, imageSlug: "onion", isVeg: true, featured: false },
  { name: "Pahadi Potato", brand: "FreshKart Farms", description: "Firm, low-moisture potatoes — great for fries, aloo paratha and roasting.", category: "Fruits & Vegetables", price: 29, mrp: 40, unit: "1 kg", stock: 220, rating: 4.4, imageSlug: "potato", isVeg: true, featured: false },
  { name: "Ooty Carrot", brand: "Nilgiri Fresh", description: "Sweet, crunchy Ooty carrots. Ideal for gajar halwa, juices and salads.", category: "Fruits & Vegetables", price: 46, mrp: 60, unit: "500 g", stock: 90, rating: 4.5, imageSlug: "carrot", isVeg: true, featured: false },
  { name: "Baby Spinach (Palak)", brand: "FreshKart Farms", description: "Tender baby spinach leaves, triple-washed. For palak paneer, smoothies and salads.", category: "Fruits & Vegetables", price: 35, mrp: 48, unit: "200 g", stock: 110, rating: 4.5, imageSlug: "spinach", isVeg: true, featured: false },
  { name: "Farm Fresh Veg Basket", brand: "FreshKart Farms", description: "A curated 5 kg basket of seasonal vegetables — tomato, onion, potato, carrot, beans and more.", category: "Fruits & Vegetables", price: 349, mrp: 499, unit: "5 kg basket", stock: 30, rating: 4.8, imageSlug: "hero", isVeg: true, featured: true },
  { name: "Full Cream Milk", brand: "Dairy Pure", description: "Farm-fresh full cream milk, pasteurised and chilled. No powder, no preservatives.", category: "Dairy & Eggs", price: 33, mrp: 36, unit: "500 ml", stock: 180, rating: 4.7, imageSlug: "milk", isVeg: true, featured: true },
  { name: "Farm Brown Eggs", brand: "Happy Hen", description: "Protein-rich brown eggs from free-range hens. Tray of 12, candle-checked for freshness.", category: "Dairy & Eggs", price: 96, mrp: 120, unit: "12 pcs", stock: 140, rating: 4.6, imageSlug: "eggs", isVeg: false, featured: true },
  { name: "Processed Cheese Block", brand: "Dairy Pure", description: "Creamy cheese block that melts beautifully — for pizza, sandwiches and pasta.", category: "Dairy & Eggs", price: 125, mrp: 145, unit: "200 g", stock: 75, rating: 4.5, imageSlug: "cheese", isVeg: true, featured: false },
  { name: "Fresh Curd Cup", brand: "Dairy Pure", description: "Thick, creamy set curd with live cultures. Perfect with rice, paratha or raita.", category: "Dairy & Eggs", price: 35, mrp: 42, unit: "400 g", stock: 130, rating: 4.6, imageSlug: "curd", isVeg: true, featured: false },
  { name: "Malai Paneer", brand: "Dairy Pure", description: "Soft, fresh malai paneer that holds shape in gravies and crumbles perfectly for bhurji.", category: "Dairy & Eggs", price: 110, mrp: 135, unit: "200 g", stock: 85, rating: 4.7, imageSlug: "paneer", isVeg: true, featured: true },
  { name: "White Butter", brand: "Dairy Pure", description: "Rich, creamy white butter — the soul of dal makhani, parathas and baking.", category: "Dairy & Eggs", price: 58, mrp: 68, unit: "100 g", stock: 160, rating: 4.6, imageSlug: "butter", isVeg: true, featured: false },
  { name: "Whole Wheat Bread", brand: "BakeHouse", description: "Freshly baked 100% whole wheat bread, soft crumb, no refined flour (maida-free).", category: "Bakery", price: 45, mrp: 55, unit: "400 g loaf", stock: 70, rating: 4.4, imageSlug: "bread", isVeg: true, featured: false },
  { name: "Choco Chip Cookies", brand: "BakeHouse", description: "Buttery cookies loaded with dark chocolate chips. Baked fresh every morning.", category: "Bakery", price: 85, mrp: 110, unit: "300 g", stock: 95, rating: 4.7, imageSlug: "cookies", isVeg: true, featured: true },
  { name: "Premium Basmati Rice", brand: "GrainKing", description: "Long-grain aged basmati that cooks fluffy and aromatic — biryani-grade quality.", category: "Atta, Rice & Dal", price: 549, mrp: 699, unit: "5 kg", stock: 60, rating: 4.8, imageSlug: "rice", isVeg: true, featured: true },
  { name: "Whole Wheat Atta", brand: "GrainKing", description: "Chakki-ground whole wheat atta for soft, puffed rotis. Stone-ground, fibre-rich.", category: "Atta, Rice & Dal", price: 425, mrp: 510, unit: "10 kg", stock: 55, rating: 4.6, imageSlug: "flour", isVeg: true, featured: false },
  { name: "Classic Salted Chips", brand: "Crunchy Co.", description: "Golden, crispy potato chips with a light salt seasoning. Family party pack.", category: "Snacks", price: 60, mrp: 80, unit: "150 g", stock: 175, rating: 4.3, imageSlug: "chips", isVeg: true, featured: false },
  { name: "Cold-Pressed Orange Juice", brand: "Pressery Fresh", description: "100% orange juice, cold-pressed, no added sugar or concentrate. Chilled delivery.", category: "Beverages", price: 120, mrp: 150, unit: "1 L", stock: 65, rating: 4.6, imageSlug: "juice", isVeg: true, featured: true },
  { name: "Arabica Coffee Powder", brand: "Coorg Estates", description: "Single-estate Coorg arabica, medium-roast, freshly ground for filter coffee and espresso.", category: "Beverages", price: 299, mrp: 399, unit: "250 g", stock: 50, rating: 4.8, imageSlug: "coffee", isVeg: true, featured: false },
  { name: "Assam Premium Tea", brand: "Garden Fresh", description: "Bold, malty Assam CTC tea leaves for a strong kadak chai, every morning.", category: "Beverages", price: 210, mrp: 260, unit: "500 g", stock: 80, rating: 4.7, imageSlug: "tea", isVeg: true, featured: false },
  { name: "Raw Organic Honey", brand: "Forest Gold", description: "Unprocessed raw honey from forest apiaries. No added sugar, NMR-tested purity.", category: "Atta, Rice & Dal", price: 349, mrp: 450, unit: "500 g", stock: 45, rating: 4.8, imageSlug: "honey", isVeg: true, featured: true },
];

// Idempotent repair for duplicate products. The seed catalog holds 24 unique
// products, but two cold starts can race the empty-check in ensureSeed and
// insert the catalog twice, leaving 48 rows (each product twice). Runs on
// every ensureSeed call and is a no-op when no name has more than one row.
// For each duplicated name it keeps the row referenced by an order or a cart
// item when one exists, otherwise the lowest id, and deletes the other rows
// with that name. Wishlist entries pointing at a deleted row are re-pointed
// at the kept row (nothing is lost); the deleted rows' derived per-store
// stock rows are removed with them (the kept row keeps its own).
export async function dedupeProducts(ctx: Ctx) {
  const db = ctx.db<typeof schema>();
  const rows = await db.select({ id: schema.products.id, name: schema.products.name }).from(schema.products).orderBy(schema.products.id);
  const byName = new Map<string, number[]>();
  for (const r of rows) {
    const ids = byName.get(r.name) ?? [];
    ids.push(r.id);
    byName.set(r.name, ids);
  }
  const dupNames = [...byName.entries()].filter(([, ids]) => ids.length > 1);
  if (dupNames.length === 0) return;
  const orderRefs = await db.select({ productId: schema.orderItems.productId }).from(schema.orderItems);
  const cartRefs = await db.select({ productId: schema.cartItems.productId }).from(schema.cartItems);
  const referenced = new Set([...orderRefs, ...cartRefs].map((r) => r.productId));
  for (const [, ids] of dupNames) {
    const keep = ids.find((id) => referenced.has(id)) ?? ids[0]!;
    const remove = ids.filter((id) => id !== keep);
    if (remove.length === 0) continue;
    await db.update(schema.wishlistItems).set({ productId: keep }).where(inArray(schema.wishlistItems.productId, remove));
    await db.delete(schema.storeStock).where(inArray(schema.storeStock.productId, remove));
    await db.delete(schema.products).where(inArray(schema.products.id, remove));
  }
}

// Warm-instance shortcut: the seed check (dedupe + stores + per-store
// stock) costs ~4 sequential DB round trips per action call, and on the
// free tier each round trip to the Mumbai database is slow. Once one call
// in this function instance has verified the catalog is seeded, later
// calls skip it — the data can only change through actions in this same
// module, which keep it consistent. A fresh instance (cold start) always
// runs the full check, so a wiped/empty database is still re-seeded, and
// the dedupe still runs once per instance so the seed race stays handled.
let seedEnsured = false;
async function ensureSeed(ctx: Ctx) {
  if (seedEnsured) return;
  const db = ctx.db<typeof schema>();
  await dedupeProducts(ctx);
  const existing = await db.select({ id: schema.products.id }).from(schema.products).limit(1);
  if (existing.length === 0) {
    await db.insert(schema.products).values(CATALOG.map((p) => ({ ...p, isVeg: p.isVeg ? 1 : 0, featured: p.featured ? 1 : 0 })));
  }
  await ensureStores(ctx);
  await ensureStoreStock(ctx);
  seedEnsured = true;
}

const cartLine = z.object({ productId: z.number(), name: z.string(), price: z.number(), mrp: z.number(), unit: z.string(), imageSlug: z.string(), qty: z.number(), stock: z.number() });
const orderOut = z.object({
  id: z.number(), customerName: z.string(), phone: z.string(), address: z.string(),
  paymentMethod: z.string(), paymentStatus: z.string(), paymentRef: z.string(), slot: z.string(), total: z.number(), status: z.string(), createdAt: z.string(),
  items: z.array(z.object({ name: z.string(), price: z.number(), qty: z.number(), unit: z.string() })),
});
type OrderRow = typeof schema.orders.$inferSelect;
async function toOrder(ctx: Ctx, o: OrderRow) {
  const db = ctx.db<typeof schema>();
  const items = await db.select().from(schema.orderItems).where(eq(schema.orderItems.orderId, o.id));
  return {
    id: o.id, customerName: o.customerName, phone: o.phone, address: o.address,
    paymentMethod: o.paymentMethod, paymentStatus: o.paymentStatus, paymentRef: o.paymentRef,
    slot: o.slot, total: o.total, status: o.status, createdAt: o.createdAt.toISOString(),
    items: items.map((i) => ({ name: i.name, price: i.price, qty: i.qty, unit: i.unit })),
  };
}

function luhnValid(digits: string): boolean {
  let sum = 0; let alt = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (d < 0 || d > 9) return false;
    if (alt) { d *= 2; if (d > 9) d -= 9; }
    sum += d; alt = !alt;
  }
  return digits.length >= 13 && sum % 10 === 0;
}

export const Actions = {
  seedCatalog: defineAction({
    description: "Seeds the starter grocery catalog if the products table is empty.",
    request: z.object({}),
    response: z.object({ seeded: z.boolean(), count: z.number() }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const before = await db.select({ id: schema.products.id }).from(schema.products);
      await ensureSeed(ctx);
      const after = await db.select({ id: schema.products.id }).from(schema.products);
      ctx.invalidateQueries();
      return { seeded: before.length === 0, count: after.length };
    },
  }),

  listProducts: defineAction({
    description: "Lists products with optional search, category, veg-only filter and sorting. When a city is given, availability is reported for that city's store only.",
    request: z.object({
      search: z.string().max(100).default(""),
      category: z.string().max(60).default("All"),
      vegOnly: z.boolean().default(false),
      sort: z.enum(["popular", "priceLow", "priceHigh", "rating", "discount"]).default("popular"),
      city: z.string().max(60).default(""),
    }),
    response: z.object({ products: z.array(productOut), categories: z.array(z.string()) }),
    async handler(ctx, args) {
      await ensureSeed(ctx);
      const db = ctx.db<typeof schema>();
      // Products and stores are independent — fetch in parallel. Stores are
      // only needed when a city is given (ensureSeed already seeded them),
      // so a location-less browse skips that round trip entirely.
      const hasCity = args.city.trim().length > 0;
      const [rowsAll, stores] = await Promise.all([
        db.select().from(schema.products).orderBy(desc(schema.products.featured), asc(schema.products.name)),
        hasCity ? db.select().from(schema.stores).orderBy(asc(schema.stores.id)) : Promise.resolve([] as Array<typeof schema.stores.$inferSelect>),
      ]);
      let rows = rowsAll;
      const categories = ["All", ...Array.from(new Set(rows.map((r) => r.category)))];
      if (args.category !== "All") rows = rows.filter((r) => r.category === args.category);
      if (args.vegOnly) rows = rows.filter((r) => r.isVeg === 1);
      const q = args.search.trim().toLowerCase();
      if (q) rows = rows.filter((r) => (r.name + " " + r.brand + " " + r.category).toLowerCase().includes(q));
      if (args.sort === "priceLow") rows.sort((a, b) => a.price - b.price);
      if (args.sort === "priceHigh") rows.sort((a, b) => b.price - a.price);
      if (args.sort === "rating") rows.sort((a, b) => b.rating - a.rating);
      if (args.sort === "discount") rows.sort((a, b) => (b.mrp - b.price) / b.mrp - (a.mrp - a.price) / a.mrp);
      const localStore = hasCity ? storeForCity(stores, args.city) : null;
      const localMap = localStore ? await localStockMap(ctx, localStore.id) : null;
      const localFor = (r: ProductRow) => (localStore && localMap ? { qty: localMap.get(r.id) ?? 0, storeName: localStore.name, storeCity: localStore.city } : null);
      return {
        products: rows.map((r) => toProduct(r, localFor(r))),
        categories,
      };
    },
  }),

  getProduct: defineAction({
    description: "Returns one product by id plus related products. Availability is reported only for the store serving the customer's own city.",
    request: z.object({ id: z.number().int().positive(), city: z.string().max(60).default("") }),
    response: z.object({
      product: productOut.nullable(), related: z.array(productOut),
      localAvailability: z.object({ storeName: z.string(), area: z.string(), city: z.string(), qty: z.number(), status: availabilityEnum }).nullable(),
    }),
    async handler(ctx, args) {
      await ensureSeed(ctx);
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.products).where(eq(schema.products.id, args.id)).limit(1);
      const p = rows[0];
      if (!p) return { product: null, related: [], localAvailability: null };
      const hasCity = args.city.trim().length > 0;
      const [rel, stores] = await Promise.all([
        db.select().from(schema.products).where(eq(schema.products.category, p.category)).limit(9),
        hasCity ? db.select().from(schema.stores).orderBy(asc(schema.stores.id)) : Promise.resolve([] as Array<typeof schema.stores.$inferSelect>),
      ]);
      const localStore = hasCity ? storeForCity(stores, args.city) : null;
      const localMap = localStore ? await localStockMap(ctx, localStore.id) : null;
      const localFor = (r: ProductRow) => (localStore && localMap ? { qty: localMap.get(r.id) ?? 0, storeName: localStore.name, storeCity: localStore.city } : null);
      const localQty = localMap ? (localMap.get(p.id) ?? 0) : null;
      return {
        product: toProduct(p, localFor(p)),
        related: rel.filter((r) => r.id !== p.id).slice(0, 4).map((r) => toProduct(r, localFor(r))),
        localAvailability: localStore && localQty !== null
          ? { storeName: localStore.name, area: localStore.area, city: localStore.city, qty: localQty, status: storeAvailability(localQty) }
          : null,
      };
    },
  }),

  resolveLocation: defineAction({
    description: "Resolves a delivery location: a state name (authoritative) plus a 6-digit pincode. Returns the state's own store city and its store, or a suggested state when only a pincode is given. The pincode prefix only suggests a state — the state the customer picks always wins.",
    request: z.object({ state: z.string().trim().max(60).default(""), pincode: z.string().trim().max(6).default("") }),
    response: z.object({
      ok: z.boolean(), message: z.string(),
      state: z.string(), pincode: z.string(), storeCity: z.string(), storeName: z.string(),
      suggestedState: z.string(),
    }),
    async handler(ctx, args) {
      const fail = (message: string) => ({ ok: false, message, state: "", pincode: "", storeCity: "", storeName: "", suggestedState: "" });
      const pin = args.pincode.trim();
      if (pin && !/^\d{6}$/.test(pin)) return fail("Please enter a valid 6-digit PIN code.");
      // Pincode only: suggest a state (the customer can override it).
      if (!args.state.trim()) {
        if (!pin) return fail("Choose your state and enter your 6-digit PIN code.");
        const suggested = suggestStateForPincode(pin);
        if (!suggested) return fail("We do not deliver to this PIN code yet.");
        const info = stateInfoByName(suggested)!;
        const stores = await ensureStores(ctx);
        const store = storeForCity(stores, info.storeCity);
        return { ok: true, message: "", state: suggested, pincode: pin, storeCity: info.storeCity, storeName: store?.name ?? "", suggestedState: suggested };
      }
      const info = stateInfoByName(args.state);
      if (!info) return fail("Please choose a state from the list.");
      if (!pin) return fail("Please enter your 6-digit PIN code.");
      const stores = await ensureStores(ctx);
      const store = storeForCity(stores, info.storeCity);
      return { ok: true, message: "", state: info.name, pincode: pin, storeCity: info.storeCity, storeName: store?.name ?? "", suggestedState: suggestStateForPincode(pin) ?? "" };
    },
  }),

  requestOtp: defineAction({
    description: "Generates a 6-digit one-time login code for an email address and emails it straight to that address from the server, via the store owner's connected Gmail account. The code itself is never returned to the caller. Valid for 10 minutes. Rate-limited: 3 codes/hour per email.",
    request: z.object({ email: z.string().trim().email().max(120), name: z.string().trim().max(60).default("") }),
    response: z.object({ ok: z.boolean(), needsName: z.boolean(), expiresInMinutes: z.number(), message: z.string() }),
    privileged: [privileged.sendOtpEmail],
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const email = args.email.toLowerCase();
      // Rate limit FIRST, before any work that could reveal state.
      const limit = await checkOtpRateLimit(ctx, email);
      if (!limit.allowed) {
        return { ok: false, needsName: false, expiresInMinutes: 0, message: limit.message };
      }
      // NO email-enumeration leak (M2): the response is identical whether the
      // email is registered or not. New customers are created at verifyOtp
      // time from the name stored on the code row ("" becomes "Customer").
      const prior = await db.select().from(schema.otpCodes).where(eq(schema.otpCodes.email, email)).orderBy(desc(schema.otpCodes.id));
      const nowMs = Date.now();
      const stillValid = prior.filter((r) => r.expiresAt.getTime() >= nowMs);
      for (const r of prior) {
        if (r.expiresAt.getTime() < nowMs || stillValid.indexOf(r) >= 2) {
          await db.delete(schema.otpCodes).where(eq(schema.otpCodes.id, r.id));
        }
      }
      const code = generateOtpCode(); // CSPRNG (was Math.random)
      const inserted = await db.insert(schema.otpCodes).values({
        email, codeHash: await hashOtpCode(ctx, code), name: args.name.trim(),
        expiresAt: new Date(Date.now() + 10 * 60 * 1000),
      }).returning({ id: schema.otpCodes.id });
      await recordOtpRequest(ctx, email);
      let emailed = false;
      try {
        const res = await ctx.executePrivileged(privileged.sendOtpEmail, { to: email, code });
        emailed = res.sent;
      } catch {
        emailed = false;
      }
      if (!emailed) {
        // No fallback task carrying the code (M3): if the email could not be
        // sent, the code is useless — delete it and say so plainly.
        if (inserted[0]) await db.delete(schema.otpCodes).where(eq(schema.otpCodes.id, inserted[0].id));
        return { ok: false, needsName: false, expiresInMinutes: 0, message: "We could not send the code right now. Please try again in a moment." };
      }
      return { ok: true, needsName: false, expiresInMinutes: 10, message: "A 6-digit login code has been sent to " + email + ". It is valid for 10 minutes." };
    },
  }),

  verifyOtp: defineAction({
    description: "Verifies a one-time login code and returns the signed-in customer plus a session token, creating the account on first login.",
    request: z.object({ email: z.string().trim().email().max(120), code: z.string().trim().length(6) }),
    response: z.object({ ok: z.boolean(), sessionToken: z.string(), userId: z.number(), name: z.string(), email: z.string(), phone: z.string(), address: z.string(), city: z.string(), state: z.string(), pincode: z.string(), message: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const email = args.email.toLowerCase();
      const fail = { ok: false, sessionToken: "", userId: 0, name: "", email, phone: "", address: "", city: "", state: "", pincode: "", message: "" };
      const rows = await db.select().from(schema.otpCodes).where(eq(schema.otpCodes.email, email)).orderBy(desc(schema.otpCodes.id)).limit(5);
      const nowMs = Date.now();
      const active = rows.filter((r) => r.expiresAt.getTime() >= nowMs);
      if (rows.length > 0 && active.length === 0) { await db.delete(schema.otpCodes).where(eq(schema.otpCodes.email, email)); return { ...fail, message: "This code has expired. Please request a new one." }; }
      if (active.length === 0) return { ...fail, message: "No code was requested for this email. Please request a new code." };
      let match: (typeof active)[number] | undefined;
      for (const r of active) {
        if (await otpCodeMatches(ctx, args.code, r.codeHash)) { match = r; break; }
      }
      if (!match) {
        const lockedOut = await registerFailedOtpAttempt(ctx, email);
        return { ...fail, message: lockedOut ? "Too many incorrect attempts. Please request a new code." : "Incorrect code. Please check and try again." };
      }
      await db.delete(schema.otpCodes).where(eq(schema.otpCodes.email, email));
      const users = await db.select().from(schema.users).where(eq(schema.users.email, email)).limit(1);
      let u = users[0];
      if (!u) {
        const res = await db.insert(schema.users).values({ name: match.name || "Customer", email, passwordHash: "", phone: "", address: "", city: "" }).returning();
        u = res[0];
      }
      if (!u) return { ...fail, message: "Something went wrong. Please try again." };
      const sessionToken = await createSession(ctx, { userId: u.id });
      ctx.invalidateQueries();
      return { ok: true, sessionToken, userId: u.id, name: u.name, email: u.email, phone: u.phone, address: u.address, city: u.city, state: u.state, pincode: u.pincode, message: "Welcome, " + u.name + "!" };
    },
  }),

  startGuestSession: defineAction({
    description: "Creates a guest session and returns its token. Call once on first load when the visitor has no session yet.",
    request: z.object({}),
    response: z.object({ sessionToken: z.string(), guestKey: z.string() }),
    async handler(ctx) {
      const guestKey = newGuestKey();
      const sessionToken = await createSession(ctx, { guestKey });
      return { sessionToken, guestKey };
    },
  }),

  getMe: defineAction({
    description: "Returns the signed-in customer's profile for a valid session token, or signedIn:false.",
    request: z.object({ sessionToken: z.string().max(200) }),
    response: z.object({ signedIn: z.boolean(), userId: z.number(), name: z.string(), email: z.string(), phone: z.string(), address: z.string(), city: z.string(), state: z.string(), pincode: z.string() }),
    async handler(ctx, args) {
      const ident = await resolveSession(ctx, args.sessionToken);
      if (!ident || ident.kind !== "user") return { signedIn: false, userId: 0, name: "", email: "", phone: "", address: "", city: "", state: "", pincode: "" };
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.users).where(eq(schema.users.id, ident.userId)).limit(1);
      const u = rows[0];
      if (!u) return { signedIn: false, userId: 0, name: "", email: "", phone: "", address: "", city: "", state: "", pincode: "" };
      return { signedIn: true, userId: u.id, name: u.name, email: u.email, phone: u.phone, address: u.address, city: u.city, state: u.state, pincode: u.pincode };
    },
  }),

  signOut: defineAction({
    description: "Revokes a session token (sign out).",
    request: z.object({ sessionToken: z.string().max(200) }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      await revokeSession(ctx, args.sessionToken);
      return { ok: true };
    },
  }),

  adminLogin: defineAction({
    description: "Owner sign-in for the admin panel (standalone deploy). In the Hatch-hosted app the platform owner check is used instead. Returns a 12-hour admin token.",
    request: z.object({ email: z.string().trim().email().max(120), password: z.string().min(1).max(200) }),
    response: z.object({ ok: z.boolean(), adminToken: z.string(), message: z.string() }),
    async handler(ctx, args) {
      const fail = { ok: false, adminToken: "", message: "Invalid admin email or password." };
      // Run the scrypt check even when the email mismatches, so the timing
      // does not reveal whether the email is the admin email.
      const emailOk = adminCredentialsConfigured() && args.email.toLowerCase() === (process.env.ADMIN_EMAIL ?? "").toLowerCase();
      const pwOk = await verifyAdminPassword(args.password);
      if (!emailOk || !pwOk) return fail;
      const adminToken = await createAdminSession(ctx, args.email.toLowerCase());
      return { ok: true, adminToken, message: "Welcome back, owner." };
    },
  }),

  adminLogout: defineAction({
    description: "Revokes an admin session token.",
    request: z.object({ adminToken: z.string().max(200) }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      await revokeAdminSession(ctx, args.adminToken);
      return { ok: true };
    },
  }),

  mergeGuestData: defineAction({
    description: "Moves a guest session's cart and wishlist into the signed-in customer's account right after login, merging quantities and skipping duplicates, so items added before sign-in are not lost.",
    request: z.object({ guestToken: z.string().max(200), sessionToken: z.string().max(200) }),
    response: z.object({ ok: z.boolean(), movedCart: z.number(), movedWishlist: z.number() }),
    async handler(ctx, args) {
      const guest = await resolveSession(ctx, args.guestToken);
      const user = await resolveSession(ctx, args.sessionToken);
      if (guest?.kind !== "guest" || user?.kind !== "user") return { ok: true, movedCart: 0, movedWishlist: 0 };
      const guestKey = guest.key;
      const userKey = user.key;
      const db = ctx.db<typeof schema>();
      let movedCart = 0;
      const guestCart = await db.select().from(schema.cartItems).where(eq(schema.cartItems.userKey, guestKey));
      for (const g of guestCart) {
        const own = await db.select().from(schema.cartItems).where(and(eq(schema.cartItems.userKey, userKey), eq(schema.cartItems.productId, g.productId))).limit(1);
        if (own[0]) await db.update(schema.cartItems).set({ qty: Math.min(20, own[0].qty + g.qty) }).where(eq(schema.cartItems.id, own[0].id));
        else await db.insert(schema.cartItems).values({ userKey, productId: g.productId, qty: g.qty });
        await db.delete(schema.cartItems).where(eq(schema.cartItems.id, g.id));
        movedCart++;
      }
      let movedWishlist = 0;
      const guestWish = await db.select().from(schema.wishlistItems).where(eq(schema.wishlistItems.userKey, guestKey));
      for (const g of guestWish) {
        const own = await db.select().from(schema.wishlistItems).where(and(eq(schema.wishlistItems.userKey, userKey), eq(schema.wishlistItems.productId, g.productId))).limit(1);
        if (!own[0]) { await db.insert(schema.wishlistItems).values({ userKey, productId: g.productId }); movedWishlist++; }
        await db.delete(schema.wishlistItems).where(eq(schema.wishlistItems.id, g.id));
      }
      await revokeSession(ctx, args.guestToken);
      if (movedCart > 0 || movedWishlist > 0) ctx.invalidateQueries();
      return { ok: true, movedCart, movedWishlist };
    },
  }),

  updateProfile: defineAction({
    description: "Updates a customer's saved phone, delivery address and location. A state + pincode sets the delivery location: the state store city is derived server-side from the state and stored as the city, so stock always resolves from the state the customer picked.",
    request: z.object({ sessionToken: z.string().max(200), phone: z.string().trim().max(15), address: z.string().trim().max(300), city: z.string().trim().max(60).default(""), state: z.string().trim().max(60).default(""), pincode: z.string().trim().max(6).default("") }),
    response: z.object({ ok: z.boolean(), message: z.string(), city: z.string(), state: z.string(), pincode: z.string() }),
    async handler(ctx, args) {
      const ident = await requireSession(ctx, args.sessionToken);
      if (ident.kind !== "user") return { ok: false, message: "Please sign in first.", city: "", state: "", pincode: "" };
      let city = args.city;
      let state = args.state;
      let pincode = args.pincode;
      if (state) {
        const info = stateInfoByName(state);
        if (!info) return { ok: false, message: "Please choose a state from the list.", city: "", state: "", pincode: "" };
        if (!/^\d{6}$/.test(pincode)) return { ok: false, message: "Please enter a valid 6-digit PIN code.", city: "", state: "", pincode: "" };
        state = info.name;
        city = info.storeCity;
      } else if (pincode && !/^\d{6}$/.test(pincode)) {
        return { ok: false, message: "Please enter a valid 6-digit PIN code.", city: "", state: "", pincode: "" };
      }
      const db = ctx.db<typeof schema>();
      await db.update(schema.users).set({ phone: args.phone, address: args.address, city, state, pincode }).where(eq(schema.users.id, ident.userId));
      ctx.invalidateQueries();
      return { ok: true, message: "Delivery details saved", city, state, pincode };
    },
  }),

  getCart: defineAction({
    description: "Returns the cart lines, totals and savings for a user key.",
    request: z.object({ sessionToken: z.string().max(200) }),
    response: z.object({ lines: z.array(cartLine), subtotal: z.number(), mrpTotal: z.number(), itemCount: z.number() }),
    async handler(ctx, args) {
      const ident = await requireSession(ctx, args.sessionToken);
      const db = ctx.db<typeof schema>();
      const items = await db.select().from(schema.cartItems).where(eq(schema.cartItems.userKey, ident.key));
      if (items.length === 0) return { lines: [], subtotal: 0, mrpTotal: 0, itemCount: 0 };
      const prods = await db.select().from(schema.products).where(inArray(schema.products.id, items.map((i) => i.productId)));
      const byId = new Map(prods.map((p) => [p.id, p]));
      const lines = items.flatMap((i) => { const p = byId.get(i.productId); return p ? [{ productId: p.id, name: p.name, price: p.price, mrp: p.mrp, unit: p.unit, imageSlug: p.imageSlug, qty: i.qty, stock: p.stock }] : []; });
      return { lines, subtotal: lines.reduce((s, l) => s + l.price * l.qty, 0), mrpTotal: lines.reduce((s, l) => s + l.mrp * l.qty, 0), itemCount: lines.reduce((s, l) => s + l.qty, 0) };
    },
  }),

  setCartQty: defineAction({
    description: "Sets the quantity of a product in the cart (0 removes it).",
    request: z.object({ sessionToken: z.string().max(200), productId: z.number().int().positive(), qty: z.number().int().min(0).max(20) }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const ident = await requireSession(ctx, args.sessionToken);
      const db = ctx.db<typeof schema>();
      const existing = await db.select().from(schema.cartItems).where(and(eq(schema.cartItems.userKey, ident.key), eq(schema.cartItems.productId, args.productId))).limit(1);
      if (args.qty === 0) {
        if (existing[0]) await db.delete(schema.cartItems).where(eq(schema.cartItems.id, existing[0].id));
      } else if (existing[0]) {
        await db.update(schema.cartItems).set({ qty: args.qty }).where(eq(schema.cartItems.id, existing[0].id));
      } else {
        await db.insert(schema.cartItems).values({ userKey: ident.key, productId: args.productId, qty: args.qty });
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  clearCart: defineAction({
    description: "Empties the cart for a user key.",
    request: z.object({ sessionToken: z.string().max(200) }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const ident = await requireSession(ctx, args.sessionToken);
      const db = ctx.db<typeof schema>();
      await db.delete(schema.cartItems).where(eq(schema.cartItems.userKey, ident.key));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  getWishlist: defineAction({
    description: "Returns wishlist product ids and products for a user key.",
    request: z.object({ sessionToken: z.string().max(200) }),
    response: z.object({ ids: z.array(z.number()), products: z.array(productOut) }),
    async handler(ctx, args) {
      const ident = await requireSession(ctx, args.sessionToken);
      const db = ctx.db<typeof schema>();
      const items = await db.select().from(schema.wishlistItems).where(eq(schema.wishlistItems.userKey, ident.key));
      const ids = items.map((i) => i.productId);
      if (ids.length === 0) return { ids: [], products: [] };
      const prods = await db.select().from(schema.products).where(inArray(schema.products.id, ids));
      return { ids, products: prods.map((r) => toProduct(r)) };
    },
  }),

  toggleWishlist: defineAction({
    description: "Adds a product to the wishlist, or removes it if already present.",
    request: z.object({ sessionToken: z.string().max(200), productId: z.number().int().positive() }),
    response: z.object({ ok: z.boolean(), inWishlist: z.boolean() }),
    async handler(ctx, args) {
      const ident = await requireSession(ctx, args.sessionToken);
      const db = ctx.db<typeof schema>();
      const existing = await db.select().from(schema.wishlistItems).where(and(eq(schema.wishlistItems.userKey, ident.key), eq(schema.wishlistItems.productId, args.productId))).limit(1);
      if (existing[0]) { await db.delete(schema.wishlistItems).where(eq(schema.wishlistItems.id, existing[0].id)); ctx.invalidateQueries(); return { ok: true, inWishlist: false }; }
      await db.insert(schema.wishlistItems).values({ userKey: ident.key, productId: args.productId });
      ctx.invalidateQueries();
      return { ok: true, inWishlist: true };
    },
  }),

  processPayment: defineAction({
    description: "Processes an online payment for the checkout total. Validates UPI ids and card numbers (including the Luhn check) and records the transaction. Runs in demo gateway mode until live payment keys are connected.",
    request: z.object({
      userKey: z.string().min(1).max(120), method: z.enum(["UPI", "Card"]), amount: z.number().int().min(1).max(1000000),
      upiId: z.string().trim().max(60).default(""),
      cardNumber: z.string().trim().max(23).default(""), cardExpiry: z.string().trim().max(5).default(""),
      cardCvv: z.string().trim().max(4).default(""), cardName: z.string().trim().max(60).default(""),
    }),
    response: z.object({ ok: z.boolean(), reference: z.string(), message: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      let detail = "";
      if (args.method === "UPI") {
        if (!/^[\w.\-]{2,}@[a-zA-Z][a-zA-Z0-9.\-]{1,}$/.test(args.upiId)) {
          return { ok: false, reference: "", message: "Please enter a valid UPI ID, for example name@okbank." };
        }
        detail = args.upiId;
      } else {
        const digits = args.cardNumber.replace(/[\s-]/g, "");
        if (!luhnValid(digits)) return { ok: false, reference: "", message: "This card number looks invalid. Please check the number and try again." };
        const m = args.cardExpiry.match(/^(\d{2})\/(\d{2})$/);
        if (!m) return { ok: false, reference: "", message: "Enter the card expiry as MM/YY." };
        const month = parseInt(m[1] ?? "0", 10); const year = 2000 + parseInt(m[2] ?? "0", 10);
        const now = new Date();
        if (month < 1 || month > 12 || year < now.getFullYear() || (year === now.getFullYear() && month < now.getMonth() + 1)) {
          return { ok: false, reference: "", message: "This card has expired. Please use a different card." };
        }
        if (!/^\d{3,4}$/.test(args.cardCvv)) return { ok: false, reference: "", message: "Enter the 3-digit CVV from the back of the card." };
        if (args.cardName.trim().length < 2) return { ok: false, reference: "", message: "Enter the name printed on the card." };
        detail = "Card ending " + digits.slice(-4);
      }
      const reference = "FKPAY" + Date.now().toString(36).toUpperCase() + Math.floor(Math.random() * 900 + 100).toString();
      await db.insert(schema.payments).values({ userKey: args.userKey, method: args.method, amount: args.amount, status: "success", reference, detail });
      ctx.invalidateQueries();
      return { ok: true, reference, message: "Payment successful." };
    },
  }),

  placeOrder: defineAction({
    description: "Places an order from the current cart and clears the cart. Online payments must carry a successful payment reference from processPayment.",
    request: z.object({
      userKey: z.string().min(1).max(120), customerName: z.string().trim().min(2).max(60),
      phone: z.string().trim().min(10).max(15), address: z.string().trim().min(10).max(300),
      paymentMethod: z.enum(["COD", "UPI", "Card"]), slot: z.string().trim().min(3).max(60),
      paymentRef: z.string().trim().max(40).default(""),
    }),
    response: z.object({ ok: z.boolean(), orderId: z.number(), total: z.number(), message: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const items = await db.select().from(schema.cartItems).where(eq(schema.cartItems.userKey, args.userKey));
      if (items.length === 0) return { ok: false, orderId: 0, total: 0, message: "Your cart is empty. Add some items first." };
      let paymentStatus: "Paid" | "Pay on Delivery" = "Pay on Delivery";
      if (args.paymentMethod !== "COD") {
        const pay = await db.select().from(schema.payments).where(and(eq(schema.payments.reference, args.paymentRef), eq(schema.payments.userKey, args.userKey), eq(schema.payments.status, "success"))).limit(1);
        if (pay.length === 0) return { ok: false, orderId: 0, total: 0, message: "Payment could not be verified. Please complete the payment step again." };
        paymentStatus = "Paid";
      }
      const prods = await db.select().from(schema.products).where(inArray(schema.products.id, items.map((i) => i.productId)));
      const byId = new Map(prods.map((p) => [p.id, p]));
      let total = 0;
      for (const i of items) { const p = byId.get(i.productId); if (p) total += p.price * i.qty; }
      const delivery = total >= 499 ? 0 : 40;
      total += delivery;
      const res = await db.insert(schema.orders).values({ userKey: args.userKey, customerName: args.customerName, phone: args.phone, address: args.address, paymentMethod: args.paymentMethod, paymentStatus, paymentRef: args.paymentMethod === "COD" ? "" : args.paymentRef, slot: args.slot, total, status: "Placed" }).returning({ id: schema.orders.id });
      const orderId = res[0]?.id ?? 0;
      for (const i of items) {
        const p = byId.get(i.productId);
        if (!p) continue;
        await db.insert(schema.orderItems).values({ orderId, productId: p.id, name: p.name, price: p.price, qty: i.qty, unit: p.unit });
        await db.update(schema.products).set({ stock: Math.max(0, p.stock - i.qty) }).where(eq(schema.products.id, p.id));
        // Keep tracker-ready per-store stock in sync: fulfil from the store
        // holding the most units first, spilling to the next store if needed.
        let remaining = i.qty;
        const srows = (await db.select().from(schema.storeStock).where(eq(schema.storeStock.productId, p.id))).sort((a, b) => b.qty - a.qty);
        for (const sr of srows) {
          if (remaining <= 0) break;
          const take = Math.min(sr.qty, remaining);
          if (take <= 0) continue;
          const newQty = sr.qty - take;
          await db.update(schema.storeStock).set({ qty: newQty, status: storeAvailability(newQty), updatedAt: new Date() }).where(eq(schema.storeStock.id, sr.id));
          remaining -= take;
        }
      }
      await db.delete(schema.cartItems).where(eq(schema.cartItems.userKey, args.userKey));
      ctx.invalidateQueries();
      return { ok: true, orderId, total, message: "Order placed successfully. Order #" + orderId };
    },
  }),

  listOrders: defineAction({
    description: "Lists orders for a user key, newest first, with their items.",
    request: z.object({ sessionToken: z.string().max(200) }),
    response: z.object({ orders: z.array(orderOut) }),
    async handler(ctx, args) {
      const ident = await requireSession(ctx, args.sessionToken);
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.orders).where(eq(schema.orders.userKey, ident.key)).orderBy(desc(schema.orders.id)).limit(30);
      const out = [];
      for (const o of rows) out.push(await toOrder(ctx, o));
      return { orders: out };
    },
  }),

  adminStats: defineAction({
    description: "Returns admin dashboard stats: product count, order count, revenue and low-stock items.",
    request: z.object({ adminToken: z.string().max(200).optional() }),
    response: z.object({ productCount: z.number(), orderCount: z.number(), revenue: z.number(), userCount: z.number(), lowStock: z.array(productOut), recentOrders: z.array(orderOut) }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.adminToken);
      await ensureSeed(ctx);
      const db = ctx.db<typeof schema>();
      const prods = await db.select().from(schema.products);
      const ords = await db.select().from(schema.orders).orderBy(desc(schema.orders.id)).limit(50);
      const usrs = await db.select({ id: schema.users.id }).from(schema.users);
      const recent = [];
      for (const o of ords.slice(0, 8)) recent.push(await toOrder(ctx, o));
      return {
        productCount: prods.length,
        orderCount: ords.length,
        revenue: ords.filter((o) => o.status !== "Cancelled").reduce((s, o) => s + o.total, 0),
        userCount: usrs.length,
        lowStock: prods.filter((p) => p.stock < 50).map((r) => toProduct(r)),
        recentOrders: recent,
      };
    },
  }),

  adminSaveProduct: defineAction({
    description: "Creates a product, or updates it when id is given (admin panel).",
    request: z.object({
      adminToken: z.string().max(200).optional(),
      id: z.number().int().positive().optional(),
      name: z.string().trim().min(2).max(80), brand: z.string().trim().min(1).max(60),
      description: z.string().trim().max(500).default(""), category: z.string().trim().min(2).max(60),
      price: z.number().int().min(1).max(100000), mrp: z.number().int().min(1).max(100000),
      unit: z.string().trim().min(1).max(30), stock: z.number().int().min(0).max(100000),
      imageSlug: z.string().trim().max(40).default("hero"), isVeg: z.boolean().default(true), featured: z.boolean().default(false),
    }),
    response: z.object({ ok: z.boolean(), id: z.number() }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      const vals = { name: args.name, brand: args.brand, description: args.description, category: args.category, price: args.price, mrp: Math.max(args.mrp, args.price), unit: args.unit, stock: args.stock, imageSlug: args.imageSlug || "hero", isVeg: args.isVeg ? 1 : 0, featured: args.featured ? 1 : 0 };
      if (args.id) { await db.update(schema.products).set(vals).where(eq(schema.products.id, args.id)); await syncStoreStock(ctx, args.id, args.stock); ctx.invalidateQueries(); return { ok: true, id: args.id }; }
      const res = await db.insert(schema.products).values({ ...vals, rating: 4.5 }).returning({ id: schema.products.id });
      const newId = res[0]?.id ?? 0;
      if (newId) await syncStoreStock(ctx, newId, args.stock);
      ctx.invalidateQueries();
      return { ok: true, id: newId };
    },
  }),

  adminDeleteProduct: defineAction({
    description: "Deletes a product by id (admin panel).",
    request: z.object({ adminToken: z.string().max(200).optional(), id: z.number().int().positive() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      await db.delete(schema.products).where(eq(schema.products.id, args.id));
      await db.delete(schema.storeStock).where(eq(schema.storeStock.productId, args.id));
      await db.delete(schema.cartItems).where(eq(schema.cartItems.productId, args.id));
      await db.delete(schema.wishlistItems).where(eq(schema.wishlistItems.productId, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  listStores: defineAction({
    description: "Admin only: lists fulfilment stores with per-store in-stock / out-of-stock product counts. Other cities' stock details are never exposed to customers.",
    request: z.object({ adminToken: z.string().max(200).optional() }),
    response: z.object({
      stores: z.array(z.object({
        id: z.number(), name: z.string(), area: z.string(), city: z.string(), address: z.string(), lat: z.number(), lng: z.number(),
        totalProducts: z.number(), inStockProducts: z.number(), lowStockProducts: z.number(), outOfStockProducts: z.number(),
      })),
    }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.adminToken);
      await ensureSeed(ctx);
      const db = ctx.db<typeof schema>();
      const stores = await ensureStores(ctx);
      const rows = await db.select().from(schema.storeStock);
      return {
        stores: stores.map((st) => {
          const mine = rows.filter((r) => r.storeId === st.id);
          return {
            id: st.id, name: st.name, area: st.area, city: st.city, address: st.address, lat: st.lat, lng: st.lng,
            totalProducts: mine.length,
            inStockProducts: mine.filter((r) => r.status === "in_stock").length,
            lowStockProducts: mine.filter((r) => r.status === "low_stock").length,
            outOfStockProducts: mine.filter((r) => r.status === "out_of_stock").length,
          };
        }),
      };
    },
  }),

  adminStoreStock: defineAction({
    description: "Admin only: full per-product, per-store stock matrix across every city, for inventory management.",
    request: z.object({ adminToken: z.string().max(200).optional() }),
    response: z.object({
      rows: z.array(z.object({ productId: z.number(), productName: z.string(), storeId: z.number(), storeName: z.string(), city: z.string(), qty: z.number(), status: availabilityEnum })),
    }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.adminToken);
      await ensureSeed(ctx);
      const db = ctx.db<typeof schema>();
      const stores = await ensureStores(ctx);
      const prods = await db.select().from(schema.products).orderBy(asc(schema.products.name));
      const stock = await db.select().from(schema.storeStock);
      const byKey = new Map(stock.map((r) => [r.productId + ":" + r.storeId, r]));
      const storeById = new Map(stores.map((s) => [s.id, s]));
      const rows = [];
      for (const p of prods) {
        for (const st of stores) {
          const r = byKey.get(p.id + ":" + st.id);
          const qty = r?.qty ?? 0;
          rows.push({ productId: p.id, productName: p.name, storeId: st.id, storeName: st.name, city: storeById.get(st.id)?.city ?? st.city, qty, status: storeAvailability(qty) });
        }
      }
      return { rows };
    },
  }),

  adminSetOrderStatus: defineAction({
    description: "Updates an order's delivery status (admin panel).",
    request: z.object({ adminToken: z.string().max(200).optional(), orderId: z.number().int().positive(), status: z.enum(["Placed", "Packed", "Out for Delivery", "Delivered", "Cancelled"]) }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      await db.update(schema.orders).set({ status: args.status }).where(eq(schema.orders.id, args.orderId));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),
} satisfies ActionsModule;
