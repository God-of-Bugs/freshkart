import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { api, type ApiResponse } from "./api";
import {
  STATES, loadLocation, saveLocation, makeLocation, suggestStateForPincode,
  isValidPincode, storeCityForHub, type Location as DeliveryLocation,
} from "./location";

const FIELDS = actionFields<typeof Actions>();
type Product = ApiResponse<typeof api, "listProducts">["products"][number];
type Order = ApiResponse<typeof api, "listOrders">["orders"][number];

import heroImg from "./assets/products/hero.jpg";
import bananaImg from "./assets/products/banana.jpg";
import appleImg from "./assets/products/apple.jpg";
import mangoImg from "./assets/products/mango.jpg";
import tomatoImg from "./assets/products/tomato.jpg";
import onionImg from "./assets/products/onion.jpg";
import potatoImg from "./assets/products/potato.jpg";
import carrotImg from "./assets/products/carrot.jpg";
import spinachImg from "./assets/products/spinach.jpg";
import milkImg from "./assets/products/milk.jpg";
import eggsImg from "./assets/products/eggs.jpg";
import cheeseImg from "./assets/products/cheese.jpg";
import curdImg from "./assets/products/curd.jpg";
import paneerImg from "./assets/products/paneer.jpg";
import butterImg from "./assets/products/butter.jpg";
import breadImg from "./assets/products/bread.jpg";
import cookiesImg from "./assets/products/cookies.jpg";
import riceImg from "./assets/products/rice.jpg";
import flourImg from "./assets/products/flour.jpg";
import chipsImg from "./assets/products/chips.jpg";
import juiceImg from "./assets/products/juice.jpg";
import coffeeImg from "./assets/products/coffee.jpg";
import teaImg from "./assets/products/tea.jpg";
import honeyImg from "./assets/products/honey.jpg";

const IMAGES: Record<string, string> = {
  hero: heroImg, banana: bananaImg, apple: appleImg, mango: mangoImg, tomato: tomatoImg,
  onion: onionImg, potato: potatoImg, carrot: carrotImg, spinach: spinachImg, milk: milkImg,
  eggs: eggsImg, cheese: cheeseImg, curd: curdImg, paneer: paneerImg, butter: butterImg,
  bread: breadImg, cookies: cookiesImg, rice: riceImg, flour: flourImg, chips: chipsImg,
  juice: juiceImg, coffee: coffeeImg, tea: teaImg, honey: honeyImg,
};
export function imgFor(slug: string): string { return IMAGES[slug] ?? heroImg; }

const inr = (n: number) => "₹" + n.toLocaleString("en-IN");

function availMeta(status: Product["availability"]): { label: string; color: string } {
  if (status === "in_stock") return { label: "In Stock", color: "var(--success)" };
  if (status === "low_stock") return { label: "Low Stock", color: "var(--warning)" };
  return { label: "Out of Stock", color: "var(--danger)" };
}

type Session = { userId: number; name: string; email: string; phone: string; address: string; city: string; state: string; pincode: string; sessionToken: string };

// Last-known catalogue, for an instant first paint (stale-while-revalidate).
// The products query shows this while the live list loads in the background,
// so a repeat visit never sees an empty shop or a "0 products" flash.
const CATALOG_CACHE_KEY = "fk_catalog_v1";
function loadCatalogCache(): { products: Product[]; categories: string[] } | null {
  try {
    const raw = localStorage.getItem(CATALOG_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { products?: unknown; categories?: unknown };
    if (!Array.isArray(parsed.products) || parsed.products.length === 0 || !Array.isArray(parsed.categories)) return null;
    return parsed as { products: Product[]; categories: string[] };
  } catch { return null; }
}
function saveCatalogCache(data: { products: Product[]; categories: string[] }) {
  try { localStorage.setItem(CATALOG_CACHE_KEY, JSON.stringify(data)); } catch { /* ignore */ }
}
// The page behind the overlays is only ever home or a product detail —
// cart, wishlist, orders, account and admin live in drawers/modals now,
// exactly like the approved static site.
type View = { kind: "home" } | { kind: "detail"; id: number };
type PanelKind = "cart" | "wishlist" | "orders" | "admin";

// Server-issued session token storage. The old client-trusted keys
// (fk_session JSON, fk_guest Math.random key) are retired — identity now
// comes only from the server (see the mount effect in App()).
function getStoredToken(): string | null {
  try { return localStorage.getItem("fk_token"); } catch { return null; }
}
function getStoredGuestKey(): string | null {
  try { return localStorage.getItem("fk_guest_key"); } catch { return null; }
}
function storeToken(token: string | null, guestKey: string | null) {
  try {
    if (token) localStorage.setItem("fk_token", token); else localStorage.removeItem("fk_token");
    if (guestKey) localStorage.setItem("fk_guest_key", guestKey); else localStorage.removeItem("fk_guest_key");
  } catch { /* ignore */ }
}

export function App() {
  const qc = useQueryClient();
  const [view, setView] = useState<View>({ kind: "home" });
  // Overlay panels (same pattern as the static site): one drawer/modal at a
  // time slides over the shop instead of replacing the page.
  const [panel, setPanel] = useState<PanelKind | null>(null);
  const [accountOpen, setAccountOpen] = useState(false);
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [success, setSuccess] = useState<{ orderId: number; total: number; paymentLabel: string } | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [sessionToken, setSessionToken] = useState<string | null>(() => getStoredToken());
  const [guestKey, setGuestKey] = useState<string | null>(() => getStoredGuestKey());
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("All");
  const [sort, setSort] = useState<"popular" | "priceLow" | "priceHigh" | "rating" | "discount">("popular");
  const [vegOnly, setVegOnly] = useState(false);
  const [toast, setToast] = useState("");
  // Delivery location (Pan India, 24 states). Saved in localStorage for
  // guests and on the profile for signed-in customers; the hub store city
  // is what the server resolves stock from.
  const [location, setLocation] = useState<DeliveryLocation | null>(() => loadLocation());
  const [locationOpen, setLocationOpen] = useState(false);
  // Quick View drawer: the product detail opens as an overlay over the
  // grid (never a full page), so the same card can be tapped again to
  // close it and the scroll position is kept.
  const [quickViewId, setQuickViewId] = useState<number | null>(null);
  const quickViewTriggerRef = useRef<HTMLElement | null>(null);
  const [catalogCache, setCatalogCache] = useState<{ products: Product[]; categories: string[] } | null>(() => loadCatalogCache());
  const [booted, setBooted] = useState(false);

  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(""), 2600); return () => clearTimeout(t); }, [toast]);

  // First visit: ask for the delivery location before showing any stock
  // (like the approved static site, which opens its location modal on
  // load). Guests and brand-new visitors see it immediately; a signed-in
  // customer whose profile already has a location is handled by the
  // bootstrap below instead (no popup, location restored from the profile).
  useEffect(() => {
    if (loadLocation()) return;
    if (!getStoredToken()) setLocationOpen(true);
  }, []);
  // Once the session has resolved, open the location modal if there is
  // still no location anywhere (covers a guest session that started
  // without one).
  useEffect(() => {
    if (!booted) return;
    if (!location && !session?.city) setLocationOpen(true);
  }, [booted]); // eslint-disable-line react-hooks/exhaustive-deps

  // Bootstrap the server-side session on first load: retire the old
  // client-trusted keys, validate a stored token via getMe, or start a
  // guest session when there is no valid token.
  useEffect(() => {
    try { localStorage.removeItem("fk_session"); localStorage.removeItem("fk_guest"); } catch { /* ignore */ }
    let cancelled = false;
    const init = async () => {
      try {
        const token = getStoredToken();
        if (token) {
          try {
            const me = await api.getMe({ sessionToken: token });
            if (!cancelled && me.signedIn) {
              setSession({ userId: me.userId, name: me.name, email: me.email, phone: me.phone, address: me.address, city: me.city, state: me.state, pincode: me.pincode, sessionToken: token });
              setSessionToken(token);
              // Restore the saved delivery location from the profile
              // (covers a signed-in customer on a device whose
              // localStorage has no location yet) and stop the popup.
              if (me.city) {
                const loc = me.state && me.pincode
                  ? makeLocation(me.state, me.pincode)
                  : { state: "", pincode: "", hub: (me.city === "New Delhi" ? "Delhi" : me.city) as DeliveryLocation["hub"], storeCity: me.city };
                if (loc) { saveLocation(loc); setLocation(loc); setLocationOpen(false); }
              }
              return;
            }
          } catch { /* invalid/expired token — fall through to a guest session */ }
          if (!cancelled) { storeToken(null, null); setSessionToken(null); setGuestKey(null); }
        }
        try {
          const g = await api.startGuestSession({});
          if (cancelled) return;
          storeToken(g.sessionToken, g.guestKey);
          setSessionToken(g.sessionToken);
          setGuestKey(g.guestKey);
        } catch { /* offline — user queries stay disabled until a token exists */ }
      } finally {
        if (!cancelled) setBooted(true);
      }
    };
    void init();
    return () => { cancelled = true; };
  }, []);
  const closeOverlays = () => { setPanel(null); setAccountOpen(false); setCheckoutOpen(false); setSuccess(null); setQuickViewId(null); };
  const go = (v: View) => { closeOverlays(); setView(v); window.scrollTo({ top: 0 }); };
  // Tapping a product opens its Quick View drawer over the grid; tapping
  // the same product again closes it (the double-tap fix). The grid stays
  // visible behind the drawer and the scroll position is kept — the detail
  // used to replace the whole page, so there was nothing left to tap.
  const openProduct = (id: number) => {
    if (quickViewId === id) { setQuickViewId(null); return; }
    quickViewTriggerRef.current = document.activeElement as HTMLElement | null;
    setQuickViewId(id);
  };
  const closeQuickView = () => {
    setQuickViewId(null);
    // Return focus to the card that opened the drawer.
    quickViewTriggerRef.current?.focus?.();
  };
  // The full product page (deep read) — reached from the drawer's
  // "View full details →" link.
  const goDetail = (id: number) => { setQuickViewId(null); go({ kind: "detail", id }); };
  // Nav buttons toggle their panel: one tap opens it, tapping the same
  // button again closes it (the static site's drawer toggle-close).
  const togglePanel = (p: PanelKind) => {
    if (panel === p) { setPanel(null); return; }
    setAccountOpen(false); setCheckoutOpen(false); setSuccess(null);
    setPanel(p);
  };
  const toggleAccount = () => {
    if (accountOpen) { setAccountOpen(false); return; }
    setPanel(null); setCheckoutOpen(false); setSuccess(null);
    setAccountOpen(true);
  };
  const openCheckout = () => {
    setPanel(null); setAccountOpen(false); setSuccess(null);
    setCheckoutOpen(true);
  };
  const closeCheckout = () => { setCheckoutOpen(false); setSuccess(null); };
  // The delivery location decides which hub store's stock the customer
  // sees. A saved location wins; a signed-in profile city is the fallback
  // (restored into `location` by the bootstrap above).
  const city = location?.storeCity ?? session?.city ?? "";

  const isDefaultView = search.trim() === "" && category === "All" && sort === "popular" && !vegOnly;
  // Stale-while-revalidate: the last-known catalogue paints instantly
  // (placeholderData) while the live list refreshes in the background, so
  // a repeat visit never sees an empty shop. Fresh data is cached for the
  // next visit. First visits (no cache) show skeleton cards, never "0".
  const productsQ = useQuery({
    queryKey: ["products", search, category, sort, vegOnly, city],
    queryFn: () => api.listProducts({ search, category, vegOnly, sort, city }),
    placeholderData: isDefaultView ? (catalogCache ?? undefined) : undefined,
    staleTime: 5 * 60 * 1000,
  });
  useEffect(() => {
    if (isDefaultView && productsQ.data && productsQ.data.products.length > 0) {
      saveCatalogCache(productsQ.data);
      setCatalogCache(productsQ.data);
    }
  }, [productsQ.data, isDefaultView]);
  const cartQ = useQuery({ queryKey: ["cart", sessionToken], queryFn: () => api.getCart({ sessionToken: sessionToken ?? "" }), enabled: !!sessionToken });
  const wishQ = useQuery({ queryKey: ["wishlist", sessionToken], queryFn: () => api.getWishlist({ sessionToken: sessionToken ?? "" }), enabled: !!sessionToken });
  const ordersQ = useQuery({ queryKey: ["orders", sessionToken], queryFn: () => api.listOrders({ sessionToken: sessionToken ?? "" }), enabled: !!sessionToken && panel === "orders" });

  // Lock the page scroll while a drawer/modal is open, and let Escape close
  // the topmost overlay (same as the static site).
  useEffect(() => {
    if (!panel && !accountOpen && !checkoutOpen && quickViewId == null && !locationOpen) return;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (checkoutOpen) closeCheckout();
      else if (accountOpen) setAccountOpen(false);
      else if (locationOpen) setLocationOpen(false);
      else if (quickViewId != null) closeQuickView();
      else setPanel(null);
    };
    document.addEventListener("keydown", onKey);
    return () => { document.body.style.overflow = ""; document.removeEventListener("keydown", onKey); };
  }, [panel, accountOpen, checkoutOpen, quickViewId, locationOpen]);

  const cartQty = useMemo(() => { const m = new Map<number, number>(); for (const l of cartQ.data?.lines ?? []) m.set(l.productId, l.qty); return m; }, [cartQ.data]);
  const wishIds = useMemo(() => new Set(wishQ.data?.ids ?? []), [wishQ.data]);

  const setQty = useMutation({
    mutationFn: async (v: { productId: number; qty: number }) => await api.setCartQty({ sessionToken: sessionToken ?? "", productId: v.productId, qty: v.qty }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["cart"] }); },
    onError: (e) => setToast(e instanceof Error ? e.message : "Could not update the cart"),
  });
  const toggleWish = useMutation({
    mutationFn: async (productId: number) => await api.toggleWishlist({ sessionToken: sessionToken ?? "", productId }),
    onSuccess: (r) => { qc.invalidateQueries({ queryKey: ["wishlist"] }); setToast(r.inWishlist ? "Added to your wishlist" : "Removed from your wishlist"); },
    onError: (e) => setToast(e instanceof Error ? e.message : "Could not update the wishlist"),
  });

  const applySession = (s: Session | null) => {
    setSession(s);
    if (s) {
      storeToken(s.sessionToken, null);
      setSessionToken(s.sessionToken);
    } else {
      // Sign out: revoke the server-side session, then start a fresh guest one.
      const token = sessionToken;
      if (token) void api.signOut({ sessionToken: token }).catch(() => {});
      storeToken(null, null);
      setSessionToken(null);
      setGuestKey(null);
      void api.startGuestSession({}).then((g) => {
        storeToken(g.sessionToken, g.guestKey);
        setSessionToken(g.sessionToken);
        setGuestKey(g.guestKey);
      }).catch(() => {});
    }
    qc.invalidateQueries();
  };

  // Confirm a delivery location (state + pincode) from the location modal.
  // The server resolves the hub authoritatively; the location is saved for
  // the session (localStorage) and, when signed in, on the profile too.
  // Returns an error message, or null on success.
  const confirmLocation = async (state: string, pincode: string): Promise<string | null> => {
    if (!state) return "Please choose your state.";
    if (!isValidPincode(pincode)) return "Please enter a valid 6-digit PIN code.";
    try {
      const r = await api.resolveLocation({ state, pincode });
      if (!r.ok) return r.message || "Could not set this location.";
      const loc: DeliveryLocation = { state: r.state, pincode: r.pincode, hub: r.hub as DeliveryLocation["hub"], storeCity: r.storeCity };
      saveLocation(loc);
      setLocation(loc);
      setLocationOpen(false);
      if (session) {
        const upd = await api.updateProfile({ sessionToken: session.sessionToken, phone: session.phone, address: session.address, city: r.storeCity, state: r.state, pincode: r.pincode });
        if (upd.ok) setSession({ ...session, city: upd.city, state: upd.state, pincode: upd.pincode });
      }
      qc.invalidateQueries({ queryKey: ["products"] });
      setToast(`Showing stock for ${r.state} · ${r.pincode}`);
      return null;
    } catch (e) {
      return e instanceof Error ? e.message : "Could not set this location. Please try again.";
    }
  };

  // Payment seam (FIX_SPEC §9 C9): the deferred payment calls still take the
  // legacy client key. Only those two calls use it.
  const legacyUserKey = session ? "user:" + session.userId : (guestKey ?? "guest:anon");

  const cartCount = cartQ.data?.itemCount ?? 0;

  return (
    <div className="future-app min-h-screen bg-[var(--bg)] text-[var(--text)] pb-24 lg:pb-10">
      {/* ── Lime ticker strip ─────────────────────── */}
      <div className="ht-strip" aria-hidden="true">
        <div className="ht-strip-track">
          {[0, 1].map((n) => (
            <span key={n}>
              {["Free delivery over ₹499", "Harvested at 5 AM today", "At your door in 30 minutes", "Not fresh? Instant refund"].map((t) => (
                <span key={t}>{t} <i>✦</i></span>
              ))}
            </span>
          ))}
        </div>
      </div>
      {/* ── Header: floating pill, scrolls away (not sticky) ── */}
      <header className="ht-site">
        <div className="max-w-6xl mx-auto">
          <div className="ht-header-in">
            <button aria-label="FreshKart home" onClick={() => go({ kind: "home" })} className="text-left shrink-0">
              <span className="font-display ht-brand-name">Fresh<span className="ht-brand-kart">Kart</span></span>
              <span className="block ht-brand-tag">Groceries in 30 minutes</span>
            </button>
            <button aria-label={location ? `Deliver to ${location.state}, ${location.pincode}` : "Set your delivery location"} onClick={() => setLocationOpen(true)} className="ht-loc-btn max-sm:hidden">
              <span aria-hidden>📍</span>
              <span className="text-left"><span className="ht-loc-main">{location ? location.state : (session?.city || "Set your location")}</span><br /><span className="ht-loc-sub">{location ? `Deliver to ${location.pincode}` : "Tap to choose where to deliver"}</span></span>
            </button>
            <div className="ht-search flex-1 hidden md:flex">
              <span aria-hidden>🔍</span>
              <input {...FIELDS.listProducts.search} aria-label="Search products" value={search} onChange={(e) => { setSearch(e.target.value); if (view.kind !== "home") go({ kind: "home" }); }} placeholder="Search for atta, milk, vegetables, snacks…" />
            </div>
            <nav className="flex items-center gap-1 ml-auto" aria-label="Main">
              <HeaderBtn label="Wishlist" icon="❤️" badge={wishIds.size} onClick={() => togglePanel("wishlist")} active={panel === "wishlist"} />
              <HeaderBtn label="Orders" icon="📦" onClick={() => togglePanel("orders")} active={panel === "orders"} />
              <HeaderBtn label="Admin" icon="⚙️" onClick={() => togglePanel("admin")} active={panel === "admin"} />
              {session ? (
                <button aria-label="Your account" onClick={toggleAccount} className="ht-user-chip max-sm:hidden">
                  <span className="ht-user-avatar" aria-hidden>{(session.name.trim()[0] ?? "G").toUpperCase()}</span>
                  <span>{session.name.split(" ")[0] ?? "Account"}</span>
                </button>
              ) : (
                <HeaderBtn label="Login" icon="👤" onClick={toggleAccount} active={accountOpen} />
              )}
              <button aria-label="Open cart" aria-expanded={panel === "cart"} onClick={() => togglePanel("cart")} className="ht-cart-btn">
                🛒 Cart{cartCount > 0 && <span className="ht-cart-count">{cartCount}</span>}
              </button>
            </nav>
            <div className="ht-search md:hidden w-full">
              <span aria-hidden>🔍</span>
              <input {...FIELDS.listProducts.search} aria-label="Search products" value={search} onChange={(e) => { setSearch(e.target.value); if (view.kind !== "home") go({ kind: "home" }); }} placeholder="Search for atta, milk, vegetables, snacks…" />
            </div>
          </div>
        </div>
      </header>

      <main key={view.kind === "detail" ? `detail-${view.id}` : view.kind} className="view-enter max-w-6xl mx-auto px-4">
        {view.kind === "home" && (
          <HomeView
            products={productsQ.data?.products ?? []} categories={productsQ.data?.categories ?? ["All"]}
            loading={productsQ.isPending} error={productsQ.isError}
            category={category} setCategory={setCategory} sort={sort} setSort={setSort}
            vegOnly={vegOnly} setVegOnly={setVegOnly} search={search} location={location}
            onSetLocation={() => setLocationOpen(true)}
            cartQty={cartQty} wishIds={wishIds}
            onQty={(id, q) => setQty.mutate({ productId: id, qty: q })}
            onWish={(id) => toggleWish.mutate(id)}
            onOpen={openProduct}
            onNotify={(p) => setToast(`We'll let you know when ${p.name} is back in stock`)}
          />
        )}
        {view.kind === "detail" && (
          <DetailView id={view.id} city={city} location={location} cartQty={cartQty} wishIds={wishIds}
            onQty={(id, q) => setQty.mutate({ productId: id, qty: q })}
            onWish={(id) => toggleWish.mutate(id)}
            onOpen={goDetail}
            onNotify={(p) => setToast(`We'll let you know when ${p.name} is back in stock`)}
            onBack={() => go({ kind: "home" })} onCart={() => togglePanel("cart")}
            onSetLocation={() => setLocationOpen(true)} />
        )}
      </main>

      <Footer categories={productsQ.data?.categories ?? ["All"]} onCategory={(c) => { setCategory(c); go({ kind: "home" }); }} setToast={setToast} />

      {/* ── Drawers + modals (same pattern as the approved static site) ── */}
      {panel === "cart" && (
        <Drawer title="My Cart" sub={cartCount > 0 ? `${cartCount} item${cartCount > 1 ? "s" : ""} · ${inr(cartQ.data?.subtotal ?? 0)}` : "Fresh picks, ready to check out"} onClose={() => setPanel(null)}
          foot={cartCount > 0 ? <button onClick={openCheckout} className="btn-primary w-full rounded-full font-extrabold py-4">Proceed to Checkout → {inr((cartQ.data?.subtotal ?? 0) + ((cartQ.data?.subtotal ?? 0) >= 499 ? 0 : 40))}</button> : undefined}>
          <CartView lines={cartQ.data?.lines ?? []} subtotal={cartQ.data?.subtotal ?? 0} mrpTotal={cartQ.data?.mrpTotal ?? 0}
            onQty={(id, q) => setQty.mutate({ productId: id, qty: q })}
            onShop={() => go({ kind: "home" })} imgFor={imgFor} />
        </Drawer>
      )}
      {panel === "wishlist" && (
        <Drawer title="My Wishlist" sub={`${(wishQ.data?.products ?? []).length} saved item${(wishQ.data?.products ?? []).length === 1 ? "" : "s"}`} onClose={() => setPanel(null)}>
          {(wishQ.data?.products ?? []).length === 0 ? (
            <EmptyState icon="🤍" title="Your wishlist is empty" sub="Tap the heart on any product and it will be saved here for later." action="Browse Products" onAction={() => go({ kind: "home" })} />
          ) : (
            <div>
              {(wishQ.data?.products ?? []).map((p) => {
                const qty = cartQty.get(p.id) ?? 0;
                const effStock = p.localQty ?? p.stock;
                return (
                  <div key={p.id} className="ht-cart-item">
                    <button onClick={() => openProduct(p.id)} aria-label={`View details of ${p.name}`} className="shrink-0">
                      <img src={imgFor(p.imageSlug)} alt={p.name} />
                    </button>
                    <div className="ht-ci-main">
                      <button onClick={() => openProduct(p.id)} className="ht-ci-name text-left hover:text-[var(--accent)]">{p.name}</button>
                      <div className="ht-ci-unit">{p.unit}</div>
                      <div className="ht-ci-row">
                        <span className="ht-ci-price">{inr(p.price)}</span>
                        {effStock === 0 ? (
                          <span className="text-xs font-bold text-[var(--danger)]">Out of stock</span>
                        ) : qty === 0 ? (
                          <button aria-label={`Add ${p.name} to cart`} onClick={() => setQty.mutate({ productId: p.id, qty: 1 })} className="ht-add-btn">ADD</button>
                        ) : (
                          <span className="ht-stepper">
                            <button aria-label={`Decrease quantity of ${p.name}`} onClick={() => setQty.mutate({ productId: p.id, qty: qty - 1 })}>−</button>
                            <b className="qty" aria-label={`Quantity ${qty}`}>{qty}</b>
                            <button aria-label={`Increase quantity of ${p.name}`} onClick={() => setQty.mutate({ productId: p.id, qty: Math.min(qty + 1, effStock) })}>+</button>
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </Drawer>
      )}
      {panel === "orders" && (
        <Drawer title="My Orders" sub={`${(ordersQ.data?.orders ?? []).length} order${(ordersQ.data?.orders ?? []).length === 1 ? "" : "s"}`} onClose={() => setPanel(null)}>
          {(ordersQ.data?.orders ?? []).length === 0 ? (
            <EmptyState icon="🧺" title="No orders yet" sub="Place your first order and fresh groceries will be on their way." action="Start Shopping" onAction={() => go({ kind: "home" })} />
          ) : (
            <div className="space-y-3">{(ordersQ.data?.orders ?? []).map((o) => <OrderCard key={o.id} o={o} />)}</div>
          )}
        </Drawer>
      )}
      {panel === "admin" && (
        <Drawer title="Admin Panel" sub="The store control room — products, orders and inventory" wide onClose={() => setPanel(null)}>
          <AdminView setToast={setToast} onOpen={openProduct} />
        </Drawer>
      )}
      {/* ── Location modal (opens on first load, like the static site) ── */}
      {locationOpen && (
        <Modal onClose={() => setLocationOpen(false)}>
          <LocationView initialState={location?.state ?? ""} initialPincode={location?.pincode ?? ""} onConfirm={confirmLocation} />
        </Modal>
      )}
      {/* ── Quick View drawer (product detail as an overlay) ── */}
      {quickViewId != null && (
        <QuickView id={quickViewId} city={city} location={location} cartQty={cartQty} wishIds={wishIds}
          onQty={(id, q) => setQty.mutate({ productId: id, qty: q })}
          onWish={(id) => toggleWish.mutate(id)}
          onNotify={(p) => setToast(`We'll let you know when ${p.name} is back in stock`)}
          onClose={closeQuickView} onFullDetails={goDetail}
          onCart={() => { setQuickViewId(null); togglePanel("cart"); }}
          onSetLocation={() => { setQuickViewId(null); setLocationOpen(true); }} />
      )}
      {accountOpen && (
        <Modal onClose={() => setAccountOpen(false)}>
          <AccountView session={session} guestKey={guestKey} applySession={applySession} setToast={setToast} onOrders={() => { setAccountOpen(false); setPanel("orders"); }} />
        </Modal>
      )}
      {checkoutOpen && (
        <Modal wide onClose={closeCheckout}>
          {success ? (
            <div className="py-8 text-center max-w-md mx-auto">
              <div className="text-6xl" aria-hidden>🎉</div>
              <h1 className="font-display text-3xl font-extrabold mt-4">Order placed successfully</h1>
              <p className="text-[var(--dim)] mt-2">Order <strong className="text-[var(--text)]">#{success.orderId}</strong> · Total <strong className="text-[var(--text)]">{inr(success.total)}</strong></p>
              <p className="text-[var(--dim)] mt-1 text-sm">{success.paymentLabel}</p>
              <p className="text-[var(--dim)] mt-1 text-sm">Your groceries will arrive in your selected slot. You can follow the delivery status on the Orders page.</p>
              <div className="flex gap-3 justify-center mt-6">
                <button onClick={() => { closeCheckout(); setPanel("orders"); }} className="btn-primary rounded-full font-bold px-6 py-3">Track Order</button>
                <button onClick={() => { closeCheckout(); go({ kind: "home" }); }} className="rounded-full border border-[var(--border)] font-bold px-6 py-3">Continue Shopping</button>
              </div>
            </div>
          ) : (
            <CheckoutView userKey={legacyUserKey} session={session} subtotal={cartQ.data?.subtotal ?? 0}
              onDone={(orderId, total, paymentLabel) => setSuccess({ orderId, total, paymentLabel })}
              onBack={() => { setCheckoutOpen(false); setPanel("cart"); }} />
          )}
        </Modal>
      )}

      {/* Mobile cart bar + bottom nav */}
      {cartCount > 0 && panel !== "cart" && !checkoutOpen && (
        <button aria-label="View cart and checkout" onClick={() => togglePanel("cart")} className="anim-bar-up btn-primary fixed bottom-16 lg:hidden left-4 right-4 z-40 rounded-2xl font-bold py-3.5 px-5 flex justify-between shadow-xl">
          <span>{cartCount} item{cartCount > 1 ? "s" : ""} · {inr(cartQ.data?.subtotal ?? 0)}</span><span>View Cart →</span>
        </button>
      )}
      <nav className="fixed bottom-0 inset-x-0 z-40 bg-[var(--surface)] border-t border-[var(--border)] pb-safe lg:hidden" aria-label="Bottom">
        <div className="grid grid-cols-5">
          <BottomBtn label="Home" icon="🏠" active={view.kind === "home" && !panel && !accountOpen} onClick={() => go({ kind: "home" })} />
          <BottomBtn label="Wishlist" icon="❤️" active={panel === "wishlist"} onClick={() => togglePanel("wishlist")} />
          <BottomBtn label="Cart" icon="🛒" active={panel === "cart"} onClick={() => togglePanel("cart")} />
          <BottomBtn label="Orders" icon="📦" active={panel === "orders"} onClick={() => togglePanel("orders")} />
          <BottomBtn label="Account" icon="👤" active={accountOpen} onClick={toggleAccount} />
        </div>
      </nav>

      {toast && <div role="status" className="anim-slide-up fixed bottom-32 lg:bottom-8 left-1/2 -translate-x-1/2 z-[110] border-[1.5px] border-[var(--lime)] bg-[var(--text)] text-[var(--bg)] font-semibold text-sm px-5 py-3 rounded-full shadow-2xl max-w-[90vw] text-center">{toast}</div>}
    </div>
  );
}

/* ── Drawer + modal shells (same pattern as the approved static site) ── */
function Drawer({ title, sub, wide, foot, onClose, focusOnOpen, children }: { title: string; sub?: string; wide?: boolean; foot?: ReactNode; onClose: () => void; focusOnOpen?: boolean; children: ReactNode }) {
  return (
    <>
      <div className="ht-scrim" onClick={onClose} aria-hidden="true" />
      <aside className={`ht-drawer${wide ? " ht-drawer-wide" : ""}`} role="dialog" aria-label={title}>
        <div className="ht-drawer-head">
          <div><h3>{title}</h3>{sub ? <p>{sub}</p> : null}</div>
          <button className="ht-icon-btn" onClick={onClose} aria-label={`Close ${title}`} autoFocus={focusOnOpen}>✕</button>
        </div>
        <div className="ht-drawer-body">{children}</div>
        {foot ? <div className="ht-drawer-foot">{foot}</div> : null}
      </aside>
    </>
  );
}
function Modal({ wide, onClose, children }: { wide?: boolean; onClose: () => void; children: ReactNode }) {
  return (
    <div className="ht-modal-scrim" onClick={onClose}>
      <div className={`ht-modal${wide ? " ht-modal-wide" : ""}`} role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <button className="ht-icon-btn ht-modal-close" onClick={onClose} aria-label="Close">✕</button>
        {children}
      </div>
    </div>
  );
}

function HeaderBtn({ label, icon, onClick, active, badge }: { label: string; icon: string; onClick: () => void; active?: boolean; badge?: number }) {
  return (
    <button aria-label={label} onClick={onClick} className={`relative max-sm:hidden flex flex-col items-center px-2.5 py-1.5 rounded-xl text-[11px] font-semibold min-w-[3.25rem] ${active ? "text-[var(--accent)] bg-[var(--surface2)]" : "text-[var(--dim)]"}`}>
      <span className="text-lg leading-none" aria-hidden>{icon}</span>{label}
      {badge != null && badge > 0 && <span className="absolute top-0 right-1 bg-[var(--tomato)] text-white text-[10px] font-extrabold rounded-full min-w-[17px] h-[17px] flex items-center justify-center px-1 border-[1.5px] border-white">{badge}</span>}
    </button>
  );
}
function BottomBtn({ label, icon, onClick, active }: { label: string; icon: string; onClick: () => void; active?: boolean }) {
  return <button aria-label={label} onClick={onClick} className={`flex flex-col items-center py-2 text-[11px] font-semibold min-h-[3.25rem] justify-center ${active ? "text-[var(--accent)]" : "text-[var(--dim)]"}`}><span className="text-xl leading-none" aria-hidden>{icon}</span>{label}</button>;
}
function EmptyState({ icon, title, sub, action, onAction }: { icon: string; title: string; sub: string; action: string; onAction: () => void }) {
  return (
    <div className="ht-empty-state">
      <div className="text-4xl" aria-hidden>{icon}</div>
      <b>{title}</b>
      <p className="text-sm mt-1">{sub}</p>
      <button onClick={onAction} className="btn-primary mt-4 rounded-full font-bold px-6 py-3">{action}</button>
    </div>
  );
}

/* ── Home ─────────────────────────────────── */
function HomeView(props: {
  products: Product[]; categories: string[]; loading: boolean; error: boolean;
  category: string; setCategory: (c: string) => void;
  sort: "popular" | "priceLow" | "priceHigh" | "rating" | "discount"; setSort: (s: "popular" | "priceLow" | "priceHigh" | "rating" | "discount") => void;
  vegOnly: boolean; setVegOnly: (v: boolean) => void; search: string;
  location: DeliveryLocation | null; onSetLocation: () => void;
  cartQty: Map<number, number>; wishIds: Set<number>;
  onQty: (id: number, q: number) => void; onWish: (id: number) => void; onOpen: (id: number) => void; onNotify: (p: Product) => void;
}) {
  // Today's Best Deals, like the approved static site: the biggest savings
  // (20% off or more), best discount first, top 4 only.
  const deals = useMemo(() => props.products
    .filter((p) => p.mrp > p.price && (p.mrp - p.price) / p.mrp >= 0.2)
    .sort((a, b) => (b.mrp - b.price) / b.mrp - (a.mrp - a.price) / a.mrp)
    .slice(0, 4), [props.products]);
  // Hero stat is the live catalogue size: unique products, not duplicated rows.
  const uniqueCount = new Set(props.products.map((p) => p.name)).size;
  const scrollToShop = () => { document.getElementById("ht-shop")?.scrollIntoView({ behavior: "smooth", block: "start" }); };
  const justArrived = deals[0];
  const hasLocation = props.location != null;
  const loadingEmpty = props.loading && props.products.length === 0;
  // Stock line under the grid heading, like the static site.
  const stockLine = hasLocation
    ? `Showing stock for ${props.location!.state} · ${props.location!.pincode} only`
    : "Set your delivery location to see live stock for your area";

  // Hero entrance + photo parallax, exactly like the static site's
  // hand-built motion (Web Animations API, staggered settle; the photo
  // drifts gently with the pointer on desktop).
  const heroRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const hero = heroRef.current;
    if (!hero || reduceMotion) return;
    const items = hero.querySelectorAll(".ht-hero-text > *, .ht-arch-wrap");
    items.forEach((el, i) => {
      (el as HTMLElement).animate(
        [
          { opacity: 0, transform: "translateY(22px) scale(.985)" },
          { opacity: 1, transform: "translateY(0) scale(1)", offset: 0.72 },
          { opacity: 1, transform: "translateY(0) scale(1)" },
        ],
        { duration: 620, delay: 90 * i, easing: "cubic-bezier(.22,1.25,.36,1)", fill: "backwards" },
      );
    });
    const wrap = hero.querySelector(".ht-arch-wrap") as HTMLElement | null;
    if (!wrap || !window.matchMedia("(pointer: fine)").matches) return;
    const onMove = (e: MouseEvent) => {
      const r = wrap.getBoundingClientRect();
      const x = (e.clientX - r.left) / r.width - 0.5;
      const y = (e.clientY - r.top) / r.height - 0.5;
      const img = wrap.querySelector(".ht-arch-img img") as HTMLElement | null;
      if (img) img.style.transform = `scale(1.06) translate(${x * -10}px, ${y * -8}px)`;
    };
    const onLeave = () => {
      const img = wrap.querySelector(".ht-arch-img img") as HTMLElement | null;
      if (img) img.style.transform = "";
    };
    wrap.addEventListener("mousemove", onMove);
    wrap.addEventListener("mouseleave", onLeave);
    return () => { wrap.removeEventListener("mousemove", onMove); wrap.removeEventListener("mouseleave", onLeave); };
  }, []);
  return (
    <div>
      {/* ── Hero: harvest board (arch photo + rotating badge) ── */}
      <section className="ht-hero" aria-label="Fresh groceries" ref={heroRef}>
        <div className="ht-hero-text">
          <span className="ht-hero-badge">Live now · Morning harvest is in</span>
          <h1 className="ht-h1 font-display">Morning-<span className="ht-outline">fresh,</span><br />market-honest,<br /><em>home in 30 min.</em></h1>
          <p className="ht-hero-copy">FreshKart is not a warehouse dump — your vegetables, dairy and staples are picked fresh every morning from your nearest store, quality-checked by hand, and rushed to your door in as little as 30 minutes.</p>
          <div className="ht-hero-cta">
            <button className="ht-btn ht-btn-primary" onClick={scrollToShop}>Shop today's harvest →</button>
            <button className="ht-btn ht-btn-ghost" onClick={props.onSetLocation}>Change delivery location</button>
          </div>
          <div className="ht-harvest-note" aria-label="Today at FreshKart">
            <div><span>Harvested</span><b>5:00 AM</b></div>
            <div><span>Avg. delivery</span><b>30 min</b></div>
            <div><span>Rated by you</span><b>4.8 / 5 ★</b></div>
          </div>
          <div className="ht-hero-stats">
            <div><b>{loadingEmpty ? "…" : uniqueCount}</b><span>Fresh picks daily</span></div>
            <div><b>{STATES.length} states</b><span>Pan-India delivery</span></div>
            <div><b>₹499+</b><span>Free delivery</span></div>
          </div>
        </div>
        <div className="ht-arch-wrap">
          <div className="ht-arch-img"><img src={heroImg} alt="A colourful market stall of fresh vegetables and fruit" fetchPriority="high" /></div>
          <div className="ht-spin-badge" aria-hidden="true">
            <svg viewBox="0 0 120 120"><defs><path id="htCircPath" d="M60,60 m-46,0 a46,46 0 1,1 92,0 a46,46 0 1,1 -92,0" /></defs><circle cx="60" cy="60" r="58" fill="#FFFDF4" stroke="#0C3520" strokeWidth="1.5" /><text fontSize="12.5" fontWeight="800" letterSpacing="3.5" fill="#0C3520"><textPath href="#htCircPath">FRESH • DAILY • FRESHKART • </textPath></text></svg>
            <span className="ht-spin-core">🌿</span>
          </div>
          <div className="ht-float-card ht-fc1"><span>Just arrived</span><b>{justArrived ? `${justArrived.name} · ${inr(justArrived.price)}` : "Desi Tomatoes · ₹32"}</b></div>
          <div className="ht-float-card ht-fc2"><span>Delivery promise</span><b>Packed fresh · at your door in ~30 min</b></div>
        </div>
      </section>

      {/* ── Trust: numbered tickets ── */}
      <div className="ht-trust" aria-label="Why FreshKart">
        {[
          { no: "01", icon: "🚚", title: "Free delivery over ₹499", sub: "₹40 delivery fee below that" },
          { no: "02", icon: "🌿", title: "100% freshness guarantee", sub: "Not fresh? Instant refund" },
          { no: "03", icon: "🛡️", title: "Secure online payments", sub: "UPI, cards and cash on delivery" },
          { no: "04", icon: "↩️", title: "Easy returns", sub: "Instant refunds, no questions" },
        ].map((t) => (
          <div key={t.no} className="ht-trust-item" data-no={t.no}>
            <span className="ht-trust-ic" aria-hidden>{t.icon}</span>
            <div><b>{t.title}</b><span>{t.sub}</span></div>
          </div>
        ))}
      </div>

      {!hasLocation && (
        <div className="mt-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3 flex flex-wrap items-center gap-3">
          <p className="text-sm"><strong>Set your delivery location</strong> <span className="text-[var(--dim)]">to see live availability at the store near you.</span></p>
          <button onClick={props.onSetLocation} className="btn-primary rounded-full font-bold px-4 py-2 text-sm ml-auto" aria-label="Set your delivery location">Set Location</button>
        </div>
      )}
      {hasLocation && (
        <p className="mt-3 text-sm text-[var(--dim)]">Showing availability for <strong className="text-[var(--text)]">📍 {props.location!.state} · {props.location!.pincode}</strong> — stock at your nearest FreshKart store ({props.location!.storeCity}).</p>
      )}

      <div className="ht-controls" id="ht-shop">
        <div className="ht-chips" role="tablist" aria-label="Categories">
          {props.categories.map((c) => (
            <button key={c} role="tab" aria-selected={props.category === c} aria-label={`Category ${c}`}
              onClick={() => props.setCategory(props.category === c && c !== "All" ? "All" : c)}
              className={`ht-chip ${props.category === c ? "active" : ""}`}>
              {c}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-3 mt-3">
          <button type="button" className="ht-veg-toggle" aria-pressed={props.vegOnly} onClick={() => props.setVegOnly(!props.vegOnly)}>
            <span className="ht-veg-track" aria-hidden /><span className="ht-veg-dot" aria-hidden />Veg only
          </button>
          <label className="ht-sort-wrap">Sort:
            <select aria-label="Sort products" value={props.sort} onChange={(e) => props.setSort(e.target.value as typeof props.sort)}>
              <option value="popular">Popular</option>
              <option value="priceLow">Price: Low to High</option>
              <option value="priceHigh">Price: High to Low</option>
              <option value="discount">Discount</option>
              <option value="rating">Rating</option>
            </select>
          </label>
          <span className="text-sm text-[var(--dim)] ml-auto font-bold" role="status">{loadingEmpty ? "…" : props.products.length === 1 ? "1 product" : `${props.products.length} products`}</span>
        </div>
      </div>

      {props.error && <p className="py-16 text-center text-[var(--danger)]">Products could not be loaded. Please refresh the page and try again.</p>}
      {/* Skeleton shop while the first load is still coming in — the shell
          (header, hero, controls, card shapes) is already painted, so the
          page never shows "0 products" or a bare spinner. */}
      {loadingEmpty && !props.error && (
        <>
          <p className="text-center text-sm text-[var(--dim)] pt-4" role="status">Warming up the store… fresh stock is on its way.</p>
          <section className="ht-block" aria-label="Today's best deals">
            <div className="ht-section-head"><span className="ht-sec-index">01</span><div><h2 className="font-display">Today's Best Deals</h2><p>Biggest savings, refreshed daily — hand-picked this morning</p></div></div>
            <div className="product-grid grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3 sm:gap-4 py-4" aria-hidden="true">
              {[0, 1, 2, 3].map((i) => <ProductCardSkeleton key={i} />)}
            </div>
          </section>
          <section className="ht-block" aria-label="All products">
            <div className="ht-section-head"><span className="ht-sec-index">02</span><div><h2 className="font-display">All Products</h2><p>{stockLine}</p></div></div>
            <div className="product-grid grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3 sm:gap-4 py-4" aria-hidden="true">
              {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => <ProductCardSkeleton key={i} />)}
            </div>
          </section>
        </>
      )}
      {!props.loading && props.products.length === 0 && !props.error && (
        <EmptyState icon="🔍" title="No products found" sub="Try a different search or category." action="View All Products" onAction={() => props.setCategory("All")} />
      )}

      {!loadingEmpty && props.category === "All" && !props.search && deals.length > 0 && (
        <section className="ht-block" aria-label="Today's best deals">
          <div className="ht-section-head"><span className="ht-sec-index">01</span><div><h2 className="font-display">Today's Best Deals</h2><p>Biggest savings, refreshed daily — hand-picked this morning</p></div></div>
          <div className="product-grid grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3 sm:gap-4 py-4">
            {deals.map((p) => (
              <ProductCard key={p.id} p={p} qty={props.cartQty.get(p.id) ?? 0} wished={props.wishIds.has(p.id)} onQty={(q) => props.onQty(p.id, q)} onWish={() => props.onWish(p.id)} onOpen={() => props.onOpen(p.id)} onNotify={() => props.onNotify(p)} hasLocation={hasLocation} onSetLocation={props.onSetLocation} />
            ))}
          </div>
        </section>
      )}

      {!loadingEmpty && props.products.length > 0 && (
        <section className="ht-block" aria-label="All products">
          <div className="ht-section-head"><span className="ht-sec-index">02</span><div><h2 className="font-display">{props.category === "All" ? "All Products" : props.category}</h2><p>{stockLine}</p></div></div>
          <div className="product-grid grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3 sm:gap-4 py-4">
            {props.products.map((p) => (
              <ProductCard key={p.id} p={p} qty={props.cartQty.get(p.id) ?? 0} wished={props.wishIds.has(p.id)} onQty={(q) => props.onQty(p.id, q)} onWish={() => props.onWish(p.id)} onOpen={() => props.onOpen(p.id)} onNotify={() => props.onNotify(p)} hasLocation={hasLocation} onSetLocation={props.onSetLocation} />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
/* ── Footer: forest, giant outline word ───── */
function Footer(props: { categories: string[]; onCategory: (c: string) => void; setToast: (t: string) => void }) {
  const year = new Date().getFullYear();
  // Shop list mirrors the static site: the category list without "All".
  const shop = props.categories.filter((c) => c !== "All");
  const support: Array<[string, string]> = [
    ["Track your order", "Track your order from the Orders section — live status appears as soon as your order is packed."],
    ["Returns & refunds", "Damaged or not fresh? Raise it from Orders within 24 hours and the amount is refunded to the original payment method."],
    ["Delivery charges", "Delivery is free on orders above ₹499. Below that, a flat ₹40 delivery fee applies."],
    ["Payment options", "We accept UPI, credit and debit cards, and cash on delivery. All online payments are processed over an encrypted connection."],
  ];
  const company: Array<[string, string]> = [
    ["About FreshKart", "FreshKart is an online grocery store delivering fresh produce, dairy, staples and snacks within the city you order from."],
    ["Contact us", "For support, use the Help links on this page — order issues are answered fastest from the Orders section of your account."],
    ["Privacy policy", "Your account details are used only to deliver your orders and are never sold to third parties."],
    ["Terms of use", "Prices include all taxes. Product images are for representation; actual packs may vary by brand batch."],
  ];
  return (
    <footer className="ht-footer">
      <div className="max-w-6xl mx-auto px-4 sm:px-6">
        <span className="ht-footer-word" aria-hidden>FreshKart</span>
        <div className="ht-footer-grid">
          <div>
            <span className="font-display ht-brand-name">Fresh<span className="ht-brand-kart">Kart</span></span>
            <p style={{ marginTop: 12 }}>Fresh groceries delivered in as little as 30 minutes. Sourced every morning, quality-checked at packing, and priced honestly.</p>
          </div>
          <div>
            <h3>Shop</h3>
            <ul>
              {shop.map((c) => (
                <li key={c}><button onClick={() => props.onCategory(c)}>{c}</button></li>
              ))}
            </ul>
          </div>
          <div>
            <h3>Help</h3>
            <ul>
              {support.map(([label, text]) => (
                <li key={label}><button onClick={() => props.setToast(text)}>{label}</button></li>
              ))}
            </ul>
          </div>
          <div>
            <h3>Company</h3>
            <ul>
              {company.map(([label, text]) => (
                <li key={label}><button onClick={() => props.setToast(text)}>{label}</button></li>
              ))}
            </ul>
          </div>
        </div>
        <div className="ht-footer-bar">
          <span>© {year} FreshKart. All rights reserved.</span>
          <span>All prices include taxes.</span>
        </div>
      </div>
    </footer>
  );
}

/* ── Product card: harvest ticket (same structure as the static site) ─── */
export function ProductCard({ p, qty, wished, onQty, onWish, onOpen, onNotify, hasLocation, onSetLocation }: { p: Product; qty: number; wished: boolean; onQty: (q: number) => void; onWish: () => void; onOpen: () => void; onNotify: () => void; hasLocation: boolean; onSetLocation: () => void }) {
  const off = p.mrp > p.price ? Math.round(((p.mrp - p.price) / p.mrp) * 100) : 0;
  const effStock = p.localQty ?? p.stock;
  const meta = availMeta(p.availability);
  return (
    <article className="product-card flex flex-col h-full">
      <div className="ht-card-img">
        <button aria-label={`View details of ${p.name}`} onClick={onOpen} className="block w-full h-full">
          <img src={imgFor(p.imageSlug)} alt={p.name} loading="lazy" className="w-full h-full object-cover" />
        </button>
        {off >= 10 && <span className="ht-off-badge">{off}% OFF</span>}
        <button aria-label={wished ? `Remove ${p.name} from wishlist` : `Add ${p.name} to wishlist`} onClick={onWish} className="ht-wish-btn">{wished ? "❤️" : "🤍"}</button>
      </div>
      <div className="ht-card-body">
        <p className="ht-card-cat">{p.category}</p>
        <button onClick={onOpen} className="text-left font-bold text-[15px] leading-snug mt-0.5 hover:text-[var(--accent)]" aria-label={`${p.name} details`}>{p.name}</button>
        <p className="text-xs text-[var(--dim)] mt-0.5">
          {p.unit}
          {p.isVeg && <span className="font-bold text-[var(--green)]"> · Veg</span>}
          {effStock > 0 && effStock < 10 ? ` · Only ${effStock} left` : ""}
        </p>
        <p className="ht-card-rating">
          <span className="ht-stars" aria-hidden>★★★★★</span>
          <span>{p.rating.toFixed(1)}</span>
        </p>
        <p className="flex items-center gap-1.5 text-[11px] font-bold mt-1.5">
          <span className="status-dot" style={{ background: meta.color }} aria-hidden />
          <span style={{ color: meta.color }}>{meta.label}</span>
          {p.localCity && <span className="text-[var(--dim)] font-semibold truncate">· in {p.localCity}</span>}
        </p>
        <div className="ht-card-foot">
          <div><span className="font-extrabold text-lg">{inr(p.price)}</span>{p.mrp > p.price && <span className="text-[var(--dim)] line-through text-xs ml-1.5">{inr(p.mrp)}</span>}</div>
          {!hasLocation ? (
            <button aria-label={`Set your delivery location to add ${p.name} to cart`} onClick={onSetLocation} className="ht-notify-btn">Set location</button>
          ) : effStock === 0 ? (
            <button aria-label={`Notify me when ${p.name} is back in stock`} onClick={onNotify} className="ht-notify-btn">Notify me</button>
          ) : qty === 0 ? (
            <button aria-label={`Add ${p.name} to cart`} onClick={() => onQty(1)} className="ht-add-btn">ADD</button>
          ) : (
            <span className="ht-stepper">
              <button aria-label={`Decrease quantity of ${p.name}`} onClick={() => onQty(qty - 1)}>−</button>
              <b className="qty" aria-label={`Quantity ${qty}`}>{qty}</b>
              <button aria-label={`Increase quantity of ${p.name}`} onClick={() => onQty(Math.min(qty + 1, effStock))}>+</button>
            </span>
          )}
        </div>
      </div>
    </article>
  );
}

/* ── Skeleton product card — same shape as a real card, so the grid does
   not jump when the live products land. Shown while the first load is
   still coming in (never a "0 products" flash). ── */
export function ProductCardSkeleton() {
  return (
    <article className="ht-skel-card" aria-hidden="true">
      <div className="ht-card-img"><div className="skeleton w-full h-full" /></div>
      <div className="ht-card-body">
        <div className="skeleton ht-skel-line w-16" />
        <div className="skeleton ht-skel-line w-11/12 mt-1" />
        <div className="skeleton ht-skel-line w-8 mt-1" />
        <div className="skeleton ht-skel-line w-20 mt-1" />
        <div className="ht-card-foot">
          <div className="skeleton ht-skel-line w-16" />
          <div className="skeleton ht-skel-line w-14 h-9 rounded-full" />
        </div>
      </div>
    </article>
  );
}

/* ── Product detail body — shared by the full page and the Quick View
   drawer, so both show the same photo, price, stock and actions. ── */
type LocalAvailability = ApiResponse<typeof api, "getProduct">["localAvailability"];
function ProductDetailBody(props: {
  p: Product; local: LocalAvailability; qty: number; wished: boolean; hasLocation: boolean;
  onQty: (q: number) => void; onWish: () => void; onNotify: () => void;
  onCart: () => void; onSetLocation: () => void; compact?: boolean;
}) {
  const { p } = props;
  const off = p.mrp > p.price ? Math.round(((p.mrp - p.price) / p.mrp) * 100) : 0;
  const effStock = p.localQty ?? p.stock;
  const meta = availMeta(p.availability);
  const local = props.local;
  return (
    <div className={props.compact ? "space-y-4" : "grid md:grid-cols-2 gap-6 mt-2"}>
      <div className="relative rounded-3xl overflow-hidden border border-[var(--border)]">
        <img src={imgFor(p.imageSlug)} alt={p.name} className="w-full aspect-[4/3] object-cover" />
        {off >= 10 && <span className="absolute top-3 left-3 bg-[var(--accent2)] text-white text-sm font-extrabold px-3 py-1.5 rounded-full">{off}% OFF</span>}
      </div>
      <div>
        <p className="text-xs font-bold text-[var(--dim)] uppercase tracking-wide">{p.isVeg ? "🟢 Veg" : "🔴 Non-Veg"} · {p.category} · {p.brand}</p>
        <h1 className="font-display text-3xl font-extrabold mt-1">{p.name}</h1>
        <p className="mt-2"><span className="bg-[var(--surface2)] font-bold text-sm px-2.5 py-1 rounded-full"><span className="ht-stars" aria-hidden>★★★★★</span> {p.rating.toFixed(1)}</span> <span className="text-[var(--dim)] text-sm ml-2">{p.unit}</span></p>
        <p className="text-[var(--dim)] leading-relaxed mt-3">{p.description}</p>
        <div className="flex items-end gap-3 mt-5">
          <span className="font-display text-4xl font-extrabold">{inr(p.price)}</span>
          {p.mrp > p.price && <><span className="text-[var(--dim)] line-through text-lg">{inr(p.mrp)}</span><span className="text-[var(--accent2)] font-extrabold">You save {inr(p.mrp - p.price)}</span></>}
        </div>
        <p className="text-sm mt-2 flex items-center gap-2 flex-wrap">
          <span className="status-dot" style={{ background: meta.color }} aria-hidden />
          {p.availability === "out_of_stock"
            ? <span className="font-bold" style={{ color: meta.color }}>{local ? `Out of stock at your ${local.city} store right now` : "Out of stock right now"}</span>
            : p.availability === "low_stock"
              ? <span className="font-bold" style={{ color: meta.color }}>Low stock — only {effStock} left, order soon</span>
              : <span className="font-bold" style={{ color: meta.color }}>In stock ({effStock} available{local ? ` in ${local.city}` : ""})</span>}
        </p>

        {local ? (
          <div className="mt-4 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
            <p className="font-bold text-sm">Availability near you</p>
            <p className="text-sm text-[var(--dim)] mt-1">🏬 {local.storeName} · {local.area}, {local.city}</p>
            <p className="flex items-center gap-1.5 text-sm font-bold mt-2">
              <span className="status-dot" style={{ background: availMeta(local.status).color }} aria-hidden />
              <span style={{ color: availMeta(local.status).color }}>
                {local.status === "in_stock" ? `In stock · ${local.qty} available` : local.status === "low_stock" ? `Low stock · only ${local.qty} left` : "Out of stock at this store"}
              </span>
            </p>
          </div>
        ) : (
          <div className="mt-4 rounded-2xl border border-dashed border-[var(--border)] bg-[var(--surface)] p-4">
            <p className="text-sm text-[var(--dim)]">Set your delivery location to see availability at the store near you.</p>
            <button onClick={props.onSetLocation} className="btn-primary rounded-full font-bold px-4 py-2 text-sm mt-2" aria-label="Set your delivery location">Set My Location</button>
          </div>
        )}

        <div className="flex flex-wrap gap-3 mt-6">
          {!props.hasLocation ? (
            <button aria-label={`Set your delivery location to add ${p.name} to cart`} onClick={props.onSetLocation} className="btn-primary rounded-full font-extrabold px-8 py-3.5">📍 Set Location to Add</button>
          ) : props.qty === 0 ? (
            <button aria-label={`Add ${p.name} to cart`} disabled={effStock === 0} onClick={() => props.onQty(1)} className="btn-primary rounded-full font-extrabold px-8 py-3.5 disabled:opacity-40">🛒 Add to Cart</button>
          ) : (
            <div className="flex items-center gap-2 bg-[var(--accent)] text-[var(--on-accent)] rounded-full px-2 py-1.5">
              <button aria-label="Decrease quantity" onClick={() => props.onQty(props.qty - 1)} className="w-10 h-10 font-extrabold text-xl">−</button>
              <span className="font-extrabold text-lg min-w-[1.5rem] text-center">{props.qty}</span>
              <button aria-label="Increase quantity" onClick={() => props.onQty(Math.min(props.qty + 1, effStock))} className="w-10 h-10 font-extrabold text-xl">+</button>
            </div>
          )}
          {props.qty > 0 && <button onClick={props.onCart} className="rounded-full bg-[var(--accent2)] text-white font-extrabold px-8 py-3.5">Go to Checkout →</button>}
          <button aria-label="Toggle wishlist" onClick={() => props.onWish()} className="rounded-full border border-[var(--border)] font-bold px-6 py-3.5">{props.wished ? "❤️ Wishlisted" : "🤍 Wishlist"}</button>
        </div>
        {!props.compact && (
          <div className="ht-trust mt-7">
            <div className="ht-trust-item" data-no="01"><span className="ht-trust-ic" aria-hidden>🚀</span><div><b>30 min</b><span>Fast delivery</span></div></div>
            <div className="ht-trust-item" data-no="02"><span className="ht-trust-ic" aria-hidden>🌿</span><div><b>Fresh</b><span>Quality checked</span></div></div>
            <div className="ht-trust-item" data-no="03"><span className="ht-trust-ic" aria-hidden>↩️</span><div><b>Easy Returns</b><span>Instant refund</span></div></div>
          </div>
        )}
      </div>
    </div>
  );
}

/* ── Detail (full page — the deep read, reached from Quick View) ── */
function DetailView({ id, city, location, cartQty, wishIds, onQty, onWish, onOpen, onNotify, onBack, onCart, onSetLocation }: {
  id: number; city: string; location: DeliveryLocation | null; cartQty: Map<number, number>; wishIds: Set<number>;
  onQty: (id: number, q: number) => void; onWish: (id: number) => void; onOpen: (id: number) => void; onNotify: (p: Product) => void;
  onBack: () => void; onCart: () => void; onSetLocation: () => void;
}) {
  const q = useQuery({ queryKey: ["product", id, city], queryFn: () => api.getProduct({ id, city }) });
  if (q.isPending) return <p className="py-16 text-center text-[var(--dim)]">Loading…</p>;
  const p = q.data?.product;
  if (!p) return <EmptyState icon="😕" title="Product not found" sub="This product is no longer available." action="Back to Shop" onAction={onBack} />;
  return (
    <div className="py-5">
      <button onClick={onBack} className="font-bold text-[var(--accent)] min-h-[2.75rem]" aria-label="Back to products">← All Products</button>
      <ProductDetailBody p={p} local={q.data?.localAvailability ?? null} qty={cartQty.get(p.id) ?? 0} wished={wishIds.has(p.id)} hasLocation={location != null}
        onQty={(nq) => onQty(p.id, nq)} onWish={() => onWish(p.id)} onNotify={() => onNotify(p)} onCart={onCart} onSetLocation={onSetLocation} />
      {(q.data?.related ?? []).length > 0 && (
        <section className="mt-10">
          <h2 className="font-display text-xl font-extrabold">You may also like</h2>
          <div className="product-grid grid grid-cols-2 sm:grid-cols-4 gap-3 sm:gap-4 mt-4">
            {(q.data?.related ?? []).map((r) => (
              <ProductCard key={r.id} p={r} qty={cartQty.get(r.id) ?? 0} wished={wishIds.has(r.id)} onQty={(nq) => onQty(r.id, nq)} onWish={() => onWish(r.id)} onOpen={() => onOpen(r.id)} onNotify={() => onNotify(r)} hasLocation={location != null} onSetLocation={onSetLocation} />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

/* ── Quick View — the product detail as a slide-over drawer, not a page.
   The grid stays visible behind it, so tapping the same product card
   again closes it, and the scroll position is kept. ── */
function QuickView({ id, city, location, cartQty, wishIds, onQty, onWish, onNotify, onClose, onFullDetails, onSetLocation, onCart }: {
  id: number; city: string; location: DeliveryLocation | null; cartQty: Map<number, number>; wishIds: Set<number>;
  onQty: (id: number, q: number) => void; onWish: (id: number) => void; onNotify: (p: Product) => void;
  onClose: () => void; onFullDetails: (id: number) => void; onSetLocation: () => void; onCart: () => void;
}) {
  const q = useQuery({ queryKey: ["product", id, city], queryFn: () => api.getProduct({ id, city }) });
  const p = q.data?.product;
  return (
    <Drawer title={p ? p.name : "Quick view"} sub={p ? `${p.category} · ${p.unit}` : "Loading the product…"} wide focusOnOpen onClose={onClose}>
      {q.isPending ? (
        <div aria-hidden="true">
          <div className="skeleton rounded-3xl w-full aspect-[4/3]" />
          <div className="skeleton ht-skel-line w-3/4 mt-4" />
          <div className="skeleton ht-skel-line w-1/2 mt-2" />
          <div className="skeleton ht-skel-line w-full mt-3" />
          <div className="skeleton ht-skel-line w-2/3 mt-2" />
        </div>
      ) : !p ? (
        <EmptyState icon="😕" title="Product not found" sub="This product is no longer available." action="Close" onAction={onClose} />
      ) : (
        <>
          <ProductDetailBody p={p} local={q.data?.localAvailability ?? null} qty={cartQty.get(p.id) ?? 0} wished={wishIds.has(p.id)} hasLocation={location != null}
            onQty={(nq) => onQty(p.id, nq)} onWish={() => onWish(p.id)} onNotify={() => onNotify(p)} onCart={onCart} onSetLocation={onSetLocation} compact />
          <button onClick={() => onFullDetails(p.id)} className="mt-5 font-bold text-[var(--accent)] min-h-[2.75rem]" aria-label={`View full details of ${p.name}`}>View full details →</button>
        </>
      )}
    </Drawer>
  );
}

/* ── Cart (renders inside the cart drawer) ─────────────── */
function CartView({ lines, subtotal, mrpTotal, onQty, onShop }: {
  lines: ApiResponse<typeof api, "getCart">["lines"]; subtotal: number; mrpTotal: number;
  onQty: (id: number, q: number) => void; onShop: () => void;
  imgFor: (s: string) => string;
}) {
  if (lines.length === 0) return <EmptyState icon="🛒" title="Your cart is empty" sub="Add something fresh — vegetables, fruit, milk, snacks and more." action="Start Shopping" onAction={onShop} />;
  const delivery = subtotal >= 499 ? 0 : 40;
  const pct = Math.min(100, Math.round((subtotal / 499) * 100));
  return (
    <div>
      <div>
        {lines.map((l) => (
          <div key={l.productId} className="ht-cart-item">
            <img src={imgFor(l.imageSlug)} alt={l.name} />
            <div className="ht-ci-main">
              <p className="ht-ci-name">{l.name}</p>
              <p className="ht-ci-unit">{l.unit}</p>
              <div className="ht-ci-row">
                <span className="ht-ci-price">{inr(l.price * l.qty)} <span className="text-[var(--dim)] line-through text-xs font-normal">{inr(l.mrp * l.qty)}</span></span>
                <span className="ht-stepper">
                  <button aria-label={`Decrease quantity of ${l.name}`} onClick={() => onQty(l.productId, l.qty - 1)}>−</button>
                  <b className="qty" aria-label={`Quantity ${l.qty}`}>{l.qty}</b>
                  <button aria-label={`Increase quantity of ${l.name}`} onClick={() => onQty(l.productId, Math.min(l.qty + 1, l.stock))}>+</button>
                </span>
              </div>
            </div>
          </div>
        ))}
      </div>
      <button onClick={onShop} className="mt-3 font-bold text-[var(--accent)] min-h-[2.75rem]">+ Add more items</button>
      <div className="ht-free-bar mt-4">
        <p>{delivery === 0 ? "You have unlocked FREE delivery on this order." : `Add ${inr(499 - subtotal)} more for FREE delivery.`}</p>
        <div className="bar"><div className="fill" style={{ width: `${pct}%` }} /></div>
      </div>
      <div className="ht-bill">
        <div className="row"><span>MRP Total</span><span className="line-through">{inr(mrpTotal)}</span></div>
        <div className="row"><span>Item Total</span><span className="font-bold">{inr(subtotal)}</span></div>
        <div className="row"><span>Delivery</span><span className="font-bold">{delivery === 0 ? <span className="free">FREE</span> : inr(delivery)}</span></div>
        <div className="row total"><span>Total to Pay</span><span>{inr(subtotal + delivery)}</span></div>
        <p className="text-[var(--accent)] font-bold text-sm">You save {inr(mrpTotal - subtotal)} on this order</p>
      </div>
    </div>
  );
}

/* ── Orders ───────────────────────────────── */
function OrderCard({ o }: { o: Order }) {
  const steps = ["Placed", "Packed", "Out for Delivery", "Delivered"];
  const idx = steps.indexOf(o.status);
  return (
    <article className="bg-[var(--surface)] border border-[var(--border)] rounded-3xl p-5">
      <div className="flex flex-wrap justify-between gap-2">
        <div><h3 className="font-display font-extrabold">Order #{o.id}</h3><p className="text-xs text-[var(--dim)]">{new Date(o.createdAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })} · Slot: {o.slot}</p></div>
        <span className={`font-extrabold text-sm px-3 py-1.5 rounded-full h-fit ${o.status === "Delivered" ? "bg-green-100 text-green-800" : o.status === "Cancelled" ? "bg-red-100 text-red-700" : "bg-amber-100 text-amber-800"}`}>{o.status}</span>
      </div>
      <p className="text-xs mt-2 flex flex-wrap gap-x-2 gap-y-1">
        <span className="font-bold">Payment:</span>
        <span>{o.paymentMethod === "COD" ? "Cash on Delivery" : o.paymentMethod}</span>
        <span className={o.paymentStatus === "Paid" ? "text-[var(--success)] font-bold" : "text-[var(--dim)] font-semibold"}>· {o.paymentStatus}</span>
        {o.paymentRef && <span className="text-[var(--dim)]">· Ref {o.paymentRef}</span>}
      </p>
      {o.status !== "Cancelled" && (
        <div className="flex items-center gap-1 mt-4" aria-label={`Status progress ${o.status}`}>
          {steps.map((s, i) => (
            <div key={s} className="flex-1"><div className={`h-2 rounded-full ${i <= idx ? "bg-[var(--accent)]" : "bg-[var(--border)]"}`} /><p className={`text-[10px] mt-1 font-semibold ${i <= idx ? "text-[var(--accent)]" : "text-[var(--dim)]"}`}>{s}</p></div>
          ))}
        </div>
      )}
      <ul className="mt-4 space-y-1 text-sm">
        {o.items.map((it, i) => <li key={i} className="flex justify-between"><span>{it.name} <span className="text-[var(--dim)]">× {it.qty} ({it.unit})</span></span><span className="font-semibold">{inr(it.price * it.qty)}</span></li>)}
      </ul>
      <div className="border-t border-[var(--border)] mt-3 pt-3 flex justify-between"><span className="text-[var(--dim)] text-sm">{o.customerName} · {o.phone}</span><span className="font-extrabold">Total {inr(o.total)}</span></div>
      <p className="text-xs text-[var(--dim)] mt-1">📍 {o.address}</p>
    </article>
  );
}

/* ── Checkout + Payment ───────────────────── */
function CheckoutView({ userKey, session, subtotal, onDone, onBack }: {
  userKey: string; session: Session | null; subtotal: number;
  onDone: (orderId: number, total: number, paymentLabel: string) => void; onBack: () => void;
}) {
  const [name, setName] = useState(session?.name ?? "");
  const [phone, setPhone] = useState(session?.phone ?? "");
  const [address, setAddress] = useState(session?.address ?? "");
  const [slot, setSlot] = useState("Today, 6–8 PM");
  const [pay, setPay] = useState<"COD" | "UPI" | "Card">("COD");
  const [step, setStep] = useState<"details" | "payment">("details");
  const [err, setErr] = useState("");
  const [upiId, setUpiId] = useState("");
  const [cardNumber, setCardNumber] = useState("");
  const [cardExpiry, setCardExpiry] = useState("");
  const [cardCvv, setCardCvv] = useState("");
  const [cardName, setCardName] = useState("");
  const delivery = subtotal >= 499 ? 0 : 40;
  const total = subtotal + delivery;

  const placeM = useMutation({
    mutationFn: async (paymentRef: string) => await api.placeOrder({ userKey, customerName: name, phone, address, paymentMethod: pay, slot, paymentRef }),
    onSuccess: (r, paymentRef) => {
      if (r.ok) onDone(r.orderId, r.total, pay === "COD" ? "Payment: Cash on Delivery" : `Paid online via ${pay} · Transaction ${paymentRef}`);
      else setErr(r.message);
    },
    onError: (e) => setErr(e instanceof Error ? e.message : "The order could not be placed. Please try again."),
  });
  const payM = useMutation({
    mutationFn: async () => await api.processPayment({ userKey, method: pay === "Card" ? "Card" : "UPI", amount: total, upiId, cardNumber, cardExpiry, cardCvv, cardName }),
    onSuccess: (r) => { if (r.ok) { setErr(""); placeM.mutate(r.reference); } else setErr(r.message); },
    onError: (e) => setErr(e instanceof Error ? e.message : "Payment failed. Please try again."),
  });
  const busy = payM.isPending || placeM.isPending;

  const submitDetails = () => {
    if (name.trim().length < 2) return setErr("Please enter your full name (at least 2 characters).");
    if (!/^[0-9+\s]{10,15}$/.test(phone.trim())) return setErr("Please enter a valid 10-digit mobile number.");
    if (address.trim().length < 10) return setErr("Please enter your complete address — house number, street, area (at least 10 characters).");
    setErr("");
    if (pay === "COD") placeM.mutate(""); else setStep("payment");
  };
  const submitPayment = () => {
    setErr("");
    if (pay === "UPI" && !/^[\w.\-]{2,}@/.test(upiId.trim())) return setErr("Please enter a valid UPI ID, for example name@okbank.");
    if (pay === "Card") {
      if (cardNumber.replace(/[\s-]/g, "").length < 13) return setErr("Please enter the full card number.");
      if (!/^\d{2}\/\d{2}$/.test(cardExpiry)) return setErr("Enter the card expiry as MM/YY.");
      if (!/^\d{3,4}$/.test(cardCvv)) return setErr("Enter the 3-digit CVV from the back of the card.");
      if (cardName.trim().length < 2) return setErr("Enter the name printed on the card.");
    }
    payM.mutate();
  };

  return (
    <section className="py-6 max-w-2xl mx-auto">
      <button onClick={onBack} className="font-bold text-[var(--accent)] min-h-[2.75rem]" aria-label="Back to cart">← Cart</button>
      <h1 className="font-display text-2xl font-extrabold">{step === "payment" ? "Payment" : "Checkout"}</h1>
      <div className="flex items-center gap-2 mt-3 text-xs font-bold" aria-label="Checkout progress">
        <span className="px-3 py-1.5 rounded-full bg-[var(--accent)] text-[var(--on-accent)]">1 · Delivery Details</span>
        <span className={`px-3 py-1.5 rounded-full ${step === "payment" ? "bg-[var(--accent)] text-[var(--on-accent)]" : "bg-[var(--surface2)] text-[var(--dim)]"}`}>2 · Payment</span>
      </div>

      {step === "details" && (
        <>
          {!session && <p className="text-sm bg-[var(--surface2)] rounded-2xl px-4 py-3 mt-3">You are checking out as a guest. Create an account to save your address and see availability for your location.</p>}
          <div className="bg-[var(--surface)] border border-[var(--border)] rounded-3xl p-5 mt-4 space-y-4">
            <div>
              <label htmlFor="co-name" className="font-bold text-sm">Full Name</label>
              <input id="co-name" {...FIELDS.placeOrder.customerName} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Mayank Kumar" className="w-full mt-1 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-4 py-3 outline-none" />
            </div>
            <div>
              <label htmlFor="co-phone" className="font-bold text-sm">Mobile Number</label>
              <input id="co-phone" {...FIELDS.placeOrder.phone} value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="10-digit mobile number" inputMode="tel" className="w-full mt-1 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-4 py-3 outline-none" />
            </div>
            <div>
              <label htmlFor="co-address" className="font-bold text-sm">Delivery Address</label>
              <textarea id="co-address" {...FIELDS.placeOrder.address} value={address} onChange={(e) => setAddress(e.target.value)} placeholder="House number, street, area, landmark, city, PIN code" rows={3} className="w-full mt-1 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-4 py-3 outline-none" />
            </div>
            <fieldset>
              <legend className="font-bold text-sm">Delivery Slot</legend>
              <div className="grid grid-cols-2 gap-2 mt-2">
                {["Today, 6–8 PM", "Today, 8–10 PM", "Tomorrow, 7–9 AM", "Tomorrow, 6–8 PM"].map((s) => (
                  <button key={s} type="button" aria-pressed={slot === s} aria-label={`Slot ${s}`} onClick={() => setSlot(s)} className={`rounded-xl border px-3 py-3 text-sm font-bold ${slot === s ? "border-[var(--accent)] bg-[var(--surface2)] text-[var(--accent)]" : "border-[var(--border)]"}`}>{s}</button>
                ))}
              </div>
            </fieldset>
            <fieldset>
              <legend className="font-bold text-sm">Payment Method</legend>
              <div className="grid grid-cols-3 gap-2 mt-2">
                {([["UPI", "📱 UPI"], ["Card", "💳 Card"], ["COD", "💵 Cash"]] as const).map(([v, label]) => (
                  <button key={v} type="button" aria-pressed={pay === v} aria-label={`Payment method ${label}`} onClick={() => setPay(v)} className={`rounded-xl border px-3 py-3 text-sm font-bold ${pay === v ? "border-[var(--accent)] bg-[var(--surface2)] text-[var(--accent)]" : "border-[var(--border)]"}`}>{label}</button>
                ))}
              </div>
              <p className="text-xs text-[var(--dim)] mt-2">{pay === "COD" ? "Pay in cash when your order arrives." : pay === "UPI" ? "You will confirm your UPI payment on the next step." : "You will enter your card details on the next step. Card data is never stored."}</p>
            </fieldset>
            <dl className="border-t border-[var(--border)] pt-3 space-y-1.5 text-sm">
              <div className="flex justify-between"><dt className="text-[var(--dim)]">Item total</dt><dd className="font-bold">{inr(subtotal)}</dd></div>
              <div className="flex justify-between"><dt className="text-[var(--dim)]">Delivery</dt><dd className="font-bold">{delivery === 0 ? "FREE" : inr(delivery)}</dd></div>
              <div className="flex justify-between text-base"><dt className="font-extrabold">Total</dt><dd className="font-extrabold">{inr(total)}</dd></div>
            </dl>
            {err && <p role="alert" className="text-[var(--danger)] font-semibold text-sm bg-red-50 rounded-xl px-4 py-3">{err}</p>}
            <button onClick={submitDetails} disabled={busy} className="btn-primary w-full rounded-full font-extrabold py-4 disabled:opacity-50" aria-label="Continue to payment or place order">
              {busy ? "Placing your order…" : pay === "COD" ? `Place Order · ${inr(total)}` : `Continue to Payment · ${inr(total)}`}
            </button>
          </div>
        </>
      )}

      {step === "payment" && (
        <div className="bg-[var(--surface)] border border-[var(--border)] rounded-3xl p-5 mt-4 space-y-4">
          <div className="flex items-center justify-between">
            <p className="font-bold">{pay === "UPI" ? "Pay with UPI" : "Pay with Card"}</p>
            <span className="font-extrabold">{inr(total)}</span>
          </div>
          {pay === "UPI" && (
            <div>
              <label htmlFor="pay-upi" className="font-bold text-sm">Your UPI ID</label>
              <input id="pay-upi" {...FIELDS.processPayment.upiId} value={upiId} onChange={(e) => setUpiId(e.target.value)} placeholder="yourname@okbank" autoComplete="off" className="w-full mt-1 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-4 py-3 outline-none" />
              <p className="text-xs text-[var(--dim)] mt-1.5">A collect request will be sent to this UPI ID. Approve it in your UPI app to complete the payment.</p>
            </div>
          )}
          {pay === "Card" && (
            <div className="space-y-3">
              <div>
                <label htmlFor="pay-cardname" className="font-bold text-sm">Name on Card</label>
                <input id="pay-cardname" {...FIELDS.processPayment.cardName} value={cardName} onChange={(e) => setCardName(e.target.value)} placeholder="Name as printed on the card" autoComplete="cc-name" className="w-full mt-1 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-4 py-3 outline-none" />
              </div>
              <div>
                <label htmlFor="pay-cardnum" className="font-bold text-sm">Card Number</label>
                <input id="pay-cardnum" {...FIELDS.processPayment.cardNumber} value={cardNumber} onChange={(e) => setCardNumber(e.target.value.replace(/[^\d]/g, "").replace(/(\d{4})(?=\d)/g, "$1 "))} placeholder="1234 5678 9012 3456" inputMode="numeric" autoComplete="cc-number" className="w-full mt-1 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-4 py-3 outline-none tracking-wider" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="pay-exp" className="font-bold text-sm">Expiry (MM/YY)</label>
                  <input id="pay-exp" {...FIELDS.processPayment.cardExpiry} value={cardExpiry} onChange={(e) => setCardExpiry(e.target.value)} placeholder="MM/YY" inputMode="numeric" autoComplete="cc-exp" className="w-full mt-1 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-4 py-3 outline-none" />
                </div>
                <div>
                  <label htmlFor="pay-cvv" className="font-bold text-sm">CVV</label>
                  <input id="pay-cvv" {...FIELDS.processPayment.cardCvv} value={cardCvv} onChange={(e) => setCardCvv(e.target.value.replace(/[^\d]/g, ""))} placeholder="•••" type="password" inputMode="numeric" autoComplete="cc-csc" className="w-full mt-1 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-4 py-3 outline-none" />
                </div>
              </div>
              <p className="text-xs text-[var(--dim)]">Your card number and CVV are used only to process this payment and are never saved.</p>
            </div>
          )}
          {err && <p role="alert" className="text-[var(--danger)] font-semibold text-sm bg-red-50 rounded-xl px-4 py-3">{err}</p>}
          <button onClick={submitPayment} disabled={busy} className="btn-primary w-full rounded-full font-extrabold py-4 disabled:opacity-50 flex items-center justify-center gap-2" aria-label={`Pay ${inr(total)} now`}>
            {busy ? <><span className="spinner" aria-hidden /> Processing payment securely…</> : `🔒 Pay ${inr(total)}`}
          </button>
          <button onClick={() => { setStep("details"); setErr(""); }} disabled={busy} className="w-full rounded-full border border-[var(--border)] font-bold py-3 disabled:opacity-50" aria-label="Back to delivery details">← Back to Details</button>
          <p className="text-[11px] text-[var(--dim)] text-center">Payments currently run through the built-in demo gateway. Connect live Razorpay/Stripe keys in the backend to accept real payments — the checkout flow stays exactly the same.</p>
        </div>
      )}
    </section>
  );
}

/* ── Delivery location (Pan India, 24 states) ─────────────── */
// State + pincode fields, shared by the location modal and the account
// delivery-details form. The pincode suggests a state (first-two-digit
// prefix) — the dropdown is always the authority and can override it.
function LocationFields(props: {
  state: string; pincode: string;
  onStateChange: (s: string) => void; onPincodeChange: (p: string) => void;
  disabled?: boolean; idPrefix: string;
}) {
  const [suggested, setSuggested] = useState<string | null>(null);
  const onPinChange = (v: string) => {
    const digits = v.replace(/\D/g, "").slice(0, 6);
    props.onPincodeChange(digits);
    if (digits.length >= 2) {
      const s = suggestStateForPincode(digits);
      setSuggested(s);
      // Auto-fill the dropdown only while it is still empty — the user can
      // always override the suggestion (prefixes overlap across states).
      if (s && !props.state) props.onStateChange(s);
    } else setSuggested(null);
  };
  const hub = props.state ? STATES.find((s) => s.name === props.state)?.hub : null;
  return (
    <div className="space-y-3">
      <div>
        <label htmlFor={`${props.idPrefix}-state`} className="font-bold text-sm">Your State</label>
        <select id={`${props.idPrefix}-state`} aria-label="Your state" value={props.state} disabled={props.disabled}
          onChange={(e) => props.onStateChange(e.target.value)}
          className="w-full mt-1 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-4 py-3 outline-none">
          <option value="">Select your state…</option>
          {STATES.map((s) => <option key={s.name} value={s.name}>{s.name}</option>)}
        </select>
        {hub && <p className="text-xs text-[var(--dim)] mt-1.5">Nearest FreshKart store: {storeCityForHub(hub)} — your stock and prices come from there.</p>}
      </div>
      <div>
        <label htmlFor={`${props.idPrefix}-pin`} className="font-bold text-sm">PIN Code</label>
        <input id={`${props.idPrefix}-pin`} value={props.pincode} disabled={props.disabled}
          onChange={(e) => onPinChange(e.target.value)} placeholder="e.g. 834001" inputMode="numeric" maxLength={6}
          className="w-full mt-1 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-4 py-3 outline-none" />
        {suggested && suggested !== props.state && (
          <p className="text-xs text-[var(--dim)] mt-1.5">This PIN code is usually in {suggested} — pick it above or choose another state.</p>
        )}
      </div>
    </div>
  );
}

/* Location modal content — "Select your location", opened on first load
   like the approved static site. */
function LocationView({ initialState, initialPincode, onConfirm }: {
  initialState: string; initialPincode: string;
  onConfirm: (state: string, pincode: string) => Promise<string | null>;
}) {
  const [state, setState] = useState(initialState);
  const [pincode, setPincode] = useState(initialPincode);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setErr("");
    if (!state) return setErr("Please choose your state.");
    if (!isValidPincode(pincode)) return setErr("Please enter a valid 6-digit PIN code.");
    setBusy(true);
    const e = await onConfirm(state, pincode);
    setBusy(false);
    if (e) setErr(e);
  };
  return (
    <section className="py-6 max-w-md mx-auto">
      <h1 className="font-display text-2xl font-extrabold">Choose your delivery location</h1>
      <p className="text-[var(--dim)] text-sm mt-1">You will only see prices and stock for the location you pick — nothing else. We deliver across 24 states in India.</p>
      <div className="bg-[var(--surface)] border border-[var(--border)] rounded-3xl p-5 mt-5 space-y-4">
        <LocationFields state={state} pincode={pincode} onStateChange={setState} onPincodeChange={setPincode} disabled={busy} idPrefix="loc" />
        {err && <p role="alert" className="text-[var(--danger)] font-semibold text-sm bg-red-50 rounded-xl px-4 py-3">{err}</p>}
        <button onClick={submit} disabled={busy} className="btn-primary w-full rounded-full font-extrabold py-4 disabled:opacity-50" aria-label="Confirm location">
          {busy ? "Setting your location…" : "Confirm location"}
        </button>
      </div>
    </section>
  );
}

/* ── Account (OTP login) ──────────────────── */
function AccountView({ session, guestKey, applySession, setToast, onOrders }: {
  session: Session | null; guestKey: string | null; applySession: (s: Session | null) => void; setToast: (s: string) => void; onOrders: () => void;
}) {
  const qc = useQueryClient();
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [step, setStep] = useState<"email" | "code">("email");
  const [code, setCode] = useState("");
  const [err, setErr] = useState("");
  const [resendIn, setResendIn] = useState(0);
  const [expiresIn, setExpiresIn] = useState(0);
  const [addrPhone, setAddrPhone] = useState(session?.phone ?? "");
  const [addrState, setAddrState] = useState(session?.state ?? "");
  const [addrPincode, setAddrPincode] = useState(session?.pincode ?? "");
  const [addr, setAddr] = useState(session?.address ?? "");

  // After sign-in completes inside this same view, sync the delivery form
  // with the freshly loaded profile (the useState initializers above ran
  // while the customer was still signed out).
  useEffect(() => {
    if (session) { setAddrPhone(session.phone); setAddrState(session.state ?? ""); setAddrPincode(session.pincode ?? ""); setAddr(session.address); }
  }, [session?.userId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Resend cooldown + code-expiry countdown while the code step is open.
  useEffect(() => {
    if (step !== "code") return;
    const t = setInterval(() => { setResendIn((s) => Math.max(0, s - 1)); setExpiresIn((s) => Math.max(0, s - 1)); }, 1000);
    return () => clearInterval(t);
  }, [step]);

  const requestM = useMutation({
    mutationFn: async () => await api.requestOtp({ email, name }),
    onSuccess: (r) => {
      if (r.ok) { setStep("code"); setErr(""); setCode(""); setResendIn(45); setExpiresIn(r.expiresInMinutes * 60); }
      else setErr(r.message);
    },
    onError: (e) => setErr(e instanceof Error ? e.message : "Could not send the code. Please try again."),
  });
  const verifyM = useMutation({
    mutationFn: async () => {
      const r = await api.verifyOtp({ email, code });
      // Carry the guest cart/wishlist into the account so nothing the
      // customer picked before signing in disappears at login.
      if (r.ok && guestKey) {
        try { await api.mergeGuestData({ guestToken: guestKey, sessionToken: r.sessionToken }); } catch { /* non-fatal: sign-in still succeeds */ }
      }
      return r;
    },
    onSuccess: (r) => {
      if (r.ok) { applySession({ userId: r.userId, name: r.name, email: r.email, phone: r.phone, address: r.address, city: r.city, state: r.state, pincode: r.pincode, sessionToken: r.sessionToken }); setToast(r.message); }
      else setErr(r.message);
    },
    onError: (e) => setErr(e instanceof Error ? e.message : "Verification failed. Please try again."),
  });
  const saveAddr = useMutation({
    mutationFn: async () => { if (!session) return { ok: false }; return await api.updateProfile({ sessionToken: session.sessionToken, phone: addrPhone, address: addr, state: addrState, pincode: addrPincode }); },
    onSuccess: (r) => {
      if (session && r.ok) {
        const next = { ...session, phone: addrPhone, address: addr, city: (r as { city?: string }).city ?? session.city, state: (r as { state?: string }).state ?? addrState, pincode: (r as { pincode?: string }).pincode ?? addrPincode };
        applySession(next);
        const loc = makeLocation(next.state, next.pincode);
        if (loc) saveLocation(loc);
      }
      setToast("Delivery details saved"); qc.invalidateQueries();
    },
    onError: (e) => setToast(e instanceof Error ? e.message : "Could not save"),
  });

  if (session) {
    return (
      <section className="py-6 max-w-xl mx-auto">
        <div className="bg-[var(--surface)] border border-[var(--border)] rounded-3xl p-6 text-center">
          <div className="w-16 h-16 mx-auto rounded-full bg-[var(--surface2)] flex items-center justify-center text-3xl" aria-hidden>👤</div>
          <h1 className="font-display text-2xl font-extrabold mt-3">{session.name}</h1>
          <p className="text-[var(--dim)] text-sm">{session.email}{session.state ? ` · 📍 ${session.state}${session.pincode ? ` ${session.pincode}` : ""}` : session.city ? ` · 📍 ${session.city}` : ""}</p>
          <div className="flex gap-3 justify-center mt-5">
            <button onClick={onOrders} className="btn-primary rounded-full font-bold px-6 py-3">My Orders</button>
            <button onClick={() => { applySession(null); setToast("You have been signed out. See you soon!"); }} className="rounded-full border border-[var(--border)] font-bold px-6 py-3" aria-label="Sign out">Sign Out</button>
          </div>
        </div>
        <div className="bg-[var(--surface)] border border-[var(--border)] rounded-3xl p-5 mt-4 space-y-3">
          <h2 className="font-display font-extrabold">Delivery Details</h2>
          <p className="text-xs text-[var(--dim)]">Your state and PIN code decide which store fulfils your orders — you will only see availability for your own location.</p>
          <div><label htmlFor="pf-phone" className="font-bold text-sm">Mobile Number</label>
            <input id="pf-phone" {...FIELDS.updateProfile.phone} value={addrPhone} onChange={(e) => setAddrPhone(e.target.value)} placeholder="10-digit mobile number" className="w-full mt-1 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-4 py-3 outline-none" /></div>
          <LocationFields state={addrState} pincode={addrPincode} onStateChange={setAddrState} onPincodeChange={setAddrPincode} disabled={saveAddr.isPending} idPrefix="acct" />
          <div><label htmlFor="pf-address" className="font-bold text-sm">Address</label>
            <textarea id="pf-address" {...FIELDS.updateProfile.address} value={addr} onChange={(e) => setAddr(e.target.value)} placeholder="House number, street, area, landmark, city, PIN code" rows={3} className="w-full mt-1 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-4 py-3 outline-none" /></div>
          <button onClick={() => saveAddr.mutate()} disabled={saveAddr.isPending} className="btn-primary rounded-full font-bold px-6 py-3 disabled:opacity-50" aria-label="Save delivery details">Save Details</button>
        </div>
      </section>
    );
  }

  return (
    <section className="py-6 max-w-md mx-auto">
      <h1 className="font-display text-2xl font-extrabold text-center">Welcome to FreshKart</h1>
      <p className="text-center text-[var(--dim)] text-sm mt-1">Sign in with a one-time code sent to your email — no password to remember.</p>
      <div className="bg-[var(--surface)] border border-[var(--border)] rounded-3xl p-5 mt-5 space-y-4">
        {step === "email" && (
          <>
            <div><label htmlFor="otp-name" className="font-bold text-sm">Your Name <span className="text-[var(--dim)] font-medium">— new customers only, needed once at first sign-in</span></label>
              <input id="otp-name" {...FIELDS.requestOtp.name} value={name} onChange={(e) => setName(e.target.value)} placeholder="Your full name" className="w-full mt-1 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-4 py-3 outline-none" /></div>
            <div><label htmlFor="otp-email" className="font-bold text-sm">Email Address</label>
              <input id="otp-email" {...FIELDS.requestOtp.email} value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" type="email" className="w-full mt-1 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-4 py-3 outline-none" /></div>
            {err && <p role="alert" className="text-[var(--danger)] font-semibold text-sm bg-red-50 rounded-xl px-4 py-3">{err}</p>}
            <button aria-label="Send one-time login code" disabled={requestM.isPending}
              onClick={() => {
                setErr("");
                if (!/^\S+@\S+\.\S+$/.test(email)) return setErr("Please enter a valid email address.");
                requestM.mutate();
              }}
              className="btn-primary w-full rounded-full font-extrabold py-4 disabled:opacity-50">
              {requestM.isPending ? "Sending code…" : "Send Login Code →"}
            </button>
            <p className="text-[11px] text-[var(--dim)] text-center">New here? Add your name above and we will create your account when you verify the code. Returning customers can leave the name blank.</p>
          </>
        )}
        {step === "code" && (
          <>
            <p className="text-sm">Your 6-digit login code is on its way to <strong>{email}</strong>. Enter it below{expiresIn > 0 ? <> — it expires in <strong>{Math.floor(expiresIn / 60)}:{String(expiresIn % 60).padStart(2, "0")}</strong></> : " — it is valid for 10 minutes"}. Delivery can take a minute or two; if it does not arrive, check your spam folder or tap "Resend code".</p>
            <div><label htmlFor="otp-code" className="font-bold text-sm">One-Time Code</label>
              <input id="otp-code" {...FIELDS.verifyOtp.code} value={code} onChange={(e) => setCode(e.target.value.replace(/[^\d]/g, ""))} placeholder="••••••" inputMode="numeric" autoComplete="one-time-code" className="w-full mt-1 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-4 py-3 outline-none text-center font-display text-2xl font-extrabold tracking-[0.4em]" /></div>
            {err && <p role="alert" className="text-[var(--danger)] font-semibold text-sm bg-red-50 rounded-xl px-4 py-3">{err}</p>}
            <button aria-label="Verify code and sign in" disabled={verifyM.isPending}
              onClick={() => { setErr(""); if (code.length !== 6) return setErr("Please enter the full 6-digit code."); verifyM.mutate(); }}
              className="btn-primary w-full rounded-full font-extrabold py-4 disabled:opacity-50">
              {verifyM.isPending ? "Verifying…" : "Verify & Sign In →"}
            </button>
            <div className="flex justify-between text-sm font-bold">
              <button onClick={() => { setStep("email"); setErr(""); setCode(""); }} className="text-[var(--dim)]" aria-label="Use a different email">← Different email</button>
              <button onClick={() => { setErr(""); requestM.mutate(); }} disabled={requestM.isPending || resendIn > 0} className="text-[var(--accent)] disabled:opacity-50" aria-label="Resend code">{resendIn > 0 ? `Resend code in ${resendIn}s` : "Resend code"}</button>
            </div>
            <p className="text-[11px] text-[var(--dim)]">Tip: if you requested more than one code, any of the recent codes sent to this email will work.</p>
          </>
        )}
      </div>
    </section>
  );
}

/* ── Admin ────────────────────────────────── */
type AdminProductForm = { id?: number; name: string; brand: string; description: string; category: string; price: string; mrp: string; unit: string; stock: string; imageSlug: string; isVeg: boolean; featured: boolean };
const EMPTY_FORM: AdminProductForm = { name: "", brand: "FreshKart", description: "", category: "Fruits & Vegetables", price: "", mrp: "", unit: "1 kg", stock: "50", imageSlug: "hero", isVeg: true, featured: false };
const IMAGE_SLUGS = ["hero", "banana", "apple", "mango", "tomato", "onion", "potato", "carrot", "spinach", "milk", "eggs", "cheese", "curd", "paneer", "butter", "bread", "cookies", "rice", "flour", "chips", "juice", "coffee", "tea", "honey"];

function AdminView({ setToast, onOpen }: { setToast: (s: string) => void; onOpen: (id: number) => void }) {
  const qc = useQueryClient();
  const [adminToken, setAdminToken] = useState<string | null>(() => { try { return localStorage.getItem("fk_admin_token"); } catch { return null; } });
  const [adminEmail, setAdminEmail] = useState("");
  const [adminPassword, setAdminPassword] = useState("");
  const [adminErr, setAdminErr] = useState("");
  const statsQ = useQuery({ queryKey: ["adminStats"], queryFn: () => api.adminStats({ adminToken: adminToken ?? undefined }), enabled: !!adminToken });
  const productsQ = useQuery({ queryKey: ["products", "", "All", "popular", false, ""], queryFn: () => api.listProducts({ search: "", category: "All", vegOnly: false, sort: "popular", city: "" }) });
  const storesQ = useQuery({ queryKey: ["adminStores"], queryFn: () => api.listStores({ adminToken: adminToken ?? undefined }), enabled: !!adminToken });
  const stockQ = useQuery({ queryKey: ["adminStoreStock"], queryFn: () => api.adminStoreStock({ adminToken: adminToken ?? undefined }), enabled: !!adminToken });
  const [form, setForm] = useState<AdminProductForm>(EMPTY_FORM);
  const [formErr, setFormErr] = useState("");
  const [confirmDelete, setConfirmDelete] = useState<Product | null>(null);
  const [stockStore, setStockStore] = useState<number>(0);

  const loginM = useMutation({
    mutationFn: async () => await api.adminLogin({ email: adminEmail, password: adminPassword }),
    onSuccess: (r) => {
      if (r.ok) {
        try { localStorage.setItem("fk_admin_token", r.adminToken); } catch { /* ignore */ }
        setAdminToken(r.adminToken);
        setAdminErr("");
        qc.invalidateQueries({ queryKey: ["adminStats"] });
        qc.invalidateQueries({ queryKey: ["adminStores"] });
        qc.invalidateQueries({ queryKey: ["adminStoreStock"] });
      } else setAdminErr(r.message);
    },
    onError: (e) => setAdminErr(e instanceof Error ? e.message : "Admin sign-in failed."),
  });
  const adminSignOut = () => {
    if (adminToken) void api.adminLogout({ adminToken }).catch(() => {});
    try { localStorage.removeItem("fk_admin_token"); } catch { /* ignore */ }
    setAdminToken(null);
  };

  const saveM = useMutation({
    mutationFn: async () => await api.adminSaveProduct({
      adminToken: adminToken ?? undefined,
      ...(form.id ? { id: form.id } : {}), name: form.name, brand: form.brand, description: form.description, category: form.category,
      price: parseInt(form.price, 10), mrp: parseInt(form.mrp || form.price, 10), unit: form.unit, stock: parseInt(form.stock, 10),
      imageSlug: form.imageSlug, isVeg: form.isVeg, featured: form.featured,
    }),
    onSuccess: () => { setToast(form.id ? "Product updated" : "New product is now live"); setForm(EMPTY_FORM); setFormErr(""); qc.invalidateQueries({ queryKey: ["products"] }); qc.invalidateQueries({ queryKey: ["adminStats"] }); qc.invalidateQueries({ queryKey: ["adminStoreStock"] }); },
    onError: (e) => setFormErr(e instanceof Error ? e.message : "Could not save the product"),
  });
  const delM = useMutation({
    mutationFn: async (id: number) => await api.adminDeleteProduct({ adminToken: adminToken ?? undefined, id }),
    onSuccess: () => { setToast("Product deleted"); setConfirmDelete(null); qc.invalidateQueries({ queryKey: ["products"] }); qc.invalidateQueries({ queryKey: ["adminStats"] }); qc.invalidateQueries({ queryKey: ["adminStoreStock"] }); },
    onError: (e) => setToast(e instanceof Error ? e.message : "Could not delete"),
  });
  const statusM = useMutation({
    mutationFn: async (v: { orderId: number; status: "Placed" | "Packed" | "Out for Delivery" | "Delivered" | "Cancelled" }) => await api.adminSetOrderStatus({ adminToken: adminToken ?? undefined, ...v }),
    onSuccess: () => { setToast("Order status updated"); qc.invalidateQueries({ queryKey: ["adminStats"] }); qc.invalidateQueries({ queryKey: ["orders"] }); },
    onError: (e) => setToast(e instanceof Error ? e.message : "Could not update the status"),
  });

  if (!adminToken) {
    return (
      <div>
        <p className="text-[var(--dim)] text-sm">Only the store owner can open the admin panel.</p>
        <div className="bg-[var(--surface)] border border-[var(--border)] rounded-3xl p-5 mt-4 space-y-3">
          <div><label htmlFor="ad-login-email" className="font-bold text-sm">Owner Email</label>
            <input id="ad-login-email" value={adminEmail} onChange={(e) => setAdminEmail(e.target.value)} placeholder="owner@example.com" type="email" className="w-full mt-1 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-4 py-3 outline-none" /></div>
          <div><label htmlFor="ad-login-pass" className="font-bold text-sm">Owner Password</label>
            <input id="ad-login-pass" value={adminPassword} onChange={(e) => setAdminPassword(e.target.value)} placeholder="Owner password" type="password" className="w-full mt-1 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-4 py-3 outline-none" /></div>
          {adminErr && <p role="alert" className="text-[var(--danger)] font-semibold text-sm bg-red-50 rounded-xl px-4 py-3">{adminErr}</p>}
          <button onClick={() => { setAdminErr(""); loginM.mutate(); }} disabled={loginM.isPending} className="btn-primary w-full rounded-full font-extrabold py-3 disabled:opacity-50" aria-label="Sign in as owner">{loginM.isPending ? "Signing in…" : "Sign In →"}</button>
        </div>
      </div>
    );
  }

  const s = statsQ.data;
  const submitForm = () => {
    if (form.name.trim().length < 2) return setFormErr("Please enter the product name.");
    if (!form.price || parseInt(form.price, 10) < 1) return setFormErr("Please enter a valid price (₹1 or more).");
    if (!form.unit.trim()) return setFormErr("Please enter the unit — for example 1 kg or 500 g.");
    setFormErr(""); saveM.mutate();
  };
  const stores = storesQ.data?.stores ?? [];
  const activeStore = stores[stockStore] ?? stores[0];
  const stockRows = (stockQ.data?.rows ?? []).filter((r) => activeStore && r.storeId === activeStore.id);

  return (
    <div>
      <p className="text-[var(--dim)] text-sm">The store control room — products, orders, payments and inventory across every city are managed here. Per-city stock details are visible only in this panel; customers only ever see availability for their own city.</p>
      <button onClick={adminSignOut} className="rounded-full border border-[var(--border)] font-bold px-4 py-2 text-sm mt-3" aria-label="Sign out of admin">Sign Out</button>

      <div className="grid grid-cols-2 gap-3 mt-5">
        <StatCard label="Total Products" value={String(s?.productCount ?? "…")} icon="📦" />
        <StatCard label="Total Orders" value={String(s?.orderCount ?? "…")} icon="🧾" />
        <StatCard label="Revenue" value={s ? inr(s.revenue) : "…"} icon="💰" />
        <StatCard label="Registered Customers" value={String(s?.userCount ?? "…")} icon="👥" />
      </div>

      {(s?.lowStock ?? []).length > 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-2xl px-4 py-3 mt-4 text-sm text-amber-900">
          <strong>Low stock alert:</strong> {(s?.lowStock ?? []).map((p) => `${p.name} (${p.stock})`).join(", ")} — please restock soon.
        </div>
      )}

      <div className="space-y-6 mt-6">
        <form className="bg-[var(--surface)] border border-[var(--border)] rounded-3xl p-5 space-y-3" onSubmit={(e) => { e.preventDefault(); submitForm(); }}>
          <h2 className="font-display font-extrabold">{form.id ? `Edit — ${form.name}` : "Add a New Product"}</h2>
          <img src={imgFor(form.imageSlug)} alt="Selected product photo preview" className="w-full aspect-[16/9] object-cover rounded-2xl" />
          <div><label htmlFor="ad-name" className="font-bold text-sm">Product Name</label>
            <input id="ad-name" {...FIELDS.adminSaveProduct.name} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Kesar Mango" className="w-full mt-1 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 outline-none" /></div>
          <div className="grid grid-cols-2 gap-2">
            <div><label htmlFor="ad-brand" className="font-bold text-sm">Brand</label>
              <input id="ad-brand" {...FIELDS.adminSaveProduct.brand} value={form.brand} onChange={(e) => setForm({ ...form, brand: e.target.value })} className="w-full mt-1 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 outline-none" /></div>
            <div><label htmlFor="ad-cat" className="font-bold text-sm">Category</label>
              <select id="ad-cat" aria-label="Product category" value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} className="w-full mt-1 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 outline-none">
                {["Fruits & Vegetables", "Dairy & Eggs", "Bakery", "Atta, Rice & Dal", "Snacks", "Beverages"].map((c) => <option key={c} value={c}>{c}</option>)}
              </select></div>
          </div>
          <div><label htmlFor="ad-desc" className="font-bold text-sm">Description</label>
            <textarea id="ad-desc" {...FIELDS.adminSaveProduct.description} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} rows={2} className="w-full mt-1 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 outline-none" /></div>
          <div className="grid grid-cols-3 gap-2">
            <div><label htmlFor="ad-price" className="font-bold text-sm">Price ₹</label>
              <input id="ad-price" {...FIELDS.adminSaveProduct.price} value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} inputMode="numeric" placeholder="99" className="w-full mt-1 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 outline-none" /></div>
            <div><label htmlFor="ad-mrp" className="font-bold text-sm">MRP ₹</label>
              <input id="ad-mrp" {...FIELDS.adminSaveProduct.mrp} value={form.mrp} onChange={(e) => setForm({ ...form, mrp: e.target.value })} inputMode="numeric" placeholder="129" className="w-full mt-1 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 outline-none" /></div>
            <div><label htmlFor="ad-stock" className="font-bold text-sm">Stock</label>
              <input id="ad-stock" {...FIELDS.adminSaveProduct.stock} value={form.stock} onChange={(e) => setForm({ ...form, stock: e.target.value })} inputMode="numeric" className="w-full mt-1 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 outline-none" /></div>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div><label htmlFor="ad-unit" className="font-bold text-sm">Unit</label>
              <input id="ad-unit" {...FIELDS.adminSaveProduct.unit} value={form.unit} onChange={(e) => setForm({ ...form, unit: e.target.value })} placeholder="1 kg" className="w-full mt-1 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 outline-none" /></div>
            <div><label htmlFor="ad-img" className="font-bold text-sm">Photo</label>
              <select id="ad-img" aria-label="Product photo" value={form.imageSlug} onChange={(e) => setForm({ ...form, imageSlug: e.target.value })} className="w-full mt-1 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 outline-none">
                {IMAGE_SLUGS.map((sl) => <option key={sl} value={sl}>{sl}</option>)}
              </select></div>
          </div>
          <div className="flex gap-4">
            <label className="flex items-center gap-2 text-sm font-semibold cursor-pointer min-h-[2.5rem]"><input type="checkbox" aria-label="Vegetarian product" checked={form.isVeg} onChange={(e) => setForm({ ...form, isVeg: e.target.checked })} className="w-4 h-4 accent-green-700" /> Vegetarian</label>
            <label className="flex items-center gap-2 text-sm font-semibold cursor-pointer min-h-[2.5rem]"><input type="checkbox" aria-label="Featured deal" checked={form.featured} onChange={(e) => setForm({ ...form, featured: e.target.checked })} className="w-4 h-4 accent-orange-600" /> Best Deal</label>
          </div>
          {formErr && <p role="alert" className="text-[var(--danger)] font-semibold text-sm">{formErr}</p>}
          <div className="flex gap-2">
            <button type="submit" disabled={saveM.isPending} className="btn-primary flex-1 rounded-full font-extrabold py-3 disabled:opacity-50" aria-label="Save product">{saveM.isPending ? "Saving…" : form.id ? "Update Product" : "Publish Product"}</button>
            {form.id && <button type="button" onClick={() => { setForm(EMPTY_FORM); setFormErr(""); }} className="rounded-full border border-[var(--border)] font-bold px-5" aria-label="Cancel editing">Cancel</button>}
          </div>
        </form>

        <div className="space-y-6 min-w-0">
          <div>
            <h2 className="font-display font-extrabold text-lg">All Products ({productsQ.data?.products.length ?? 0})</h2>
            <div className="mt-3 space-y-2">
              {(productsQ.data?.products ?? []).map((p) => (
                <div key={p.id} className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-3 flex items-center gap-3">
                  <img src={imgFor(p.imageSlug)} alt={p.name} className="w-14 h-14 rounded-xl object-cover shrink-0" />
                  <div className="flex-1 min-w-0">
                    <p className="font-bold truncate">{p.name}</p>
                    <p className="text-xs text-[var(--dim)]">{p.category} · {inr(p.price)} / {p.unit} · Stock {p.stock}{p.featured ? " · Best Deal" : ""}</p>
                  </div>
                  <button aria-label={`View ${p.name}`} onClick={() => onOpen(p.id)} className="rounded-full border border-[var(--border)] font-bold px-3 py-2 text-sm">View</button>
                  <button aria-label={`Edit ${p.name}`} onClick={() => setForm({ id: p.id, name: p.name, brand: p.brand, description: p.description, category: p.category, price: String(p.price), mrp: String(p.mrp), unit: p.unit, stock: String(p.stock), imageSlug: p.imageSlug, isVeg: p.isVeg, featured: p.featured })} className="rounded-full bg-[var(--surface2)] font-bold px-3 py-2 text-sm">Edit</button>
                  <button aria-label={`Delete ${p.name}`} onClick={() => setConfirmDelete(p)} className="rounded-full bg-red-50 text-red-700 font-bold px-3 py-2 text-sm">Delete</button>
                </div>
              ))}
            </div>
          </div>

          <div>
            <h2 className="font-display font-extrabold text-lg">Recent Orders</h2>
            {(s?.recentOrders ?? []).length === 0 ? <p className="text-[var(--dim)] text-sm mt-2">No orders have come in yet.</p> : (
              <div className="mt-3 space-y-3">
                {(s?.recentOrders ?? []).map((o) => (
                  <div key={o.id} className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-4">
                    <div className="flex flex-wrap justify-between gap-2 items-center">
                      <p className="font-bold">#{o.id} · {o.customerName} · {inr(o.total)}</p>
                      <select aria-label={`Change status of order ${o.id}`} value={o.status} onChange={(e) => statusM.mutate({ orderId: o.id, status: e.target.value as "Placed" | "Packed" | "Out for Delivery" | "Delivered" | "Cancelled" })} className="rounded-full border border-[var(--border)] bg-[var(--bg)] font-bold text-sm px-3 py-2">
                        {["Placed", "Packed", "Out for Delivery", "Delivered", "Cancelled"].map((st) => <option key={st} value={st}>{st}</option>)}
                      </select>
                    </div>
                    <p className="text-xs text-[var(--dim)] mt-1">{o.items.map((i) => `${i.name} ×${i.qty}`).join(", ")} · {o.slot} · {o.paymentMethod === "COD" ? "Cash on Delivery" : o.paymentMethod} · {o.paymentStatus}{o.paymentRef ? ` · ${o.paymentRef}` : ""}</p>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div>
            <h2 className="font-display font-extrabold text-lg">Store Inventory — All Cities <span className="text-xs font-bold text-[var(--accent2)] align-middle">ADMIN ONLY</span></h2>
            <p className="text-[var(--dim)] text-xs mt-1">Full stock position for every store. Customers never see this — they only see availability for their own city.</p>
            <div className="grid sm:grid-cols-2 gap-3 mt-4">
              {stores.map((st, i) => (
                <button key={st.id} onClick={() => setStockStore(i)} aria-pressed={activeStore?.id === st.id} aria-label={`View stock for ${st.name}, ${st.city}`} className={`text-left rounded-2xl border p-4 ${activeStore?.id === st.id ? "border-[var(--accent)] bg-[var(--surface2)]" : "border-[var(--border)] bg-[var(--surface)]"}`}>
                  <p className="font-bold text-sm">{st.name}</p>
                  <p className="text-xs text-[var(--dim)] mt-0.5">📍 {st.area}, {st.city} · {st.address}</p>
                  <p className="text-xs font-bold mt-2 flex flex-wrap gap-x-3">
                    <span className="text-[var(--success)]">{st.inStockProducts} in stock</span>
                    <span className="text-[var(--warning)]">{st.lowStockProducts} low</span>
                    <span className="text-[var(--danger)]">{st.outOfStockProducts} out of stock</span>
                  </p>
                </button>
              ))}
            </div>
            {activeStore && (
              <div className="mt-4 rounded-2xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
                <p className="font-bold text-sm px-4 py-3 border-b border-[var(--border)]">{activeStore.name} — {activeStore.city} · {stockRows.length} products</p>
                <ul className="divide-y divide-[var(--border)] max-h-[420px] overflow-y-auto">
                  {stockRows.map((r) => (
                    <li key={r.productId} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
                      <span className="font-semibold truncate">{r.productName}</span>
                      <span className="flex items-center gap-1.5 font-bold text-xs shrink-0">
                        <span className="status-dot" style={{ background: availMeta(r.status).color }} aria-hidden />
                        <span style={{ color: availMeta(r.status).color }}>{r.status === "out_of_stock" ? "Out of Stock" : `${r.qty} units`}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </div>
      </div>

      {confirmDelete && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center p-4" role="dialog" aria-label="Confirm delete">
          <div className="bg-[var(--surface)] rounded-3xl p-6 max-w-sm w-full">
            <h3 className="font-display font-extrabold text-lg">Delete this product?</h3>
            <p className="text-[var(--dim)] text-sm mt-2">"{confirmDelete.name}" will be permanently removed from the store, including from all carts and wishlists.</p>
            <div className="flex gap-3 mt-5">
              <button onClick={() => setConfirmDelete(null)} className="flex-1 rounded-full border border-[var(--border)] font-bold py-3" aria-label="Cancel delete">Cancel</button>
              <button onClick={() => delM.mutate(confirmDelete.id)} disabled={delM.isPending} className="flex-1 rounded-full bg-red-600 text-white font-extrabold py-3 disabled:opacity-50" aria-label="Confirm delete">Delete</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
function StatCard({ label, value, icon }: { label: string; value: string; icon: string }) {
  return <div className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-4"><p className="text-2xl" aria-hidden>{icon}</p><p className="font-display text-2xl font-extrabold mt-1">{value}</p><p className="text-[var(--dim)] text-xs font-semibold">{label}</p></div>;
}
