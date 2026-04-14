# JRE Production Board — Unified Pipeline Spec v2.0

## Remaining Phases: E through H + All Noted Fixes

### UPLOAD WITH THIS PROMPT
Attach latest: `server.js`, `db.js`, `index.html`, `plexxis.js`, `temp-po.js`, `Billing_Driven_Procurement_Prompt.md`

---

## OUTSTANDING FIXES FROM TESTING

Complete these first before starting new phases.

### Fix 1: Manufacturers Admin
No manufacturers admin page exists. Create it.
- New page in admin area: Manufacturers
- Table: Name, Contact Name, Contact Email, Contact Phone, Lead Time (days), Ships to Sky (Y/N), Payment Terms, Active
- Seed initial data:
  - Masterwall — 7 day lead time, ships to Sky, Net 30
  - Provia — 10 days, ships to Sky, Net 30
  - Metal Alliance — 5 days, ships to Sky, Net 30
  - Nichiha — 14 days, ships to Sky, Net 30
  - Knightwall — 21 days, ships to Sky, Net 30
  - Boral — 10 days, ships to Sky, Net 30
  - Pecora — 5 days, direct ship, Net 30
  - Sky Building Supply — 1 day, N/A, Net 30 (stock items only)
- Endpoint: `GET /api/manufacturers` — returns all active manufacturers
- Used by: vendor dropdowns, PO creation, logistics lead time calculations

### Fix 2: Material Catalog Default Vendor Display
Material Lines table on Materials tab shows "—" for items that have a default_vendor set in the catalog (e.g., EPS board items). The view should read `default_vendor` from `material_catalog` for every item by matching `plexxis_item_code`. If the catalog has a vendor, show it. Only show "—" if the catalog truly has no vendor set.

### Fix 3: Create PO Line Item Dropdown
The "+ Create New Purchase Order" form has a free-text description field. Change it to a searchable dropdown from the material catalog with free-text fallback. Dropdown shows canonical names grouped by division. If PM types something not in the catalog, allow free-text entry.

### Fix 4: Receiving Status Labels
Items with 0 received show "PARTIAL" — wrong. Should show:
- 0 received → "NOT RECEIVED" (red)
- Some received → "PARTIAL" (orange)
- All received → "COMPLETE" (green)

### Fix 5: Receiving Interaction
The Receiving tab is read-only. Add a "Receive Material" button:
- Per line item: click to open qty received input, date, received by
- Bulk receive option: "Receive All" for when a full truck arrives
- Partial receipts allowed (receive 50 of 161 bags today, rest later)
- Updates the Ordered/Received/Remaining table in real-time

### Fix 6: Sign Out Interaction
The Sign Out tab needs a "Sign Out Material" button:
- Select items from received inventory
- Enter qty per item being sent to job
- Delivery method: JRE truck, Moffett, pickup, vendor direct
- Date, signed out by
- Destination (job site address)
- Updates inventory: received → signed out

### Fix 7: Submittal Email + Plexxis Push
"Send Submittal" button needs to:
1. Email assembled PDF to GC contact (pull email from job contacts, send via Mailgun)
2. Push submittal record to Plexxis if a submittal endpoint exists in DataVerse API
3. Update status to "Submitted" with sent date

### Fix 8: Billing Draft Revision
Add "Revise" button on approved billing drafts. Creates a new revision linked to the original. Preserves approval history. New revision starts as draft, goes through same approval flow.

### Fix 9: Approved PO → Sky Logistics Notification
When a PO routed through Sky is approved, create a notification/queue item on the Logistics tab: "PO-425-021-039 approved — 14 EIFS items, $28K — Manufacturer: Masterwall. Awaiting Sky order."

### Fix 10: "Generate POs by Vendor" → "Generate POs by Manufacturer"
Button text still says "by Vendor." Should say "Generate POs" or "Generate POs by Manufacturer." The grouping logic should use the manufacturer system selected for the job, not the default vendor.

---

## PHASE E: SKY LOGISTICS ENGINE

This replaces the original Phase E. The Logistics tab becomes Sky's operational command center.

### The Sky Operations Loop

```
PM approves PO
    ↓
PO appears in Sky's queue (pending ordering)
    ↓
Erin reviews across ALL jobs — builds most efficient order
    ↓
Erin releases order to manufacturer (Masterwall, Provia, etc.)
    ↓
Portal assigns: estimated delivery date, Sky storage zone
    ↓
Truck arrives at Sky — Erin/Sean scan items in
    ↓
Material checked in, zoned, invoiced to JRE
    ↓
Material sits at Sky as stored inventory (billable)
    ↓
PM schedules delivery to job site
    ↓
Sean loads truck, scans items out → signout recorded
    ↓
Material arrives at job site
```

### Sky Logistics Dashboard (Logistics Tab — Cross-Job View)

This is Erin's primary workspace. Not per-job — across ALL active jobs.

```
┌─────────────────────────────────────────────────────────────┐
│ SKY LOGISTICS COMMAND CENTER                                │
├─────────────────────────────────────────────────────────────┤
│                                                             │
│ PENDING POs — NEED ORDERING                                 │
│ ─────────────────────────────────────────────               │
│ Masterwall:  3 jobs  $85,000 total                          │
│   425-021 Stanga Residence      $28,316  (14 items)         │
│   725-011 Seminole Square       $42,000  (22 items)         │
│   326-002 Rosie's Exterior      $14,684  (8 items)          │
│   [Build Masterwall Truck Order →]                          │
│                                                             │
│ Provia:  1 job  $12,000 total                               │
│   625-003 Westford Glen         $12,000  (6 items)          │
│   [Order LTL →]  [Wait for more →]                          │
│                                                             │
│ Metal Alliance:  2 jobs  $8,000 total                       │
│   425-021 Stanga Residence      $3,200   (4 items)          │
│   725-011 Seminole Square       $4,800   (6 items)          │
│   [Order →]                                                 │
│                                                             │
│ SKY INVENTORY                                               │
│ ─────────────────────────────────────────────               │
│ Zone 1 (EIFS):     12% utilized   $8,400 value              │
│ Zone 2 (Stone):    45% utilized   $22,000 value             │
│ Zone 3 (Siding):   5% utilized   $3,200 value              │
│ Zone 4 (Masonry):  30% utilized  $18,500 value              │
│ Zone 5 (General):  20% utilized  $6,800 value               │
│ TOTAL CAPACITY:    22% utilized  $58,900 value              │
│                                                             │
│ INCOMING — IN TRANSIT                                       │
│ ─────────────────────────────────────────────               │
│ Masterwall truck — ETA 04/18 — 3 jobs — $85K               │
│ Provia LTL — ETA 04/22 — 1 job — $12K                      │
│                                                             │
│ OUTBOUND — PM REQUESTED DELIVERIES                          │
│ ─────────────────────────────────────────────               │
│ 04/16: Stanga Residence — 50 bags MBB — Moffett            │
│ 04/17: Seminole Square — 12 pallets stone — JRE truck      │
│                                                             │
└─────────────────────────────────────────────────────────────┘
```

### "Build Truck Order" Feature

When Erin clicks "Build Masterwall Truck Order":

1. Shows all pending Masterwall items across all jobs in one combined view
2. Erin can check/uncheck which items to include on this truck
3. Portal calculates:
   - Total weight / volume estimate
   - Freight cost: full truck vs LTL vs split loads
   - Cost per unit comparison at different quantities (price breaks)
   - Available Sky capacity for receiving this load
4. Erin adjusts quantities if needed (maybe order extra for stock)
5. Clicks "Release Order":
   - Creates a Sky Purchase Order (separate from job POs — this is Sky's order to Masterwall)
   - Assigns estimated delivery date (manufacturer lead time)
   - Pre-assigns Sky storage zones per item
   - Creates receiving expectations
   - Sends notification: "Masterwall order released — ETA 04/18 — 3 jobs"

### Sky Purchase Order vs Job PO

Two levels of POs:
- **Job PO**: PM creates. "Stanga Residence needs 161 bags MBB." This is the demand signal.
- **Sky Purchase Order**: Erin creates by combining demand from multiple job POs into one manufacturer order. This is the actual order to Masterwall.

```sql
CREATE TABLE IF NOT EXISTS sky_purchase_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  manufacturer_id INTEGER,
  manufacturer_name TEXT,
  order_date TEXT,
  estimated_delivery_date TEXT,
  actual_delivery_date TEXT,
  freight_cost REAL,
  freight_method TEXT,            -- 'full_truck', 'ltl', 'pickup'
  total_amount REAL,
  status TEXT DEFAULT 'draft',    -- draft, released, in_transit, received, invoiced
  released_by TEXT,
  released_at TEXT,
  notes TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sky_purchase_order_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sky_po_id INTEGER NOT NULL,
  job_po_id INTEGER,              -- links back to the job PO this fulfills
  job_po_item_id INTEGER,         -- links to specific job PO line item
  job_id INTEGER,
  job_number TEXT,
  catalog_id INTEGER,
  description TEXT,               -- canonical name
  specs_notes TEXT,               -- Masterwall MBB 50lb, color, etc.
  qty REAL,
  unit TEXT,
  unit_cost REAL,
  extended REAL,
  sky_zone TEXT,                  -- assigned storage zone
  received_qty REAL DEFAULT 0,
  received_date TEXT,
  received_by TEXT,
  status TEXT DEFAULT 'pending',  -- pending, received, zoned, invoiced
  FOREIGN KEY (sky_po_id) REFERENCES sky_purchase_orders(id)
);
```

### Sky Receiving Flow

When the truck arrives:

1. Erin/Sean open the Sky PO receiving screen
2. Shows expected items with quantities
3. Per item: enter received qty (supports partial — truck might be short)
4. Assign/confirm storage zone (pre-assigned but editable)
5. Optional: scan QR code for zone assignment (future)
6. Click "Complete Receiving"
7. Updates:
   - `sky_purchase_order_items` → received_qty, received_date, status = 'received'
   - `sky_inventory` → qty_on_hand increases
   - Job PO receiving table → updates Received column for each job
   - Creates notification for PMs: "Your material for Stanga Residence received at Sky Zone 1"
8. Sky invoices JRE for the material (triggers AP invoice entry)

### Sky Inventory Table

```sql
CREATE TABLE IF NOT EXISTS sky_inventory (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  catalog_id INTEGER,
  plexxis_item_code TEXT,
  description TEXT,
  job_id INTEGER,                 -- material is job-assigned on receipt
  job_number TEXT,
  sky_zone TEXT,                  -- Zone 1-7
  qty_on_hand REAL DEFAULT 0,
  qty_signed_out REAL DEFAULT 0,
  qty_remaining REAL DEFAULT 0,   -- on_hand minus signed_out
  received_date TEXT,
  sky_po_id INTEGER,              -- which Sky PO brought this in
  unit_cost REAL,                 -- what Sky paid the manufacturer
  total_value REAL,
  status TEXT DEFAULT 'stored',   -- stored, partially_signed_out, fully_signed_out
  last_updated TEXT DEFAULT (datetime('now')),
  FOREIGN KEY (catalog_id) REFERENCES material_catalog(id)
);
```

Key rule: **All material at Sky is job-assigned on receipt.** Sky is a custody manager, not a warehouse with general stock. When 161 bags of MBB arrive, they belong to Stanga Residence. They sit in Zone 1 tagged to job 425-021.

### Sky Zones

```sql
CREATE TABLE IF NOT EXISTS sky_zones (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  zone_code TEXT NOT NULL UNIQUE,   -- 'Z1', 'Z2', etc.
  zone_name TEXT,                   -- 'EIFS Storage', 'Stone Yard', etc.
  default_division TEXT,            -- 'EIFS', 'STONE', etc.
  max_capacity_sqft REAL,
  current_utilization_pct REAL DEFAULT 0,
  location_notes TEXT,
  active INTEGER DEFAULT 1
);
```

Seed zones:
- Z1: EIFS Storage
- Z2: Stone Yard
- Z3: Siding / Panels
- Z4: Masonry
- Z5: General / Overflow
- Z6: Equipment Staging
- Z7: Loading Dock

### PM Delivery Request

When PM needs material at the job site:

1. PM goes to job's Logistics tab → Deliveries
2. Clicks "+ Schedule Delivery"
3. Sees what's available at Sky for this job (from `sky_inventory` where job_id matches)
4. Selects items and quantities to deliver
5. Picks delivery date and method (JRE truck, Moffett, pickup)
6. Submits request → appears on Sky's Outbound queue

### Sky Signout Flow

When Sean loads the truck:

1. Opens the delivery request on Sky dashboard
2. Confirms items being loaded
3. Records: qty signed out per item, truck/method, date, signed out by
4. Updates:
   - `sky_inventory` → qty_signed_out increases, qty_remaining decreases
   - Job's signout record created
   - PM notified: "Material shipped to Stanga Residence — 50 bags MBB via Moffett"

---

## PHASE F: BILLING ENGINE ENHANCEMENTS

### F1: SOV to Cost Code Mapping

```sql
CREATE TABLE IF NOT EXISTS sov_cost_code_map (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id INTEGER NOT NULL,
  sov_line_id INTEGER NOT NULL,
  cost_code_prefix TEXT NOT NULL,
  UNIQUE(job_id, sov_line_id, cost_code_prefix)
);
```

Brian assigns cost code prefixes to SOV lines: "EIFS Materials SOV line covers all 07.20.02 costs."

### F2: SOV-to-Budget Mapping UI

On Financials → SOV Config, add a column or panel where Brian can assign cost code prefixes to each SOV line. Dropdown of available cost code prefixes from the job's worksheet items.

### F3: Pull-Forward Optimizer (Billing Optimizer)

New section on Financials tab. Per job, per SOV line:

```
SOV Line         Scheduled  Prev Billed  Available  Cost to Bring In  Spread
EIFS Materials   $120,000   $40,000      $80,000    $28,316           $51,684
EIFS Labor       $85,000    $0           $85,000    $56,890           $28,110
Equipment        $15,000    $0           $15,000    $8,000            $7,000
```

**Readiness check per SOV line:**
- Sky has material? (from `sky_inventory`)
- Photos taken? (from `material_photos`)
- COI active? (from `coi_requests` — not expired)
- Submittal approved? (from `submittal_packages`)
- Billing cutoff date (20th of month)
- Can we make it? (order-by date based on manufacturer lead time)

**Recommendation engine:**
- If all gates pass and spread is positive → "Ready to bill. [Generate Billing Draft →]"
- If material not at Sky → "Order by [date] to make [month] billing. [Pull Trigger →]"
- If order deadline passed → "Target [next month] billing cycle."

### F4: Gate Check Dashboard

Per SOV line, show status icons:
- 📦 Receipt: ✅ / ⚠️ partial / ❌ not received
- 📷 Photo: ✅ / ❌
- 📋 COI: ✅ active / ⚠️ expiring / ❌ not requested
- 📄 Submittal: ✅ approved / ⚠️ pending / ❌ not submitted

### F5: "Pull Trigger" Button

One click:
1. Creates Job PO (if not already created) → lands in Sky's pending queue
2. Queues COI request (auto-send to Terrie/Regina timed for expected receipt date)
3. Sets photo reminder for after receipt
4. Creates billing target record for this month
5. Notifies PM: "Pull trigger activated — targeting [month] billing for $X"

### F6: Pay App Generation

From approved billing draft → auto-generate pay app:
- AIA G702/G703 format
- SOV lines with scheduled value, previous, this period, stored materials, total, %, balance, retainage
- Downloadable PDF
- "Submit to Plexxis" button (if progress billing endpoint available)

---

## PHASE G: PORTAL RESTRUCTURE

### G1: Pipeline Component

The Setup → Procurement → Execution progress bar at the top of each job already exists. Enhance it:

**Setup phase complete when:** Budget uploaded, pushed to Plexxis
**Procurement phase complete when:** All submittals approved, all POs sent, material received at Sky
**Execution phase complete when:** Material signed out to job, work in progress, billing active

### G2-G3: Pipeline Stage Summary (Optional Enhancement)

If the current tab structure is working well after all fixes, the full pipeline merge (G4-G8) may not be necessary. The tabs already function as pipeline stages:
- Setup = Estimate + Budget
- Materials = POs + Material Lines
- Submittals = Submittal Engine
- Logistics = Deliveries + Receiving + Sign Out
- Financials = Billing + SOV + Invoices
- Closeout = Punch list + Retainage

**Decision point:** After Phase E and F are built, evaluate whether merging tabs adds value or just moves things around. The current tab structure may already be the right layout.

### G9: Keep Standalone Tabs
- Overview (Job Master financial panel)
- Materials
- Submittals
- Logistics
- Change Orders
- Comms
- Financials
- Closeout
- Project Admin
- History

### G10: Document Library in Admin
Document library stays in admin area (not per-job). It's a global resource. Per-job submittals reference it.

### G11: Full Pipeline Test
Test on one real job end-to-end:
Estimate upload → budget → submittals generated → POs created → Sky orders from manufacturer → material received at Sky → zoned → PM requests delivery → signed out → photographed → COI → billed

---

## PHASE H: RESILIENCE + POLISH

### H1: Plexxis Health Check
- `GET /api/plexxis/health` endpoint — returns status + last successful API call
- When Plexxis is down, show a banner on the portal: "Plexxis unavailable — some features limited"
- Cache last-known data so financial panels don't show blank
- Auto-retry every 5 minutes

### H2: Pipeline Progress on Job Cards
On the main board, each job card shows pipeline progress:
- Setup ✅ | Procurement ◐ | Execution ○
- Or a simple progress bar

### H3: CEO Portal Pipeline Health
Across all active jobs:
- X jobs stuck at submittals
- X jobs ready to bill
- X jobs with pending POs
- X jobs with material at Sky awaiting delivery
- Total stored material value at Sky

### H4: Package Project Support
Multiple scopes per job, each with own:
- Material lines per division
- Submittals per spec section
- POs grouped by manufacturer per scope
- Separate pipeline tracking per scope within one job

### H5: Notification System
```sql
CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT,
  type TEXT,                -- 'invoice_approval', 'po_approved', 'material_received', 'delivery_scheduled', 'coi_expiring'
  title TEXT,
  message TEXT,
  job_id INTEGER,
  reference_id INTEGER,
  reference_type TEXT,      -- 'invoice', 'po', 'receipt', 'submittal', 'coi'
  read INTEGER DEFAULT 0,
  actioned INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now'))
);
```

Show notification count on main nav bar. Notifications trigger for:
- Invoice matched to PO → PM approval needed
- PO approved → shows in Sky queue
- Material received at Sky → PM notified
- Delivery scheduled → Sky/PM notified
- COI expiring within 30 days → Brian notified
- Submittal response received → PM notified

---

## RECOMMENDED BUILD ORDER

### Sprint 1: Outstanding Fixes (Fixes 1-10)
All the noted issues from testing. Clean these up first.
Estimated: 1 Code session

### Sprint 2: Phase E — Sky Logistics Engine
Sky dashboard, build truck order, Sky PO, receiving flow, zones, PM delivery request, signout flow.
Estimated: 2 Code sessions (largest feature)

### Sprint 3: Phase F — Billing Optimizer
SOV mapping, pull-forward analysis, gate checks, Pull Trigger, pay app generation.
Estimated: 1 Code session

### Sprint 4: Phase G — Portal Restructure (evaluate first)
May not need full restructure if tabs are working. Enhance pipeline progress indicators.
Estimated: 1 Code session (if needed)

### Sprint 5: Phase H — Resilience + Polish
Plexxis health, notifications, CEO dashboard pipeline view, Package Project support.
Estimated: 1 Code session

---

## CODING CONSTRAINTS (same as always)
- No optional chaining in deeply nested JSX onClick inline async arrow functions
- All Express routes defined BEFORE `app.get('*')` catch-all
- No five-digit unicode escapes in JSX
- Dark theme: bg `#0F172A`, cards `#1a1f2e`, borders `#2a3040`, text `#e8eaed`, accent `#00d4ff`
- Use `isUpsertSuccess()` for all Plexxis write responses
- Upload current production files at the start of every session
- One deploy at a time, check logs, verify before next change
