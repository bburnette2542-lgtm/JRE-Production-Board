# Phase E/F Testing Walkthrough

## What Was Built This Session

### Bug Fixes
- **Qty Tracking Fix** — Items no longer all show the same ordered quantity
- **Receiving Status Labels** — Shows NOT RECEIVED / PARTIAL / COMPLETE (not PARTIAL for everything)
- **sync_logs table error** — Fixed Logistics Command Center crash
- **Material Catalog Seed** — "Seed from Excel" now works (was missing default_manufacturer)
- **Scope Form Save** — Fixed "Missing worksheet_name" crash when saving scopes

### Phase E — Sky Logistics (Erin/Sean)
- Sky Command Center dashboard with cross-job KPIs
- Build Truck Order (combine PO items across jobs for one manufacturer)
- Sky Receiving flow (receive material, assign to zones)
- PM Delivery Requests (schedule delivery from Sky to job site)
- Billing-driven delivery windows (order-by dates)
- Manufacturers Admin (CRUD with lead times)
- Sky Zones (7 zones seeded)

### Phase F — Billing Engine (Brian)
- SOV-to-Cost-Code Mapping ("Billing Setup" tab)
- Pull-Forward Optimizer ("Billing Optimizer" tab)
- Gate Check Dashboard (Material/Photo/COI/Submittal dots)
- Pull Trigger button (one-click billing automation)
- Pay App PDF download (AIA G702/G703 format)
- Billing Draft Revision ("Revise" button on approved drafts)

### PM Features
- Delivery scheduling fields on POs (target date, method, destination)
- Multi-worksheet support for package jobs

---

## TEST 1: Quantity Tracking Fix

**Where:** Open any job with POs → Logistics tab (or Materials tab) → Qty Tracking

**What to check:**
- [ ] Each material item should show its OWN ordered quantity (not all showing the same number like 1582)
- [ ] Budgeted column matches the worksheet
- [ ] Ordered column matches what's on the POs for that specific item
- [ ] % Bought Out makes sense per item

**Good test job:** Stanga Residence (425-021) if it has POs

---

## TEST 2: Receiving Status Labels

**Where:** Open a job with POs → Materials tab → Receiving sub-tab

**What to check:**
- [ ] Items with 0 received show **NOT RECEIVED** (red)
- [ ] Items with some received show **PARTIAL** (orange)
- [ ] Items fully received show **COMPLETE** (green)
- [ ] NOT all showing "PARTIAL" like before

---

## TEST 3: Sky Logistics Command Center

**Where:** Main navigation → Sky Logistics (the logistics hub view)

**What to check on Command Center tab:**
- [ ] Page loads without errors (no blank screen)
- [ ] KPI cards show: Pending POs, Inventory Value, Incoming Trucks, Outbound Requests, Sky Capacity
- [ ] "Pending POs — Need Ordering" section shows approved POs grouped by manufacturer
- [ ] Each manufacturer group shows job names, totals, item counts
- [ ] "Sky Inventory" section shows zones with utilization bars (Z1-Z7)
- [ ] "Incoming" and "Outbound" sections render (may be empty if no Sky POs yet)

---

## TEST 4: Build Truck Order

**Where:** Sky Logistics → Ordering Queue tab (scroll down past the job queue)

**Prerequisites:** At least one job must have an approved PO

**Steps:**
1. [ ] See "BUILD TRUCK ORDER" section below the job queue
2. [ ] Select a manufacturer from the dropdown
3. [ ] See PO items listed with checkboxes
4. [ ] Check the items you want to include
5. [ ] Click "Build [Manufacturer] Truck Order"
6. [ ] See confirmation with Sky PO details
7. [ ] Click "Release to Manufacturer"
8. [ ] See ETA calculated from manufacturer lead time

**If no approved POs exist:** You'll see "No pending approved POs to build orders from" — that's correct

---

## TEST 5: Sky Receiving

**Where:** Sky Logistics → Inventory tab (top section: "Sky Receiving — Released Orders")

**Prerequisites:** Must have released a Sky PO from Test 4

**Steps:**
1. [ ] See released Sky PO listed with manufacturer, ETA, item count
2. [ ] Click to expand → see items with quantity inputs
3. [ ] Click "Receive All" to auto-fill all quantities
4. [ ] Adjust quantities if needed (partial receipt is OK)
5. [ ] Click "Confirm Receipt"
6. [ ] PO should disappear from the list (now received)
7. [ ] Check Sky Inventory section — received items should now appear by zone

---

## TEST 6: Manufacturers Admin

**Where:** Sky Logistics → or direct API test

**What to check:**
- [ ] GET /api/manufacturers returns seeded manufacturers (Masterwall, Provia, Metal Alliance, Nichiha, Knightwall, Boral, Pecora, Sky Building Supply)
- [ ] Each has lead_time_days, ships_to_sky, payment_terms

**In the UI (if Manufacturers Admin page exists):**
- [ ] Can view all manufacturers
- [ ] Can add a new one
- [ ] Can edit lead time, contact info
- [ ] Can deactivate

---

## TEST 7: Billing Setup (SOV-to-Cost-Code Mapping)

**Where:** Open a job → Financials tab → "Billing Setup" sub-tab (new)

**Prerequisites:** Job must have SOV config lines (go to SOV Config panel first if empty)

**Steps:**
1. [ ] See "Billing Setup" tab in the Financials sub-tabs
2. [ ] Table shows each SOV line with mapped cost codes column
3. [ ] Click the dropdown in "Add" column to assign a cost code prefix
4. [ ] See the prefix appear as a blue chip
5. [ ] Click "x" on a chip to remove a mapping
6. [ ] Multiple prefixes can be assigned to one SOV line

---

## TEST 8: Billing Optimizer

**Where:** Open a job → Financials tab → "Billing Optimizer" sub-tab (new)

**Prerequisites:** Job should have SOV config lines + cost code mappings from Test 7

**Steps:**
1. [ ] See KPI cards: Available, Cost to Bring In, Spread, Ready count, Target month
2. [ ] Table shows each SOV line with financial columns
3. [ ] "Gates" column shows 4 colored dots (M P C S):
   - Green = gate passes
   - Red = gate fails
   - Hover for tooltip
4. [ ] "Spread" column is green (positive) or red (negative)
5. [ ] Lines where all gates pass AND spread > 0 show a "Pull Trigger" button
6. [ ] Lines not ready show recommendation text (e.g., "Missing: photos, COI")

---

## TEST 9: Pull Trigger

**Where:** Billing Optimizer table → "Pull Trigger" button on a ready line

**Steps:**
1. [ ] Click "Pull Trigger" on a ready SOV line
2. [ ] See confirmation dialog
3. [ ] After confirming, see green result box listing actions taken:
   - PO created (or "PO already exists")
   - COI request created (or "Active COI exists")
   - Billing target set for [month]
4. [ ] Dismiss the result
5. [ ] Optimizer table refreshes

---

## TEST 10: Pay App PDF

**Where:** Open a job → Financials tab → Summary → Billing Requests section

**Prerequisites:** Must have at least one approved or submitted billing draft

**Steps:**
1. [ ] See "Pay App" button next to approved/submitted drafts
2. [ ] Click "Pay App"
3. [ ] PDF downloads with AIA G702 cover + G703 continuation sheet
4. [ ] Check: project name, GC name, SOV lines, scheduled values, amounts

---

## TEST 11: Billing Draft Revision

**Where:** Same Billing Requests section

**Prerequisites:** Must have an approved billing draft

**Steps:**
1. [ ] See "Revise" button (purple) next to approved drafts
2. [ ] Click "Revise"
3. [ ] Confirm dialog
4. [ ] New draft opens for editing with "Rev 2" label
5. [ ] Original draft stays as approved
6. [ ] New revision starts as draft status

---

## TEST 12: Delivery Scheduling on POs

**Where:** Open a job → Materials tab → Purchase Orders → expand any PO

**Steps:**
1. [ ] See "Delivery Scheduling" section below the line items
2. [ ] Set a Target Delivery Date using the date picker
3. [ ] Select a Delivery Method (Vendor Delivery, Sky Pickup, Moffett, JRE Truck)
4. [ ] Select a Destination (Sky Building Supply, Job Site, Other)
5. [ ] Values save automatically on change (no save button needed)
6. [ ] Collapse and re-expand PO — values should persist

---

## TEST 13: Multi-Worksheet (Package Jobs)

**Where:** Open a package job (e.g., one with EIFS + Stone) → Genesis/Pricing panel

**Steps:**
1. [ ] Upload first worksheet (e.g., EIFS pricing Excel)
2. [ ] See pricing summary with cost codes and total
3. [ ] Click "+ Add Another Worksheet (for package jobs)"
4. [ ] Enter name (e.g., "Stone")
5. [ ] Upload Stone pricing Excel
6. [ ] See worksheet tabs appear: "All" / "EIFS" / "Stone" (or whatever you named them)
7. [ ] Click each tab — shows only that worksheet's lines
8. [ ] "All" tab shows combined view
9. [ ] Combined total displayed below tabs
10. [ ] Each worksheet can be replaced independently

**Also test Scope Form for second worksheet:**
1. [ ] Click "+ Add Scope" while on a named worksheet
2. [ ] Fill out scope form (e.g., Stone division)
3. [ ] Click "Save to Worksheet"
4. [ ] Lines should save successfully (this was the bug that's now fixed)

---

## TEST 14: Material Catalog Seed from Excel

**Where:** Admin area → Material Catalog (or Materials tab)

**Steps:**
1. [ ] Navigate to the material catalog sync/seed function
2. [ ] Upload the JRE Material Mapping Framework Excel
3. [ ] Should process without errors (previously crashed on "default_manufacturer")
4. [ ] New items appear in the catalog

---

## Quick Reference: New API Endpoints

| Endpoint | Purpose |
|----------|---------|
| GET /api/sky/dashboard | Sky Command Center data |
| GET /api/sky/zones | Storage zones |
| POST /api/sky/build-order | Create Sky truck order |
| POST /api/sky/orders/:id/release | Release to manufacturer |
| POST /api/sky/orders/:id/receive | Receive at Sky |
| GET /api/sky/inventory | Sky inventory |
| POST /api/sky/delivery-requests | PM delivery request |
| GET /api/manufacturers | Manufacturer list |
| GET /api/billing-engine/:id/sov-map | SOV mappings |
| GET /api/billing-engine/:id/optimizer | Pull-forward analysis |
| GET /api/billing-engine/:id/gate-check | Gate status |
| POST /api/billing-engine/:id/pull-trigger | One-click billing |
| GET /api/billing-engine/:id/pay-app/:did/pdf | Pay app PDF |
| GET /api/genesis/:id/worksheets | List named worksheets |
