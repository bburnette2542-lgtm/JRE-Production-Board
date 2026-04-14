# JRE Production Board — Phase E (Logistics) + Phase F (Billing Engine) + Qty Tracking Fix

## INSTRUCTIONS

Upload this file plus current production versions of ALL files: `index.html`, `server.js`, `db.js`, `plexxis.js`, and ALL route files in `routes/` directory. Read all files before making changes. Deploy one fix at a time, check Render logs, verify.

**Stack:** Node.js/Express, better-sqlite3, single-file React (in-browser Babel), GitHub → Render  
**Dark theme:** bg `#0F172A`, cards `#1a1f2e`, borders `#2a3040`, text `#e8eaed`, accent `#00d4ff`  
**Coding constraints:**
- No optional chaining (`?.`) inside deeply nested JSX `onClick` inline async arrow functions
- All Express routes before `app.get('*')` catch-all
- No five-digit unicode escapes in JSX
- Use `isUpsertSuccess()` for all Plexxis write responses
- One deploy at a time

---

## PRIORITY FIX: Qty Tracking Bug

### The Problem
On the Logistics tab → Qty Tracking sub-tab, every material item shows the same "Ordered" quantity (1582) regardless of the actual item. The Budgeted column is correct (25 EA WRB Felt, 9 BOX Fasteners, etc.) but Ordered is wrong for all rows.

### Root Cause
The `/api/jobs/:id/quantity-tracking` endpoint (likely in `routes/logistics.js` or `routes/materials.js`) has a SQL query that sums PO item quantities but is NOT filtering by the specific material/catalog item. It's returning the total ordered quantity across ALL PO line items instead of per-item.

### Fix
Find the query that calculates `ordered_qty` for each worksheet item. It should be joining `purchase_order_items` (or `temp_po_items`) to `job_worksheet_items` and matching on the material description or catalog_id. The join condition needs to match each worksheet item to only its corresponding PO line items.

The correct logic per worksheet item:
```
ordered_qty = SUM(po_items.qty) 
  WHERE po_items.po_id IN (SELECT id FROM purchase_orders WHERE job_id = ?)
  AND (po_items.description = worksheet_item.description 
       OR po_items.catalog_id = worksheet_item.catalog_id)
```

Verify after fix: Stanga Residence (425-021) EIFS items should show ordered quantities matching the PO (e.g. 25 EA WRB Felt budgeted → ordered should match whatever's on the Sky PO, not 1582 for every line).

---

## PHASE E: LOGISTICS INTEGRATION

### E1: Delivery Scheduling on PO View
On each PO (Materials → Purchase Orders), add fields:
- **Target delivery date** — date picker
- **Delivery method** — dropdown: Vendor Delivery, Sky Pickup, Moffett, JRE Truck
- **Destination** — dropdown: Sky Building Supply, Job Site, Other (with text input)

These fields save to the PO record. They populate the Deliveries tab on Logistics.

### E2: Logistics Timeline View Per Job
On the Logistics → Deliveries sub-tab, show a timeline/table of:
- All POs with their target delivery dates
- Status: Ordered → In Transit → Delivered
- Source (vendor/manufacturer) → Destination (Sky/Job Site)
- Material summary per delivery

Data source: POs from `temp_pos` + `temp_po_items` for this job, filtered to those with delivery dates set.

Sort by delivery date ascending. Color-code: overdue (red), this week (yellow), future (gray).

### E3: Billing-Driven Delivery Window
For each PO, calculate and display:
- **Billing cutoff** = 20th of current month (commercial)
- **Lead time** = manufacturer's lead_time_days from `manufacturers` table
- **Order-by date** = Billing cutoff minus lead time
- Visual indicator: "Order by [date] to make [month] billing" or "Too late for [month] — target [next month]"

Show this on the PO detail view and on the Deliveries timeline.

### E4: Cross-Job Logistics View (Sky Dashboard — initial version)
New route: `GET /api/logistics/cross-job`

Returns all POs across active jobs with delivery info:
- Job name/number, PO reference, vendor, delivery date, status, destination
- Grouped by delivery week
- Erin's view: what's coming this week, what needs to be ordered

Frontend: Add a "Logistics" section to the main board (not per-job) or to the CEO portal. Table view with filters by week, vendor, status.

### E5: Sky Capacity Indicator (placeholder)
On the Sky Dashboard view, show a simple capacity indicator:
- Count of active POs routing through Sky
- Sum of material value at Sky
- This is placeholder data from POs — real inventory tracking comes later when Fishbowl → Plexxis cutover happens

### E6: Moffett/Truck Dispatch Scheduling
On the Deliveries sub-tab, when a delivery is scheduled:
- If method is "Moffett" → flag as needing Moffett scheduling
- If method is "JRE Truck" → flag as needing driver assignment
- Sean sees these flags on the Sky Dashboard
- Simple status toggle: Scheduled → Dispatched → Delivered

---

## PHASE F: BILLING ENGINE ENHANCEMENTS

### F1: SOV-to-Cost-Code Mapping Table
Create SQLite table:
```sql
CREATE TABLE IF NOT EXISTS sov_cost_code_map (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id INTEGER NOT NULL,
  sov_line_description TEXT NOT NULL,
  cost_code_prefix TEXT NOT NULL,
  created_at DATETIME DEFAULT (datetime('now')),
  UNIQUE(job_id, sov_line_description, cost_code_prefix)
);
```

Brian assigns cost code prefixes to SOV lines: "EIFS Materials SOV line covers all 07.20.02 costs."

### F2: SOV-to-Budget Mapping UI
On the Financials → Schedule of Values sub-tab, add a mapping column or panel where Brian can assign cost code prefixes to each SOV line. 

Each SOV line gets a multi-select or text input for cost code prefixes (e.g. "07.20" covers all EIFS cost codes for that SOV line). The cost code prefixes available come from the job's worksheet items.

Save to `sov_cost_code_map` table. Only Brian (admin) can edit these mappings.

### F3: Pull-Forward Optimizer
New section on Financials tab (or its own sub-tab). Per job, per SOV line:

```
SOV Line         Scheduled  Prev Billed  Available  Cost to Bring In  Spread
EIFS Materials   $120,000   $40,000      $80,000    $28,316           $51,684
EIFS Labor       $85,000    $0           $85,000    $56,890           $28,110
```

- **Available** = Scheduled - Previous Billed (from Plexxis SOV data)
- **Cost to Bring In** = from job BVA actual+committed on mapped cost codes (via F1/F2 mapping)
- **Spread** = Available - Cost to Bring In

Uses the SOV-to-cost-code mapping from F1/F2 to connect SOV lines to actual costs.

### F4: Gate Check Dashboard
Per SOV line, show status icons:
- Receipt: from PO receiving status (has material been received?)
- Photo: from `material_photos` table (photos uploaded for this job?)
- COI: from `coi_requests` table (active, not expired?)
- Submittal: from `submittal_packages` (approved for this division?)

Visual: green checkmark, yellow warning, red X for each gate per SOV line.

### F5: "Pull Trigger" Button
On SOV lines where all gates pass and spread is positive:
1. Creates Job PO if not already created → lands in Sky's pending queue
2. Queues COI request (auto-send to Terrie/Regina)
3. Sets photo reminder for after receipt
4. Creates billing target record for this month
5. Notifies PM

This is the one-click "make it billable" button.

### F6: Pay App Generation from Billing Draft
From an approved billing draft (PM Billing Request):
- Generate AIA G702/G703 format pay app
- SOV lines with scheduled value, previous, this period, stored materials, total, %, balance, retainage
- Downloadable PDF
- Note: actual billing still done in Plexxis. This is a reference document for Brian.

---

## DEPLOY ORDER

1. **Qty Tracking fix** — critical bug, deploy first
2. **E1** — Delivery fields on POs (schema + UI)
3. **E2** — Logistics timeline on Deliveries tab
4. **E3** — Billing-driven delivery windows
5. **F1 + F2** — SOV mapping table + UI
6. **F3** — Pull-forward optimizer
7. **F4** — Gate check dashboard
8. **E4** — Cross-job logistics view
9. **F5** — Pull Trigger button
10. **F6** — Pay app PDF generation
11. **E5 + E6** — Sky capacity + dispatch (lighter items, last)

---

## KEY BUSINESS RULES

- **Billing cutoff is the 20th** for commercial jobs. Everything (order, receive, photograph, COI, submittal) must be complete by then.
- **Sky is JRE's warehouse.** ~90% EIFS, ~80% Stone routes through Sky. Portal instructs Sky, doesn't request.
- **Invoice = Receipt.** When an invoice is matched to a PO, receiving is auto-confirmed. No double entry.
- **SOV created by Brian in Plexxis manually.** Numbers are strategic. Portal reads SOV, never writes it.
- **Cost code mapping is loose.** One SOV line might cover multiple cost codes (07.20.02, 07.20.00). Brian decides the mapping.
- **Spread = Available billing minus cost.** Positive spread means billing that SOV line is profitable this month.
- **All gates must pass before billing.** Receipt, photo, COI, submittal — all required.

## KEY PEOPLE
- **Brian** — assigns SOV-to-cost-code mappings, approves billing, pulls trigger
- **Erin** — sees cross-job logistics, builds manufacturer orders, freight coordination
- **Sean** — Sky receiving/signouts, Moffett dispatch
- **PMs** — schedule deliveries, submit billing requests, track their jobs
- **Michelle** — AP invoices, PO matching
