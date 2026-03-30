# FI Dashboard Fix: Add Expense Type Breakdown to Company-Level Financial Intelligence

## Context

The `/api/financial-intelligence` endpoint builds a company-wide report but lumps all costs into a single `cost_to_date` number per job. The per-job `/api/plexxis/job-financials/:jobNumber` endpoint already returns a `by_expense_type` breakdown with budget/actual/committed for each category (Equipment, Material, Labor, Sub-Contract, Overhead). We confirmed this live on Chipotle 125-030 — the data is clean and available.

The FI dashboard's `equipmentPct: 87.6` score is calculated but there are NO actual dollar totals for equipment, material, labor, or sub at the company level. This means the CEO dashboard and AI weekly rollup can't answer "how much are we spending on equipment across all jobs" or "what's our total material exposure."

## What To Fix

### 1. `financial_intelligence.js` — Add expense type rollup to `buildReport()`

During the job loop where BVA data is already being pulled, sum `by_expense_type` across all jobs:

```
Company-level totals needed:
- equipment_budget, equipment_actual, equipment_committed
- material_budget, material_actual, material_committed  
- labor_budget, labor_actual, labor_committed
- sub_budget, sub_actual, sub_committed
- overhead_budget, overhead_actual, overhead_committed
```

The per-job `getJobFinancialSummary()` already computes `by_expense_type` from BVA rows. But calling that for every job would be expensive. Instead, during the existing BVA loop in `buildReport()`, accumulate expense type totals directly from the BVA rows:

```javascript
// In the job processing loop, BVA rows are already available
// Group by expense_type and sum budget/actual/committed
const expenseType = (row.expense_type || 'Other').toLowerCase();
// Map to canonical categories: equipment, material, labor, sub-contract, overhead, other
```

**Important BVA gotcha:** Filter out `is_burden` rows (truthy check, not === 1, Oracle may return string). The burden rows are overhead allocations that would double-count costs.

### 2. Add to `metrics` response object

Add a new `costBreakdown` object to the metrics:

```javascript
metrics.costBreakdown = {
  equipment:  { budget: X, actual: Y, committed: Z, pctOfTotal: N },
  material:   { budget: X, actual: Y, committed: Z, pctOfTotal: N },
  labor:      { budget: X, actual: Y, committed: Z, pctOfTotal: N },
  sub:        { budget: X, actual: Y, committed: Z, pctOfTotal: N },
  overhead:   { budget: X, actual: Y, committed: Z, pctOfTotal: N },
  other:      { budget: X, actual: Y, committed: Z, pctOfTotal: N },
};
```

### 3. Add per-job expense breakdown to `jobs_report` rows

Each job row currently has: `job_number, job_name, pm, contract, billed_to_date, cost_to_date, cost_with_committed, backlog, net_position, monthly_billing, monthly_cost, monthly_net, status`

Add: `equipment_cost, material_cost, labor_cost, sub_cost` (actual only, to keep the payload light)

### 4. Frontend — `index.html` FI/CEO Dashboard section

Find the Financial Intelligence display section and add a cost breakdown panel. Simple horizontal bar chart or grid showing:

```
Equipment:  $XXX,XXX  (X.X% of total)  ████░░░░░░ budget vs actual bar
Material:   $X,XXX,XXX (XX.X% of total) █████████░ 
Labor:      $XXX,XXX  (X.X% of total)  ██████░░░░
Sub:        $X,XXX,XXX (XX.X% of total) ███░░░░░░░
```

Color coding: Green if actual < budget, Yellow if actual 90-100% of budget, Red if over budget.

### 5. AI Weekly Rollup Integration

In `routes/weekly-rollup.js`, include the cost breakdown in the AI prompt so the recap can say things like:
- "Material spend is $X.XM against $X.XM budget (XX% consumed)"  
- "Equipment costs are tracking X% over budget across 12 jobs"
- "Sub-contract commitments of $XXK remain uncommitted"

## Files To Modify

1. **`financial_intelligence.js`** — Add expense type accumulation to buildReport(), add costBreakdown to metrics, add per-job expense fields to jobs_report
2. **`index.html`** — Add cost breakdown display to FI/CEO dashboard section
3. **`routes/weekly-rollup.js`** — Include costBreakdown in AI prompt context

## Key Constraints

- BVA `is_burden` rows must be filtered with truthy check (`if (row.is_burden)` skip), NOT strict `=== 1` — Oracle ORDS may return boolean or string
- Material cost codes consistently end in `.02` (regex `/\.02$/`) — can use as backup identification
- expense_type values from Plexxis are mixed case: "Equipment", "Material", "Labor", "Sub-Contract", "Overhead" — normalize to lowercase for grouping
- The FI endpoint has a 15-minute cache (`_fiCache` in server.js) — no cache changes needed, just flows through
- Don't break the existing `equipmentPct` score calculation — that uses a different methodology and should stay as-is

## Verified Data (from live console test on 125-030 Chipotle)

```json
{
  "Equipment": { "budget": 4850, "actual": 1528.53, "committed": 0 },
  "Material":  { "budget": 64854.44, "actual": 53584.4, "committed": 30737.61 },
  "Overhead":  { "budget": 0, "actual": 0, "committed": 0 },
  "Labor":     { "budget": 5990.4, "actual": 2506.74, "committed": 0 },
  "Sub-Contract": { "budget": 48535, "actual": 3842.5, "committed": 0 }
}
```

Read the current production files before making changes. Ask me to upload them if they're not in the project.
