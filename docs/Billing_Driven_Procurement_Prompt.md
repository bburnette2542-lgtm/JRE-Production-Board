# JRE Production Board — Billing-Driven Procurement Engine

## UPLOAD WITH THIS PROMPT
Attach latest: `server.js`, `db.js`, `index.html`, `plexxis.js`, `temp-po.js`, `JRE_Unified_Pipeline_Spec.md`

## Context

The current PO shell system creates an internal "Sky PO" — a shopping list sent to Sky as if Sky is the vendor. This is wrong. Sky Building Supply is JRE's primary warehouse partner, but the actual vendors are manufacturers like Masterwall, Provia, Metal Alliance, etc. Sky receives and stores material on JRE's behalf for ~90% of EIFS and ~80% of Stone.

However, Sky is unique. JRE also works with other vendors who ship direct to job sites or to Sky. The system needs to handle both paths.

The entire purpose of procurement at JRE is **billing for stored material**. Buy material → store at Sky → photograph → COI → bill as stored material on pay app → cash the spread. The billing schedule drives procurement timing, not the construction schedule.

---

## Two Procurement Paths

### Path A: Manufacturer → Sky → Job Site (majority of EIFS/Stone)
- PM decides to bill material this month
- Portal calculates what to order and when
- PO goes to the **manufacturer** (Masterwall, Provia, etc.)
- Delivery address = Sky Building Supply (7811 Iron Bridge Road)
- Sky receives, stores, JRE photographs, gets COI
- Material billed as stored material on pay app
- Later: signed out from Sky to job site when construction needs it

### Path B: Vendor → Job Site or Sky (other vendors)
- PO goes directly to vendor (Metal Alliance, Nichiha, fastener suppliers, equipment rental)
- Delivery address = job site OR Sky depending on the item
- Some vendors ship to Sky for storage, some ship direct
- Same billing logic applies if stored at Sky

### Path C: Sky Stock Items
- Some items Sky keeps in general stock (common consumables, fasteners, tape)
- JRE draws from Sky stock — no manufacturer PO needed
- Internal transfer / signout only
- These are low-value items not typically billed as stored material

---

## PO Generation Rewrite

### "Generate POs by Vendor" — New Logic

When clicked on the Materials tab:

1. Read all `job_worksheet_items` where `expense_type = 'M'`
2. For each item, determine the **manufacturer/supplier**:
   - If a manufacturer system is selected for this job's division → manufacturer = system manufacturer (e.g., "Masterwall")
   - If no system → look up `default_manufacturer` on the catalog item
   - If no manufacturer set → group under "Unassigned — Set Manufacturer"
3. Group items by manufacturer
4. For each manufacturer group, create a PO shell:
   - **Vendor**: The manufacturer name (Masterwall, Provia, Metal Alliance, etc.)
   - **Ship To**: Default to "Sky Building Supply" for Path A items. PM can change to job site address for Path B items.
   - **PO lines use manufacturer product names** (from `manufacturer_system_items` if system selected, otherwise `submittal_name` from catalog)
   - **Unit costs**: Auto-fill from `vendor_pricing_history` for this manufacturer
5. Show confirmation: "Generate X PO shells for Y manufacturers?"

### New fields needed on `material_catalog`:
```sql
ALTER TABLE material_catalog ADD COLUMN default_manufacturer TEXT;  -- 'Masterwall', 'Provia', 'Metal Alliance'
```

### New fields on PO (temp_pos):
```sql
ALTER TABLE temp_pos ADD COLUMN ship_to TEXT DEFAULT 'Sky Building Supply';
ALTER TABLE temp_pos ADD COLUMN ship_to_address TEXT DEFAULT '7811 Iron Bridge Road, Richmond, VA';
ALTER TABLE temp_pos ADD COLUMN is_sky_routed INTEGER DEFAULT 1;  -- 1 = ships to Sky, 0 = ships direct
ALTER TABLE temp_pos ADD COLUMN manufacturer TEXT;  -- the actual manufacturer
ALTER TABLE temp_pos ADD COLUMN billing_target_date TEXT;  -- the billing cutoff this PO is targeting
ALTER TABLE temp_pos ADD COLUMN order_by_date TEXT;  -- calculated from lead time
```

### PO PDF Update

The PO PDF header should show:

```
JAMES RIVER EXTERIORS
Specialty Exterior Contractor
PURCHASE ORDER

PO Number: PO-425-021-036          MANUFACTURER: Masterwall
Date: 04/13/2026                   SHIP TO: Sky Building Supply
Status: SHELL                              7811 Iron Bridge Road
                                           Richmond, VA 23235
JOB: Stanga Residence
Job #: 425-021
PM: Butner
Location: Powhatan

# | DESCRIPTION              | QTY | UNIT | UNIT COST | EXTENDED
--|--------------------------|-----|------|-----------|--------
1 | Rollershield WRB         | 25  | EA   | $25.00    | $625
2 | MBB 50lb Base Coat       | 161 | BAG  | $31.00    | $4,991
...

                               TOTAL:                  $28,316

Ship To: Sky Building Supply
Billing Target: April 20, 2026
```

Note: PO line descriptions use manufacturer product names (Rollershield, MBB 50lb), not canonical names (EIFS - FLUID WRB, EIFS – BASECOAT).

### PO Status Flow
`shell` → `draft` → `pending_approval` → `approved` → `sent` → `acknowledged` → `shipped` → `received` → `closed`

Added `acknowledged` (manufacturer confirmed order) and `shipped` (material in transit) for better tracking.

---

## Billing-Driven Procurement Intelligence

### The Core Question Per Job Per Month

"What can I buy, receive at Sky, photograph, COI, and bill before the 20th — and what's the profit spread?"

### Pull-Forward Analysis Panel

New section on the **Financials tab** or as a standalone **Billing Optimizer** view:

For each job with an SOV, show:

```
┌─────────────────────────────────────────────────────────────┐
│ BILLING OPTIMIZER — Stanga Residence (425-021)              │
│ Billing Cutoff: April 20, 2026 (7 days away)               │
├─────────────────────────────────────────────────────────────┤
│                                                             │
│ SOV Line         Scheduled  Prev Billed  Available  Cost    │
│ EIFS Materials   $120,000   $40,000      $80,000    $28,316 │
│ EIFS Labor       $85,000    $0           $85,000    $56,890 │
│ Equipment        $15,000    $0           $15,000    $8,000  │
│                                                             │
│ STORED MATERIAL OPPORTUNITY                                 │
│ ─────────────────────────────────────────────               │
│ Billable this month (materials):        $80,000             │
│ Cost to bring in:                      -$28,316             │
│ SPREAD:                                 $51,684             │
│                                                             │
│ READINESS CHECK                                             │
│ ─────────────────────────────────────────────               │
│ Sky has in stock:     0 of 14 items     ✗                   │
│ Manufacturer:         Masterwall                            │
│ Lead time:            7 business days                       │
│ Order by date:        April 8           ⚠ PAST DUE         │
│ Receive at Sky by:    April 15                              │
│ Photo deadline:       April 17                              │
│ COI status:           Not requested     ✗                   │
│ Billing cutoff:       April 20                              │
│                                                             │
│ RECOMMENDATION                                              │
│ ─────────────────────────────────────────────               │
│ ⚠ Order deadline passed for April billing.                  │
│ If ordered TODAY, earliest receive: April 22.               │
│ Recommend: Target May 20 billing cycle.                     │
│ Order by: May 6 for May 15 receipt.                         │
│                                                             │
│ [PULL TRIGGER — Target May Billing]                         │
│                                                             │
└─────────────────────────────────────────────────────────────┘
```

### "Pull Trigger" Button — What It Does

One click sets the entire procurement chain in motion:

1. **Creates manufacturer PO** with ship-to Sky, calculated order-by date, billing target date
2. **Queues COI request** — auto-sends to Terrie/Regina (P2 COI automation) timed for when material is expected to arrive
3. **Sets photo reminder** — creates a task for field crew to photograph material at Sky after receipt
4. **Updates billing forecast** — adds this material to the projected billing for the target month
5. **Notifies PM** — "PO created for Masterwall, $28,316. Target billing: May 20."

### Data Sources for the Intelligence

| Data | Source | Status |
|------|--------|--------|
| SOV lines + scheduled values | `sov_config_lines` | ✅ Built (P1) |
| Previous billings | Plexxis `getJobProgressBillingDetails` | ✅ Built (P1) |
| Material costs | `job_worksheet_items` | ✅ Built (P1b) |
| Manufacturer pricing | `vendor_pricing_history` | ✅ Built (Phase D) |
| Sky inventory | Fishbowl / future Plexxis inventory | ❌ Not connected yet |
| Manufacturer lead times | New table needed | ❌ New |
| COI status | `coi_requests` | ✅ Built (P2) |
| Photo status | `material_photos` | ✅ Built (P3) |
| Receipt status | `po_receipts` | ✅ Built (P3) |

### New Tables

```sql
-- Manufacturer lead times and contact info
CREATE TABLE IF NOT EXISTS manufacturers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,          -- 'Masterwall', 'Provia', 'Metal Alliance'
  contact_name TEXT,
  contact_email TEXT,
  contact_phone TEXT,
  lead_time_days INTEGER DEFAULT 7,   -- business days from order to delivery
  ships_to_sky INTEGER DEFAULT 1,     -- 1 = default route through Sky
  payment_terms TEXT,                 -- 'Net 30', 'Net 45'
  notes TEXT,
  active INTEGER DEFAULT 1,
  created_at TEXT DEFAULT (datetime('now'))
);

-- Sky inventory snapshot (manual until Fishbowl/Plexxis connected)
CREATE TABLE IF NOT EXISTS sky_inventory (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  catalog_id INTEGER,
  plexxis_item_code TEXT,
  description TEXT,
  qty_on_hand REAL DEFAULT 0,
  qty_reserved REAL DEFAULT 0,        -- reserved for specific jobs
  qty_available REAL DEFAULT 0,       -- on_hand minus reserved
  location TEXT,                      -- zone at Sky
  last_counted_at TEXT,
  updated_at TEXT DEFAULT (datetime('now')),
  FOREIGN KEY (catalog_id) REFERENCES material_catalog(id)
);

-- Billing targets per job per month
CREATE TABLE IF NOT EXISTS billing_targets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id INTEGER NOT NULL,
  target_month TEXT NOT NULL,          -- '2026-04', '2026-05'
  cutoff_date TEXT NOT NULL,           -- '2026-04-20'
  sov_line_id INTEGER,
  target_billing_amount REAL,
  estimated_cost REAL,
  estimated_spread REAL,
  status TEXT DEFAULT 'planned',      -- planned, ordering, received, photographed, coi_ready, billed
  po_id INTEGER,                      -- linked PO when trigger pulled
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);

-- SOV to cost code mapping (for billing optimizer)
CREATE TABLE IF NOT EXISTS sov_cost_code_map (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id INTEGER NOT NULL,
  sov_line_id INTEGER NOT NULL,
  cost_code_prefix TEXT NOT NULL,     -- '07.20' maps all EIFS costs to this SOV line
  UNIQUE(job_id, sov_line_id, cost_code_prefix)
);
```

### Seed initial manufacturers:
```javascript
const manufacturers = [
  { name: 'Masterwall', lead_time_days: 7, ships_to_sky: 1, payment_terms: 'Net 30' },
  { name: 'Provia', lead_time_days: 10, ships_to_sky: 1, payment_terms: 'Net 30' },
  { name: 'Metal Alliance', lead_time_days: 5, ships_to_sky: 1, payment_terms: 'Net 30' },
  { name: 'Nichiha', lead_time_days: 14, ships_to_sky: 1, payment_terms: 'Net 30' },
  { name: 'Knightwall', lead_time_days: 21, ships_to_sky: 1, payment_terms: 'Net 30' },
  { name: 'Boral', lead_time_days: 10, ships_to_sky: 1, payment_terms: 'Net 30' },
  { name: 'Pecora', lead_time_days: 5, ships_to_sky: 0, payment_terms: 'Net 30' },
  { name: 'Sky Building Supply', lead_time_days: 1, ships_to_sky: 0, notes: 'Stock items only' },
];
```

### Vendor List Fix

The vendor dropdown on POs and Materials tab should pull from the `manufacturers` table, NOT from Plexxis vendors. These are JRE's actual suppliers. If a Plexxis vendor list is needed later, it can be a secondary source.

**Endpoint:** `GET /api/manufacturers` — returns all active manufacturers

---

## PO PDF Header Fix

Fix the jumbled header. Clean two-column layout:

```
Left side:                          Right side:
─────────                           ──────────
JOB: Stanga Residence               VENDOR: Masterwall
Job #: 425-021                      SHIP TO: Sky Building Supply
PM: Butner                                   7811 Iron Bridge Road
Location: Powhatan                           Richmond, VA 23235

Billing Target: April 20, 2026
```

Clear spacing between header and line item table. No overlapping text.

---

## Implementation Checklist

### Part 1: PO Rewrite
- [ ] Add `default_manufacturer` to `material_catalog`
- [ ] Create `manufacturers` table and seed initial data
- [ ] Admin UI to manage manufacturers (name, lead time, contact, ships_to_sky)
- [ ] Rewrite "Generate POs by Vendor" → "Generate POs by Manufacturer"
- [ ] Group worksheet items by manufacturer (from system selection or catalog default_manufacturer)
- [ ] PO shell shows manufacturer as vendor, Sky as ship-to (when applicable)
- [ ] PO lines use manufacturer product names (from system items or submittal_name)
- [ ] Add `ship_to`, `is_sky_routed`, `manufacturer`, `billing_target_date`, `order_by_date` to temp_pos
- [ ] Fix PO PDF header — clean two-column layout, no overlap
- [ ] Vendor dropdown on Materials tab pulls from `manufacturers` table
- [ ] PO status flow: shell → draft → pending_approval → approved → sent → acknowledged → shipped → received → closed
- [ ] "Mark Sent" button works — updates status, records sent date

### Part 2: Billing Optimizer
- [ ] Create `sov_cost_code_map` table
- [ ] Create `billing_targets` table
- [ ] Create `sky_inventory` table (manual entry for now)
- [ ] Build SOV-to-cost-code mapping UI (Brian assigns prefixes to SOV lines)
- [ ] Build Billing Optimizer panel on Financials tab
- [ ] Calculate: billable amount, cost to bring in, spread per SOV line
- [ ] Readiness check: Sky stock, lead time, order-by date, photo status, COI status
- [ ] Recommendation engine: can we make this billing cutoff? If not, suggest next month.
- [ ] "Pull Trigger" button: creates manufacturer PO, queues COI, sets photo reminder, updates billing forecast

### Part 3: Vendor Pricing Capture (verify from Phase D)
- [ ] When PO approved, prices write to `vendor_pricing_history` with manufacturer name
- [ ] Next PO shell generation auto-fills unit costs from history

---

## Coding Constraints (same as always)
- No optional chaining in deeply nested JSX onClick inline async arrow functions
- All Express routes defined BEFORE `app.get('*')` catch-all
- No five-digit unicode escapes in JSX
- Dark theme: bg `#0F172A`, cards `#1a1f2e`, borders `#2a3040`, text `#e8eaed`, accent `#00d4ff`
- Use `isUpsertSuccess()` for all Plexxis write responses

## Build Order
1. Part 1 first — get POs generating correctly by manufacturer with clean PDFs
2. Part 2 second — billing optimizer needs correct POs to exist
3. Part 3 — verify pricing capture is working from Phase D

Come back with screenshots of: manufacturer PO with Sky as ship-to, clean PDF, and the billing optimizer panel.
