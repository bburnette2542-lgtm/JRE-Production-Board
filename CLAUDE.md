# CLAUDE.md — JRE Production Board

## Self-Improvement Loop
- After ANY correction from the user: note the pattern so the same mistake isn't repeated
- **POs are grouped by VENDOR, not manufacturer.** Do not change this. The "Generate POs" button groups by vendor. Manufacturer is a separate concept used by Sky for truck orders.
- **Manufacturer vs Vendor distinction:** POs = vendor (Sky Building Supply). Submittals = manufacturer (Masterwall, Provia). Sky ordering dashboard = manufacturer (Erin orders from manufacturers). Never conflate these.
- Spreadsheet formula knowledge is accumulated incrementally — never assume calc logic, always confirm against the actual Excel modules (EPS, Masonry, Siding)
- When a pricing engine stub gets real formulas, document the source cells/ranges so future changes can be traced back

## Verification Before Done
- Never mark a pricing calc task complete until it produces real numbers that match the spreadsheet
- Calc stubs are stubs until verified — label them clearly, don't pretend they work
- Before calling any pricing feature "done": run it with sample takeoff inputs and confirm the output shape and values make sense
- Ask: "Would this pass a PM's review against the actual Excel pricing module?"

## DataVerse Documentation (READ BEFORE ANY PLEXXIS WORK)
- `docs/(040326) NEXT_SESSION_PROMPT_V2.md` — Session build priorities, stack context, and critical API rules
- `docs/JRE_DataVerse_Reference_Prompt.md` — Complete endpoint reference with field lists, gotchas, and endpoint map
- `docs/JRE_DataVerse_Master_Reference.md` — Full 755-line audit: endpoint map, POST function schemas, data relationships, division master, and Sky cutover blockers

Before writing any new Plexxis API call, check these references first — the endpoint, field names, filter syntax, and gotchas are already documented. Do not guess at endpoint names or field names.

## Plexxis API Rules (CRITICAL — read docs/Plexxis-Process-Logic-Reference.md for full detail)

### Cost Codes
- LAB lines → `activity_code` field (e.g., `07.20.01`)
- MAT/SUB lines → `item_code` field (e.g., `07.20.02`, `07.20.03`)
- Equipment → `tab: 'Other Costs'` with `expense_type: 'Equipment'` — NEVER use `tab: 'EQUIP'` (invalid)
- T&M Labor: `activity_code: '17.00.01'` | T&M Sub: `activity_code: '17.00.04'`

### Job Creation
- `customer` field requires Plexxis customer CODE (e.g., `ACKERMAN`), NOT display name
- `project_manager` requires exact Plexxis internal username, NOT display name
- `branch` must match an existing Plexxis branch name (use "JRE" as default)
- T&M job numbers: `526-XXX` format (no T flag)

### Dependency Chain
`jobs_upsert` → `contract_upsert` (needs job_id) → `budget_details_upsert` (needs contract)
- Contract must exist BEFORE budget is attached
- Always check `success` field in ALL Plexxis responses (HTTP 200 on failure)

### Progress Billing Dedup
- ALWAYS filter `pb_detail_id === latest_rev_pb_detail_id` to avoid inflated amounts

### PO Lifecycle
TEMPORARY → VALIDATED → EMAILED/PRINTED → LOCKED → CLOSED (must lock before close)

### Frontend Constraints
- No optional chaining `?.` in nested JSX onClick async arrows — use ternaries
- All API routes must be defined BEFORE `app.get('*')` catch-all in server.js
