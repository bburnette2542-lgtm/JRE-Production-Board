# Live P&L Engine — Plexxis GL Integration

## Context

We just pulled JRE's full 2025 P&L directly from Plexxis SQL Developer Web. The data is clean and complete — 174 active GL accounts, 100 P&L accounts, 978 monthly balance rows. This replaces any hardcoded financial data on the board with live numbers from the general ledger.

The Plexxis DataVerse API already exposes these endpoints (already wired in plexxis.js):
- `getGLAccounts()` → `/gl_accounts` — full chart of accounts
- `getGLBalanceByFiscalPeriod()` → `/gl_balance_by_fiscal_period` — monthly balances per account

## What To Build

### 1. New API Route: `/api/pl-report`

Fetches GL balance data from Plexxis, filters to P&L accounts, and returns a structured P&L report.

```javascript
// GET /api/pl-report?year=2025&month=12
// Optional: year (default current), month (default current, 1-12 for YTD through that month)

// Logic:
// 1. Fetch all GL balances for the requested fiscal year
//    const balances = await plexxis.getGLBalanceByFiscalPeriod();
//    Filter: fiscal_year === requestedYear
//
// 2. Filter to P&L accounts only (is_profit_loss_account === 1)
//    IMPORTANT: This field may come as 1, "1", or true — use truthy check
//
// 3. Skip fiscal_period 13 (year-end adjustments) unless specifically requested
//
// 4. Sum PERIOD_DEBIT_BALANCE per account for periods 1 through requested month
//    Revenue accounts have NEGATIVE debit balances (credits)
//    Expense accounts have POSITIVE debit balances
//
// 5. Structure into categories (see P&L Structure below)
```

### 2. P&L Structure

Based on the actual chart of accounts, here's how to categorize:

```javascript
const PL_STRUCTURE = {
  revenue: {
    label: 'Revenue',
    accounts: {
      '4000': 'Contract Revenue',
      '4001': 'Over/Under Billings',
      '4005': 'Interest Income',
    }
  },
  cogs: {
    label: 'Cost of Goods Sold',
    subcategories: {
      materials: {
        label: 'Materials & Purchases',
        accounts: ['5400', '5475', '5455', '5457', '5460']
        // 5400 = Materials/purchases ($5.19M)
        // 5475 = Small Tools/Equipment
        // 5455 = Blueprints
        // 5457 = Discounts Earned (negative — reduces COGS)
        // 5460 = Safety Expense
      },
      labor: {
        label: 'Field Labor',
        accounts: ['5300', '5300.1', '5300.2', '5300.3', '5300.4', '5300.5', '5300.6', '5301.1']
        // 5300 = Labor ($852K)
        // 5300.1 = Non-Exempt Payroll Taxes
        // 5300.3 = Non-Exempt Workers Comp
        // 5301.1 = Labor-Delivery
      },
      subcontractor: {
        label: 'Subcontractor',
        accounts: ['5500']
        // 5500 = Subcontractor ($7.14M)
      },
      equipment: {
        label: 'Equipment',
        accounts: ['5200', '5200.1', '5200.2']
        // 5200 = Equipment Rental ($1.58M)
      },
      vehicle: {
        label: 'Vehicle Costs',
        accounts: ['5600.2', '5600.3', '5600.4', '5600.5']
        // Gas, Lease, Maintenance, Monitoring
      },
      other_direct: {
        label: 'Other Direct Costs',
        accounts: ['5450']
        // 5450 = Other Costs
      }
    }
  },
  overhead: {
    label: 'General & Administrative',
    subcategories: {
      salaries: {
        label: 'Salaries & Wages',
        accounts: ['6900', '6901', '6905', '6910', '6915', '6920', '6925', '6930', '6935', '6950', '6100']
        // 6920 = Officer ($274K)
        // 6925 = PM ($622K)
        // 6915 = Estimating ($201K)
        // 6910 = Administrative ($90K)
        // 6950 = Payroll Taxes
        // 6100 = Bonus ($152K)
      },
      benefits: {
        label: 'Employee Benefits',
        accounts: ['6300', '6300.1', '6300.2', '6300.3', '6690']
        // 6300.2 = Group Health ($173K)
        // 6300.3 = Retirement ($32K)
      },
      insurance: {
        label: 'Insurance',
        accounts: ['6400', '6405', '6410', '6415', '6420']
        // 6405 = Liability/Pollution ($367K)
        // 6410 = Package ($86K)
      },
      occupancy: {
        label: 'Rent & Occupancy',
        accounts: ['6850', '6658', '6659', '6653', '6655', '6660', '6975', '6645']
        // 6850 = Rent ($155K)
        // 6645 = Office Repairs
      },
      office: {
        label: 'Office & Technology',
        accounts: ['6610', '6615', '6620', '6625', '6650', '6651', '6652', '6654']
        // 6620 = Software ($60K)
        // 6610 = Cell Phone ($38K)
      },
      professional: {
        label: 'Professional Fees',
        accounts: ['6825', '6825.1', '6825.2', '6825.3']
        // 6825.1 = Accounting ($31K)
      },
      marketing: {
        label: 'Marketing & Entertainment',
        accounts: ['6500', '6500.1', '6525', '6530', '6531', '6535']
        // 6535 = Travel ($102K)
      },
      vehicle_overhead: {
        label: 'Vehicle (Overhead)',
        accounts: ['6976', '6977', '6985']
        // 6976 = Vehicle Allowance ($88K)
      },
      taxes: {
        label: 'Taxes & Licenses',
        accounts: ['6955', '6960', '6970', '6980']
      },
      banking: {
        label: 'Banking & Processing',
        accounts: ['2202', '6005', '6010', '6050', '6060']
        // 6060 = ACH Processing ($27K)
      },
      depreciation: {
        label: 'Depreciation & Amortization',
        accounts: ['6200', '6000']
        // 6200 = Depreciation ($215K)
      },
      other_overhead: {
        label: 'Other G&A',
        accounts: ['6125', '6250', '6025', '6656', '6657', '6800', '6875', '6990']
      }
    }
  },
  other: {
    label: 'Other Income/Expense',
    accounts: {
      '7000': 'Miscellaneous Income',
      '7050': 'Gain/Loss on Asset Disposal',
      '8000': 'Interest Expense',
      '8050': 'Penalties',
    }
  }
};
```

### 3. API Response Shape

```javascript
{
  meta: {
    fiscal_year: 2025,
    through_period: 12,  // YTD through December
    generated_at: '2026-03-30T...',
    account_count: 80,   // accounts with non-zero balances
  },
  summary: {
    total_revenue: 20058823.13,
    total_cogs: 15183046.35,
    gross_profit: 4875776.78,
    gross_margin_pct: 24.3,
    total_overhead: 3927065.24,
    operating_income: 948711.54,
    other_net: -36818.08 + (-4406.31) + 56381.66,  // net other income/expense
    net_income: 911939.81,
    net_margin_pct: 4.5,
  },
  // Monthly trend for charting (periods 1-12)
  monthly: [
    { period: 1, month: 'Jan', revenue: X, cogs: X, gross_profit: X, overhead: X, net: X },
    { period: 2, month: 'Feb', ... },
    // ... through period 12
  ],
  // Detailed breakdown
  revenue: {
    total: -20058823.13,  // raw (negative = credit)
    lines: [
      { account: '4000', name: 'Contract Revenue', amount: 20869202.70, monthly: [m1, m2, ...] },
      { account: '4001', name: 'Over/Under Billings', amount: -849487.98, monthly: [...] },
      { account: '4005', name: 'Interest Income', amount: 39108.41, monthly: [...] },
    ]
  },
  cogs: {
    total: 15183046.35,
    subcategories: {
      materials: { total: 5231619.49, lines: [...] },
      labor: { total: 1043891.64, lines: [...] },
      subcontractor: { total: 7135059.23, lines: [...] },
      equipment: { total: 1583132.08, lines: [...] },
      vehicle: { total: 371793.66, lines: [...] },
    }
  },
  overhead: {
    total: 3927065.24,
    subcategories: {
      salaries: { total: X, lines: [...] },
      // ... etc
    }
  }
}
```

### 4. Frontend — P&L Dashboard Tab or Panel

Add to `index.html` as a new tab or section accessible from the CEO/FI dashboard. Key elements:

**Summary Bar** (top):
- Revenue | COGS | Gross Margin % | Overhead | Net Income
- Color: Green if net margin > 5%, Yellow 2-5%, Red < 2%

**Monthly Trend Chart** (recharts or inline):
- Revenue bars + Net Income line overlay
- 12-month view, current month highlighted
- Show seasonality clearly

**P&L Waterfall** (visual):
- Revenue → COGS → Gross Profit → Overhead → Net Income
- Each COGS and Overhead subcategory as a step

**Detailed Breakdown** (expandable):
- Click on "Materials" to see account 5400 monthly trend
- Click on "Salaries" to see each salary category
- Drillable from category → subcategory → account → monthly

**Key Ratios Panel**:
- Gross Margin: 24.3% (Revenue - COGS / Revenue)
- Sub/Revenue Ratio: 35.6% (target <30%)
- Equipment/Revenue: 7.9%
- Material/Revenue: 25.9%
- Overhead/Revenue: 19.6%
- Net Margin: 4.5%

### 5. Year-over-Year Comparison

The API already supports fetching any fiscal year. Add a comparison mode:
- Side-by-side 2024 vs 2025 (or any two years)
- Delta column showing $ change and % change
- Highlight accounts with >20% variance

### 6. Integration with AI Weekly Rollup

In the weekly rollup prompt context, include P&L summary:

```
P&L YTD (through ${month}):
- Revenue: $${revenue} (${monthlyTrend} vs last month)
- Gross Margin: ${gmPct}% (${aboveBelow} target of 25%)
- Net Income: $${netIncome} (${netMarginPct}% margin)
- Material spend: $${materials} (${matPct}% of revenue)
- Sub spend: $${subs} (${subPct}% of revenue — ${subWarning})
- Largest overhead: ${topOverhead} at $${amount}
```

## Verified 2025 Numbers (from live SQL query March 30, 2026)

```
Revenue:         $20,058,823
  Contract:      $20,869,203
  Over/Under:      ($849,488)
  Interest:          $39,108

COGS:            $15,183,046
  Materials:      $5,192,093
  Subcontractor:  $7,135,059
  Equipment:      $1,583,132
  Field Labor:    $1,043,892
  Vehicle:          $371,794

Gross Profit:     $4,875,777  (24.3%)

Overhead:         $3,927,065
  Salaries/Wages: $1,716,971
  Insurance:        $459,621
  Depreciation:     $215,377
  Benefits:         $239,519
  Rent/Occupancy:   $237,698

Net Income:         $911,940  (4.5%)
```

## Files To Modify

1. **server.js** (or new `routes/pl-report.js`) — New `/api/pl-report` endpoint
2. **plexxis.js** — Already has `getGLBalanceByFiscalPeriod()` and `getGLAccounts()` — no changes needed
3. **index.html** — P&L dashboard UI (new tab or panel in CEO dashboard area)
4. **routes/weekly-rollup.js** — Include P&L summary in AI prompt

## Key Constraints

- `is_profit_loss_account` may return as 1, "1", or true from ORDS — use truthy check
- Revenue accounts show as NEGATIVE debit balances (because they're credits). Flip sign for display.
- Expense/COGS accounts show as POSITIVE debit balances. Display as-is.
- `PERIOD_DEBIT_BALANCE` = activity for that specific month only
- `DEBIT_BALANCE` = cumulative YTD through that period
- Fiscal period 13 = year-end adjusting entries — exclude from monthly view, include in annual total
- Cache the GL data with the same 15-minute TTL as other Plexxis calls
- The GL balance endpoint returns ALL accounts (BS + P&L) — filter client-side or via the is_profit_loss flag
- Account numbers are strings, not integers (e.g. "5300.1", "6825.2")

## Account Type Reference

From the chart of accounts export:
- **Cost of Goods Sold** (22 accounts) — 5xxx series, direct job costs
- **Expense** (70 accounts) — 6xxx series, G&A overhead
- **Income** (3 accounts) — 4xxx series, revenue
- **Other Income** (3 accounts) — 7xxx series
- **Other Expense** (2 accounts) — 8xxx series

Read the current production files before making changes. Ask me to upload them if they're not in the project.
