# Plexxis Process Logic Reference
**For JRE Production Board Development — Updated March 25, 2026**

This document maps how Plexxis works in real-world use to the DataVerse API endpoints and field structures. Use this as the authoritative reference when building any feature that reads from or writes to Plexxis, so the Production Board always speaks the same language as the ERP.

---

## 1. Commercial Job Creation

### Plexxis UI Sequence
1. Click Green + → Select "Commercial" job type
2. Create new contract → Select customer from list
3. Set branch, job number, job name, address
4. Set start date, estimated end date
5. Set internal contact (PM), GC contact
6. Click Create
7. Job Doc tab → Copy Setup (attaches standard doc checklist)
8. Contracts tab → Open contract → Enter description, value → Approve
9. Budget tab → Attach budget to job

### API Mapping
**Step 1-6: `POST /jobs_upsert`**
```json
{
  "job_number": "125-045",
  "job_name": "Chipotle - Yorktown",
  "job_type": "Commercial",
  "branch": "JRE",
  "customer": "ACKERMAN",
  "start_date": "2026-04-01",
  "end_date": "2026-09-30",
  "project_manager": "HOBSON",
  "address1": "123 Main St",
  "city": "Richmond",
  "state": "VA",
  "zip_code": "23220"
}
```

**Key gotchas:**
- `customer` requires Plexxis customer CODE (e.g., `ACKERMAN`), not display name
- `project_manager` requires exact Plexxis internal username, not display name
- `branch` must match an existing Plexxis branch name
- Returns HTTP 200 even on failure — always check response body for `"success": false`

**Step 8: `POST /contract_upsert`**
```json
{
  "job_id": 12345,
  "customer_id": 54321,
  "contract_name": "Original Contract",
  "contract_amount": 150000,
  "contract_type": "FIXED_PRICE",
  "status": "ACTIVE"
}
```
- Requires `job_id` (returned from jobs_upsert or fetched via `/jobs`)
- Contract must exist and be approved BEFORE budget can be attached
- Valid statuses: DRAFT, PENDING, ACTIVE, COMPLETED, CANCELLED

**Step 9: `POST /budget_details_upsert`**
- LAB lines need `activity_code` (e.g., `07.20.01`)
- SUB lines need `item_code` (e.g., `07.20.03`)
- MAT lines need `item_code` (e.g., `07.20.02`)
- Other Costs uses `cost` lump sum only (no `quantity`/`unit_cost`)
- `EQP` tab type is actually invalid via API — use Other Costs with `expense_type: 'Equipment'`

### Dependency Chain
```
jobs_upsert → contract_upsert (needs job_id) → budget_details_upsert (needs contract approved)
```
**Production Board implication:** Genesis/onboarding must enforce this order. Don't attempt budget push until contract exists and is approved.

---

## 2. Residential Job + Lot Creation

### Plexxis UI Sequence
1. Job Center → Green + → Select "Residential"
2. Select customer → Select site → Set dates/contacts
3. Click Create → Update job number (Customer abbreviation - #)
4. Job Doc tab → Copy Setup
5. **Add Lots:** Select Job → Add Lot → Green +
6. Enter house number (from/to range for multiples)
7. Model button → Select model + extras → Attach
8. Enter lot address, PO# from GC, attach PO document
9. Attach prelien + documents in Documents tab

### API Mapping
**Steps 1-3:** Same `POST /jobs_upsert` with `"job_type": "Residential"`

**Steps 5-9:** Lot/unit creation uses `/job_subsections` (read) and subdivision-specific endpoints
- `/job_subsections` returns lot-level data per job
- Model and extras are budget templates that auto-populate cost codes
- PO# from GC is stored as a reference on the lot record

### Production Board Implication (Track C - Builder PO Stone Jobs)
The Stone Tracker needs to mirror this hierarchy:
```
Subdivision Job (e.g., 640-001 Cornerstone @ Rosewood)
  └── Lots (each with model, PO#, address)
       └── Material selections per lot (from model template)
```

---

## 3. Change Orders

### Plexxis UI Sequence
1. Contracts tab → New button → Creates new change order
2. **Labor Tab:** Description, pricing preset, labor code, budget qty/cost, charge qty/cost
3. **Other Cost/Charges Tab:** Cost code, description, budget value, charge value, markup
4. Unselect print flag from sections with no charge value
5. Print or email change order

### Critical Insight
Plexxis maintains a DUAL-SIDED view:
- **Budget side** = what it costs JRE (visible to foreman as quantities)
- **Charge side** = what the client pays (NOT visible to foreman)
- Markup = (Charge - Budget) / Budget

The board's CO module must capture both sides.

---

## 4. Budget Import

### API Mapping
`POST /budget_details_upsert` — batch processing supported

### Production Board Implication
The Genesis worksheet push should:
1. Validate that a contract exists and is approved first
2. Use batch mode for efficiency
3. Map expense types correctly (LAB→activity_code, MAT/SUB→item_code)
4. Never use `EQP` type — use Other Costs with `expense_type: 'Equipment'`

---

## 5. Commercial Progress Billing

### API Mapping (Read Side)
**SOV Lines:** `GET /progress_billing_details?q={"job_number":{"$eq":"125-045"}}`

**CRITICAL DEDUP RULE:** Filter to `pb_detail_id === latest_rev_pb_detail_id`

### Retainage
- `hold_back_amount` = retained amount per line
- `hold_back_outstanding` = retainage not yet released

---

## 6. T&M Billing

### API Mapping
- JRE labor: `activity_code: '17.00.01'`
- Sub labor: `activity_code: '17.00.04'`

---

## 7. Subcontracts

### API Mapping
- `/contracts` — subcontract records (contract_type indicates sub)
- `contract_upsert` — create/update subcontracts
- `/purchase_orders` — sub POs
- `po_status` — LOCK, UNLOCK, CLOSE PO actions
- `ap_bill_upsert` — create AP bills from sub invoices

---

## 8. Residential Purchase Orders

### PO Lifecycle
```
TEMPORARY → VALIDATED → EMAILED/PRINTED → LOCKED → CLOSED
                                              ↑
                                         UNLOCKED (to modify)
```
- PO must be locked before close
- Supported types: PO, PO_EQUIP, PO_CLEAN, PO_MISC, PO_BLKT, PO_SUB

---

## 9. AP Process (Bills & Payments)

### API Mapping
- `ap_bill_upsert` — Insert requires: `vendor`, `vendor_ref`, `invoice_date`

---

## 10. Month-End Process (7 Steps)
1. Sub Ledger vs GL
2. Job Cost Reconciliation
3. Unreceived POs
4. Bank Reconciliation
5. WIP Adjustments
6. Revenue Adjustment Posting
7. Batch Close

---

## 11. Model Builder (Residential Templates)
Models are budget templates. The board just captures model/extras choice per lot.

---

## 12. Document Management

### API Mapping
- `job_doc_requirements_upsert` — Fields: description, job_id, status
- `job_reference_document_upload` — Requires: file_data (base64), job_id, reference_date (max 10MB)

---

## 13. Known API Gotchas

| Issue | Detail |
|-------|--------|
| HTTP 200 on failure | Always check `success` field in response body |
| Customer field | Requires Plexxis customer CODE, not display name |
| PM field | Requires exact Plexxis internal username |
| EQP type | Invalid via API — use Other Costs with `expense_type: 'Equipment'` |
| Burden rows | Filter `is_burden === 1` not truthy |
| Material cost codes | End in `.02` — `/\.02$/` regex |
| Actual costs | Sum `cost_actual_posted + cost_actual_committed` manually |
| Progress billing dedup | Filter `pb_detail_id === latest_rev_pb_detail_id` |
| Babel constraints | No `?.` in nested JSX onClick async arrows |
| Express routing | All API routes BEFORE `app.get('*')` catch-all |

---

## 14. Plexxis Field-to-API Quick Reference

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
| Track B | Time & Material | 526-XXX |
| Track C | Residential | 6XX-XXX |

### Key Write Endpoints
| Action | Endpoint | Required Fields |
|---|---|---|
| Create/update job | `jobs_upsert` | job_number, job_name, job_type, branch, customer |
| Create/update contract | `contract_upsert` | job_id, customer_id, contract_name, contract_amount |
| Push budget | `budget_details_upsert` | job_id + activity_code (LAB) or item_code (MAT/SUB) |
| Create AP bill | `ap_bill_upsert` | vendor, vendor_ref, invoice_date |
| Update PO status | `po_status` | po_id, action (LOCK/UNLOCK/CLOSE) |

### Key Read Endpoints
| Data Need | Endpoint | Filter |
|---|---|---|
| All jobs | `/jobs` | — |
| Job financials | `/cost_projections` | job_number |
| Budget vs actual | `/job_budget_vs_actual` | job_number |
| SOV billing lines | `/progress_billing_details` | job_number |
| Contracts/COs | `/contracts` | job_number |
| Purchase orders | `/purchase_orders` | job_number |
| Employees | `/employees` | — |
| Vendors | `/vendors` | — |
| Job summary | `Get Job Summary` | date (required) |
