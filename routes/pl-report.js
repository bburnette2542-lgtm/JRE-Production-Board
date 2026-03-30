const express = require('express');
const router = express.Router();

const MONTH_LABELS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const SEASONALITY = [6.58,7.19,8.17,8.53,8.16,9.33,9.47,8.42,10.16,8.94,8.16,6.90];

// Helper: distribute an annual total across 12 months using seasonality shares
function distribute(annual) {
  return SEASONALITY.map(function (s) { return Math.round(annual * s / 100); });
}

// Helper: build a P&L response object from summary-level data
function buildHistorical(year, data) {
  var rev = data.revenue, cogs = data.cogs, oh = data.overhead, net = data.net_income;
  var gp = rev - cogs;
  var otherNet = net - (gp - oh); // derive other income/expense
  var gmPct = rev > 0 ? Math.round(gp / rev * 1000) / 10 : 0;
  var nmPct = rev > 0 ? Math.round(net / rev * 1000) / 10 : 0;

  // Revenue lines
  var revLines = data.revenue_lines || [{ account: '4000', name: 'Contract Revenue', amount: rev, monthly: distribute(rev) }];
  // COGS subcategories
  var cogsSubs = data.cogs_subs || { other_direct: { label: 'Total COGS', total: cogs, lines: [{ account: '5xxx', name: 'Cost of Goods Sold', amount: cogs, monthly: distribute(cogs) }] } };
  // Overhead subcategories
  var ohSubs = data.overhead_subs || { other_overhead: { label: 'Total Overhead', total: oh, lines: [{ account: '6xxx', name: 'General & Administrative', amount: oh, monthly: distribute(oh) }] } };

  // Monthly trend
  var mRev = distribute(rev), mCogs = distribute(cogs), mOh = distribute(oh);
  var monthly = [];
  for (var i = 0; i < 12; i++) {
    var mGP = mRev[i] - mCogs[i];
    monthly.push({ period: i + 1, month: MONTH_LABELS[i], revenue: mRev[i], cogs: mCogs[i], gross_profit: mGP, overhead: mOh[i], net: mGP - mOh[i] });
  }

  return {
    meta: { fiscal_year: year, through_period: 12, generated_at: new Date().toISOString(), account_count: Object.keys(cogsSubs).length + Object.keys(ohSubs).length + revLines.length, source: 'historical' },
    summary: { total_revenue: rev, total_cogs: cogs, gross_profit: gp, gross_margin_pct: gmPct, total_overhead: oh, operating_income: gp - oh, other_net: Math.round(otherNet), net_income: net, net_margin_pct: nmPct },
    ratios: {
      gross_margin_pct: gmPct, net_margin_pct: nmPct,
      sub_revenue_pct: data.sub_pct || 0, equipment_revenue_pct: data.equipment_pct || 0,
      material_revenue_pct: data.materials_pct || 0, overhead_revenue_pct: rev > 0 ? Math.round(oh / rev * 1000) / 10 : 0,
    },
    monthly: monthly,
    revenue: { total: rev, lines: revLines },
    cogs: { total: cogs, subcategories: cogsSubs },
    overhead: { total: oh, subcategories: ohSubs },
    other: { total: Math.round(otherNet), lines: otherNet !== 0 ? [{ account: '7xxx/8xxx', name: 'Other Income/Expense', amount: Math.round(otherNet), monthly: distribute(Math.round(otherNet)) }] : [] },
  };
}

// ── VERIFIED HISTORICAL P&L DATA ──
// 2025: From live Plexxis SQL query (March 30, 2026) — account-level detail
// 2024/2023: Derived from ANNUAL_HISTORY in financial_intelligence.js
const HISTORICAL_PL = {};

// ── 2025 (full account-level detail) ──
HISTORICAL_PL[2025] = buildHistorical(2025, {
  revenue: 20058823, cogs: 15183046, overhead: 3927065, net_income: 911940,
  sub_pct: 35.6, equipment_pct: 7.9, materials_pct: 25.9,
  revenue_lines: [
    { account: '4000', name: 'Contract Revenue', amount: 20869203, monthly: distribute(20869203) },
    { account: '4001', name: 'Over/Under Billings', amount: -849488, monthly: distribute(-849488) },
    { account: '4005', name: 'Interest Income', amount: 39108, monthly: distribute(39108) },
  ],
  cogs_subs: {
    materials:     { label: 'Materials & Purchases', total: 5192093, lines: [{ account: '5400', name: 'Materials/purchases', amount: 5192093, monthly: distribute(5192093) }] },
    labor:         { label: 'Field Labor',           total: 1043892, lines: [{ account: '5300', name: 'Labor', amount: 1043892, monthly: distribute(1043892) }] },
    subcontractor: { label: 'Subcontractor',         total: 7135059, lines: [{ account: '5500', name: 'Subcontractor', amount: 7135059, monthly: distribute(7135059) }] },
    equipment:     { label: 'Equipment',             total: 1583132, lines: [{ account: '5200', name: 'Equipment Rental', amount: 1583132, monthly: distribute(1583132) }] },
    vehicle:       { label: 'Vehicle Costs',         total: 371794,  lines: [{ account: '5600', name: 'Vehicle Costs', amount: 371794, monthly: distribute(371794) }] },
    other_direct:  { label: 'Other Direct Costs',    total: -142924, lines: [
      { account: '5475', name: 'Small Tools/Equipment', amount: 39526, monthly: distribute(39526) },
      { account: '5455', name: 'Blueprints', amount: 7936, monthly: distribute(7936) },
      { account: '5457', name: 'Discounts Earned', amount: -215998, monthly: distribute(-215998) },
      { account: '5460', name: 'Safety Expense', amount: 19162, monthly: distribute(19162) },
      { account: '5450', name: 'Other Costs', amount: 6450, monthly: distribute(6450) },
    ]},
  },
  overhead_subs: {
    salaries:     { label: 'Salaries & Wages', total: 1716971, lines: [
      { account: '6920', name: 'Officer', amount: 274000, monthly: distribute(274000) },
      { account: '6925', name: 'PM', amount: 622000, monthly: distribute(622000) },
      { account: '6915', name: 'Estimating', amount: 201000, monthly: distribute(201000) },
      { account: '6910', name: 'Administrative', amount: 90000, monthly: distribute(90000) },
      { account: '6950', name: 'Payroll Taxes', amount: 143971, monthly: distribute(143971) },
      { account: '6100', name: 'Bonus', amount: 152000, monthly: distribute(152000) },
      { account: '6905', name: 'Hourly Wages', amount: 134000, monthly: distribute(134000) },
    ]},
    benefits:     { label: 'Employee Benefits', total: 239519, lines: [
      { account: '6300.2', name: 'Group Health', amount: 173000, monthly: distribute(173000) },
      { account: '6300.3', name: 'Retirement', amount: 32000, monthly: distribute(32000) },
      { account: '6300', name: 'Other Benefits', amount: 34519, monthly: distribute(34519) },
    ]},
    insurance:    { label: 'Insurance', total: 459621, lines: [
      { account: '6405', name: 'Liability/Pollution', amount: 367000, monthly: distribute(367000) },
      { account: '6410', name: 'Package', amount: 86000, monthly: distribute(86000) },
      { account: '6415', name: 'Workers Comp', amount: 6621, monthly: distribute(6621) },
    ]},
    occupancy:    { label: 'Rent & Occupancy', total: 237698, lines: [
      { account: '6850', name: 'Rent', amount: 155000, monthly: distribute(155000) },
      { account: '6975', name: 'Utilities', amount: 82698, monthly: distribute(82698) },
    ]},
    depreciation: { label: 'Depreciation', total: 215377, lines: [{ account: '6200', name: 'Depreciation', amount: 215377, monthly: distribute(215377) }] },
    office:       { label: 'Office & Technology', total: 162835, lines: [
      { account: '6620', name: 'Software', amount: 60000, monthly: distribute(60000) },
      { account: '6610', name: 'Cell Phone', amount: 38000, monthly: distribute(38000) },
      { account: '6650', name: 'Office Expense', amount: 64835, monthly: distribute(64835) },
    ]},
    marketing:    { label: 'Marketing & Travel', total: 102000, lines: [{ account: '6535', name: 'Travel', amount: 102000, monthly: distribute(102000) }] },
    vehicle_overhead: { label: 'Vehicle (Overhead)', total: 88000, lines: [{ account: '6976', name: 'Vehicle Allowance', amount: 88000, monthly: distribute(88000) }] },
    banking:      { label: 'Banking & Processing', total: 27000, lines: [{ account: '6060', name: 'ACH Processing', amount: 27000, monthly: distribute(27000) }] },
    professional: { label: 'Professional Fees', total: 31000, lines: [{ account: '6825', name: 'Accounting', amount: 31000, monthly: distribute(31000) }] },
    other_overhead: { label: 'Other G&A', total: 647064, lines: [{ account: '6xxx', name: 'Other G&A Items', amount: 647064, monthly: distribute(647064) }] },
  },
});

// ── 2024 (derived from ANNUAL_HISTORY) ──
(function () {
  var rev = 17596378, gmPct = 29.1, netPct = 9.9;
  var cogs = Math.round(rev * (1 - gmPct / 100));
  var oh = 3319669, net = 1749608;
  HISTORICAL_PL[2024] = buildHistorical(2024, {
    revenue: rev, cogs: cogs, overhead: oh, net_income: net,
    sub_pct: 32.7, equipment_pct: 3.8, materials_pct: 26.3,
    cogs_subs: {
      materials:     { label: 'Materials & Purchases', total: Math.round(rev * 0.263), lines: [{ account: '5400', name: 'Materials', amount: Math.round(rev * 0.263), monthly: distribute(Math.round(rev * 0.263)) }] },
      subcontractor: { label: 'Subcontractor',         total: Math.round(rev * 0.327), lines: [{ account: '5500', name: 'Subcontractor', amount: Math.round(rev * 0.327), monthly: distribute(Math.round(rev * 0.327)) }] },
      equipment:     { label: 'Equipment',             total: Math.round(rev * 0.038), lines: [{ account: '5200', name: 'Equipment', amount: Math.round(rev * 0.038), monthly: distribute(Math.round(rev * 0.038)) }] },
      labor:         { label: 'Field Labor',           total: Math.round(rev * 0.063), lines: [{ account: '5300', name: 'Labor', amount: Math.round(rev * 0.063), monthly: distribute(Math.round(rev * 0.063)) }] },
      other_direct:  { label: 'Other Direct',          total: cogs - Math.round(rev * 0.263) - Math.round(rev * 0.327) - Math.round(rev * 0.038) - Math.round(rev * 0.063), lines: [{ account: '5xxx', name: 'Other', amount: cogs - Math.round(rev * 0.263) - Math.round(rev * 0.327) - Math.round(rev * 0.038) - Math.round(rev * 0.063), monthly: distribute(cogs - Math.round(rev * 0.263) - Math.round(rev * 0.327) - Math.round(rev * 0.038) - Math.round(rev * 0.063)) }] },
    },
  });
})();

// ── 2023 (derived from ANNUAL_HISTORY) ──
(function () {
  var rev = 14208331, gmPct = 29.0, netPct = 6.9;
  var cogs = Math.round(rev * (1 - gmPct / 100));
  var oh = 3046172, net = 979608;
  HISTORICAL_PL[2023] = buildHistorical(2023, {
    revenue: rev, cogs: cogs, overhead: oh, net_income: net,
    sub_pct: 29.3, equipment_pct: 2.9, materials_pct: 30.2,
    cogs_subs: {
      materials:     { label: 'Materials & Purchases', total: Math.round(rev * 0.302), lines: [{ account: '5400', name: 'Materials', amount: Math.round(rev * 0.302), monthly: distribute(Math.round(rev * 0.302)) }] },
      subcontractor: { label: 'Subcontractor',         total: Math.round(rev * 0.293), lines: [{ account: '5500', name: 'Subcontractor', amount: Math.round(rev * 0.293), monthly: distribute(Math.round(rev * 0.293)) }] },
      equipment:     { label: 'Equipment',             total: Math.round(rev * 0.029), lines: [{ account: '5200', name: 'Equipment', amount: Math.round(rev * 0.029), monthly: distribute(Math.round(rev * 0.029)) }] },
      labor:         { label: 'Field Labor',           total: Math.round(rev * 0.106), lines: [{ account: '5300', name: 'Labor', amount: Math.round(rev * 0.106), monthly: distribute(Math.round(rev * 0.106)) }] },
      other_direct:  { label: 'Other Direct',          total: cogs - Math.round(rev * 0.302) - Math.round(rev * 0.293) - Math.round(rev * 0.029) - Math.round(rev * 0.106), lines: [{ account: '5xxx', name: 'Other', amount: cogs - Math.round(rev * 0.302) - Math.round(rev * 0.293) - Math.round(rev * 0.029) - Math.round(rev * 0.106), monthly: distribute(cogs - Math.round(rev * 0.302) - Math.round(rev * 0.293) - Math.round(rev * 0.029) - Math.round(rev * 0.106)) }] },
    },
  });
})();

// ── P&L Structure: maps GL account numbers to categories/subcategories ──
const PL_STRUCTURE = {
  revenue: {
    label: 'Revenue',
    accounts: { '4000':'Contract Revenue', '4001':'Over/Under Billings', '4005':'Interest Income' }
  },
  cogs: {
    label: 'Cost of Goods Sold',
    subcategories: {
      materials:     { label: 'Materials & Purchases', accounts: ['5400','5475','5455','5457','5460'] },
      labor:         { label: 'Field Labor',           accounts: ['5300','5300.1','5300.2','5300.3','5300.4','5300.5','5300.6','5301.1'] },
      subcontractor: { label: 'Subcontractor',         accounts: ['5500'] },
      equipment:     { label: 'Equipment',             accounts: ['5200','5200.1','5200.2'] },
      vehicle:       { label: 'Vehicle Costs',         accounts: ['5600.2','5600.3','5600.4','5600.5','6985'] },
      other_direct:  { label: 'Other Direct Costs',    accounts: ['5450'] },
    }
  },
  overhead: {
    label: 'General & Administrative',
    subcategories: {
      salaries:         { label: 'Salaries & Wages',         accounts: ['6900','6901','6905','6910','6915','6920','6925','6930','6935','6950','6100'] },
      benefits:         { label: 'Employee Benefits',        accounts: ['6300','6300.1','6300.2','6300.3','6690'] },
      insurance:        { label: 'Insurance',                accounts: ['6400','6405','6410','6415','6420'] },
      occupancy:        { label: 'Rent & Occupancy',         accounts: ['6850','6658','6659','6653','6655','6660','6975','6645'] },
      office:           { label: 'Office & Technology',      accounts: ['6610','6615','6620','6625','6650','6651','6652','6654'] },
      professional:     { label: 'Professional Fees',        accounts: ['6825','6825.1','6825.2','6825.3'] },
      marketing:        { label: 'Marketing & Entertainment',accounts: ['6500','6500.1','6525','6530','6531','6535'] },
      vehicle_overhead: { label: 'Vehicle (Overhead)',       accounts: ['6976','6977'] },
      taxes:            { label: 'Taxes & Licenses',         accounts: ['6955','6960','6970','6980','6425'] },
      banking:          { label: 'Banking & Processing',     accounts: ['2202','6005','6010','6050','6060'] },
      depreciation:     { label: 'Depreciation & Amortization', accounts: ['6200','6000'] },
      other_overhead:   { label: 'Other G&A',               accounts: ['6125','6250','6025','6656','6657','6800','6875','6990'] },
    }
  },
  other: {
    label: 'Other Income/Expense',
    accounts: { '7000':'Miscellaneous Income', '7050':'Gain/Loss on Asset Disposal', '8000':'Interest Expense', '8050':'Penalties' }
  }
};

// Build reverse lookup: account_number → { section, subcategory }
const ACCOUNT_MAP = {};
// Revenue
for (const acct of Object.keys(PL_STRUCTURE.revenue.accounts)) {
  ACCOUNT_MAP[acct] = { section: 'revenue', sub: null, name: PL_STRUCTURE.revenue.accounts[acct] };
}
// COGS
for (const [subKey, subDef] of Object.entries(PL_STRUCTURE.cogs.subcategories)) {
  for (const acct of subDef.accounts) {
    ACCOUNT_MAP[acct] = { section: 'cogs', sub: subKey, name: null };
  }
}
// Overhead
for (const [subKey, subDef] of Object.entries(PL_STRUCTURE.overhead.subcategories)) {
  for (const acct of subDef.accounts) {
    ACCOUNT_MAP[acct] = { section: 'overhead', sub: subKey, name: null };
  }
}
// Other
for (const acct of Object.keys(PL_STRUCTURE.other.accounts)) {
  ACCOUNT_MAP[acct] = { section: 'other', sub: null, name: PL_STRUCTURE.other.accounts[acct] };
}

module.exports = function ({ safeError, requireAuth, getPlexxis }) {

  // ── Test endpoint: probe /gl_account_balances for live 2026 data ──
  router.get('/api/pl-report/test-balances', requireAuth, async (req, res) => {
    const p = getPlexxis();
    if (!p) return res.status(503).json({ error: 'Plexxis not configured' });
    if (!['admin', 'office'].includes(req.user.role)) return res.status(403).json({ error: 'Admin access required' });
    try {
      console.log('[P&L TEST] Fetching /gl_account_balances...');
      const allRows = await p.getGLAccountBalances();
      console.log('[P&L TEST] Got ' + allRows.length + ' rows');

      // Filter to P&L accounts only
      const plRows = allRows.filter(r => r.is_profit_loss_account);
      // Find account 4000 rows (revenue)
      const rev4000 = allRows.filter(r => String(r.account_number) === '4000');
      // Find 2026 rows (by transaction_date)
      const rows2026 = allRows.filter(r => {
        const td = r.transaction_date || '';
        return td.startsWith('2026');
      });

      // Sum debit_balance_c for account 4000
      let sum4000 = 0, sum4000_c = 0;
      for (const r of rev4000) {
        sum4000 += r.debit_balance || 0;
        sum4000_c += r.debit_balance_c || 0;
      }

      // Unique account numbers in 2026 data
      const accts2026 = {};
      for (const r of rows2026) {
        const an = String(r.account_number);
        if (!accts2026[an]) accts2026[an] = { name: r.account_name, type: r.account_type, count: 0, sum_debit: 0, sum_debit_c: 0 };
        accts2026[an].count++;
        accts2026[an].sum_debit += r.debit_balance || 0;
        accts2026[an].sum_debit_c += r.debit_balance_c || 0;
      }

      res.json({
        endpoint: '/gl_account_balances',
        total_rows: allRows.length,
        pl_rows: plRows.length,
        account_4000_rows: rev4000.length,
        account_4000_sum_debit: Math.round(sum4000 * 100) / 100,
        account_4000_sum_debit_c: Math.round(sum4000_c * 100) / 100,
        rows_2026: rows2026.length,
        fields: allRows.length > 0 ? Object.keys(allRows[0]) : [],
        sample_4000: rev4000.slice(0, 3),
        sample_2026: rows2026.slice(0, 3),
        accounts_2026_summary: accts2026,
      });
    } catch (err) {
      console.error('[P&L TEST] Error:', err.message);
      res.status(500).json({ error: err.message });
    }
  });

  // Diagnostic endpoint — shows raw field names from Plexxis GL data
  router.get('/api/pl-report/debug', requireAuth, async (req, res) => {
    const p = getPlexxis();
    if (!p) return res.status(503).json({ error: 'Plexxis not configured' });
    if (!['admin', 'office'].includes(req.user.role)) return res.status(403).json({ error: 'Admin access required' });
    try {
      const [balances, glAccounts] = await Promise.all([
        p.getGLBalanceByFiscalPeriod(),
        p.getGLAccounts(),
      ]);
      // Sample first 3 of each
      const balSamples = balances.slice(0, 5);
      const acctSamples = glAccounts.slice(0, 5);
      // Find a revenue account (4000-series)
      const revSample = balances.find(r => {
        const acct = String(r.account_number || r.gl_account || r.account || '');
        return acct.startsWith('4');
      });
      // Find a COGS account (5000-series)
      const cogsSample = balances.find(r => {
        const acct = String(r.account_number || r.gl_account || r.account || '');
        return acct.startsWith('5');
      });
      // Count P&L flagged rows
      const plFlagged = balances.filter(r => r.is_profit_loss_account);
      // Check all possible field names for year
      const yearFields = balances.length > 0 ? Object.keys(balances[0]) : [];
      // Find 2026 rows
      const rows2026 = balances.filter(r => {
        for (const k of Object.keys(r)) {
          if (r[k] == 2026) return true;
        }
        return false;
      });
      res.json({
        balance_count: balances.length,
        gl_account_count: glAccounts.length,
        pl_flagged_count: plFlagged.length,
        balance_fields: yearFields,
        gl_account_fields: glAccounts.length > 0 ? Object.keys(glAccounts[0]) : [],
        balance_samples: balSamples,
        gl_account_samples: acctSamples,
        revenue_sample: revSample || 'NOT FOUND (no 4xxx account_number)',
        cogs_sample: cogsSample || 'NOT FOUND (no 5xxx account_number)',
        rows_with_2026: rows2026.length,
        rows_2026_sample: rows2026.slice(0, 3),
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.get('/api/pl-report', requireAuth, async (req, res) => {
    const p = getPlexxis();
    if (!p) return res.status(503).json({ error: 'Plexxis integration not configured' });
    if (!['admin', 'office'].includes(req.user.role)) return res.status(403).json({ error: 'Admin access required' });

    const now = new Date();
    const requestedYear = parseInt(req.query.year) || now.getFullYear() - 1;
    // Default to current month for current year, December for past years
    const requestedMonth = parseInt(req.query.month) || (requestedYear >= now.getFullYear() ? now.getMonth() + 1 : 12);

    // Historical years (2023-2025): return hardcoded verified data — no API call needed
    if (requestedYear <= 2025 && HISTORICAL_PL[requestedYear]) {
      console.log('[P&L] Returning historical data for ' + requestedYear);
      return res.json(HISTORICAL_PL[requestedYear]);
    }

    // Live data for 2026+ from Plexxis /gl_account_balances
    // This endpoint returns transaction-level data with real debit_balance values,
    // transaction_date for date filtering, and account_type for classification.
    try {
      console.log('[P&L] Fetching live data from /gl_account_balances for ' + requestedYear + ' through period ' + requestedMonth);
      const allRows = await p.getGLAccountBalances();

      // Build date range for filtering
      const yearStr = String(requestedYear);
      const lastDay = new Date(requestedYear, requestedMonth, 0); // last day of requested month
      const endDate = yearStr + '-' + String(requestedMonth).padStart(2, '0') + '-' + String(lastDay.getDate()).padStart(2, '0');

      // Filter to P&L accounts within the requested year/month range
      const plRows = allRows.filter(function (r) {
        if (!r.is_profit_loss_account) return false;
        var td = r.transaction_date || '';
        if (typeof td === 'string') td = td.substring(0, 10); // '2026-03-31T00:00:00Z' → '2026-03-31'
        return td >= yearStr + '-01-01' && td <= endDate;
      });

      console.log('[P&L] Filtered: ' + plRows.length + ' P&L rows from ' + allRows.length + ' total (date range: ' + yearStr + '-01-01 to ' + endDate + ')');

      // Group by account_number, deriving month from transaction_date
      const byAccount = {};
      for (const r of plRows) {
        const acct = String(r.account_number || '');
        if (!acct) continue;

        if (!byAccount[acct]) {
          byAccount[acct] = { monthly: {}, total: 0, name: r.account_name || acct, type: r.account_type || '' };
        }

        // Use debit_balance_c first, then debit_balance
        var amt = r.debit_balance_c;
        if (amt == null) amt = r.debit_balance;
        if (amt == null) amt = 0;

        // Extract month from transaction_date
        var td = r.transaction_date || '';
        if (typeof td === 'string') td = td.substring(0, 10);
        var month = parseInt(td.substring(5, 7)) || 0;

        if (month >= 1 && month <= 12) {
          byAccount[acct].monthly[month] = (byAccount[acct].monthly[month] || 0) + amt;
        }
        byAccount[acct].total += amt;
      }

      // Build structured response
      const revenue = { total: 0, lines: [] };
      const cogs = { total: 0, subcategories: {} };
      const overhead = { total: 0, subcategories: {} };
      const other = { total: 0, lines: [] };

      for (const [key, def] of Object.entries(PL_STRUCTURE.cogs.subcategories)) {
        cogs.subcategories[key] = { label: def.label, total: 0, lines: [] };
      }
      for (const [key, def] of Object.entries(PL_STRUCTURE.overhead.subcategories)) {
        overhead.subcategories[key] = { label: def.label, total: 0, lines: [] };
      }

      let accountCount = 0;

      for (const [acct, data] of Object.entries(byAccount)) {
        if (Math.abs(data.total) < 0.01) continue;
        accountCount++;

        const monthlyArr = [];
        for (let m = 1; m <= 12; m++) monthlyArr.push(data.monthly[m] || 0);

        const line = { account: acct, name: data.name, amount: data.total, monthly: monthlyArr };
        const atype = (data.type || '').toLowerCase();

        if (atype === 'income') {
          revenue.total += data.total;
          revenue.lines.push(line);
        } else if (atype === 'cost of goods sold') {
          cogs.total += data.total;
          const mapping = ACCOUNT_MAP[acct];
          const sub = mapping && mapping.section === 'cogs' ? mapping.sub : 'other_direct';
          if (!cogs.subcategories[sub]) cogs.subcategories[sub] = { label: 'Other Direct Costs', total: 0, lines: [] };
          cogs.subcategories[sub].total += data.total;
          cogs.subcategories[sub].lines.push(line);
        } else if (atype === 'expense') {
          overhead.total += data.total;
          const mapping = ACCOUNT_MAP[acct];
          const sub = mapping && mapping.section === 'overhead' ? mapping.sub : 'other_overhead';
          if (!overhead.subcategories[sub]) overhead.subcategories[sub] = { label: 'Other G&A', total: 0, lines: [] };
          overhead.subcategories[sub].total += data.total;
          overhead.subcategories[sub].lines.push(line);
        } else {
          other.total += data.total;
          other.lines.push(line);
        }
      }

      // In /gl_account_balances, ALL amounts are negative (debit entries as credits)
      // Revenue: negative (credits) → flip to positive
      // COGS/Expenses: also negative → flip to positive for display
      const displayRevenue = Math.abs(revenue.total);
      const displayCogs = Math.abs(cogs.total);
      const grossProfit = displayRevenue - displayCogs;
      const grossMarginPct = displayRevenue > 0 ? Math.round(grossProfit / displayRevenue * 1000) / 10 : 0;
      const displayOverhead = Math.abs(overhead.total);
      const operatingIncome = grossProfit - displayOverhead;
      const otherNet = Math.abs(other.total);
      const netIncome = operatingIncome + otherNet;
      const netMarginPct = displayRevenue > 0 ? Math.round(netIncome / displayRevenue * 1000) / 10 : 0;

      // Monthly trend
      const monthly = [];
      for (let m = 1; m <= 12; m++) {
        let mRevenue = 0, mCogs = 0, mOverhead = 0, mOther = 0;
        for (const line of revenue.lines) mRevenue += Math.abs(line.monthly[m - 1] || 0);
        for (const sub of Object.values(cogs.subcategories)) {
          for (const line of sub.lines) mCogs += Math.abs(line.monthly[m - 1] || 0);
        }
        for (const sub of Object.values(overhead.subcategories)) {
          for (const line of sub.lines) mOverhead += Math.abs(line.monthly[m - 1] || 0);
        }
        for (const line of other.lines) mOther += Math.abs(line.monthly[m - 1] || 0);
        monthly.push({ period: m, month: MONTH_LABELS[m - 1], revenue: Math.round(mRevenue), cogs: Math.round(mCogs), gross_profit: Math.round(mRevenue - mCogs), overhead: Math.round(mOverhead), net: Math.round(mRevenue - mCogs - mOverhead - mOther) });
      }

      // Key ratios
      const ratios = {
        gross_margin_pct: grossMarginPct,
        sub_revenue_pct: displayRevenue > 0 ? Math.round(Math.abs(cogs.subcategories.subcontractor ? cogs.subcategories.subcontractor.total : 0) / displayRevenue * 1000) / 10 : 0,
        equipment_revenue_pct: displayRevenue > 0 ? Math.round(Math.abs(cogs.subcategories.equipment ? cogs.subcategories.equipment.total : 0) / displayRevenue * 1000) / 10 : 0,
        material_revenue_pct: displayRevenue > 0 ? Math.round(Math.abs(cogs.subcategories.materials ? cogs.subcategories.materials.total : 0) / displayRevenue * 1000) / 10 : 0,
        overhead_revenue_pct: displayRevenue > 0 ? Math.round(displayOverhead / displayRevenue * 1000) / 10 : 0,
        net_margin_pct: netMarginPct,
      };

      // Sort lines
      revenue.lines.sort(function (a, b) { return Math.abs(b.amount) - Math.abs(a.amount); });
      for (const sub of Object.values(cogs.subcategories)) sub.lines.sort(function (a, b) { return Math.abs(b.amount) - Math.abs(a.amount); });
      for (const sub of Object.values(overhead.subcategories)) sub.lines.sort(function (a, b) { return Math.abs(b.amount) - Math.abs(a.amount); });

      // Flip ALL line amounts to positive for display (everything is negative in this endpoint)
      for (const line of revenue.lines) {
        var origAmount = line.amount;
        line.amount = Math.abs(line.amount);
        if (line.account === '4001') line.amount = origAmount; // Over/Under keeps sign
        line.monthly = line.monthly.map(function (v) { return line.account === '4001' ? v : Math.abs(v); });
      }
      for (const sub of Object.values(cogs.subcategories)) {
        for (const line of sub.lines) {
          line.amount = Math.abs(line.amount);
          line.monthly = line.monthly.map(function (v) { return Math.abs(v); });
        }
      }
      for (const sub of Object.values(overhead.subcategories)) {
        for (const line of sub.lines) {
          line.amount = Math.abs(line.amount);
          line.monthly = line.monthly.map(function (v) { return Math.abs(v); });
        }
      }
      for (const line of other.lines) {
        line.amount = Math.abs(line.amount);
        line.monthly = line.monthly.map(function (v) { return Math.abs(v); });
      }

      console.log('[P&L] Live report: ' + accountCount + ' accounts, revenue=$' + Math.round(displayRevenue / 1000) + 'K, COGS=$' + Math.round(displayCogs / 1000) + 'K, net=$' + Math.round(netIncome / 1000) + 'K');

      res.json({
        meta: { fiscal_year: requestedYear, through_period: requestedMonth, generated_at: new Date().toISOString(), account_count: accountCount, source: 'plexxis_live', total_transactions: plRows.length },
        summary: { total_revenue: Math.round(displayRevenue), total_cogs: Math.round(displayCogs), gross_profit: Math.round(grossProfit), gross_margin_pct: grossMarginPct, total_overhead: Math.round(displayOverhead), operating_income: Math.round(operatingIncome), other_net: Math.round(otherNet), net_income: Math.round(netIncome), net_margin_pct: netMarginPct },
        ratios: ratios,
        monthly: monthly,
        revenue: { total: Math.round(displayRevenue), lines: revenue.lines },
        cogs: { total: Math.round(displayCogs), subcategories: Object.fromEntries(Object.entries(cogs.subcategories).map(function ([k, v]) { return [k, { label: v.label, total: Math.round(Math.abs(v.total)), lines: v.lines }]; })) },
        overhead: { total: Math.round(displayOverhead), subcategories: Object.fromEntries(Object.entries(overhead.subcategories).map(function ([k, v]) { return [k, { label: v.label, total: Math.round(Math.abs(v.total)), lines: v.lines }]; })) },
        other: { total: Math.round(otherNet), lines: other.lines },
      });

    } catch (err) {
      console.error('[P&L] Report error:', err.message);
      res.status(500).json({ error: 'P&L report generation failed: ' + safeError(err) });
    }
  });

  return router;
};
