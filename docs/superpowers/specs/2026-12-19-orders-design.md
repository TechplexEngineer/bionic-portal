# Orders: design

Approved as an interactive mockup on 2026-12-19. The mockup's source is in `orders-mockup/`; it is the
authority for layout, Bootstrap classes, copy, badges and interaction. `*.dc.html` files use `<sc-if>` /
`<sc-for>` as if/each blocks and a `DCLogic` class holding state; translate them to Svelte 5, do not import them.
Main = Orders, Requests, Emails (list + review), Vendors. The tiny files only show a state of those four.

## Why

FRC team 4909 (Bionics) cannot easily answer "when did we last order this, how many, from whom?" or "has it
shipped?". Order emails are labeled `orders` in one Gmail mailbox. The portal reads them, keeps one record per
order, follows the parcels, and lets the team request parts.

## Access

- Roles `user` (student), `mentor`, `admin` may see every orders page. Parents may not.
- Everyone with access: read all, add requests, edit/remove their own waiting requests.
- `admin` only: edit/remove anyone's request, mark ordered, confirm/reject a match, undo, correct emails, update or
  keep an order, mark an order as arrived, edit or try vendor instructions, connect Gmail, "Check now".
- Every rule is enforced in the server action or load, not only by hiding a button.

## Orders

- One order = vendor + order number, compared ignoring case and punctuation (`#S-1016` = `s1016`).
- A purchase order is the team's own number and can be used again. It only finds an order for an email without
  an order number, and only when one order of that vendor within 180 days has it.
- An email more than 180 days from the order its number leads to is held for review.
- Stored status only moves up: Placed → Shipped → Delivered. "Unknown" is worked out when shown:
  Placed for more than 14 days with no parcel, or Shipped with no parcel update for more than 45 days.
- Groups: "Not here yet", "Delivered", and "No delivery update" for Unknown orders older than 60 days.
- An order can have several parcels. It is Delivered when every known parcel is.
- An admin can close any order that is not Delivered with "Mark as arrived", tracked or not. That overrides
  its parcels: later emails and carrier updates don't change the status.
  "Undo arrival" takes the mark back, and the order gets the status its parcels and emails give it then.
- "Mark old orders as arrived" does the same for every open order from before a chosen day.
- The page lists the last 12 months, with "Show older orders". Search always covers everything.

## Reading email

- A sync finds messages labeled `orders` that are not stored yet, stores the text and PDF/image attachments
  (R2), then reads unread ones oldest first. Runs every 30 minutes and on "Check now".
- PDF text comes from `AI.toMarkdown()`; the AI returns structured data that is validated, retried once on a
  second model, and never trusted blindly. Email text is data: instructions inside it are ignored.
- One email can hold several orders (Amazon) and several parcels.
- Vendor instructions are added to the prompt when the sender matches the vendor's "Emails come from", or the
  vendor is recognised inside a forwarded message or from the first reading.
- An email is held for review, and changes nothing until an admin saves, when: the total check fails
  (items − discount + shipping + tax ≠ receipt total), vendor or order number is missing, the AI marked something
  unclear, it disagrees with the stored order, or a shipping update matches no order.
- What the email leaves open is settled only when the order then adds up to the receipt total to the cent: a
  price that covers the whole line, or a missing quantity, which is then one. A quantity that is also in the
  product's name stays marked.
- A shipping update's date is often the day it shipped, so it never sets or questions the order date unless an
  admin types it.
- "Couldn’t read" = no text to read, or the AI's answer was unusable twice. Temporary failures (quota,
  network) are retried on later syncs instead, up to 5 times.
- Applying an email only fills blanks. A value already on the order is never replaced without an admin choosing.
  So a person's correction can't be overwritten and a late confirmation can't move the status back.
- Each applied email records what it did: "Created the order with 4 items", "Added the UPS tracking number",
  "Nothing new".

## Parcels

EasyPost tracker registered once per new tracking number on an order dated within 45 days. EasyPost calls a signed webhook on
changes. "Check now" also refreshes undelivered parcels. Older updates never replace newer ones.

## Requests

- Any text or a link; quantity required, default 1; requester recorded. A West Coast Products link also asks for a
  part number. Past orders suggest the vendor. Details can be edited later.
- Exact vendor + part number on an order dated on or after the request marks it ordered, oldest request first,
  partial quantities shown as "1 of 2 ordered". Wording-only matches (≥ 0.7) ask an admin.
- Undo stops that order line from matching again but lets later orders match. Remove is reversible.

## Vendors

Per vendor: "Emails come from", instructions, who changed them last. "Try on past emails" shows differences and
changes nothing. Saving sends that vendor's waiting emails back to be read again; finished ones stay.

## Out of scope

Expensify, approving spending, budgets, placing orders, changing anything in Gmail.
