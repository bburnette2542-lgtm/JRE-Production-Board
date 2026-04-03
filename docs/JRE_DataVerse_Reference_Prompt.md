# JRE Plexxis DataVerse API — Complete Reference Prompt
*Generated from full endpoint audit — March 31, 2026*
*Drop this at the top of any coding session that touches the Plexxis API*

---

## API Access

- **Base URL:** `https://jre.plexxis.software/ords/db1/dataverse/`
- **Auth:** OAuth2 Client Credentials (`brian_burnette` credential)
- **Docs:** `https://jre.plexxis.software/dataverse-api/DB1/docs`
- **SQL Developer Web:** `https://jre.plexxis.software/ords/db1/sql-developer`
- **Pagination:** Default limit 10,000. Check `hasMore` field. Use `offset` to paginate.
- **Filtering:** `?q={"field":{"$eq":"value"}}` syntax. Always filter server-side for large tables.

---

## CRITICAL API GOTCHAS (Read First)

1. **`is_burden` truthy check** — Oracle ORDS may return boolean, string, or integer. Always use `if (d.is_burden)` not `=== 1` or `=== true`.
2. **`is_active` filter required on `items`** — 9,500 inactive records out of 10,000+. Always query with `?q={"is_active":{"$eq":1}}`.
3. **`jobs_upsert` returns HTTP 200 even on failure** — must validate response body explicitly.
4. **`project_manager` display name ≠ email** — use `project_manager_email` as authoritative routing field. Name and email can be out of sync.
5. **`expense_type` values are mixed case** — normalize before comparison (`Material`, `Sub-Contract`, `Labor`, `Equipment`, `Miscellaneous`).
6. **`billed_to_date`** = `total_subcontract - outstanding_amount` from `progress_billing_details`, filtered to `pb_detail_id === latest_rev_pb_detail_id` to deduplicate revisions.
7. **`budget_details_upsert` tab rules:** MAT tab requires `item_code`; LAB needs `activity_code`; SUB needs `item_code`; Other Costs uses `cost` lump sum only (no `quantity`/`unit_cost`); EQP tab is invalid — use Other Costs with `expense_type: 'Equipment'`.
8. **`committed_amount` on `/contracts`** correctly includes approved change orders. Use this as contract value, not `charge_total`.
9. **`/calendarView`** is the correct Microsoft Graph endpoint for date-range calendar queries (not `/events` with `$filter`).
10. **`progress_billing_details` dedup** — always filter `pb_detail_id === latest_rev_pb_detail_id` before any billing calculation.

---

## Complete Endpoint Map

### ✅ LIVE — Core Job & Financial Data

| Endpoint | Count | Key Fields | Board Use |
|---|---|---|---|
| `jobs` | 276 active / 1,458 total | `job_id`, `job_number`, `job_name`, `active_flag`, `job_type`, `job_status`, `project_manager`, `project_manager_email`, `customer_code`, `billings_contact_email`, `default_ar_retainage_percent`, `notes`, `start_date`, `est_completion_date` | Master job list, PM assignment, health status |
| `job_budget_vs_actual` | 10,000+ paginated | `job_id`, `cost_code`, `expense_type`, `division`, `is_burden`, `cost_budget_revised`, `cost_actual_committed`, `cost_actual_posted` | Core BVA — billing engine, FI dashboard |
| `contracts` | 4,363 | `contract_id`, `job_number`, `contract_type`, `contract_status`, `contract_style`, `committed_amount`, `charge_total`, `start_date`, `finish_date` | Contract value + change orders |
| `progress_billings` | 1,979 | `progress_billing_id`, `latest_progress_billing_id`, `status`, `lock_flag`, `job_number`, `invoice_number`, `invoice_date` | Billing header, 24 currently OPEN |
| `progress_billing_details` | 10,000+ paginated | `pb_detail_id`, `latest_rev_pb_detail_id`, `job_number`, `group_name`, `description`, `total_subcontract`, `invoice_percent`, `outstanding_amount`, `hold_back_amount`, `stored_materials` | SOV line items, billing engine, CTR |
| `budgets` | 2,954 | `budget_id`, `job_id`, `job_number`, `budget_type`, `budget_status`, `budget_lab`, `budget_mat`, `budget_eqp`, `budget_sub`, `budget_msc`, `budget_cost` | FI expense-type breakdown (faster than rolling up budget_details) |
| `budget_details` | 10,000+ paginated | `budget_id`, `job_number`, `tab`, `item_code`, `activity_code`, `cost_code`, `expense_type`, `total_cost`, `quantity`, `uom` | Line-item budget, Genesis push validation |
| `contract_details` | 6,441 | `contract_id`, `job_number`, `tab`, `item_code`, `cost_code`, `expense_type`, `total_cost`, `total_charge`, `markup_percent` | Cost AND charge — line-item margin calculation |
| `job_bgt_transactions` | 10,000+ paginated | `job_number`, `transaction_type`, `create_by`, `cost_code`, `division_name`, `expense_type`, `amount_approved`, `amount_pending`, `is_burden`, `is_hourly` | Audit trail, committed cost detail |
| `job_cost_balances` | 10,000+ paginated | `transaction_date`, `job_number`, `cost_code`, `expense_type`, `division`, `cost_committed`, `cost_posted` | Time-series cost velocity, backlog burn rate |

---

### ✅ LIVE — PM & Submittal Data

| Endpoint | Count | Key Fields | Board Use |
|---|---|---|---|
| `job_pm_docs` | 3,479 (2,088 active) | `job_number`, `doc_type`, `status`, `reference`, `request_date`, `required_response_date`, `header_text` | Submittal gate, daily log activity signal |
| `job_pm_doc_attachments` | 4,804 | `pm_doc_id`, `pm_doc_reference`, `doc_type`, `description` | Attachment count per submittal |
| `job_document_requirements` | 5,960 (1,327 active) | `job_number`, `description`, `status`, `due_by`, `frequency` | Genesis compliance checklist (COI, W-9, contract) |
| `job_contacts` | 3,597 | `job_number`, `contact_role`, `name`, `email`, `is_default_contact` | Backup PM lookup (prefer `jobs.project_manager_email`) |
| `job_reference_documents` | 2,395 (691 active) | `job_number`, `document_type`, `description`, `reference_date` | Document library index |
| `job_subsections` | 1,786 (944 active) | `job_number`, `subsection_code`, `subsection_name`, `job_type`, `contract_type` | Residential lot structure |

---

### ✅ LIVE — Reference / Lookup Tables

| Endpoint | Count | Notes |
|---|---|---|
| `cost_codes` | 163 (101 active) | **Use as authoritative cost code → expense type lookup.** Has `default_expense_type`, `division`, `is_active`. Material codes always end `.02`. |
| `divisions` | 23 | Complete division master with `division_id`, `code`, `name`. See division map below. |
| `job_statuses` | 11 | WIP Green/Yellow/Red, Complete, Retainage, Monthly Billing, Warranty, Claim Filed, PIF, Write Off. |
| `contacts` | 236 | Full contact directory with email + phone. |
| `items` | 500 active / 10,000+ total | **Always filter `is_active=1`**. Has `code`, `type_code`, `default_cost_code`, `last_purchase_unit_cost`, `last_purchase_date`. |
| `vendor_item_pricing` | 1,421 | Standard vendor price book. `unit_cost` is correct; `unit_cost_with_discount` has decimal shift bug. |
| `job_special_pricing` | 71 | Job-specific price overrides keyed by `job_number + vendor_code + item_code`. Takes priority over vendor pricing. |
| `job_budgeted_hours` | 817 | Budgeted hours by job + labour code. Feed for labor efficiency metric. |
| `job_codes` | 337 | Cost codes activated per job. Validate before budget import. |
| `contract_statuses` | 5 | Flags: `is_allowed_to_be_invoiced`, `is_included_in_budgets`, `is_included_in_open_contracts`. |
| `reference_document_types` | 14 | Includes custom `JRE Scope Worksheet` (id: 50). |

---

### ❌ DEAD — Skip Entirely

| Section | Endpoints | Reason |
|---|---|---|
| **Equipment** | All 8 (`equipment`, `equipment_activity_codes`, `equipment_custom_info`, `equipment_daily_work_hours`, `equipment_log_batches`, `equipment_logs`, `equipment_properties`, `equipment_rates`) | 2 placeholder records, zero hours logged ever. `equipment_log_batches` also 401. |
| **Inventory Tracking** | `inv_signout_details`, `inv_signouts`, `inventory_levels`, `inventory_transactions` | All 0 records. Fishbowl is current inventory system; Plexxis inventory unused. |
| **Tax Settings** | `job_tax_settings` | 1,458 records, all null. |
| **Item Custom Info** | `item_custom_info` | 10,000+ rows, single field `STAND`, all null. |
| **Job Custom Info** | `job_custom_info` | 1,458 rows, single field `A/R Person`, only 2 populated. |
| **Cost Projections** | `cost_projections`, `cost_projection_details` | Only 2 projections ever entered (both closed jobs). Feature completely dormant. |
| **PM Doc Responses** | `job_pm_doc_responses` | 6 records total. Unused. |
| **Job Codes Setup** | `job_codes_setup` | Config table, not operational data. |

---

### 🔒 AUTH BLOCKED — 401 on `brian_burnette` Credential

- `item_properties`
- `item_type_properties`
- `equipment_log_batches`
- `bid_invitations`

*Flag to Neil/Plexxis support if item property data needed for material identity mapping.*

---

### ⚠️ PAGINATED — Require `offset` Loop

These endpoints hit the 10,000 record limit and have `hasMore: true`:
- `items` (use `is_active=1` filter — reduces to ~500 records, no pagination needed)
- `budget_details`
- `job_bgt_transactions`
- `job_cost_balances`
- `item_custom_info` (dead anyway)
- `item_dimensions`
- `item_dimension_packages`

---

## Division Master Map

| division_id | Code | Name | Cost Code Prefix |
|---|---|---|---|
| 0 | NA | Not Specified | — |
| 11 | CAST STONE MASONRY | Cast Stone Masonry | 04.70.xx |
| 12 | COLUMN COVER | Column Cover | 06.40.xx |
| 13 | COMMERCIAL REPAIRS | Commercial Repairs | — |
| 14 | EIFS | EIFS | 07.20.xx |
| 15 | EXTERIOR TRIM | Exterior Trim | 06.60.xx |
| 16 | FLUID-APPLIED AB | Fluid-Applied Air Barriers | 07.27.xx |
| 17 | JOINT SEALANTS | Joint Sealants | 07.92.xx |
| 18 | MANUFACTURED MASONRY | Manufactured Masonry | 04.72.xx |
| 19 | NATURAL STONE VENEER | Natural Stone Veneer | 04.40.xx |
| 20 | OVERHEAD EXPENSE | Overhead Expense | — |
| 21 | PORTLAND CEMENT S | Portland Cement Stucco | 09.24.xx |
| 22 | RESIDENTIAL REPAIRS | Residential Repairs | — |
| 23 | ROUGH CARPENTRY | Rough Carpentry | 06.10.xx |
| 24 | SHEET METAL FLASHING | Sheet Metal Flashing & Trim | 07.60.xx |
| 25 | SIDING | Siding | 07.46.xx |
| 26 | SPECIALTIES | Specialties | — |
| 27 | UNIT MASONRY | Unit Masonry | 04.20.xx |
| 28 | WATERPROOFING | Waterproofing | 07.10.xx |
| 29 | FRAMING | Framing | — |
| 30 | DEMO | Demolition | — |
| 31 | PAINTING | Painting | — |
| 33 | DAMPPROOFING | Damp-Proofing | — |

**Cost code suffix rule (confirmed):**
- `.01` = Labor
- `.02` = Material ← `default_expense_type: Material` on `cost_codes`
- `.04` = Sub-Contract
- `.00` = Equipment / General

---

## Material Pricing — Three-Tier Lookup

When resolving material unit cost, check in this order:

1. **`job_special_pricing`** — job-specific negotiated price (`job_number + vendor_code + item_code`)
2. **`vendor_item_pricing`** — standard vendor price book (`vendor_code + item_code`) — use `unit_cost` field, NOT `unit_cost_with_discount` (decimal shift bug)
3. **`items.last_purchase_unit_cost`** — most recent actual purchase price (621 of 500 active items populated)

---

## Job Status Flow

Plexxis `job_status` values and board behavior:

| Plexxis Status | Code | Board Behavior |
|---|---|---|
| Work in Progress - Green | `WIP GREEN` | Normal active display |
| Work in Progress - Yellow | `WIP YELLOW` | Flag in Weekly Rollup |
| Work in Progress - Red | `WIP RED` | Auto-surface in Tuesday "Needs Decision" tier |
| Monthly Billing | `MONTHLY BILLING` | Different billing cadence logic |
| Retainage | `RETAINAGE` | Suppress standard billing; show retention release only |
| Complete | `COMPLETE` | Hide from active views |
| Bonus PIF/NA/Closed | `BONUS PIF/CLOSED` | Hide from active views |
| Warranty | `WARRANTY` | Separate warranty view |
| Claim Filed | `CLAIM FILED` | Escalate to CEO attention |
| Write Off Balance | `WRITE OFF BALANCE` | Finance view only |
| Paid in Full | `PAID IN FULL` | Archive |

*Current active job distribution: 117 Green, 4 Yellow, 0 Red, 18 Retainage, 5 Claim Filed.*

---

## Submittal Gate Logic

For the Billing tab submittal gate, query:

```
GET /job_pm_docs?q={"job_number":{"$eq":"XXX-000"},"doc_type":{"$eq":"SUBMITTAL"}}
```

Flag billing if any results have `status` NOT IN `['Approved']`.

Active submittal status counts across all jobs: Submitted: 96, **Approved: 50**, Re-submitted: 2, Open: 2.

Daily log activity signal: `doc_type = 'DAILY'`, 2,072 records total. Jobs with no DAILY entry in 14+ days → flag in Weekly Rollup as PM disengaged.

---

## Key Data Gaps (Operational, Not API Failures)

1. **`billings_contact_email`** — only 7 of 276 active jobs populated. GC AR contact nearly universally missing. Genesis flow should make this required.
