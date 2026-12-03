// FreshKart delivery locations — Pan India, 24 states.
//
// Each state maps to its nearest fulfilment hub city (one of the 4 hub
// stores: Mumbai, Bengaluru, Delhi, Kolkata). The store shows that hub's
// stock. The pincode prefix ranges are the first TWO digits of the 6-digit
// PIN code; they only SUGGEST a state (prefixes overlap — e.g. 40 is both
// Maharashtra 40-44 and Goa 40; 24-26 is both Uttar Pradesh 20-28 and
// Uttarakhand 24-26; 81-83 is both Bihar 80-85 and Jharkhand 81-83), so
// the state dropdown is always the authority and the user can override
// the suggestion. The hub city name "Delhi" is the display name; the
// store itself is "New Delhi" (see storeCityForHub).

export type HubCity = "Mumbai" | "Bengaluru" | "Delhi" | "Kolkata";

export interface StateInfo {
  /** State / UT name, as shown in the dropdown. */
  name: string;
  /** Inclusive first-two-digit PIN ranges, e.g. [[40, 44]] or [[11, 11]]. */
  pinRanges: Array<[number, number]>;
  /** Nearest fulfilment hub for this state. */
  hub: HubCity;
}

export const STATES: StateInfo[] = [
  { name: "Maharashtra", pinRanges: [[40, 44]], hub: "Mumbai" },
  { name: "Karnataka", pinRanges: [[56, 59]], hub: "Bengaluru" },
  { name: "Delhi", pinRanges: [[11, 11]], hub: "Delhi" },
  { name: "West Bengal", pinRanges: [[70, 74]], hub: "Kolkata" },
  { name: "Tamil Nadu", pinRanges: [[60, 64]], hub: "Bengaluru" },
  { name: "Telangana", pinRanges: [[50, 51]], hub: "Bengaluru" },
  { name: "Gujarat", pinRanges: [[36, 39]], hub: "Mumbai" },
  { name: "Rajasthan", pinRanges: [[30, 34]], hub: "Delhi" },
  { name: "Uttar Pradesh", pinRanges: [[20, 28]], hub: "Delhi" },
  { name: "Madhya Pradesh", pinRanges: [[45, 48]], hub: "Delhi" },
  { name: "Punjab", pinRanges: [[14, 16]], hub: "Delhi" },
  { name: "Haryana", pinRanges: [[12, 13]], hub: "Delhi" },
  { name: "Kerala", pinRanges: [[67, 69]], hub: "Bengaluru" },
  { name: "Andhra Pradesh", pinRanges: [[52, 53]], hub: "Bengaluru" },
  { name: "Bihar", pinRanges: [[80, 85]], hub: "Kolkata" },
  { name: "Odisha", pinRanges: [[75, 77]], hub: "Kolkata" },
  { name: "Assam", pinRanges: [[78, 78]], hub: "Kolkata" },
  { name: "Jharkhand", pinRanges: [[81, 83]], hub: "Kolkata" },
  { name: "Chhattisgarh", pinRanges: [[49, 49]], hub: "Mumbai" },
  { name: "Uttarakhand", pinRanges: [[24, 26]], hub: "Delhi" },
  { name: "Himachal Pradesh", pinRanges: [[17, 17]], hub: "Delhi" },
  { name: "Jammu & Kashmir", pinRanges: [[18, 19]], hub: "Delhi" },
  { name: "Goa", pinRanges: [[40, 40]], hub: "Mumbai" },
  { name: "Tripura", pinRanges: [[79, 79]], hub: "Kolkata" },
];

/** The store city name for a hub ("Delhi" hub is served by the New Delhi store). */
export function storeCityForHub(hub: HubCity): string {
  return hub === "Delhi" ? "New Delhi" : hub;
}

/** Look up a state by exact name (case-insensitive). */
export function stateByName(name: string): StateInfo | null {
  const n = name.trim().toLowerCase();
  if (!n) return null;
  return STATES.find((s) => s.name.toLowerCase() === n) ?? null;
}

/** Hub for a state name, or null when the state is unknown. */
export function hubForState(stateName: string): HubCity | null {
  return stateByName(stateName)?.hub ?? null;
}

/** Store city for a state name (hub resolved, Delhi → New Delhi). */
export function storeCityForState(stateName: string): string | null {
  const hub = hubForState(stateName);
  return hub ? storeCityForHub(hub) : null;
}

export function isValidPincode(pin: string): boolean {
  return /^\d{6}$/.test(pin.trim());
}

/**
 * 3-digit PIN overrides for prefixes shared by two states. A 2-digit
 * first-match would suggest the wrong state for the most common pincodes
 * (403 is Goa, not Maharashtra; 246/248/249/263 is Uttarakhand, not UP;
 * 826-829 and 83x is Jharkhand, not Bihar — incl. Ranchi 834001).
 */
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

/**
 * Suggest a state from a pincode. Checks the 3-digit overrides first
 * (for prefixes shared by two states), then the first 2-digit range
 * match in STATES order. Only a suggestion — the dropdown is always
 * the authority. Returns null when no range matches.
 */
export function suggestStateForPincode(pin: string): string | null {
  const digits = pin.trim().replace(/\D/g, "");
  if (digits.length < 2) return null;
  if (digits.length >= 3) {
    const override = PIN3_OVERRIDES[digits.slice(0, 3)];
    if (override) return override;
    if (digits.slice(0, 2) === "83") return "Jharkhand";
  }
  const prefix = parseInt(digits.slice(0, 2), 10);
  if (Number.isNaN(prefix)) return null;
  for (const s of STATES) {
    for (const [lo, hi] of s.pinRanges) {
      if (prefix >= lo && prefix <= hi) return s.name;
    }
  }
  return null;
}

/** A saved delivery location: state + pincode (what the user picked) and
 *  the resolved hub/store city (what the server uses for stock). */
export interface Location {
  state: string;
  pincode: string;
  hub: HubCity;
  /** Store city name the server resolves stock for ("New Delhi" for Delhi). */
  storeCity: string;
}

export function makeLocation(state: string, pincode: string): Location | null {
  const info = stateByName(state);
  if (!info || !isValidPincode(pincode)) return null;
  return { state: info.name, pincode: pincode.trim(), hub: info.hub, storeCity: storeCityForHub(info.hub) };
}

const LOCATION_KEY = "fk_location";

export function loadLocation(): Location | null {
  try {
    const raw = localStorage.getItem(LOCATION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<Location>;
    if (typeof parsed.state !== "string" || typeof parsed.pincode !== "string") return null;
    const loc = makeLocation(parsed.state, parsed.pincode);
    return loc;
  } catch {
    return null;
  }
}

export function saveLocation(loc: Location): void {
  try {
    localStorage.setItem(LOCATION_KEY, JSON.stringify(loc));
  } catch {
    /* ignore */
  }
}

export function clearLocation(): void {
  try {
    localStorage.removeItem(LOCATION_KEY);
  } catch {
    /* ignore */
  }
}
