# Skills — What I Learned Building & Improving FreshKart

_This file is written only after the lesson was actually learned in practice, as requested._

## 1. Colour & Visual Design (learned from user feedback, 2026-11-30)
- A "futuristic" neon look (glowing green on near-black, gradient text, pulsing dots, grid overlays) reads as overdone and unprofessional on a store a client will show to customers. Restraint is what makes a design look premium.
- A production store palette: light neutral background (#f4f6f3), white surfaces, one deep brand green accent (#177245), one warm secondary (burnt orange) used sparingly for offers, semantic colours only for status (green/amber/red).
- Keep dark mode as token overrides of the same palette, not a separate neon theme.
- Motion should be subtle: a small rise on view change, a gentle card lift. No glow, no aurora, no infinite pulsing on data elements — status dots stay still so stock information reads calmly.

## 2. Typography (learned from user feedback, 2026-11-30)
- One professional family everywhere (Plus Jakarta Sans), weights 400–800 for hierarchy. Display/"techno" fonts (Orbitron) hurt readability and trust on a commerce site.
- All user-facing copy in one language — English — including buttons, empty states, errors, toasts and server messages. Mixed-language (Hinglish) strings leak into backend responses too, so message strings in actions must be audited, not just the UI.

## 3. Location-Scoped Data Visibility (learned from user feedback, 2026-11-30)
- Customers should only ever see availability for their own location. Showing every city's stock publicly is both clutter and a business-data leak.
- Implementation pattern: the customer's profile carries a `city`; product queries accept that city and resolve it to the one store serving it; availability, "only X left" and add-to-cart limits all come from that store's stock row. Other cities' stock is exposed only through admin actions (`listStores`, `adminStoreStock`).
- If the customer has not set a city, fall back to overall stock and prompt them to set their location — never silently show another city's data as if it were local.

## 4. OTP Login (implemented 2026-11-30)
- Passwordless login flow: `requestOtp(email)` → 6-digit code, 10-minute expiry → `verifyOtp(email, code)` → session. New customers are created on first successful verification (ask for a name only when the email is unknown).
- Security basics that must ship with it: store only a hash of the code, delete the code after use or expiry, cap attempts (5) and invalidate, one active code per email.
- Critical lesson (from a security review of this very build): NEVER return the OTP in the API response or show it in the UI "for demo". Whoever can read the response can then sign in as that customer without owning the inbox — full account takeover. The code must travel only through a channel the account holder controls.
- Delivery pattern used here: the action stores the hashed code, then hands delivery to the owner's agent (`ctx.agent.spawnTask`), which emails the code via the owner's connected Gmail account. If delivery is impossible, the failure is reported to the owner — the code is still never exposed to the caller.

## 5. Payments (implemented 2026-11-30)
- A working checkout payment step: choose UPI / Card / Cash on Delivery → validate on the server (UPI ID format, card Luhn check, expiry not in the past, CVV format) → record the transaction with a reference id → only then place the order.
- Never trust the client: `placeOrder` re-verifies that the payment reference exists, belongs to the same user and succeeded before marking an order "Paid". A forged reference is rejected.
- Never store full card numbers or CVVs — persist only a safe descriptor ("Card ending 4242" or the UPI ID).
- Going live with real money means connecting a licensed gateway (Razorpay/Stripe) with merchant keys; the UI flow and order/payment data model stay the same, only the processing call changes. Until then, label the gateway honestly as demo mode in the checkout.

## 6. Backend Discipline (reinforced 2026-11-30)
- Put every validation rule in the action's request schema and mirror the limits in the form via the fields macro, so client and server can never disagree.
- Keep per-store stock in sync at order time (fulfil from the store holding the most units first), so availability shown to the next customer is truthful.
- Test the real flows end to end before shipping: wrong OTP rejected, correct OTP signs in, invalid card rejected, forged payment reference rejected, paid order shows Paid + reference.

## 7. One Approved Look Means One Theme (learned from user feedback, 2026-11-30)
- The light redesign shipped and verified correctly in testing, yet the owner opened the site and saw the old dark look "without any changes": his device is set to dark mode, and a leftover `@media (prefers-color-scheme: dark)` block swapped in a near-black palette close to the rejected neon theme.
- Lesson: when a client approves one specific look for a production site, ship exactly that look. A dark-mode variant that resembles the design the client just rejected will be read as "you changed nothing". Remove the media-query overrides and set `color-scheme: light` (in CSS and the HTML meta) so every device renders the approved design.
- Verification gap this exposed: automated audits render in the default (light) scheme, so a dark-scheme regression is invisible to them. When a user reports "nothing changed", compare their screenshot against both colour schemes before assuming the build did not ship.
