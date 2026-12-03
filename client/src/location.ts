// FreshKart delivery locations — Pan India, 24 states.
//
// Each state has its OWN store and its OWN stock (one store per state, no
// nearest-hub sharing), so an order placed in Ranchi is fulfilled from
// the Ranchi store and arrives in 10–15 minutes. The pincode prefix
// ranges are the first TWO digits of the 6-digit PIN code; they only
// SUGGEST a state (prefixes overlap — e.g. 40 is both Maharashtra 40-44
// and Goa 40; 24-26 is both Uttar Pradesh 20-28 and Uttarakhand 24-26;
// 81-83 is both Bihar 80-85 and Jharkhand 81-83), so the state dropdown
// is always the authority and the user can override the suggestion.
// The store city for the Delhi state is "New Delhi" (the state itself is
// called Delhi). Punjab's store is in Ludhiana — Chandigarh is the shared
// capital of Punjab and Haryana, so one city there would be ambiguous.

export interface StateInfo {
  /** State / UT name, as shown in the dropdown. */
  name: string;
  /** Inclusive first-two-digit PIN ranges, e.g. [[40, 44]] or [[11, 11]]. */
  pinRanges: Array<[number, number]>;
  /** City of this state's own FreshKart store. */
  storeCity: string;
}

export const STATES: StateInfo[] = [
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

/** Look up a state by exact name (case-insensitive). */
export function stateByName(name: string): StateInfo | null {
  const n = name.trim().toLowerCase();
  if (!n) return null;
  return STATES.find((s) => s.name.toLowerCase() === n) ?? null;
}

/** Store city for a state name (its own state store, or null when unknown). */
export function storeCityForState(stateName: string): string | null {
  return stateByName(stateName)?.storeCity ?? null;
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
 *  the resolved state store city (what the server uses for stock). */
export interface Location {
  state: string;
  pincode: string;
  /** Store city name the server resolves stock for ("New Delhi" for Delhi). */
  storeCity: string;
}

export function makeLocation(state: string, pincode: string): Location | null {
  const info = stateByName(state);
  if (!info || !isValidPincode(pincode)) return null;
  return { state: info.name, pincode: pincode.trim(), storeCity: info.storeCity };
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
