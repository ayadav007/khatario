# Jewellery Mode Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A retail jeweller can bill from the web composer with per-line weights, purity, HUID and charges calculated from today's rate, take old gold in exchange, and print a jeweller's bill; every business gets 3-decimal quantities and per-line custom field values.

**Architecture:** A pure calculation library (`lib/jewellery/`) is shared by the composer (live display) and the server (authority). Jewellery facts live in side tables linked to invoice lines; the server turns them into a normal invoice line (GMS, net weight) and passes a `line_amount` into the existing totals engine, which uses it in place of quantity × price for that line only. Old gold is an invoice payment with mode `old_gold` posted to a new "Old Gold Received" ledger.

**Tech Stack:** Next.js (app router) + TypeScript, Postgres (raw SQL via `pg`), Jest (unit + opt-in DB tests on `kh_phase2_test`), Handlebars print templates.

**Spec:** `docs/superpowers/specs/2026-11-28-jewellery-mode-design.md` (read it first; section numbers below refer to it).

## Global Constraints

- Migrations run only against `kh_phase2_test`. Never staging or production.
- Never trust client-sent `business_id`, `user_id`, `created_by`; take them from the session (`getSessionScopedBusinessId`, `getAuthenticatedUserId`).
- Stage files by name; never `git add .`. Work on `main` (owner's standing preference).
- Non-jewellery invoices must produce byte-identical totals to today: every existing test in `tests/lib/invoices/` and the invoice benchmarks keeps passing unchanged.
- Rounding: weights to 3 decimals, money to 2 decimals, half-up, using `round2` from `lib/invoices/line-gst.ts` and a matching `round3`.
- Jewellery lines are always GST-exclusive; old gold never changes taxable value or GST.
- Purity list (spec §2): Gold 24K→999, 22K→916, 20K→833, 18K→750, 14K→585; Silver 999, 925; Platinum 950. Default HSN 7113.
- Jewellery feature is web only; the Flutter app is not changed except where a task says so.
- After code changes run `graphify update .`. Append a `docs/project.log.md` entry before finishing a working session.

## Review Focus

1. **A jewellery invoice edited through an older client (Flutter, offline replay, plain-line POST).** Expected: refused with "Edit this jewellery invoice on the web app.", nothing changed. Test in Task 6.
2. **Stone weight greater than gross weight, negative or blank weights, rate 0.** Expected: a clear 400 naming the line, never a negative net weight or ₹0 line saved silently. Tests in Tasks 2 and 6.
3. **Old gold larger than the invoice total, or an edit that drops the total below it.** Expected: refused with a message giving both amounts. Test in Task 7.
4. **A business switches jewellery mode off after making jewellery invoices.** Expected: old invoices still open, print with the jewellery template and keep their amounts; only new lines lose the jewellery layout. Test in Task 6.
5. **Today's rate not set yet / rate set later the same day.** Expected: composer falls back to the latest earlier rate with a banner; a saved invoice keeps its own rate after the day's rate changes. Tests in Tasks 4 and 6.

---

### Task 1: Invoice quantities to 3 decimals

**Files:**
- Create: `database/migrations/479_invoice_quantity_3dp.sql`
- Modify: every place that rounds or formats a sales/credit/debit note line quantity to 2 decimals (find with `grep -rn "quantity" lib/invoice-presenter.ts lib/gst/einvoice*.ts lib/export/ components/invoices/composer/ | grep -i "toFixed(2)\|round2"`)
- Test: `tests/db/invoice-quantity-3dp.db.test.ts`

**Interfaces:**
- Produces: `invoice_items.quantity`, `credit_note_items` and debit note item quantity columns are `NUMERIC(12,3)`.

- [ ] **Step 1: Write the failing DB test** (copy the opt-in header from `tests/db/repack.db.test.ts`, env flag `JEWELLERY_DB_TEST=1`): `it('keeps 10.235 g on an invoice line')` creates a final invoice via `createInvoiceInTransaction` with one line `quantity: 10.235, unit: 'GMS', unit_price: 100` and asserts the stored `quantity` is `'10.235'` and `taxable_value` is `'1023.50'`. Second case: a credit note line of `1.005` keeps `1.005`.
- [ ] **Step 2: Run it, expect FAIL** — `JEWELLERY_DB_TEST=1 npx jest tests/db/invoice-quantity-3dp.db.test.ts --runInBand` → stored `10.24`.
- [ ] **Step 3: Write migration 479** altering the three quantity columns to `NUMERIC(12,3)` (`ALTER TABLE … ALTER COLUMN … TYPE NUMERIC(12,3)`); the test's `beforeAll` applies it. Widen any 2-decimal rounding found by the grep above (composer quantity input `step`, presenter, e-invoice `Qty`, GSTR-1 HSN quantity, CSV/JSON exports) to 3 decimals.
- [ ] **Step 4: Run the test and `npx jest tests/lib/invoices tests/templates`, expect PASS.**
- [ ] **Step 5: Commit** — `git add database/migrations/479_invoice_quantity_3dp.sql tests/db/invoice-quantity-3dp.db.test.ts <files changed>`; `git commit -m "feat(invoices): store line quantities to 3 decimals"`.

### Task 2: Jewellery calculation library

**Files:**
- Create: `lib/jewellery/purities.ts`, `lib/jewellery/calc.ts`
- Test: `tests/lib/jewellery/calc.test.ts`

**Interfaces:**
- Produces:
  - `type Metal = 'gold' | 'silver' | 'platinum'`; `type MakingType = 'flat' | 'per_gram' | 'percent'`
  - `PURITIES: Record<Metal, { code: string; label: string; fineness: number; hsn: string }[]>` (codes: `'24K','22K','20K','18K','14K'`, `'999','925'`, `'950'`)
  - `findPurity(metal: string, code: string): { code; label; fineness; hsn } | null`
  - `interface JewelleryLineInput { metal: Metal; purity: string; pieces: number; gross_weight: number; stone_weight: number; wastage_percent: number; rate_per_gram: number; making_type: MakingType; making_value: number; stone_charges: number; hallmark_charges: number; huid?: string | null }`
  - `interface JewelleryLineResult { fineness: number; net_weight: number; chargeable_weight: number; metal_value: number; making_amount: number; line_amount: number }`
  - `validateJewelleryLine(input: unknown): { ok: true; value: JewelleryLineInput } | { ok: false; error: string }`
  - `calcJewelleryLine(input: JewelleryLineInput): JewelleryLineResult`
  - `interface OldGoldInput { description?: string; metal: Metal; purity: string; fineness?: number; gross_weight: number; less_weight: number; rate_per_gram: number; deduction_percent: number }`
  - `validateOldGold(input: unknown)` (same result shape) and `calcOldGold(input: OldGoldInput): { fineness: number; net_weight: number; value: number }`
  - `round3(n: number): number`

- [ ] **Step 1: Write failing tests** with these exact values (spec §5, §6):
  - flat: gross 5.420, stone 0.300, wastage 0, rate 7250, making flat 1500 → net `5.12`, metal `37120`, making `1500`, line `38620`
  - per gram: same weights, making 500/g → making `2560`, line `39680`
  - percent: making 12% → making `4454.4`, line `41574.4`
  - wastage 8%: chargeable `5.53` (5.5296 → 5.530), metal `40092.5`
  - stone + hallmark: stone_charges 2000, hallmark 45 added to line
  - stone = gross → net 0, line = making + charges (allowed)
  - `validateJewelleryLine` rejects: stone > gross ("Stone weight is more than gross weight"), negative weight, rate ≤ 0, purity not in the metal's list, HUID not `/^[A-Z0-9]{6}$/` after uppercasing, unknown making type
  - old gold: gross 4.200, less 0.200, rate 7000, deduction 2% → net `4`, value `27440`; `purity: 'other', fineness: 855` accepted, fineness outside 1–999 rejected
- [ ] **Step 2: Run `npx jest tests/lib/jewellery`, expect FAIL** (module not found).
- [ ] **Step 3: Implement** the two files; formulas exactly as spec §5/§6, rounding at each step shown there.
- [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Commit** — `feat(jewellery): calculation and purity library`.

### Task 3: Totals engine accepts a line amount

**Files:**
- Modify: `lib/invoices/line-gst.ts` (`computeLineGst`), `lib/invoices/invoice-charges.ts` (`PricedItem`, `itemSubtotal` in `authoritativeInvoiceTotals`), `lib/invoices/invoice-create-service.ts` (`CreateInvoiceItemInput`)
- Test: `tests/lib/invoices/line-gst.test.ts` (add cases)

**Interfaces:**
- Produces: optional `line_amount?: number` on the item passed to `computeLineGst` / `PricedItem` / `CreateInvoiceItemInput`. When it is a finite number, it replaces `quantity × unit_price` as the pre-discount amount; otherwise behaviour is unchanged.

- [ ] **Step 1: Failing tests:** `computeLineGst({ quantity: 5.12, unit_price: 7542.97, line_amount: 38620, discount_percent: 0, tax_rate: 3 }, true, false)` → `taxable 38620, cgst 579.3, sgst 579.3, lineTotal 39778.6`; with `discount_percent: 10` → taxable `34758`; `authoritativeInvoiceTotals` subtotal with one such line is `38620`. A line without `line_amount` gives the same result as before (assert an existing fixture unchanged).
- [ ] **Step 2: Run `npx jest tests/lib/invoices/line-gst.test.ts`, expect FAIL.**
- [ ] **Step 3: Implement** — in both places use `Number.isFinite(Number(item.line_amount)) ? Number(item.line_amount) : qty * price`. The inclusive branch is untouched (jewellery invoices are forced exclusive in Task 6).
- [ ] **Step 4: Run `npx jest tests/lib/invoices tests/invoice-golden.benchmark.test.ts tests/invoice-regression.benchmark.test.ts`, expect PASS.**
- [ ] **Step 5: Commit** — `feat(invoices): optional line amount in the totals engine`.

### Task 4: Schema, jewellery switch, settings and today's rate

**Files:**
- Create: `database/migrations/480_jewellery_mode.sql`, `lib/jewellery/settings.ts`, `lib/jewellery/rates.ts`, `app/api/jewellery/rates/route.ts`, `app/api/jewellery/settings/route.ts`, `components/jewellery/TodaysRateCard.tsx`, `components/jewellery/JewellerySettingsCard.tsx`
- Modify: `lib/businesses/create-business-input.ts` (add `'jewellery'` to industries), `lib/business-workflows.ts` (`getWorkflowDefaultsByIndustry('jewellery')` → `jewellery_mode: true`), `lib/accounting/industry-coa.ts` (ledger `'1157': { name: 'Old Gold Received', group: '1100', description: 'Old gold taken from customers in exchange, at the value given on the invoice.' }` and pack `industry:jewellery` with that ledger), `app/(app)/settings/invoice/page.tsx` (render `JewellerySettingsCard`), invoices list page and dashboard (render `TodaysRateCard` when jewellery mode is on)
- Test: `tests/lib/jewellery/settings.test.ts`, `tests/db/jewellery-rates.db.test.ts`

**Interfaces:**
- Produces:
  - Migration 480 creates `metal_rates` (`business_id, metal, purity, rate_type ('sell'|'buy'), rate_per_gram NUMERIC(12,2), effective_date DATE, set_by, created_at`, unique `(business_id, metal, purity, rate_type, effective_date)`), `item_jewellery_profiles` (spec §4), `invoice_item_jewellery` (spec §5 column list), `invoice_old_gold` (spec §6 column list including `fineness`), and `invoice_items.custom_fields JSONB NOT NULL DEFAULT '{}'`. All have `business_id` and indexes on it.
  - `interface JewellerySettings { enabled: boolean; default_making_type: MakingType; wastage_enabled: boolean; default_hallmark_charge: number; old_gold_deduction_percent: number; shown_purities: string[] /* "gold:22K" */ }`, stored under `jewellery` in `business_settings.invoice_defaults`
  - `getJewellerySettings(client: Queryable, businessId: string): Promise<JewellerySettings>` — `enabled` defaults to true when `businesses.industry = 'jewellery'`, else false
  - `setTodaysRates(client, businessId, userId, date: string, rates: { metal; purity; rate_type; rate_per_gram }[]): Promise<void>` (upsert)
  - `getRateFor(client, businessId, metal, purity, rateType: 'sell'|'buy', onDate: string): Promise<{ rate_per_gram: number; effective_date: string } | null>` — latest row with `effective_date <= onDate`; `'buy'` falls back to `'sell'`
  - `ensureOldGoldLedger(client, businessId): Promise<string>` — finds or creates account code `1157`, returns its id
  - `GET/PUT /api/jewellery/rates?date=` and `GET/PUT /api/jewellery/settings` (session-scoped, `authorize` like `app/api/settings/invoice-defaults/route.ts`)

- [ ] **Step 1: Failing tests:** settings defaults (industry jewellery → enabled; other → disabled; stored values win); DB: set 22K sell 7250 on 2026-11-27, `getRateFor(…, '2026-11-28')` → 7250 from 2026-11-27; set 7300 on 2026-11-28 → 7300; setting again same day overwrites; `buy` with no row falls back to `sell`; `ensureOldGoldLedger` called twice returns the same id.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement** migration, libs, routes, COA pack, industry value.
- [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Build UI:** `TodaysRateCard` shows one sell box per shown purity plus a collapsible "Buying rates" row, saves via PUT, shows the date set; `JewellerySettingsCard` edits `JewellerySettings`. Check with `npx tsc --noEmit`.
- [ ] **Step 6: Commit** — `feat(jewellery): schema, settings, today's rate and old gold ledger`.

### Task 5: Item jewellery profile

**Files:**
- Create: `lib/jewellery/item-profile.ts`, `components/jewellery/ItemJewellerySection.tsx`
- Modify: `app/api/items/route.ts` (POST), `app/api/items/[id]/route.ts` (GET/PUT), `app/(app)/items/new/page.tsx` and the item edit page under `app/(app)/items/[id]/`
- Test: `tests/db/jewellery-item-profile.db.test.ts`

**Interfaces:**
- Produces: `interface ItemJewelleryProfile { metal: Metal; purity: string; making_type: MakingType; making_value: number; wastage_percent: number; stone_charges: number; hallmark_charge: number }`; `saveItemJewelleryProfile(client, businessId, itemId, profile | null)` (null deletes); `loadItemJewelleryProfiles(client, businessId, itemIds: string[]): Promise<Map<string, ItemJewelleryProfile>>`. Items API accepts and returns `jewellery_profile`. Item list/picker payload includes `jewellery_profile` for the composer.

- [ ] **Step 1: Failing DB test:** create an item with a 22K profile → GET returns it; PUT with `jewellery_profile: null` removes it; a profile for another business's item is refused (404).
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement** lib and API; validate purity with `findPurity`.
- [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: UI:** `ItemJewellerySection` shown on item forms only when jewellery mode is on; picking it sets HSN 7113, GST 3%, unit GMS as defaults (editable).
- [ ] **Step 6: Commit** — `feat(jewellery): jewellery profile on items`.

### Task 6: Jewellery lines on save (server)

**Files:**
- Create: `lib/jewellery/invoice-lines.ts`
- Modify: `lib/invoices/invoice-create-service.ts` (before `computeInvoiceTotals` ~line 517; after the `invoice_items` insert ~line 624; stock deduction `deductGoodsStockForLine` ~line 216), `app/api/invoices/route.ts` (draft/amend resave: before totals, and after the reinsert at ~1873–1960), `lib/offline-sync/execute-sales-finalize-replay.ts`, the Flutter-facing update path (same POST route)
- Test: `tests/db/jewellery-invoice.db.test.ts`

**Interfaces:**
- Consumes: Task 2 `validateJewelleryLine`, `calcJewelleryLine`, `findPurity`; Task 3 `line_amount`; Task 4 tables and `getJewellerySettings`.
- Produces:
  - Request shape: each item may carry `jewellery: JewelleryLineInput` (client amounts ignored).
  - `prepareJewelleryLines(items: CreateInvoiceItemInput[] & { jewellery? }[]): { items: CreateInvoiceItemInput[]; details: (JewelleryLineInput & JewelleryLineResult | null)[] }` — throws `JewelleryInputError(400, message)` naming the line number; sets `unit 'GMS'`, `quantity = net_weight`, `line_amount`, `unit_price = round2(line_amount / net_weight)` (or `line_amount` when net is 0), `hsn_sac` default from purity when blank.
  - `persistJewelleryDetails(client, businessId, insertedItemIds: string[], details)`.
  - `invoiceHasJewellery(client, invoiceId): Promise<boolean>` (lines or old gold rows).
  - `assertJewelleryEditAllowed(client, invoiceId, body)` — throws `JewelleryInputError(409, 'Edit this jewellery invoice on the web app.')` when the invoice has jewellery and the body has no `jewellery` on those lines (match by `sort_order`) or omits `old_gold`.

- [ ] **Step 1: Failing DB tests:**
  - two-line invoice (ring as spec example + a plain gift box line) → line 1 stored `quantity 5.120, unit GMS, taxable_value 38620.00`, `invoice_item_jewellery` row has net `5.120`, making `1500.00`; gift box line normal; invoice subtotal = 38620 + box.
  - client sends `line_amount: 1` / tampered `unit_price` → ignored, still 38620.
  - stone > gross → 400 "Line 1: Stone weight is more than gross weight", nothing saved.
  - business default `prices_include_gst: true` → jewellery invoice saved exclusive (CGST 579.30 on 38620).
  - stock: item tracks inventory, `pieces: 1`, net 5.12 → location stock drops by 1, not 5.12.
  - resave of a draft with changed gross weight recomputes and replaces the jewellery row.
  - POST update of a jewellery invoice without `jewellery` on its lines → 409 with the exact message, invoice unchanged (Review Focus 1).
  - jewellery mode switched off after saving → GET and PDF of the old invoice still return jewellery details (Review Focus 4).
  - saved invoice keeps `rate_per_gram 7250` after today's rate changes to 7300 (Review Focus 5).
  - IRN-locked invoice: jewellery edit refused by the existing lock.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement** `lib/jewellery/invoice-lines.ts` and wire it into both write paths and offline replay (replay of a jewellery invoice goes through `assertJewelleryEditAllowed`); force `prices_include_gst = false` when any line has jewellery; for stock use `pieces` as the base quantity for jewellery lines.
- [ ] **Step 4: Run the new test plus `tests/lib/invoices` and existing invoice DB tests, expect PASS.**
- [ ] **Step 5: Commit** — `feat(jewellery): price and save jewellery lines on the server`.

### Task 7: Old gold exchange (server) and register

**Files:**
- Create: `lib/jewellery/old-gold.ts`, `app/api/reports/old-gold/route.ts`, `app/(app)/reports/old-gold/page.tsx`
- Modify: `lib/invoices/invoice-create-service.ts` (payment entries ~line 700), `app/api/invoices/route.ts` (resave and payment replacement, `reverseReplacedInvoicePayments` in `lib/invoices/invoice-edit-postings.ts`), `app/api/invoices/[id]/payments/route.ts` and `app/api/payments/route.ts` (refuse deleting or editing a payment with mode `old_gold`), `lib/account-mappings.ts` (`getPaymentModeAccountId('old_gold')` → `ensureOldGoldLedger`)
- Test: `tests/db/jewellery-old-gold.db.test.ts`

**Interfaces:**
- Consumes: Task 2 `validateOldGold`, `calcOldGold`; Task 4 `ensureOldGoldLedger`, `getRateFor`; Task 6 `prepareJewelleryLines`.
- Produces: request field `old_gold: OldGoldInput[]` on invoice save; `prepareOldGold(body, totals): { rows; total }` throws `JewelleryInputError` for: no `customer_id` ("Add the customer to take old gold."), total > invoice grand total ("Old gold ₹X is more than the invoice total ₹Y."); `persistOldGold(client, businessId, invoiceId, rows)` replaces rows; on a final invoice it creates one payment entry `{ mode: 'old_gold', amount: total, settlement_account_id: <1157 id> }` through the existing payment-entry path (draft: rows only, no payment). `GET /api/reports/old-gold?from=&to=` returns rows with invoice number, customer, metal, purity, weights, value.

- [ ] **Step 1: Failing DB tests:**
  - final invoice 38620 + 3% with old gold gross 4.200 / less 0.200 / rate 7000 / deduction 2% → `invoice_old_gold.value 27440.00`; invoice `grand_total` unchanged; a payment `old_gold` of 27440 exists; balance due = grand total − 27440; ledger Dr 1157 Cr customer 27440; taxable value unchanged.
  - walk-in (no customer) with old gold → 400 "Add the customer to take old gold."
  - old gold > total → 400 with both amounts (Review Focus 3).
  - edit dropping total below old gold → refused (Review Focus 3).
  - draft with old gold → rows saved, no payment; finalising creates the payment.
  - cancel the invoice → old gold amount stays as customer credit (existing cancel behaviour in `lib/invoices/cancel-invoice-accounting.ts`); assert customer balance shows −27440 credit.
  - credit note returning the ring → excess over amount owed sits as customer credit.
  - DELETE of the old gold payment via payments routes → 409.
  - report returns the row for the date range, scoped to the session business.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement** lib, wiring, report route and a simple table page.
- [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Commit** — `feat(jewellery): old gold exchange and register`.

### Task 8: Per-line custom field values

**Files:**
- Modify: `lib/custom-fields-render.ts` (`enrichInvoiceRenderData`), `lib/invoice-presenter.ts` (~322, ~451), `lib/pdf-generator.ts` (~190: select `ii.custom_fields AS line_custom_fields` alongside the item's), `lib/invoices/invoice-create-service.ts` and `app/api/invoices/route.ts` (insert `custom_fields` on `invoice_items`), `components/invoices/composer/ComposerItemsTable.tsx`, `components/invoices/composer/types.ts`
- Test: `tests/lib/custom-fields-render.test.ts`, `tests/db/invoice-line-custom-fields.db.test.ts`

**Interfaces:**
- Consumes: Task 4 column `invoice_items.custom_fields`.
- Produces: each request item may carry `custom_fields: CustomFieldValues`; saved after `validateCustomFieldValues` against `entity_type = 'item'` definitions (unknown keys dropped, required fields enforced only if the business marks them required). Render rule: `{ ...itemMasterValues, ...lineValues }` with non-empty line values winning.

- [ ] **Step 1: Failing tests:** render: line value `"Design 42"` beats item master `"Design 1"`; line without the key falls back to master; empty line value falls back. DB: save a line with `custom_fields: { design_no: 'D42', bogus: 'x' }` → stored `{ design_no: 'D42' }`; old invoices (no line values) render as before.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement** server and render; composer shows editable cells for item fields ticked in `custom_field_layout.item_table`, prefilled from the picked item.
- [ ] **Step 4: Run, plus `npx jest tests/templates/template-field-audit.test.ts`, expect PASS.**
- [ ] **Step 5: Commit** — `feat(custom-fields): values per invoice line`.

### Task 9: Jewellery print template

**Files:**
- Create: `templates/jewellery/template.html` (A4; include `templates/partials/einvoice-irn.html` the way `templates/gst_standard/template.html` does)
- Modify: `lib/print/item-columns.ts` (new column ids `purity, huid, pieces, gross_wt, stone_wt, net_wt, wastage, rate_per_gram, metal_value, making, stone_charges, hallmark`; weight columns total), `lib/invoice-presenter.ts` (attach `jewellery` details per line and `old_gold` rows + total + `amount_payable` to the render payload), `lib/invoice-renderer.ts` (`TEMPLATE_PATH_MAP.jewellery`), `lib/template-registry-real.ts` (entry: id `jewellery`, name `Jewellery (Gold & Silver)`, documentTypes `['tax_invoice', 'proforma_invoice']`, features `['Weights & Purity', 'HUID', 'Making Charges', 'Old Gold Exchange']`), `lib/template-defaults.ts` (default columns per spec §9), `lib/template-preview-sample.ts` (sample with the spec's ring line and old gold row)
- Test: `tests/templates/jewellery-template.test.ts`

**Interfaces:**
- Consumes: Task 6 `invoice_item_jewellery`, Task 7 `invoice_old_gold`, Task 8 line custom fields.

- [ ] **Step 1: Failing test:** render the sample → HTML contains `22K`, `AB12C3`, `5.420`, `0.300`, `5.120`, `7,250.00`, `38,620.00`, a "Less: old gold" row `27,440.00`, "Amount payable", the rate used, and the IRN block when `irn` is present; a non-jewellery line renders with blank jewellery cells; other templates render a jewellery invoice without errors (quantity `5.12 GMS`).
- [ ] **Step 2: Run `npx jest tests/templates/jewellery-template.test.ts`, expect FAIL.**
- [ ] **Step 3: Implement** columns, presenter, template, registry entries.
- [ ] **Step 4: Run it plus `npx jest tests/templates`, expect PASS.**
- [ ] **Step 5: Commit** — `feat(jewellery): jewellery invoice template`.

### Task 10: Composer (web)

**Files:**
- Create: `components/jewellery/JewelleryLineRow.tsx`, `components/jewellery/OldGoldSection.tsx`, `lib/jewellery/compliance-warnings.ts`
- Modify: `components/invoices/composer/ComposerItemsTable.tsx`, `ComposerTotals.tsx`, `DesktopInvoiceComposer.tsx`, `types.ts` (`ComposerRow.jewellery?: JewelleryLineInput`, composer state `oldGold: OldGoldInput[]`), payload builder that posts the invoice
- Test: `tests/lib/jewellery/compliance-warnings.test.ts`

**Interfaces:**
- Consumes: Tasks 2, 4 (`GET /api/jewellery/rates`, settings), 5 (`jewellery_profile` on picker items), 6 and 7 request shapes.
- Produces: `complianceWarnings(input: { grandTotal: number; customerPan?: string | null; cashPaid: number }): string[]` — returns the PAN warning when `grandTotal >= 200000 && !customerPan` and the cash warning when `cashPaid >= 200000` (spec §7 copy: "Sale of ₹2 lakh or more: add the customer's PAN (Rule 114B)." and "Cash of ₹2 lakh or more in one sale is not allowed (section 269ST).").

- [ ] **Step 1: Failing unit test** for `complianceWarnings` (199999 → none; 200000 without PAN → PAN warning; with PAN → none; cash 200000 → cash warning).
- [ ] **Step 2: Run, expect FAIL; implement; run, expect PASS.**
- [ ] **Step 3: Build the row** — picking an item with `jewellery_profile` (or toggling "Jewellery" on a line) shows the second row in this Tab order: Purity · Pcs · Gross · Stone · Net (read-only) · Wastage % (hidden when `wastage_enabled` false) · Rate/g · Making type + value · Stones · Hallmark · HUID; amount from `calcJewelleryLine` live; rate prefilled from today's sell rate for the invoice date; Enter on the last field adds a line.
- [ ] **Step 4: Build `OldGoldSection`** below totals (add/remove rows; rate prefilled from buy rate; "Amount payable" = grand total − old gold); adding a row with no customer opens the existing quick-add customer flow.
- [ ] **Step 5: Banners:** "Today's rate isn't set — using <date> rate" when the latest rate is older than the invoice date; compliance warnings; "Jewellery invoices are priced before GST" when the business default is inclusive.
- [ ] **Step 6: `npx tsc --noEmit` clean; commit** — `feat(jewellery): jewellery lines and old gold in the composer`.

### Task 11: Release notes, staging checklist, records

**Files:**
- Create: `docs/superpowers/plans/2026-11-28-jewellery-mode-staging-checklist.md`
- Modify: user guide (the file that gained the E-invoice section on 2026-11-28; add a "Jewellery billing" section), `docs/project.log.md`, roadmap board linked from `docs/brain.md`

- [ ] **Step 1: Write the staging checklist:** apply migrations 479 then 480 (by a person, owner approval); set today's rates; create a 22K item with a profile; bill ring + gift box + old gold with a saved customer; check print, totals 38620 / 579.30 / 579.30; generate an e-invoice in the sandbox (quantity 5.120 GMS); GSTR-1 HSN summary shows GMS; try editing the invoice from the phone app (expect the web-only message); cancel and check customer credit; old gold register.
- [ ] **Step 2: Run the full suite** — `npx jest` and every new DB test with `JEWELLERY_DB_TEST=1 … --runInBand`; `npx tsc --noEmit`; note any known unrelated failures by name.
- [ ] **Step 3: `graphify update .`; append the project log entry; commit docs** — `docs(jewellery): staging checklist, guide, log`.
