# Plexxis DataVerse API Reference — JRE Production Board

> **Base URL:** `https://jre.plexxis.software/ords/db1/dataverse`
> **Auth:** OAuth2 Client Credentials (env: `PLEXXIS_CLIENT_ID`, `PLEXXIS_CLIENT_SECRET`)
> **Cache:** 5-minute TTL, 200 entries max, LRU eviction
> **Pagination:** 1000 items/page, auto-continues

---

## What the Portal Pulls → Where to Find in Plexxis

### Job Data
| Portal Feature | Endpoint | Plexxis Location |
|---|---|---|
| All active jobs | `/jobs` | **Job Center → Job List** (filter Active) |
| Job status/type | `/job_statuses` | **Job Center → Status column** |
| Job subsections (scopes) | `/job_subsections` | **Job Center → [Job] → Subsections tab** |
| Job-specific cost codes | `/job_codes` | **Job Center → [Job] → Job Codes** |

### Financial / Cost Data
| Portal Feature | Endpoint | Plexxis Location |
|---|---|---|
| Budget vs Actual per cost code | `/job_budget_vs_actual` | **Job Center → [Job] → Budget vs Actual** |
| Cost projections (richest data) | `/cost_projections` | **Job Center → [Job] → Cost Projection** — `original_contract`, `budget_cost`, `cost_to_complete`, `percent_complete` |
| Cost balances | `/job_cost_balances` | **Job Center → [Job] → Cost Balances** |
| Budget details (line items) | `/budget_details` | **Job Center → [Job] → Budgets → [Budget] → Details** |
| Budget headers | `/budgets` | **Job Center → [Job] → Budgets** |

### Billing / AR
| Portal Feature | Endpoint | Plexxis Location |
|---|---|---|
| Progress billing headers | `/progress_billings` | **AR → Progress Billings → [Job]** |
| Progress billing line items (SOV) | `/progress_billing_details` | **AR → Progress Billings → [Job] → Details** |
| AR invoices | `/ar_invoices` | **AR → Invoices** |
| AR invoice details (stone lots!) | `/ar_invoice_details` | **AR → Invoices → [Invoice] → Details** |
| AR payments | `/ar_payments` | **AR → Payments** |

> ⚠️ **Stone billing is NOT in progress billing** — it's in `/ar_invoice_details`.

### Contracts
| Portal Feature | Endpoint | Plexxis Location |
|---|---|---|
| Job contracts | `/contracts` | **Job Center → [Job] → Contracts tab** |
| Contract line details | `/contract_details` | **Job Center → [Job] → Contracts → [Contract] → Details** |

> Stone lot contracts: filter with `contract_type: 'Lot'`

### Purchasing / AP
| Portal Feature | Endpoint | Plexxis Location |
|---|---|---|
| Purchase orders | `/purchase_orders` | **AP → Purchase Orders** |
| PO details | `/po_details` | **AP → Purchase Orders → [PO] → Details** |
| AP bills/invoices | `/ap_bills`, `/ap_bill_details` | **AP → Bills** |
| Vendors | `/vendors` | **AP → Vendor List** |
| Vendor addresses | `/vendor_addresses` | **AP → Vendors → [Vendor] → Addresses** |

### Customers
| Portal Feature | Endpoint | Plexxis Location |
|---|---|---|
| Customer list | `/customers` | **AR → Customer List** |
| Customer addresses | `/customer_addresses` | **AR → Customers → [Customer] → Addresses** |

> ⚠️ API needs `customer_code` (e.g., `ACKERMAN`), NOT display name

### Payroll / Labor
| Portal Feature | Endpoint | Plexxis Location |
|---|---|---|
| Employees | `/employees` | **Payroll → Employee List** |
| Time cards | `/time_cards`, `/time_card_details` | **Payroll → Time Cards** |
| Activity codes (labor codes) | `/activity_codes` | **Payroll → Setup → Activity Codes** |
| Labor time logs | `/labor_time_logs` | **Payroll → Reports → Labor Time Logs** |

### Cost Codes & Setup
| Portal Feature | Endpoint | Plexxis Location |
|---|---|---|
| Cost codes | `/cost_codes` | **Setup → Cost Codes** |
| Expense types | `/expense_types` | **Setup → Expense Types** |
| Divisions | `/divisions` | **Setup → Divisions** |
| Branches | `/branches` | **Setup → Branches** |

---

## Key Fields by Endpoint

### `/job_budget_vs_actual` (BVA) — Most Used
```
cost_actual_committed    — Committed but not yet posted
cost_actual_posted       — Actually posted costs
cost_actual_total        — Posted + Committed
cost_budget_original     — Original budget amount
cost_budget_revised      — Budget after change orders
cost_code                — e.g., 07.20.02
expense_type             — Equipment, Material, Labor, Sub-Contract, Overhead
is_burden                — TRUE = overhead allocation (FILTER THESE OUT)
job_number               — e.g., 125-030
subsection_code          — Scope identifier
```

### `/cost_projections` — Richest Single Endpoint
```
original_contract        — Full contract value
budget_cost              — Total budget
cost_to_complete         — Estimated remaining cost
percent_complete         — Job % complete
approved_change_orders   — CO total
pending_change_orders    — Unapproved COs
customer_name            — GC name
estimator                — Who estimated it
job_active_status        — Active/Inactive flag
job_name, job_number     — Identifiers
```

### `/progress_billing_details` — SOV Lines
```
pb_detail_id             — Line ID
latest_rev_pb_detail_id  — MUST filter: pb_detail_id === latest_rev_pb_detail_id
total_subcontract        — Scheduled value
outstanding_amount       — Remaining to bill
invoice_amount           — Current period billing
stored_materials         — Stored materials billing
code                     — Lot identifier (for stone)
contract_ref             — Contract reference
```

### `/contracts`
```
committed_amount         — Customer-committed value
approved_amount          — Approved contract amount
contract_type            — 'Lot' for stone lots, 'Extra' for COs
job_number               — Parent job
reference                — Contract reference #
```

---

## Gotchas & Rules

### Cost Codes
- LAB lines → `activity_code` field (e.g., `07.20.01`)
- MAT/SUB lines → `item_code` field (e.g., `07.20.02`, `07.20.03`)
- Equipment → `tab: 'Other Costs'` with `expense_type: 'Equipment'` — NEVER use `tab: 'EQUIP'`
- T&M Labor: `activity_code: '17.00.01'` | T&M Sub: `activity_code: '17.00.04'`

### Dependency Chain for Job Creation
```
jobs_upsert → contract_upsert (needs job_id) → budget_details_upsert (needs contract)
```
Contract MUST exist BEFORE budget is attached.

### Progress Billing Dedup
ALWAYS filter `pb_detail_id === latest_rev_pb_detail_id` to avoid inflated amounts.

### PO Lifecycle
```
TEMPORARY → VALIDATED → EMAILED/PRINTED → LOCKED → CLOSED
```
Must LOCK before CLOSE.

### Stone Jobs
- Billing lives in `/ar_invoice_details`, NOT `/progress_billing_details`
- Lot contracts: filter `/contracts` with `contract_type: { $eq: 'Lot' }`
- Extra contracts (COs): filter with `contract_type: { $like: '%Extra%' }`
- Total contract value = SUM of all lot contracts OR `cost_projections.original_contract`

### HTTP Responses
- Always check `success` field — Plexxis returns HTTP 200 on failure
- HTTP 555 = Plexxis server error (wait and retry)

---

## All 111 Endpoints Available

### Project Management (25)
`/jobs` `/job_statuses` `/job_budget_vs_actual` `/job_budgeted_hours` `/budgets` `/budget_details` `/cost_projections` `/cost_projection_details` `/job_budget_transactions` `/job_cost_balances` `/contracts` `/contract_details` `/progress_billings` `/progress_billing_details` `/job_subsections` `/job_codes` `/job_pm_docs` `/job_document_requirements` `/divisions` `/cost_codes` `/contacts` `/bid_invitations` `/contact_types` `/contract_statuses` `/job_codes_setup`

### AR / Billing (8)
`/ar_invoices` `/ar_invoice_details` `/ar_payments` `/ar_payment_details` `/customers` `/customer_addresses` `/ar_progress_billings` `/job_reference_documents`

### AP / Purchasing (10)
`/ap_invoices` `/ap_bills` `/ap_bill_details` `/ap_payments` `/ap_payment_details` `/expense_types` `/vendors` `/vendor_addresses` `/pos` `/po_details`

### GL / Accounting (9)
`/branch_groups` `/branches` `/gl_accounts` `/gl_account_balances` `/gl_balance_by_fiscal_period` `/gl_transactions` `/gl_transactions_w_payroll` `/tax_codes` `/tax_rates`

### Payroll (25)
`/activity_codes` `/employees` `/employees_mb` `/employee_addresses` `/employee_confidential_info` `/employee_custom_info` `/employee_dd_info` `/employee_documents` `/employee_employment_history` `/employee_payroll_items` `/employee_payroll_setting_us` `/employee_payroll_settings` `/employee_pto_transactions` `/employee_rates` `/job_activity_codes` `/job_cpr_rates` `/labor_expense_logs` `/labor_time_logs` `/payroll_departments` `/payroll_items` `/time_card_details` `/time_card_payroll_details` `/time_card_payroll_items` `/time_cards` `/timecards`

### Equipment (7)
`/equipment` `/equipment_activity_codes` `/equipment_custom_info` `/equipment_daily_work_hours` `/equipment_logs` `/equipment_properties` `/equipment_rates`

### Inventory (11)
`/items` `/item_dimensions` `/item_dimension_packages` `/item_custom_info` `/item_properties` `/item_type_properties` `/inventory_levels` `/inventory_transactions` `/inv_signouts` `/inv_signout_details` `/job_special_pricing` `/vendor_item_pricing` `/purchase_orders`

### Other (6)
`/job_contacts` `/job_custom_info` `/reference_document_types` `/system_util` `/job_tax_settings` `/job_pm_doc_attachments` `/job_pm_doc_responses`

---

## Filter Syntax (Query Operators)
```javascript
// Exact match
{ job_number: { $eq: '125-030' } }

// Like (wildcard)
{ job_number: { $like: 'HHHR-%' } }

// Multiple filters
{ active_flag: { $eq: true }, job_status: { $eq: 'Green' } }
```

---

*Last updated: March 29, 2026*
*Source: `/home/user/JRE-Production-Board/plexxis.js` (1723 lines)*
