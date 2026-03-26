# JRE Production Board — Continuation Prompt

Paste this into a new Claude Code session to continue development.

---

## Project Context

You are working on the **JRE Production Board** — a Node.js/Express web app at `/home/user/JRE-Production-Board` deployed on Render from the `main` branch. It's the central operations portal for James River Exteriors, a specialty exterior contractor (masonry, stone, siding, EIFS/stucco, joint sealants).

**Tech stack:** Node.js, Express, SQLite (better-sqlite3), vanilla React (JSX via in-browser Babel — `<script type="text/babel">`), Plexxis ERP integration via DataVerse API.

**GitHub:** `bburnette2542-lgtm/jre-production-board` (private repo)

**Key docs in the repo:**
- `docs/Plexxis-Process-Logic-Reference.md` — 18-page authoritative API reference
- `docs/Production-Portal-Flowchart.md` — Mermaid system architecture diagram
- `docs/CONTINUATION-PROMPT.md` — this file
- `docs/Portal Questions 032626am.docx` — user feedback/bug reports (read with mammoth)
- `CLAUDE.md` — project rules and Plexxis API gotchas

---

## What Was Built (Cumulative)

### SOV Config Editor (Financials Tab)
- `sov_config_lines` table + `routes/sov-config.js`
- PMs craft strategic billing lines, push to Plexxis via `contractDetailsUpsert` + `contractChangeStatus`

### Unified Material Pipeline (Materials Tab)
- Single view: **Material Lines** (generic description + PM notes + Plexxis vendor picker) + **Purchase Orders** (grouped by vendor, collapsed cards, click to expand)
- `product_specs` table is single source of truth
- `POST /api/temp-po/:jobId/generate-from-specs` groups by vendor into multi-PO
- PO PDF generation + email (`GET /api/temp-po/:jobId/:poId/pdf`, `POST .../email`)
- Search/filter bar on Material Lines
- Fixed Plexxis PO push: uses real `poUpsert()` + `poDetailsUpsert()`

### Submittal Package Builder (Submittals Tab)
- Replaced Smart Generator/Upload Generator/Library with **Package Builder** + **Document Library**
- 5 doc slots per package (Cover Sheet, Product Data, Color Chart, Install Guide, Warranty)
- **Multiple docs per section** supported
- Each slot filled via: library search, manual upload, or Claude coworker dispatch
- Export PDF merges all attached docs
- `submittal_documents`, `submittal_package_docs`, `coworker_tasks` tables

### Change Order Management (Change Orders Tab)
- New tab in both drawer and portal views
- Dual-sided: Budget (JRE cost) + Charge (client pays) + auto-calculated markup %
- Draft locally → push to Plexxis as contract extras via `contractUpsert`
- `change_orders` table + `routes/change-orders.js`

### Logistics Tab
- Delivery scheduling (one-time + recurring weekly)
- Lay down area visual map with zones
- Scaffolding request/tracker
- Equipment manager
- `deliveries`, `scaffolding_requests`, `equipment_items`, `laydown_zones` tables

### Plexxis Pipeline Fixes
- **EQUIP tab → Other Costs**: Equipment budget lines use `tab: 'Other Costs'` + `expense_type: 'Equipment'` + lump sum `cost` field
- **Dependency chain reordered**: Contract created BEFORE budget push
- **PM username resolution**: `resolveEmployeeUsername()` in `plexxis.js` matches PM display_name → Plexxis internal username via `/employees`
- **Auto-create customer**: If GC not found in Plexxis, auto-creates via `customersUpsert`
- **Contract activation**: Contracts now activated (DRAFT → ACTIVE) after creation
- **`detail_section`**: Sent from worksheet categories in budget push
- **Cost code fix**: Package Project jobs no longer default to Siding codes

### Security
- Removed hardcoded JWT secret — generates random ephemeral if env var missing
- Removed hardcoded seed password — uses `SEED_PASSWORD` env var or generates random
- `JWT_KEY` exported from `auth.js` (single source of truth)

### Global Readability Overhaul
- All font sizes bumped to 12px minimum (was 8-11px across 854 elements)
- Dim text colors brightened: `#52525b` → `#8b8b94`, `#71717a` → `#a1a1aa`
- Mobile: 16px base font, 42px touch targets, line-height 1.5

---

## Plexxis Process Logic Reference (Key Rules)

**READ `docs/Plexxis-Process-Logic-Reference.md` FOR FULL DETAIL**

### Cost Code Structure
| Expense Type | Code Pattern | API Field | Example |
|---|---|---|---|
| Labor | XX.XX.01 | `activity_code` | 07.20.01 |
| Material | XX.XX.02 | `item_code` | 07.20.02 |
| Subcontract | XX.XX.03 | `item_code` | 07.20.03 |
| Equipment | XX.XX.04 | Other Costs + `expense_type: 'Equipment'` | — |
| T&M Labor | 17.00.01 | `activity_code` | JRE labor |
| T&M Sub | 17.00.04 | `activity_code` | Sub labor |

### Dependency Chain
`jobs_upsert` → `contract_upsert` (needs job_id) → `budget_details_upsert` (needs contract)

### Known API Gotchas
- HTTP 200 on failure — always check `success` field
- `customer` requires CODE not display name
- `project_manager` requires exact Plexxis internal username
- `branch` must match existing Plexxis branch name (use "JRE")
- EQP tab invalid — use Other Costs with `expense_type: 'Equipment'`
- Progress billing dedup: filter `pb_detail_id === latest_rev_pb_detail_id`
- PO lifecycle: TEMPORARY → VALIDATED → EMAILED/PRINTED → LOCKED → CLOSED
- Babel: no `?.` in nested JSX onClick async arrows
- All API routes must be defined BEFORE `app.get('*')` catch-all

---

## File Structure

```
db.js                          — Schema, migrations, prepared statements
server.js                      — Express app, route mounting
auth.js                        — JWT auth, password hashing (exports JWT_KEY)
plexxis.js                     — Plexxis DataVerse API client (1700+ lines)
public/index.html              — Entire frontend (8000+ lines, vanilla React/JSX)
routes/
  genesis.js                   — Budget push to Plexxis, contract creation
  jobs.js                      — Job CRUD, setup checklist
  plexxis-jobs.js              — Job creation in Plexxis, vendor/customer endpoints
  temp-po.js                   — Multi-PO management, PO PDF, email
  product-specs.js             — Material line specs (vendor, PM notes)
  submittals.js                — Package builder, AI generation, PDF export
  submittal-docs.js            — Document library CRUD
  submittal-coworker.js        — Claude web search agent
  change-orders.js             — CO CRUD + Plexxis push (dual-sided)
  sov-config.js                — SOV line editor + Plexxis push
  logistics.js                 — Deliveries, scaffolding, equipment, laydown
  billing.js                   — Billing engine
  tm-tickets.js                — Time & Material tickets
  inventory.js                 — Fishbowl inventory
  grades.js                    — AI job grading
  plexxis-integration.js       — Plexxis read-only endpoints
  inbox.js                     — Email ingestion
  auth.js                      — Login, user management
  bids.js                      — M365 bid calendar
```

---

## Pending Work (from Portal Questions doc + roadmap)

### From User Feedback (Portal Questions 032626am.docx)
- [ ] Make submittal doc slots optional (support single-PDF submittals like EIFS)
- [ ] Add freeform PO lines not tied to a budget worksheet item
- [ ] Multiple worksheets per job (for package project scopes)
- [ ] Auto-switch to Submittals tab when "Generate Submittal" clicked from Materials

### Phase 3 Features (from system flowchart)
- [ ] Subcontract visibility from Plexxis (`/contracts` filtered by type)
- [ ] AP bill approval queue for PMs (`/ap_invoices`)
- [ ] PO lifecycle (LOCK/UNLOCK/CLOSE via `poChangeStatus`)
- [ ] Month-end CEO dashboard (`Get Job Summary` + reconciliation data)
- [ ] Residential lot management (extend Stone Tracker to general lots)
- [ ] Invoice generation → AR → payment tracking
- [ ] GC submittal approval loop (submit → approve/reject → resubmit)
- [ ] Field reporting (daily crew reports, photos, weather)
- [ ] Safety/compliance tracking (OSHA, incidents, certifications)
- [ ] Closeout/punch list workflow
- [ ] Client/GC portal (limited external access)
- [ ] Crew scheduling calendar with conflict detection

### Technical Debt
- [ ] Frontend is 8000+ lines in one HTML file — consider splitting into components
- [ ] SQLite → PostgreSQL for concurrent access
- [ ] Background job queue for long-running Plexxis/AI operations
- [ ] Notification system (in-app + email)

---

## How to Start

1. Read `CLAUDE.md` for project rules
2. Read `docs/Plexxis-Process-Logic-Reference.md` for API rules
3. Check `docs/Portal Questions 032626am.docx` for latest user feedback (use mammoth to extract text: `npx mammoth "docs/Portal Questions 032626am.docx" --output-format=markdown`)
4. Run `git status` to see current branch state
5. Run `timeout 5 node server.js` to verify server starts
6. Ask the user what they want to work on
