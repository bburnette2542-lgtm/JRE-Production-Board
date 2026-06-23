# Job Setup & Plexxis Wiring

How the production board wires up job creation and links it to Plexxis, plus
the separate path it uses for residential stone jobs.

## 1. Standard job setup + Plexxis link

The main entry point is **`POST /api/plexxis/create-job`** (`routes/plexxis-jobs.js:66`).
The flow is a strict sequence:

1. **Job number generation** — the board division picks a single-digit prefix
   from `DIVISION_PREFIX` (`plexxis-jobs.js:7`), then `getNextJobNumber(prefix, isTM)`
   (`plexxis.js:1742`) builds `{prefix}{YY}-{seq}`, e.g. `626-001`. It does this by
   querying Plexxis `/jobs` for everything matching `{base}-%` and incrementing the
   max trailing sequence — so numbers are sourced from Plexxis, not the local DB.

2. **Branch lookup** — pulls `getBranches()` dynamically and uses the first branch
   rather than hardcoding (`plexxis-jobs.js:98`).

3. **`jobs_upsert`** (`plexxis-jobs.js:103`) — pushes `job_number`, `job_name`,
   `job_type`, `branch_name`, **`customer_code`** (the Plexxis customer *CODE*, not
   display name), `project_manager`, address, dates, and contract/estimate value.

4. **Verify** — `isUpsertSuccess()` (`plexxis.js:1837`) checks success (Plexxis
   returns `success` as a *string* `"true"/"false"` and wraps batches in arrays, so
   this helper normalizes it), then `getJobByNumber()` re-reads the job to confirm it
   actually landed before proceeding.

5. **Budget header** — `budget_upsert` creates a "Contract Budget" header and keeps
   the `budget_id`. Detail lines are intentionally NOT pushed here
   (`plexxis-jobs.js:140`).

6. **Local board job** — `stmts.createJob.run(...)` writes the job to SQLite with
   `job_number` and `material_path`, then `initGenesisSteps()` seeds the workflow.

### Where the full dependency chain runs

The `jobs_upsert → contract_upsert → budget_details_upsert` chain is completed by the
**Genesis push** (`routes/genesis.js:~980–1281`), not the create-job route. Genesis:

- Resolves the Plexxis `job_id`, **auto-creates the customer** if it doesn't exist
  (`customersUpsert`, `genesis.js:990`), then `contractUpsert` (FIXED_PRICE),
  `jobAttachMainContract`, and `contractChangeStatus` to ACTIVE.
- Reuses the stored `budget_id` (never duplicates), then pushes **real worksheet
  lines** via `budget_details_upsert` — MAT lines get `item_code` + `dimension_code`
  from a live inventory lookup, SUB/LAB get qty+unit_cost, and unmatched items fall
  back to the `Other Costs` tab.
- Has **self-healing**: if every line fails on a stale `budget_id`, it creates a fresh
  budget and retries (`genesis.js:1240`).

## 2. Residential stone jobs

Stone runs on its own path, distinct from commercial:

- **Numbering & tagging** — division `Stone` → prefix `6` → `626-XXX`. Any
  `Residential` job (or Stone division in the UI) is flagged
  `material_path: 'residential_stone'`
  (`plexxis-jobs.js:163`, `public/index.html:12469`).

- **Lot intake from builder POs** (`routes/lot-intake.js`):
  1. `POST /api/lot-intake/parse` uploads a builder PO PDF and uses Claude to extract
     builder, lot #, address, neighborhood, scope, and PO amount (`lot-intake.js:19`).
  2. It matches the neighborhood to a parent in `stone_neighborhoods` and suggests the
     next `626-XXX` number (`lot-intake.js:48`, `61`).
  3. `POST /api/lot-intake/confirm` creates the job as a **child of the neighborhood**
     (`parent_id`), division `Stone`, `material_path: 'residential_stone'`, and
     optionally `jobsUpsert` to Plexxis (`lot-intake.js:116`, `158`).

- **Cost code** — the Rosetta map scopes Stone to `04.72` (`plexxis.js:1794`).

### Summary

Commercial jobs go through `create-job` (number → branch → `jobs_upsert` → verify →
budget header) with the contract/budget-detail chain finished by Genesis. Residential
stone instead flows through the lot-intake PO parser into neighborhood-parented
`626-XXX` child jobs.
