# JRE Production Board — Continuation Prompt

Paste this into a new Claude Code session to continue development.

---

## Project Context

You are working on the **JRE Production Board** — a Node.js/Express web app at `/home/user/JRE-Production-Board` deployed on Render from the `main` branch. It's the central operations portal for James River Exteriors, a specialty exterior contractor (masonry, stone, siding, EIFS/stucco, joint sealants).

**Tech stack:** Node.js, Express, SQLite (better-sqlite3), vanilla React (JSX via in-browser Babel — `<script type="text/babel">`), Plexxis ERP integration via DataVerse API.

**GitHub:** `bburnette2542-lgtm/jre-production-board` (private repo)

---

## What Was Built This Session

### 1. SOV Config Editor (Financials Tab)
- `sov_config_lines` table + `routes/sov-config.js`
- PMs craft strategic billing lines, push to Plexxis via `contractDetailsUpsert` + `contractChangeStatus`
- Fixes empty Progress Billing grid in Plexxis

### 2. Unified Material Pipeline (Materials Tab)
- Merged 3 sub-tabs into: **Material Lines** (generic description + PM notes + vendor picker) + **Purchase Orders** (grouped by vendor)
- `product_specs` table is single source of truth (has `generic_description`, `vendor`, `pm_notes`, `worksheet_item_id`)
- `POST /api/temp-po/:jobId/generate-from-specs` groups by vendor into multi-PO
- Vendor picker pulls from Plexxis vendors (`GET /api/plexxis/vendors`)
- PO PDF generation + email (`GET /api/temp-po/:jobId/:poId/pdf`, `POST .../email`)
- Fixed Plexxis PO push: uses real `poUpsert()` + `poDetailsUpsert()` (was calling non-existent `createPurchaseOrder()`)

### 3. Submittal Package Builder (Submittals Tab)
- Replaced Smart Generator/Upload Generator/Library with **Package Builder** + **Document Library**
- 5 doc slots per package: Cover Sheet, Product Data, Color Chart, Install Guide, Warranty
- **Multiple docs per section** supported
- Each slot filled via: library search, manual upload, or Claude coworker dispatch
- `submittal_documents` table (reusable PDF library), `submittal_package_docs` table, `coworker_tasks` table
- Claude coworker prototype: web search for manufacturer docs
- Export PDF merges all attached docs

### 4. Logistics Tab
- Delivery scheduling (one-time + recurring weekly)
- Lay down area visual map with zones
- Scaffolding request/tracker (request → approve → on_site → dismantled)
- Equipment manager (rental/purchase tracking)
- Tables: `deliveries`, `scaffolding_requests`, `equipment_items`, `laydown_zones`

### 5. Plexxis Pipeline Fixes
- Genesis push: auto-creates customer via `customersUpsert` when GC not found
- Genesis push: activates contract (DRAFT → ACTIVE) after creation
- Genesis push: sends `detail_section` from worksheet categories
- Removed placeholder budget lines from quick job creation
- Setup checklist uses `sov_config_status` instead of `billing_sov_lines`

### 6. Security
- Removed hardcoded JWT secret fallback — generates random ephemeral if env var missing
- Removed hardcoded seed password — uses `SEED_PASSWORD` env var or generates random
- `JWT_KEY` exported from `auth.js` — submittals.js imports it (single source of truth)

---

## Critical Bugs to Fix (from Plexxis Process Logic Reference audit)

### CRITICAL
- **TAB='EQUIP' is invalid** — `routes/genesis.js` lines 361, 469, 836, 872 send `tab: 'EQUIP'` which Plexxis API rejects. Must use `tab: 'Other Costs'` with `expense_type: 'Equipment'`

### HIGH
- **Project Manager field** — `routes/genesis.js:697` intentionally omits `project_manager` because it requires Plexxis internal username, not display name. Need to resolve PM display_name → Plexxis username (via `/employees` endpoint)
- **Branch field** — `routes/genesis.js:686` takes first branch from API (`items[0]`). Should match to correct JRE branch or hardcode the right one

### MEDIUM
- **PO lifecycle** — `routes/temp-po.js` doesn't use LOCK/UNLOCK/CLOSE states. PO must be locked before close per Plexxis rules
- **Subcontract management** — completely missing. Need sub visibility per job from `/contracts` filtered by type
- **Change Order management** — COs need dual-sided: Budget (cost to JRE) + Charge (what client pays). Both must be pushed to Plexxis

---

## Plexxis Process Logic Reference (Key Rules)

### Cost Code Structure
| Expense Type | Code Pattern | API Field | Example |
|---|---|---|---|
| Labor | XX.XX.01 | `activity_code` | 07.20.01 |
| Material | XX.XX.02 | `item_code` | 07.20.02 |
| Subcontract | XX.XX.03 | `item_code` | 07.20.03 |
| Equipment | XX.XX.04 | Other Costs + `expense_type: 'Equipment'` | — |
| T&M Labor | 17.00.01 | `activity_code` | JRE labor |
| T&M Sub | 17.00.04 | `activity_code` | Sub labor |

### Job Type Mapping
| Board Track | Plexxis Job Type | Job Number Pattern |
|---|---|---|
| Track A | Commercial | 125-XXX, 4XX-XXX |
| Track B | Time & Material | 526T-XXX |
| Track C | Residential | 6XX-XXX |

### Dependency Chain
`jobs_upsert` → `contract_upsert` (needs job_id) → `budget_details_upsert` (needs contract)

Contract must exist and be approved BEFORE budget can be attached.

### Known API Gotchas
- HTTP 200 on failure — always check `success` field in response
- `customer` requires CODE not display name
- `project_manager` requires exact Plexxis internal username
- `branch` must match existing Plexxis branch name
- EQP tab invalid — use Other Costs with `expense_type: 'Equipment'`
- Material cost codes end in `.02` — `/\.02$/` regex is reliable filter
- Don't trust `cost_actual_total` — sum `cost_actual_posted + cost_actual_committed` manually
- Progress billing dedup: filter `pb_detail_id === latest_rev_pb_detail_id`
- Babel: no `?.` in nested JSX onClick async arrows — use ternaries
- Express: all API routes must be defined BEFORE `app.get('*')` catch-all

### PO Lifecycle
TEMPORARY → VALIDATED → EMAILED/PRINTED → LOCKED → CLOSED
(Can UNLOCK from LOCKED to modify, then re-LOCK)

### Progress Billing (SOV Lines)
- SOV Lines: `GET /progress_billing_details?q={"job_number":{"$eq":"125-045"}}`
- Returns: description, group_name, total_subcontract, previous_invoiced, stored_materials, invoice_amount, outstanding_amount, hold_back_amount
- CRITICAL DEDUP: filter `pb_detail_id === latest_rev_pb_detail_id`

### Key Write Endpoints
| Action | Endpoint | Required Fields |
|---|---|---|
| Create job | `jobs_upsert` | job_number, job_name, job_type, branch, customer |
| Create contract | `contract_upsert` | job_id, customer_id, contract_name, contract_amount |
| Push budget | `budget_details_upsert` | job_id + activity_code (LAB) or item_code (MAT/SUB) |
| Create AP bill | `ap_bill_upsert` | vendor, vendor_ref, invoice_date |
| Update PO status | `po_status` | po_id, action (LOCK/UNLOCK/CLOSE) |
| Push doc requirements | `job_doc_requirements_upsert` | description, job_id, status |
| Upload reference doc | `job_reference_document_upload` | file_data (base64), job_id, reference_date |

---

## File Structure (Key Files)

```
db.js                          — Schema, migrations, prepared statements
server.js                      — Express app, route mounting
auth.js                        — JWT auth, password hashing
plexxis.js                     — Plexxis DataVerse API client (1700+ lines)
public/index.html              — Entire frontend (7000+ lines, vanilla React/JSX)
routes/
  genesis.js                   — Budget push to Plexxis, contract creation
  jobs.js                      — Job CRUD, setup checklist
  plexxis-jobs.js              — Job creation in Plexxis, vendor/customer endpoints
  temp-po.js                   — Multi-PO management, PO PDF, email
  product-specs.js             — Material line specs (vendor, PM notes)
  submittals.js                — Package builder, AI generation, PDF export
  submittal-docs.js            — Document library CRUD
  submittal-coworker.js        — Claude web search agent
  sov-config.js                — SOV line editor + Plexxis push
  logistics.js                 — Deliveries, scaffolding, equipment, laydown
  billing.js                   — Billing engine
  tm-tickets.js                — Time & Material tickets
  inventory.js                 — Fishbowl inventory
  grades.js                    — AI job grading
```

---

## What to Work On Next

The user has a **Plexxis Process Logic Reference** (18-page document) and **48 other files** in a Claude Projects workspace called "JRE Systems Integration" that contain:
- AP Process documentation
- Commercial PM How-to Document
- Commercial Subcontracts guide
- Residential PM documentation
- Budget Import CSV Template
- And more operational workflows

Priority items:
1. **Fix EQUIP tab bug** (critical — breaks budget push)
2. **Resolve PM username** for Plexxis job creation
3. **Add subcontract visibility** to the board
4. **Add change order management** (dual-sided budget/charge)
5. **Add AP approval action queue** for PMs
6. **Implement PO lifecycle** (LOCK/UNLOCK/CLOSE)
7. **Month-end checklist view** (CEO dashboard)

Ask the user to paste or upload the Plexxis Process Logic Reference and other key docs so you can reference them directly.
