# JRE Plexxis DataVerse API — Master Reference Prompt
*Generated from full endpoint audit — March 31, 2026*
*Use this as drop-in context for any coding session touching the Plexxis API*

---

## API Access

- **Base URL:** `https://jre.plexxis.software/ords/db1/dataverse/`
- **Auth:** OAuth2 Client Credentials (configured in Scalar API client and Render env vars)
- **Docs:** `https://jre.plexxis.software/dataverse-api/DB1/docs`
- **SQL Developer Web:** `https://jre.plexxis.software/ords/db1/sql-developer` (user: `brian_burnette`)
- **Pagination:** Default limit 10,000. When `hasMore: true`, paginate with `offset` param
- **Filtering:** Use `q={"field":{"$eq":"value"}}` query param for server-side filtering — always filter `is_active` server-side, never pull full datasets and filter locally

---

## CRITICAL API BEHAVIOR RULES

1. **`is_burden` truthy check** — Oracle ORDS may return boolean, string, or integer. Always use `if (d.is_burden)` not `=== 1`
2. **Material cost codes end in `.02`** — reliable filter: `/\.02$/` on `cost_code` field
3. **`expense_type` is mixed case** — normalize before comparison (`toLowerCase()`)
4. **`jobs_upsert` returns HTTP 200 even on failure** — always validate response body
5. **`project_manager` field** requires exact Plexxis internal username, not display name
6. **`customer` field** requires Plexxis customer code (e.g. `ACKERMAN`), not display name
7. **`budget_details_upsert`:** MAT tab needs `item_code`; LAB needs `activity_code`; SUB needs `item_code`; Other Costs uses `cost` lump sum only (no `quantity`/`unit_cost`); EQP tab invalid via API — use Other Costs with `expense_type: 'Equipment'`
8. **`billed_to_date`** = `total_subcontract - outstanding_amount` from `progress_billing_details`, filtered to `pb_detail_id === latest_rev_pb_detail_id` to dedup revisions
9. **Items endpoint** — always filter `is_active=1` (only 500 active out of 10,000+ total records)
10. **FI endpoint** has 15-minute server-side cache — no modification needed

---

## COMPLETE ENDPOINT MAP

### ✅ LIVE — CORE BOARD ENDPOINTS (use these now)

| Endpoint | Records | Key Use |
|---|---|---|
| `jobs` | Large, paginated | Job cards, status, PM assignment |
| `jobs_report` | Large, paginated | BVA summary per job |
| `job_budget_vs_actual` | 10,000+ paginated | Cost vs budget by cost code (core BVA) |
| `job_cost_balances` | 10,000+ paginated | Date-stamped cost history (time series) |
| `job_bgt_transactions` | 10,000+ paginated | Transaction-level audit trail (76 fields) |
| `contracts` | 4,363 | Contract value, COs, `committed_amount`, `contract_style` |
| `contract_details` | 6,441 | Line items with both cost AND charge (margin at line level) |
| `progress_billing_details` | Large | Billing engine — `billed_to_date`, retention |
| `budgets` | 2,954 | Budget headers with `budget_lab/mat/eqp/sub/msc` split |
| `budget_details` | 10,000+ paginated | Budget line items by cost code |
| `cost_codes` | 163 (101 active) | **Cost code master** — use `default_expense_type` field, not pattern matching |
| `divisions` | 23 | **Trade division master** — division_id, code, name |
| `items` | 10,000+ (500 active) | Item master — always filter `is_active=1` |
| `vendor_item_pricing` | 1,421 | Standard vendor price book |
| `job_special_pricing` | 71 | Job-specific negotiated price overrides |
| `job_contacts` | 3,597 | **PM assignment** — query `contact_role = 'Project Manager'` per job |
| `job_pm_docs` | 3,479 | **Submittals, daily logs, RFIs** — submittal gate data source |
| `job_document_requirements` | 5,960 | Compliance checklist (COI, W-9, Contract, etc.) |
| `job_pm_doc_attachments` | 4,804 | Attachment metadata (filename, date — not actual files) |
| `job_subsections` | 1,786 | Residential lot structure |
| `job_statuses` | 11 | **WIP Green/Yellow/Red + 8 other statuses** |
| `job_codes` | 337 | Cost codes activated per job |
| `job_budgeted_hours` | 817 | Budgeted labor hours by job + activity code |
| `job_activity_codes` | 901 | Labor activity codes enabled per job |
| `employees` | 158 (48 active) | **Full employee roster** — phone, email, department, type |
| `labor_time_logs` | 10,000+ paginated | **Actual labor hours** by employee, job, activity code |
| `time_card_details` | 10,000+ paginated | Timecard lines with dollar amounts (hourly_rate, gross_wage) |
| `activity_codes` | 35 | Labor code master dictionary |
| `payroll_departments` | 27 | Burden rates by department |
| `contacts` | 236 | GC/vendor/internal contact directory |
| `job_reference_documents` | 2,395 | Job document library (contract, submittals, drawings) |
| `gl_balance_by_fiscal_period` | Large | GL balances for FI historical baselines |
| `job_codes_setup` | 1,458 | Per-job cost code tracking config |

---

### ✅ LIVE — REFERENCE / LOOKUP TABLES

| Endpoint | Records | Use |
|---|---|---|
| `contact_types` | 15 | Contact role dictionary |
| `contract_statuses` | 5 | Contract status flags (invoiceable, in budgets, void) |
| `reference_document_types` | 14 | Doc type classifications |
| `payroll_items` | 149 | Earnings/deduction code dictionary |
| `job_custom_info` | 1,458 | `A/R Person` field — nearly empty (2 records populated) |

---

### ⚠️ LIVE BUT PAGINATED — NEEDS OFFSET LOGIC

All endpoints marked 10,000+ require pagination via `&offset=N` increments. For board use, always filter by `job_number` or `job_id` to avoid pulling full dataset:

```
/labor_time_logs?q={"job_number":{"$eq":"325-013"}}&limit=10000
/job_bgt_transactions?q={"job_id":{"$eq":8839}}&limit=10000
/budget_details?q={"job_number":{"$eq":"325-013"}}&limit=10000
```

---

### ❌ DEAD — SKIP ENTIRELY

| Endpoint | Reason |
|---|---|
| All `inventory_*` views (4 endpoints) | 0 records — Plexxis inventory never used |
| All `equipment_*` views (7 endpoints) | 0 records except 2 placeholder entries with zero hours |
| `item_custom_info` | 10,000+ rows but all `field_value = null` |
| `cost_projections` | 2 records — feature never adopted by PMs |
| `cost_projection_details` | 8 records — same 2 jobs |
| `job_pm_doc_responses` | 6 records — feature unused |
| `employee_payroll_settings` | 0 records |
| `employee_custom_info` | "Shirt Size" field only |
| `job_cpr_rates` | 3 records — certified payroll unused |

---

### 🔒 AUTH BLOCKED (401 on `brian_burnette` credential)

- `item_properties`
- `item_type_properties`
- `equipment_log_batches`
- `bid_invitations`

*Ask Neil/Plexxis support if read access is needed — not critical for current build.*

---

## KEY DATA RELATIONSHIPS

```
jobs
 └── job_id → contracts (committed_amount, contract_style)
 └── job_id → budgets (budget_lab, budget_mat, budget_eqp, budget_sub)
 └── job_id → job_budget_vs_actual (BVA by cost_code + expense_type)
 └── job_id → progress_billing_details (billed_to_date, retention)
 └── job_id → job_contacts (PM assignment via contact_role)
 └── job_id → job_pm_docs (submittals, daily logs, RFIs)
 └── job_id → job_document_requirements (COI, W-9, contract compliance)
 └── job_id → labor_time_logs (actual hours by activity_code)
 └── job_id → job_budgeted_hours (budgeted hours by activity_code)
 └── job_id → job_cost_balances (date-stamped cost history)

cost_codes (163 records)
 └── code → budget_details.cost_code (budget line mapping)
 └── code → job_bgt_transactions.cost_code (transaction mapping)
 └── default_expense_type → authoritative expense type (not pattern matching)
 └── division → divisions.name (trade grouping)

divisions (23 records)
 └── division_id → job_bgt_transactions.division_id (filter by trade)
 └── name → time_card_details.division (labor by trade)

employees (48 active)
 └── code → labor_time_logs.employee_code
 └── code → time_card_details.employee_code
 └── payroll_department_code → payroll_departments (burden rate)
```

---

## DIVISION MASTER (23 divisions)

| ID | Code | Name | Cost Code Prefix |
|---|---|---|---|
| 0 | NA | Not Specified | — |
| 11 | CAST STONE MASONRY | Cast Stone Masonry | 04.70.xx |
| 12 | COLUMN COVER | Column Cover | 06.40.xx |
| 13 | COMMERCIAL REPAIRS | Commercial Repairs | — |
| 14 | EIFS | EIFS | 07.20.xx |
| 15 | EXTERIOR TRIM | Exterior Trim | 06.60.xx |
| 16 | FLUID-APPLIED AB | Fluid-Applied Air Barriers | — |
| 17 | JOINT SEALANTS | Joint Sealants | 07.92.xx |
| 18 | MANUFACTURED MASONRY | Manufactured Masonry | 04.72.xx |
| 19 | NATURAL STONE VENEER | Natural Stone Veneer | 04.40.xx |
| 20 | OVERHEAD EXPENSE | Overhead Expense | — |
| 21 | PORTLAND CEMENT S | Portland Cement Stucco | — |
| 22 | RESIDENTIAL REPAIRS | Residential Repairs | — |
| 23 | ROUGH CARPENTRY | Rough Carpentry | 06.10.xx |
| 24 | SHEET METAL FLASHING | Sheet Metal Flashing & Trim | — |
| 25 | SIDING | Siding | 07.46.xx |
| 26 | SPECIALTIES | Specialties | — |
| 27 | UNIT MASONRY | Unit Masonry | 04.20.xx |
| 28 | WATERPROOFING | Waterproofing | 07.10.xx |
| 29 | FRAMING | Framing | 06.10.xx |
| 30 | DEMO | Demolition | — |
| 31 | PAINTING | Painting | — |
| 33 | DAMPPROOFING | Damp-Proofing | — |

---

## MATERIAL COST CODE MAP (`.02` pattern — all confirmed)

| Cost Code | Description | Division |
|---|---|---|
| 04.20.02 | Unit Masonry - Material | Unit Masonry |
| 04.40.02 | Natural Stone Veneer - Material | Natural Stone Veneer |
| 04.70.02 | Cast Stone - Material | Cast Stone Masonry |
| 04.72.02 | Manuf Stone Veneer - Material | Manufactured Masonry |
| 06.10.02 | Rough Carpentry - Material | Rough Carpentry |
| 06.40.02 | Column Cover - Material | Column Cover |
| 06.60.02 | Exterior Trim - Material | Exterior Trim |
| 07.10.02 | Waterproofing - Material | Waterproofing |
| 07.20.02 | EIFS - Material | EIFS |
| 07.46.02 | Siding - Material | Siding |
| 07.60.02 | Sheet Metal - Material | Sheet Metal Flashing |
| 07.92.02 | Joint Sealants - Material | Joint Sealants |

*Rule: `.02` suffix = Material expense type. `.01` = Labor. `.04` = Sub-Contract. `.00` = Equipment.*

---

## JOB STATUSES (11 — from `job_statuses` endpoint)

| Code | Name | Board Behavior |
|---|---|---|
| `WIP GREEN` | Work in Progress - Green | Active — normal |
| `WIP YELLOW` | Work in Progress - Yellow | Active — watch |
| `WIP RED` | Work in Progress - Red | Active — flag, auto-surface in Weekly Rollup |
| `MONTHLY BILLING` | Monthly Billing | Different billing cadence |
| `RETAINAGE` | Retainage | Suppress normal billing, show retention only |
| `COMPLETE` | Complete | Hide from active views |
| `BONUS PIF/CLOSED` | Bonus PIF/NA/Closed | Archive |
| `PAID IN FULL` | Paid in Full | Archive |
| `WARRANTY` | Warranty | Surface in separate warranty view |
| `WRITE OFF BALANCE` | Write Off Balance | Flag for accounting |
| `CLAIM FILED` | Claim Filed | Flag — legal hold |

---

## SUBMITTAL GATE — BUILD SPEC

Query for billing tab gate check:
```javascript
// Active submittals not yet approved — block billing if count > 0
GET /job_pm_docs?q={"job_id":{"$eq":JOB_ID},"doc_type":{"$eq":"SUBMITTAL"}}&limit=1000
// Filter client-side: status NOT IN ['Approved']
const pendingSubmittals = docs.filter(d => d.status !== 'Approved');
```

Active submittal status breakdown (live counts):
- Submitted: 96, Approved: 50, Re-submitted: 2, Open: 2

---

## IMMEDIATE BUILD OPPORTUNITIES (confirmed by audit)

### 1. PM Assignment — Pull Live from `job_contacts`
```javascript
GET /job_contacts?q={"job_id":{"$eq":JOB_ID},"contact_role":{"$eq":"Project Manager"}}
```
No more storing PM in SQLite — always live from Plexxis.

### 2. FI Expense Type Breakdown — Use `budgets` Header
`budgets` endpoint returns `budget_lab`, `budget_mat`, `budget_eqp`, `budget_sub`, `budget_msc` at header level per job — faster than accumulating `budget_details` line by line. Join on `job_id`.

### 3. Cost Code Lookup — Replace Pattern Matching
Load `cost_codes` once on startup. Use `default_expense_type` field for authoritative expense type mapping instead of `/\.02$/` regex. Cache in memory as `{ [code]: { expense_type, division } }`.

### 4. `team_phones` Population — One-Time Pull
`employees` endpoint has `phone1` for all 48 active employees. Pull, filter `active_flag = 'Y'`, populate `team_phones` table. SMS testing unblocked.

### 5. Labor Efficiency Per Job
`job_budgeted_hours` (budget) + `labor_time_logs?q={"job_number":{"$eq":"XXX"}}` (actual) → hours % burned. PM Cards v2 red/yellow signal.

### 6. Daily Log Activity = PM Engagement Signal
`job_pm_docs` where `doc_type = 'DAILY'` — filter by `job_number`, sort by `request_date` desc. Jobs with no daily log in 14+ days → flag in Weekly Rollup.

### 7. `A/R Person` Field — Genesis Required Field
`job_custom_info` has `A/R Person` field on every job, only 2 populated. Make it required in Genesis onboarding → write back to Plexxis via `jobs_upsert`. Feeds Mailgun billing email routing.

---

## CONTRACT STYLE → JOB TRACK MAPPING

| `contract_style` value | Job Track | Count |
|---|---|---|
| `Items` | Track C (Residential/Lot) | 2,236 |
| `Classic (Cost and Charge)` | Track B (T&M) | 365 |
| `Expense Items` | Edge cases | 2 |

Use `contracts.contract_style` for the job track backfill migration.

---

## PRICING HIERARCHY (three-tier lookup)

1. `job_special_pricing` — job + vendor + item specific negotiated price (71 records)
2. `vendor_item_pricing` — standard vendor price book (1,421 records)
3. `items.last_purchase_unit_cost` — most recent actual purchase price (621 items populated)

---

## EMPLOYEE ROSTER STRUCTURE

| Department Code | Description | Count |
|---|---|---|
| Field | Field craft workers | 112 total / 48 active approx |
| SKY | Sky yard staff | 20 |
| Sal PM | Salaried Project Managers | 11 |
| Sal Est | Estimators | 3 |
| Sal Admi | Administration | 3 |
| Sal Off | Office staff | 2 |

8 employees have `employee_type = 'Project Manager'` — authoritative PM roster.

---

## WHAT PLEXXIS DOES NOT TRACK (confirmed empty)

- **Inventory levels** — Fishbowl cutover plan stands; Day Zero batch PO upload creates opening balance
- **Equipment utilization** — 2 placeholder records only; equipment costs go through Other Costs / expense_type: Equipment
- **Cost projections** — feature unused; PMs not entering WIP projections (behavior change needed)
- **RFI responses** — 6 records total; feature unused
- **Job AR contacts** — `job_custom_info` A/R Person field exists but nearly empty


---

## POST FUNCTIONS — AP, GL & VENDOR REFERENCE

*These are the Scalar example response schemas — success and error patterns for each function*

---

### AP Functions

#### `AP Bill Details` — batch and single upsert
```json
// SUCCESS pattern (none shown — all examples are already-posted errors)
// ERROR — bill already posted to GL (most common — cannot modify posted bills)
{ "success": "false", "ap_bill_id": 12345, "error": "AP Bill 12345 has already been posted to GL" }
// Batch version includes results array with per-record ap_bill_detail_id
// ERROR — invalid vendor
{ "success": "false", "ap_bill_id": null, "error": "Invalid Vendor" }
// ERROR — invalid bill ID
{ "success": "false", "ap_bill_id": 98765, "error": "Invalid AP Bill ID" }
```
**⚠️ Key rule: Once an AP Bill is posted to GL it is IMMUTABLE — cannot be updated or deleted via API**

#### `PO` — batch and single upsert
```json
// ERROR — invalid po_id
{ "success": "false", "po_id": 5001, "error": "Invalid po_id: 5001" }
// ERROR — PO not found
{ "success": "false", "error": "PO not found or invalid" }
```

#### `PO Details` — batch and single upsert
```json
// ERROR — invalid po_detail_id
{ "success": "false", "po_detail_id": 10001, "error": "Invalid po_detail_id: 10001" }
```

#### `PO Status` — update PO status
```json
{ "success": "false", "error": "PO not found or invalid" }
```

#### `PO Documents` — attach documents to PO
```json
{ "success": "false", "error": "PO not found or invalid" }
```

#### `PO Receipts` — create/update receipt headers
```json
// ERROR — invalid po_id on receipt
{ "success": "false", "error": "Invalid po_id: 3001" }
// ERROR — receipt not found
{ "success": "false", "error": "PO Receipt not found or invalid" }
// ERROR — Oracle no data (receipt or PO doesn't exist)
{ "success": "false", "error": "ORA-01403: no data found" }
```
**⚠️ ORA-01403 = the PO or receipt ID doesn't exist in Oracle — not a permission error**

#### `PO Receipt Status` — update receipt status
```json
{ "success": "false", "error": "PO Receipt not found or invalid" }
```

#### `PO Receipt Received Quantity` — log received quantities
```json
{ "success": "false", "error": "PO Receipt not found or invalid" }
```

#### `PO Receipt Details` — batch and single
```json
// ERROR — invalid porct_id
{ "success": "false", "porct_id": 10050, "porct_detail_id": 20050, "error": "Invalid porct_id: 10050" }
// Also uses po_detail_id in batch results
```

#### `Vendors` — create and update ✅ CONFIRMED WORKING
```json
// SUCCESS — create (batch)
{
  "success": "true", "total_processed": 2, "successful": 2,
  "inserted": 2, "updated": 0, "errors": 0,
  "results": [{ "success": "true", "code": "VEND001", "action": "created" }]
}
// SUCCESS — update (batch)
{
  "success": "true", "total_processed": 2, "successful": 2,
  "inserted": 0, "updated": 2, "errors": 0,
  "results": [{ "success": "true", "code": "VEND001", "action": "updated" }]
}
// SUCCESS — update (single)
{ "success": "true", "total_processed": 1, "successful": 1, "code": "VEND001", "action": "updated" }
// ERROR — invalid vendor code
{ "success": "false", "error": "Invalid vendor_code: SUPP001" }
// ERROR — invalid employee requestor
{ "success": "false", "error": "Invalid requestor_emp_code: EMP003" }
// ERROR — invalid tax code
{ "success": "false", "code": "VEND001", "error": "Invalid tax1_code: GST" }
```
**Vendors upsert: `action` = "created" or "updated" — same endpoint handles both**
**`requestor_emp_code` must be a valid employee code from `employees` endpoint**
**US vendors: do NOT send `tax1_code` (that's Canadian GST) — leave tax fields null**

---

### GL Functions

#### `GL Entry` — create single GL entry
```json
// SUCCESS
{ "success": "true", "gl_entry_id": 104027, "action": "created" }
// ERROR — missing required field
{ "success": "false", "gl_entry_id": 12345,
  "error": "Missing required parameter: transaction_date is required when creating a new GL Entry" }
```
**Required field confirmed: `transaction_date`**
**Returns `gl_entry_id` on success — store this for subsequent detail pushes**

#### `GL Entry Details` — batch and single, create and update
```json
// ERROR — all examples show invalid GL Entry ID
{ "success": "false", "error": "Invalid GL Entry ID" }
// Batch version wraps in results array
{ "success": "false", "total_processed": 2, "successful": 0, "errors": 2,
  "results": [{ "success": "false", "error": "Invalid GL Entry ID" }] }
```
**Must create GL Entry header first — get `gl_entry_id` — then push details**
**"Invalid GL Entry ID" = the parent entry doesn't exist or wrong ID passed**

---

### AP/GL POST — Universal Response Pattern

All AP and GL POST functions follow this envelope:
```json
{
  "success": "true" | "false",     // STRING not boolean — check === "true" not === true
  "total_processed": N,
  "successful": N,
  "inserted": N,
  "updated": N,
  "errors": N,
  "results": [...]                 // batch only — per-record outcomes
}
```
**⚠️ CRITICAL: `success` is a STRING — always check `=== "true"` not `=== true`**
**HTTP 200 returned even on failure — always validate `success` field in response body**

---

### PO Workflow — Correct Sequence for Erin's Logistics Module

```
1. Create PO header → POST /po_upsert → get po_id
2. Add line items  → POST /po_details_upsert (batch) with po_id
3. Receive at Sky  → POST /po_receipts_upsert → get porct_id (receipt header)
4. Log quantities  → POST /po_receipt_received_quantity with porct_id + po_detail_id
5. Update status   → POST /po_receipt_status (RECEIVED / PARTIAL / etc.)
6. AP match        → POST /ap_bill_details_upsert linking to po_id
```
**After step 6 and GL posting — the AP bill is FROZEN. Cannot modify via API.**


---

### AR Functions

#### `AR Invoice Details` — 🔒 401 Unauthorized
#### `AR Invoices` — 🔒 401 Unauthorized  
#### `Customers` (AR Functions) — 🔒 401 Unauthorized (first 6 blocks)

**The `brian_burnette` OAuth credential does NOT have AR module write permissions.**
AR invoice creation and customer record management via POST are blocked at the credential level.
This is consistent with the GET-side finding that `/customers` requires AR permissions —
the board workaround of reading customers from `/jobs` instead remains the correct approach.

#### `Customer Addresses` — ⚠️ Auth blocked for write, but error schema revealed
```json
// ERROR — customer not found
{ "success": "false", "customer_code": "CUST001", "address_type": "",
  "error": "Customer not found: CUST001" }
// Batch version wraps in results array with per-record customer_code + address_type
```
`address_type` is a required field on customer address records — must be provided even if empty.

#### `Customers` upsert — schema confirmed from partial responses
```json
// SUCCESS — created
{ "success": "true", "code": "CUST002", "action": "created" }
// SUCCESS — updated  
{ "success": "true", "code": "CUST002", "action": "updated" }
// ERROR — invalid customer_group value
{ "success": "false", "code": "CUST001", "error": "Invalid customer_group: Commercial" }
// ERROR — name required on create
{ "success": "false", "code": "CUST001", "error": "Name is required when creating a new customer" }
```
**`customer_group` must be an exact Plexxis-defined value — "Commercial" is NOT valid**
**`name` is required when creating a new customer (not needed for updates)**
**Same action: created/updated pattern as Vendors**

---

### Auth Permission Summary — What `brian_burnette` Can and Cannot POST

| Function Group | POST Access | Notes |
|---|---|---|
| `jobs_upsert` | ✅ Full | Confirmed working |
| `budget_upsert` | ✅ Full | Confirmed working |
| `budget_details_upsert` | ✅ Full | Confirmed working (LAB/SUB fix needed) |
| `vendors_upsert` | ✅ Full | Cleanest POST in the API |
| `po_upsert` | ✅ Schema known | Not yet used — needed for Sky cutover |
| `po_details_upsert` | ✅ Schema known | Not yet used |
| `po_receipts_upsert` | ✅ Schema known | Not yet used — Erin's workflow |
| `po_receipt_received_quantity` | ✅ Schema known | Sean's receiving workflow |
| `ap_bill_details_upsert` | ✅ Schema known | Frozen after GL post |
| `gl_entry` | ✅ Schema known | Needs transaction_date |
| `gl_entry_details` | ✅ Schema known | Needs valid gl_entry_id first |
| `ar_invoices` | 🔒 401 | AR module not in OAuth scope |
| `ar_invoice_details` | 🔒 401 | AR module not in OAuth scope |
| `customers` (AR) | 🔒 401 | AR module not in OAuth scope |
| `customer_addresses` | 🔒 401 | AR module not in OAuth scope |

**To unlock AR write access:** Neil needs to add AR module permissions to the `brian_burnette` 
OAuth client credentials in Plexxis admin. This would enable board-generated billing to push 
directly to Plexxis AR as invoices — currently the billing engine generates the data but 
Michelle manually creates the invoice in Plexxis.


---

### Equipment & Inventory POST Functions

#### Equipment Log Batches — 🔒 401 Unauthorized
Same auth block as the GET side. Skip.

#### `Equipment Daily Work Hours` upsert — Schema known
```json
// ERROR — invalid operator
{ "success": "false", "error": "Invalid operator_code: EMP001" }
// ERROR — invalid job
{ "success": "false", "error": "Invalid job_number: 2024-001" }
```
Requires `operator_code` = valid employee code from `employees` endpoint.
**Moot — equipment module is completely unused. Skip.**

#### `Equipment Log` updates — Schema known
```json
{ "success": "false", "time_log_id": 100, "error": "Invalid time_log_id: 100" }
```
**Moot — skip.**

---

#### Inventory Adjustments — ⚠️ Broken at DB level
```json
// Most calls return:
{ "success": "false", "error": "Inventory Adjustment not found" }

// Inventory TRANSFERS hit a hard Oracle trigger error:
{
  "success": "false",
  "error": "ORA-20500: Branch not specified on Warehouse, INV_TRANSFERS_BIUD trigger.\nORA-06512: at \"JAS.INV_TRANSFERS_BIUD\", line 15"
}
```
**⚠️ CRITICAL for Sky cutover:** The inventory transfer trigger (`INV_TRANSFERS_BIUD`) requires
a Branch to be configured on the Warehouse record. Sky Building Supply's warehouse in Plexxis
does NOT have a branch specified. Any attempt to transfer inventory between warehouses via API
will hard-fail with this Oracle trigger error until Neil configures the branch on the Sky warehouse.
This must be resolved before the Fishbowl cutover can use Plexxis inventory transfers.

#### Inventory Adjustment Details — Schema known
```json
{ "success": "false", "inv_adjustment_id": 123, "error": "Invalid inv_adjustment_id: 123" }
```

#### Inventory Signouts — Schema known
```json
{ "success": "false", "inv_signout_id": 12345, "error": "Invalid inv_signout_id: 12345" }
```

#### Inventory Signout Details — Schema known
```json
{ "success": "false", "inv_signout_detail_id": 98765, "error": "Invalid inv_signout_detail_id: 98765" }
```

**All inventory POST functions are unusable until the Sky warehouse Branch issue is resolved.**

---

#### `Items` upsert — Schema known, key validation rules
```json
// ERROR — item doesn't exist (updates require existing item_id)
{ "success": "false", "error": "Item ID does not exist." }
// ERROR — invalid item_id
{ "success": "false", "error": "Invalid item_id: 1001" }
```
**Items upsert requires a valid existing `item_id` — cannot create new items via API,
only update existing ones. New items must be created manually in Plexxis.**

#### `Job Special Pricing` upsert — Schema known
```json
// ERROR — invalid item_id or job_special_price_id
{ "success": "false", "error": "Invalid item_id: 1001" }
{ "success": "false", "job_special_price_id": 5001, "error": "Invalid job_special_price_id: 5001" }
```
Used to create/update job-specific negotiated prices (the 71-record table we audited).
Requires valid `item_id` from `items` endpoint and valid `job_id`.

#### `Vendor Item Pricing` upsert — Schema known
```json
{ "success": "false", "error": "Invalid item_id: 1001" }
{ "success": "false", "vendor_item_id": 5001, "error": "Invalid vendor_item_id: 5001" }
```
Used to maintain the standard vendor price book (1,421 records).
Requires valid `item_id` — cannot add pricing for items that don't exist in Plexxis.

#### `Item Custom Info` upsert — ❌ BROKEN at Oracle DB level
```json
{
  "code": "UserDefinedResourceError",
  "message": "The request could not be processed for a user defined resource",
  "cause": "ORA-30625: method dispatch on NULL SELF argument is disallowed\n
            ORA-06512: at \"JAS.JSON_LIST\", line 24\n
            ORA-06512: at \"DATAVERSE.ITEM_CUSTOM_INFO_UPSERT\", line 33"
}
```
**This endpoint is broken at the Oracle stored procedure level (`ITEM_CUSTOM_INFO_UPSERT`).
NULL SELF argument = the PL/SQL object type is not initialized before method dispatch.
This is a Plexxis bug — not a configuration issue. Cannot be fixed from the API side.
Only Plexxis support can fix this. Consistent with the GET side finding that all
`item_custom_info` field values were null — the upsert has likely never worked.**

---

### Sky Cutover Blockers — API Confirmed

Two hard blockers identified from this audit before the Fishbowl → Plexxis inventory cutover:

| Blocker | Root Cause | Who Fixes It |
|---|---|---|
| Inventory transfers fail | `INV_TRANSFERS_BIUD` trigger — Branch not set on Sky warehouse | Neil in Plexxis admin |
| Item Custom Info upsert broken | Oracle NULL SELF error in `ITEM_CUSTOM_INFO_UPSERT` stored proc | Plexxis support ticket |

Both must be resolved before Day Zero. The PO receipt workflow (Sean scanning at Sky)
does NOT use inventory transfers — it uses `po_receipt_received_quantity` which is separate
and not affected by the warehouse branch issue. Only inter-warehouse transfers are blocked.


---

### Additional 401 — Accounting Functions (unconfirmed endpoint)

```json
{ "code": "Unauthorized", "message": "Unauthorized",
  "type": "tag:oracle.com,2020:error/Unauthorized",
  "instance": "tag:oracle.com,2020:ecid/d13c0994690b0975" }
```
Another Accounting-level function blocked on `brian_burnette` credential.
Likely `GL Entry Details` batch or an Accounting Function not yet tested.
Add to Neil permission request alongside AR module.

---

## ★ MASTER TAKEAWAYS — CARRY FORWARD TO ALL FUTURE SESSIONS

### What We Now Know That We Didn't Before This Audit

**1. AR write permissions are the #1 unlock.**
Neil needs to add AR module to `brian_burnette` OAuth scope. This enables the billing
engine to push invoices directly to Plexxis — eliminating Michelle's manual step.
One conversation = biggest workflow unlock available.

**2. `success` is always a STRING in AP/GL/AR responses — never a boolean.**
Check `response.success === "true"` everywhere. `if (response.success)` will always
pass even on failures. This is a latent bug in any future AP/GL/AR integration code.

**3. job_statuses endpoint has WIP Green/Yellow/Red already defined in Plexxis.**
The board's independent health scoring should sync with — or at minimum display alongside —
the Plexxis-assigned status. PMs setting WIP Red in Plexxis = data already flowing.

**4. job_contacts is the live source for PM assignment.**
Stop storing PM in SQLite. One API call per job:
`GET /job_contacts?q={"job_id":{"$eq":X},"contact_role":{"$eq":"Project Manager"}}`

**5. cost_codes endpoint has default_expense_type — replace all regex pattern matching.**
Load once on startup. Use `cost_codes[code].default_expense_type` instead of `/\.02$/`.

**6. employees endpoint has phone1 for all 48 active staff.**
team_phones table can be populated immediately. SMS testing unblocked today.

**7. budgets header has expense type split (budget_lab/mat/eqp/sub/msc).**
Faster path for FI expense breakdown fix — no need to loop budget_details line by line.

**8. Inventory is completely empty — Fishbowl cutover plan is correct.**
Zero records across all 4 inventory views. No Plexxis inventory data to preserve.

**9. budget_details_upsert LAB and SUB lines are currently broken in Genesis.**
LAB lines missing activity_code. SUB lines missing item_code.
T&M push (_pushTMToPlexxis) has the correct pattern — Genesis needs to match it.

**10. AP bills are FROZEN after GL posting — immutable via API.**
All correction logic must happen before GL posting. Design workflows accordingly.

**11. ORA-01403 = record doesn't exist in Oracle, not a permission error.**
Treat as "not found" not "unauthorized" in error handling.

**12. customer_group is enumerated — "Commercial" is NOT a valid value.**
Pull valid values from SQL Developer before building customer creation in Genesis.

**13. PO workflow is a strict 5-step waterfall:**
PO header → PO details → Receipt header → Received quantities → Receipt status.
All writable via API. AP bill linkage is step 6 and freezes on GL post.

**14. Daily logs (2,072 records on active jobs) = PM engagement signal already flowing.**
No new behavior change needed. Query job_pm_docs where doc_type='DAILY' by recency.
Jobs with no daily log in 14+ days → auto-flag in Weekly Rollup.

**15. cost_projections feature is completely dormant (2 records ever).**
PMs are not entering WIP projections. This is a behavior change conversation,
not a build conversation. The data structure is excellent when they do use it.

### Priority Permission Requests for Neil

1. AR module write access on `brian_burnette` OAuth client → unlocks billing push to Plexxis
2. Read access on `item_properties`, `item_type_properties` → item classification data
3. Read access on `equipment_log_batches` → equipment tracking if ever needed
4. Read access on `bid_invitations` → bid pipeline data
5. Investigate additional Accounting Function blocked (new 401 above)

### Next Build Sessions — Prioritized by Impact

| Priority | Feature | Endpoints Used | Est. Complexity |
|---|---|---|---|
| 1 | budget_details_upsert LAB/SUB fix | budget_details_upsert | Low — known fix |
| 2 | team_phones population | employees | Trivial — one pull |
| 3 | PM assignment live from job_contacts | job_contacts | Low |
| 4 | FI expense breakdown via budgets header | budgets | Medium |
| 5 | Submittal gate on billing tab | job_pm_docs | Medium |
| 6 | cost_codes lookup replace regex | cost_codes | Low |
| 7 | Sky PO workflow (Erin) | po_upsert, po_details, po_receipts | High |
| 8 | AR invoice push (after Neil unlocks) | ar_invoices, ar_invoice_details | High |

