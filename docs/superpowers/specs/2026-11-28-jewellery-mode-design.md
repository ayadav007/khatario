# Jewellery mode for invoicing — design

Date: 2026-11-28. Status: draft for owner approval.

## Intent

Khatario wants to go after Indian gold jewellery shops as a segment. Today a jeweller can only bill with workarounds: no per-line weights, purity or HUID, no price calculation from today's gold rate, no making / wastage / stone charges, no old gold exchange, and invoice quantities are stored to 2 decimals (jewellers weigh to the milligram).

The first version gives a typical **retail jeweller at a counter PC (web app)** a bill that feels familiar: pick a piece, type its weights, and the amount is calculated from today's rate; old gold comes off what the customer pays; the print looks like a jeweller's bill.

It is built so that **tagged stock** (each piece entered once as a tag, scanned onto the bill, stock in grams by purity) can be added next without rework.

Alongside it, item custom fields gain a **value per invoice line**, which jewellers use for their own extras (design no., karigar, certificate no., size) and every other trade gets too.

## Goals

1. A jewellery invoice line with metal, purity, gross / stone / net weight (3 decimals), wastage %, rate per gram, making charges (flat, per gram, or % of metal value), stone charges, hallmarking charge, HUID and pieces, with the amount calculated.
2. "Today's rate" per metal and purity, set once a day, filling the line rate; each invoice keeps the rate it was made with.
3. Old gold exchange on the invoice: reduces what the customer pays, never the taxable value; details saved.
4. A jewellery print template.
5. Server recalculates every jewellery amount; the browser's numbers are never trusted.
6. Invoice quantities stored to 3 decimals.
7. Per-line custom field values for every business.

## Non-goals (v1)

- Tagged stock, barcode tags, stock in grams by purity, old gold going into stock. (Next phase; v1 only stores data in a shape that phase can use.)
- Flutter phone app. Jewellery invoices made on web can be viewed on the phone as normal invoices; the phone does not edit jewellery details.
- Estimates, sales orders, delivery challans and conversions carrying jewellery details. Converting an estimate to an invoice gives plain lines, as today.
- Formula fields in custom fields.
- Making charges billed by a job worker at 5% (SAC 9988), karigar / job-work issue and receipt, wholesale fine-gold (metal-account) billing, gold schemes / savings plans, girvi.
- Thermal (58/80 mm) jewellery prints.
- A separate "making charges income" ledger.

## Anti-goals (failure even if it "works")

- The amount on screen, on the saved invoice, on the print and in the e-invoice disagree by even a paisa.
- Anything changes for businesses that do not use jewellery mode (their GST, totals, e-invoice, prints, GSTR-1).
- Counter entry is slow: a jeweller must be able to bill a piece with the keyboard in seconds.
- Old gold exchange lowers taxable value or GST.

## Constraints

- Guardrails in `AGENTS.md`: migrations only against `kh_phase2_test`; never trust client `business_id` / `user_id` / `created_by`; commit only when asked.
- Existing totals engine `computeInvoiceTotals` (`lib/invoices/validate-invoice-gst-payload.ts`) is the single authority for tax and totals; it is used by `lib/invoices/invoice-create-service.ts`, the invoice update path in `app/api/invoices/route.ts` (~line 1940, its own `INSERT INTO invoice_items`), and conversions. Jewellery lines must flow through it, not around it.
- `invoice_items.quantity` is `DECIMAL(10,2)` (`database/schema.sql:307`). `unit_price` is `DECIMAL(12,2)`.
- GST: jewellery and precious metals (HSN 7113, 7108, 7106, 7110) are taxed at 3%; a retailer selling its own jewellery charges 3% on the whole line including making. Old gold bought from an individual carries no GST.
- E-invoice (IRN) and e-way bill already ship from invoice lines; IRN accepts quantity to 3 decimals. The IRN partial must stay on the new A4 template (project log 2026-11-28: a print without IRN and QR is not valid).
- GSTR-1 HSN summary reports quantity with a UQC; jewellery is reported in grams (GMS).
- IRN-locked invoices stay locked (no editing jewellery details after an IRN).

## Approaches considered

- **A. A jewellery details table linked to each invoice line.** Normal line keeps quantity / rate / tax; a new table holds the jewellery facts; server computes the amount and writes it into the normal line. Proper reports, clean path to tags, server in charge of money. Costs two or three new tables and sync code.
- **B. JSON bundle on the invoice line.** One small migration, fast; but reports by grams / purity, tag matching and HUID lookup become awkward and bad data slips in. Likely rewritten as A later.
- **C. Smarter custom fields with a jewellery preset.** Per-line values and formula fields. Helps other trades, but a formula engine that sets taxable value is large and risky, old gold does not fit, and the counter experience is generic.

**Chosen: A + the per-line-values part of C, without formula fields.** Money logic lives in tested jewellery code; jewellers' own extras ride on per-line custom fields, which also benefit other trades. Formula fields are left for when another trade needs them.

## Design

### 1. Switching it on

- Add `jewellery` as a business `industry` value (`lib/business-workflows.ts`), so a new jeweller gets jewellery mode on by default.
- A setting **Jewellery mode** (invoice settings) can turn it on/off for any business. Stored with the business's invoice settings.
- Jewellery settings (same screen): default making type (flat / per gram / %), wastage on or off, default hallmarking charge per piece, old gold deduction % (default 0), which purities to show.

### 2. Metals and purities

A fixed list in code (`lib/jewellery/purities.ts`), each with a default HSN and fineness:

| Metal | Purities (label → fineness) | Default HSN |
|---|---|---|
| Gold | 24K → 999, 22K → 916, 20K → 833, 18K → 750, 14K → 585 | 7113 (jewellery); 7108 for bullion/coins |
| Silver | 999, 925 | 7113 (articles); 7106 for bars |
| Platinum | 950 | 7113 |

The shop chooses which purities appear. No custom purities in v1 (builder may add a "Other" with free fineness if trivial).

### 3. Today's rate

- Table `metal_rates`: `business_id`, `metal`, `purity`, `rate_per_gram` (NUMERIC(12,2)), `effective_date`, `set_by`, `created_at`. One row per business / metal / purity / date (unique); setting again the same day overwrites. Per business, not per branch, in v1.
- A **"Today's rate"** card on the invoices page and dashboard with one box per shown purity; it nags (soft banner in the composer) when today has no rate yet, and falls back to the latest earlier rate.
- Composer fills the line rate from the latest rate for that metal/purity on the invoice date. The line stores the rate used, so later rate changes never alter a saved invoice.

### 4. Item master defaults

Table `item_jewellery_profiles` keyed by `item_id` (with `business_id`): `metal`, `purity`, `making_type`, `making_value`, `wastage_percent`, `stone_charges` default, `hallmark_charge` default. Edited in a "Jewellery" section of the item form when jewellery mode is on. When such an item is picked on an invoice, the line opens in jewellery layout prefilled from it. Jewellery items default to HSN 7113 and GST 3%, unit GMS.

Items without a profile behave as normal lines on the same invoice (e.g. a gift box, a repair service).

### 5. The jewellery line

Table `invoice_item_jewellery` (one row per jewellery line), the shape a tag will also have:

`invoice_item_id` (PK/FK, cascade), `business_id`, `metal`, `purity`, `fineness`, `pieces` (int, default 1), `gross_weight`, `stone_weight`, `net_weight`, `wastage_percent`, `chargeable_weight` (all weights NUMERIC(12,3)), `rate_per_gram`, `metal_value`, `making_type` ('flat' | 'per_gram' | 'percent'), `making_value`, `making_amount`, `stone_charges`, `hallmark_charges`, `huid` (VARCHAR(6), optional), `rate_date`.

**Calculation** (one pure function `lib/jewellery/calc.ts`, used by the composer for live display and by the server as the authority):

```
net_weight        = gross_weight − stone_weight            (≥ 0, 3 dp)
chargeable_weight = net_weight × (1 + wastage_percent/100) (3 dp)
metal_value       = round2(chargeable_weight × rate_per_gram)
making_amount     = flat:      making_value
                    per_gram:  round2(making_value × net_weight)
                    percent:   round2(metal_value × making_value/100)
line_amount       = metal_value + making_amount + stone_charges + hallmark_charges
```

Rounding: weights to 3 decimals, money to 2 decimals at each step shown above, half-up. These exact steps are shown on screen and printed, so they must match.

**Mapping into the normal invoice line** (so GST, GSTR-1, e-invoice, reports keep working):

- `unit` = `GMS`, `quantity` = `net_weight`, `hsn_sac` from the item or the purity default, `tax_rate` from the item (3%).
- The taxable value of the line is `line_amount − discount`. Because `quantity × unit_price` cannot reproduce `line_amount` exactly at 2-decimal prices, `computeInvoiceTotals` gains one narrow rule: a line that carries jewellery details uses its server-computed `line_amount` as the pre-discount amount instead of `quantity × unit_price`; `unit_price` is stored as `line_amount / net_weight` for display only. Every other line is calculated exactly as today. (Builder may choose a cleaner mechanism, e.g. an explicit `amount_override` on the computed line, provided non-jewellery lines are untouched and covered by existing tests.)
- The line's normal discount applies to the whole line amount. (Jewellers usually discount the making; staff can do that by lowering the making value. A "discount on making only" option is left out of v1.)

**Prices are always GST-exclusive on jewellery lines** *(builder-check call)*: jewellers quote rate per gram plus making, and the printed steps must match to the paisa. If the invoice or business default has `prices_include_gst`, a jewellery invoice is saved as exclusive and the composer shows that it is.

**Stock** *(builder-check call)*: v1 does not move grams. If the item tracks inventory, a jewellery line deducts **pieces** (the `pieces` field), not net weight, through the existing stock path, so COGS and stock stay in the item's own unit. Grams by purity arrive with tagged stock.

**Clients that don't know jewellery** *(builder-check call)*: the server refuses an update to an invoice that has jewellery lines or old gold rows when the request comes without jewellery details (Flutter app, plain-line updates, offline replay), with the message "Edit this jewellery invoice on the web app." Viewing, sharing, printing and recording normal payments still work everywhere. The same request with jewellery details from the web composer is the only edit path.

**Server rules**: the client sends only the inputs (metal, purity, weights, wastage, rate, making type and value, stone and hallmark charges, HUID, pieces). The server validates them (stone ≤ gross, non-negative, purity valid for metal, HUID 6 uppercase letters/digits if present), recomputes everything, and ignores any amounts the client sends. Create, update, and the update path in `app/api/invoices/route.ts` all go through the same helper.

### 6. Old gold exchange

Table `invoice_old_gold` (several rows per invoice allowed): `id`, `invoice_id`, `business_id`, `description`, `metal`, `purity` (a listed purity, or `other`), `fineness` (free value allowed, e.g. a tested 855), `gross_weight`, `less_weight` (stones/dust), `net_weight`, `rate_per_gram`, `deduction_percent`, `value`, `created_at`.

```
net_weight = gross_weight − less_weight
value      = round2(net_weight × rate_per_gram × (1 − deduction_percent/100))
```

Rate defaults to today's **buying** rate for that purity (see below); for a tested/`other` fineness it defaults to the 24K (999) buying rate × fineness / 999. Deduction % defaults from settings. Server recomputes. *(Builder-check call: shops keep a separate buying rate and test old gold to non-standard fineness, so `metal_rates` gets a `rate_type` column, `sell` or `buy`, unique per business / metal / purity / rate_type / date, and the "Today's rate" card has a buying row. Buying rate may be left blank, in which case the selling rate is used.)*

**Customer required (owner decision):** a walk-in invoice (no saved customer) cannot carry old gold. When staff add old gold, the composer asks for a customer and offers a quick add (name + phone). Plain jewellery sales may stay walk-in. The old gold payment is created when the invoice is final; a draft holds the old gold rows but posts nothing.

**When the bill changes (owner decision):**
- An edit that would take the invoice total below the old gold value is refused with a clear message.
- Cancelling the invoice (including after an IRN cancel) leaves the old gold payment on the customer's account as a **credit** of the same value, usable on a later bill. This is Khatario's existing cancel behaviour for money received (`lib/invoices/cancel-invoice-accounting.ts`), so no new posting is needed; a cash refund, if the shop wants one, goes through the normal refund flow.
- A credit note (return) that leaves the invoice owing less than what has been paid, old gold included, leaves the excess as customer credit, same as above.
- The old gold payment is owned by the invoice: the invoice save path creates and updates it; it cannot be deleted on its own from the payments screen.

**Effect on the invoice:** taxable value, GST and invoice total are unchanged. The total old gold value is recorded as a **payment against the invoice with payment mode `old_gold`**, so the balance due drops by that amount and payment status updates through the existing payment logic. Ledger: debit an **"Old Gold Received"** stock/asset ledger, credit the customer (a new ledger added to the jewellery industry chart-of-accounts pack in `lib/accounting/industry-coa.ts`). Old gold value may not exceed the invoice total in v1 (no refund-by-old-gold).

Report: a simple **Old gold received** register (date, invoice, customer, metal, purity, weights, value) so the shop can reconcile; tagged stock will pick these rows up later.

### 7. Composer (web)

In `components/invoices/composer/` (`ComposerItemsTable.tsx` and friends), when jewellery mode is on and the item has a jewellery profile (or staff switch a line to jewellery):

- The line shows a compact second row: Purity · Pcs · Gross · Stone · Net (read-only) · Wastage % (hidden if wastage off) · Rate/g · Making (type + value) · Stones · Hallmark · HUID, and the calculated amount.
- Keyboard first: Tab moves through fields in that order; Enter adds a new line. Net weight and amount update as you type.
- Below the totals: **Less: old gold** section (add rows), then **Amount payable**.
- Banner if today's rate is not set.
- Compliance warnings (not blocks): invoice total ≥ ₹2,00,000 and customer has no PAN (Rule 114B); cash payment ≥ ₹2,00,000 (section 269ST).

### 8. Per-line custom field values (all businesses)

- `invoice_items.custom_fields JSONB NOT NULL DEFAULT '{}'`.
- In the composer, item custom fields that the business ticked for the item table appear as editable cells on each line, prefilled from the item's value.
- Saving validates with the existing `validateCustomFieldValues` against item definitions; unknown keys dropped.
- Rendering (`lib/custom-fields-render.ts`, `lib/invoice-presenter.ts`, `lib/pdf-generator.ts`): a line's own value wins; if the line has no value for a key, fall back to the item master value (so old invoices print as before).
- Phone app: shows line values read-only if easy; editing per-line values on phone is not required in v1.

### 9. Print template

New `templates/jewellery/` (A4), registered like the others, using the `item_columns` mechanism from `lib/print/item-columns.ts` with new column ids: `purity`, `huid`, `pieces`, `gross_wt`, `stone_wt`, `net_wt`, `wastage`, `rate_per_gram`, `metal_value`, `making`, `stone_charges`, `hallmark`, plus per-line custom fields. Default column set:

```
# Item           Purity HUID    Pcs Gross  Stone  Net    Rate/g  Making  Stones  Amount
1 Ladies ring    22K    AB12C3  1   5.420  0.300  5.120  7,250   1,500   0       38,620
...
Taxable value · CGST 1.5% · SGST 1.5% (or IGST 3%) · Invoice total
Less: old gold (4.000 g 22K @ 7,000)                                     −28,000
Amount payable                                                          ₹ 11,780
```

Also shows: today's rate used, HSN summary, the IRN partial (`templates/partials/einvoice-irn.html`), and a hallmark note ("BIS hallmarked; HUID shown per item"). Weight columns total at the bottom. Other templates show jewellery lines as plain lines (name, HSN, qty in GMS, rate, amount) — acceptable.

### 10. Quantity to 3 decimals

Widen `invoice_items.quantity` to `NUMERIC(12,3)`, and the quantity columns of credit note and debit note items to match (returns of jewellery must not round). Check every place that formats or rounds invoice quantity to 2 decimals (composer input, presenter, exports, GSTR-1 HSN summary, e-invoice builder) and allow 3. The print already shows up to 3 (`formatQty`). This change applies to all businesses; existing values are unaffected.

### 11. Testing

- Unit: `lib/jewellery/calc.ts` (all making types, wastage on/off, rounding edges, stone = gross, zero rate), old gold value, purity list.
- DB tests on `kh_phase2_test`: create / update jewellery invoice → stored lines, taxable value and GST match calc; client-sent amounts ignored; old gold payment reduces balance and posts ledger; IRN-locked invoice rejects jewellery edits; per-line custom fields save, validate, fall back.
- Regression: existing totals tests for non-jewellery invoices unchanged; template field audit includes the new template.
- Staging checklist (per owner preference, test on staging after deploy): bill two pieces + old gold, print, e-invoice in sandbox, GSTR-1 HSN summary in GMS.

## Decisions log

Owner: segment-wide (typical retail jeweller); billing first, built so tagged stock slots in later; web app at a counter PC; approach A plus per-line custom field values, no formula fields; old gold needs a saved customer; old-gold change rules in §6.

Calls made by the designer after the builder check (owner may override): separate buying rate and free fineness for old gold; jewellery lines always GST-exclusive; stock deducted in pieces, not grams; non-jewellery clients cannot edit jewellery invoices.

## Left to the builder

- Exact migration numbering and table/column names, as long as the shapes above hold.
- Mechanism for the jewellery amount inside `computeInvoiceTotals` (see §5), subject to the non-jewellery-unchanged rule.
- Composer layout details and where the "Today's rate" card sits.
- Whether old gold rows are edited inline or in a small dialog.
- Plan structure and task order (suggested: quantity widening → calc lib → tables + server → composer → old gold → template → per-line custom fields → settings/rates UI).
