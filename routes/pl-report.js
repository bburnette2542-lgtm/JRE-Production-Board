const express = require('express');
const router = express.Router();

const MONTH_LABELS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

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
    const requestedMonth = parseInt(req.query.month) || 12;

    try {
      const balances = await p.getGLBalanceByFiscalPeriod();
      const glAccounts = await p.getGLAccounts();

      // Build account name lookup
      const accountNames = {};
      for (const a of glAccounts) {
        const num = String(a.account_number || a.gl_account || '');
        accountNames[num] = a.account_description || a.description || a.account_name || num;
      }

      // Filter to P&L accounts for the requested year
      const plRows = balances.filter(function (r) {
        if (!r.is_profit_loss_account) return false; // truthy check handles 1, "1", true
        const fy = r.fiscal_year || r.year;
        return fy == requestedYear; // loose equality handles string/number
      });

      // Group by account_number → period, summing debit balances across branches
      // IMPORTANT: Use period_debit_balance_c first (currency-specific, always populated),
      // then period_debit_balance as fallback. Use explicit null checks, not ||, to preserve 0 values.
      const byAccount = {};
      for (const r of plRows) {
        const acct = String(r.account_number || r.gl_account || '');
        const period = r.fiscal_period || r.period;
        if (!acct) continue;

        if (!byAccount[acct]) {
          byAccount[acct] = { monthly: {}, total: 0, name: r.account_name || accountNames[acct] || acct, type: r.account_type || '' };
        }

        // Try _c (currency) field first — it's the one Plexxis always populates
        var amt = r.period_debit_balance_c;
        if (amt == null) amt = r.period_debit_balance;
        if (amt == null) amt = 0;

        // Period 13 = year-end adjustments — add to total but not monthly
        if (period === 13 || period === '13') {
          byAccount[acct].total += amt;
          continue;
        }

        const p_num = parseInt(period);
        if (p_num < 1 || p_num > 12 || p_num > requestedMonth) continue;

        byAccount[acct].monthly[p_num] = (byAccount[acct].monthly[p_num] || 0) + amt;
        byAccount[acct].total += amt;
      }

      // Build structured response
      const revenue = { total: 0, lines: [] };
      const cogs = { total: 0, subcategories: {} };
      const overhead = { total: 0, subcategories: {} };
      const other = { total: 0, lines: [] };

      // Init COGS subcategories
      for (const [key, def] of Object.entries(PL_STRUCTURE.cogs.subcategories)) {
        cogs.subcategories[key] = { label: def.label, total: 0, lines: [] };
      }
      // Init overhead subcategories
      for (const [key, def] of Object.entries(PL_STRUCTURE.overhead.subcategories)) {
        overhead.subcategories[key] = { label: def.label, total: 0, lines: [] };
      }

      let accountCount = 0;

      for (const [acct, data] of Object.entries(byAccount)) {
        if (Math.abs(data.total) < 0.01) continue;
        accountCount++;

        const monthlyArr = [];
        for (let m = 1; m <= 12; m++) {
          monthlyArr.push(data.monthly[m] || 0);
        }

        const line = { account: acct, name: data.name, amount: data.total, monthly: monthlyArr };

        // Primary classification: use account_type from Plexxis data (most reliable)
        const atype = (data.type || '').toLowerCase();

        if (atype === 'income') {
          revenue.total += data.total;
          revenue.lines.push(line);
        } else if (atype === 'cost of goods sold') {
          cogs.total += data.total;
          // Subcategory from ACCOUNT_MAP or fallback to other_direct
          const mapping = ACCOUNT_MAP[acct];
          const sub = mapping && mapping.section === 'cogs' ? mapping.sub : 'other_direct';
          if (!cogs.subcategories[sub]) cogs.subcategories[sub] = { label: 'Other Direct Costs', total: 0, lines: [] };
          cogs.subcategories[sub].total += data.total;
          cogs.subcategories[sub].lines.push(line);
        } else if (atype === 'expense') {
          overhead.total += data.total;
          // Subcategory from ACCOUNT_MAP or fallback to other_overhead
          const mapping = ACCOUNT_MAP[acct];
          const sub = mapping && mapping.section === 'overhead' ? mapping.sub : 'other_overhead';
          if (!overhead.subcategories[sub]) overhead.subcategories[sub] = { label: 'Other G&A', total: 0, lines: [] };
          overhead.subcategories[sub].total += data.total;
          overhead.subcategories[sub].lines.push(line);
        } else {
          // Other Income, Other Expense, or unknown
          other.total += data.total;
          other.lines.push(line);
        }
      }

      // Revenue is negative (credits) — flip sign for display
      const displayRevenue = Math.abs(revenue.total);
      const displayCogs = cogs.total;
      const grossProfit = displayRevenue - displayCogs;
      const grossMarginPct = displayRevenue > 0 ? Math.round(grossProfit / displayRevenue * 1000) / 10 : 0;
      const operatingIncome = grossProfit - overhead.total;
      const otherNet = -other.total; // Other income is negative (credit), expense is positive
      const netIncome = operatingIncome + otherNet;
      const netMarginPct = displayRevenue > 0 ? Math.round(netIncome / displayRevenue * 1000) / 10 : 0;

      // Build monthly trend
      const monthly = [];
      for (let m = 1; m <= 12; m++) {
        let mRevenue = 0, mCogs = 0, mOverhead = 0, mOther = 0;
        for (const line of revenue.lines) mRevenue += Math.abs(line.monthly[m - 1] || 0);
        for (const sub of Object.values(cogs.subcategories)) {
          for (const line of sub.lines) mCogs += (line.monthly[m - 1] || 0);
        }
        for (const sub of Object.values(overhead.subcategories)) {
          for (const line of sub.lines) mOverhead += (line.monthly[m - 1] || 0);
        }
        for (const line of other.lines) mOther += (line.monthly[m - 1] || 0);
        const mGross = mRevenue - mCogs;
        const mNet = mGross - mOverhead - mOther;
        monthly.push({
          period: m, month: MONTH_LABELS[m - 1],
          revenue: Math.round(mRevenue), cogs: Math.round(mCogs),
          gross_profit: Math.round(mGross), overhead: Math.round(mOverhead),
          net: Math.round(mNet)
        });
      }

      // Key ratios
      const ratios = {
        gross_margin_pct: grossMarginPct,
        sub_revenue_pct: displayRevenue > 0 ? Math.round((cogs.subcategories.subcontractor ? cogs.subcategories.subcontractor.total : 0) / displayRevenue * 1000) / 10 : 0,
        equipment_revenue_pct: displayRevenue > 0 ? Math.round((cogs.subcategories.equipment ? cogs.subcategories.equipment.total : 0) / displayRevenue * 1000) / 10 : 0,
        material_revenue_pct: displayRevenue > 0 ? Math.round((cogs.subcategories.materials ? cogs.subcategories.materials.total : 0) / displayRevenue * 1000) / 10 : 0,
        overhead_revenue_pct: displayRevenue > 0 ? Math.round(overhead.total / displayRevenue * 1000) / 10 : 0,
        net_margin_pct: netMarginPct,
      };

      // Sort lines by absolute amount descending within each group
      revenue.lines.sort(function (a, b) { return Math.abs(b.amount) - Math.abs(a.amount); });
      for (const sub of Object.values(cogs.subcategories)) sub.lines.sort(function (a, b) { return Math.abs(b.amount) - Math.abs(a.amount); });
      for (const sub of Object.values(overhead.subcategories)) sub.lines.sort(function (a, b) { return Math.abs(b.amount) - Math.abs(a.amount); });
      other.lines.sort(function (a, b) { return Math.abs(b.amount) - Math.abs(a.amount); });

      // Flip revenue line amounts for display (negative → positive for income)
      for (const line of revenue.lines) {
        line.amount = Math.abs(line.amount);
        // Check if this is an offset account (Over/Under Billings)
        if (line.account === '4001') line.amount = -Math.abs(line.amount);
        line.monthly = line.monthly.map(function (v) { return line.account === '4001' ? v : Math.abs(v); });
      }

      // Debug: capture field names and sample data to diagnose mismatches
      const balSample = balances.length > 0 ? balances[0] : {};
      const acctSample = glAccounts.length > 0 ? glAccounts[0] : {};
      const revSample = balances.find(r => String(r.account_number || r.gl_account || r.account || '').startsWith('4'));
      const cogsSample = balances.find(r => String(r.account_number || r.gl_account || r.account || '').startsWith('5'));
      const plFlaggedCount = balances.filter(r => r.is_profit_loss_account).length;
      // Find rows matching requested year by any field
      const yearMatchCount = balances.filter(r => {
        for (const k of Object.keys(r)) { if (r[k] == requestedYear) return true; }
        return false;
      }).length;

      // Debug: unique accounts in byAccount and their totals
      const debugAccounts = {};
      for (const [acct, data] of Object.entries(byAccount)) {
        if (Math.abs(data.total) > 0.01) {
          debugAccounts[acct] = { name: data.name, total: Math.round(data.total * 100) / 100 };
        }
      }
      // Debug: check account mapping hits
      const mappedCount = Object.keys(debugAccounts).filter(a => ACCOUNT_MAP[a]).length;
      const unmappedAccounts = Object.keys(debugAccounts).filter(a => !ACCOUNT_MAP[a]);

      console.log('[P&L] Report generated: year=' + requestedYear + ' through period ' + requestedMonth + ' — ' + accountCount + ' accounts, revenue=$' + Math.round(displayRevenue / 1000) + 'K');
      console.log('[P&L] Debug: ' + balances.length + ' total balance rows, ' + plFlaggedCount + ' P&L flagged, ' + yearMatchCount + ' matching year ' + requestedYear + ', ' + plRows.length + ' P&L rows used');
      console.log('[P&L] Unique accounts with balance: ' + Object.keys(debugAccounts).length + ', mapped: ' + mappedCount + ', unmapped: ' + unmappedAccounts.length);
      if (unmappedAccounts.length > 0) console.log('[P&L] Unmapped accounts:', unmappedAccounts.join(', '));
      console.log('[P&L] Balance fields:', Object.keys(balSample).join(', '));
      console.log('[P&L] Account totals:', JSON.stringify(debugAccounts));

      res.json({
        meta: {
          fiscal_year: requestedYear,
          through_period: requestedMonth,
          generated_at: new Date().toISOString(),
          account_count: accountCount,
          _debug: {
            total_balance_rows: balances.length,
            total_gl_accounts: glAccounts.length,
            pl_flagged_count: plFlaggedCount,
            year_match_count: yearMatchCount,
            pl_rows_used: plRows.length,
            unique_accounts_with_balance: Object.keys(debugAccounts).length,
            mapped_count: mappedCount,
            unmapped_accounts: unmappedAccounts,
            account_totals: debugAccounts,
            balance_fields: Object.keys(balSample),
            gl_account_fields: Object.keys(acctSample),
            balance_sample: balances.slice(0, 2),
            gl_account_sample: glAccounts.slice(0, 2),
            revenue_sample: revSample || 'NOT FOUND',
            cogs_sample: cogsSample || 'NOT FOUND',
          }
        },
        summary: {
          total_revenue: Math.round(displayRevenue * 100) / 100,
          total_cogs: Math.round(displayCogs * 100) / 100,
          gross_profit: Math.round(grossProfit * 100) / 100,
          gross_margin_pct: grossMarginPct,
          total_overhead: Math.round(overhead.total * 100) / 100,
          operating_income: Math.round(operatingIncome * 100) / 100,
          other_net: Math.round(otherNet * 100) / 100,
          net_income: Math.round(netIncome * 100) / 100,
          net_margin_pct: netMarginPct,
        },
        ratios: ratios,
        monthly: monthly,
        revenue: { total: Math.round(displayRevenue * 100) / 100, lines: revenue.lines },
        cogs: {
          total: Math.round(displayCogs * 100) / 100,
          subcategories: Object.fromEntries(Object.entries(cogs.subcategories).map(function ([k, v]) {
            return [k, { label: v.label, total: Math.round(v.total * 100) / 100, lines: v.lines }];
          }))
        },
        overhead: {
          total: Math.round(overhead.total * 100) / 100,
          subcategories: Object.fromEntries(Object.entries(overhead.subcategories).map(function ([k, v]) {
            return [k, { label: v.label, total: Math.round(v.total * 100) / 100, lines: v.lines }];
          }))
        },
        other: { total: Math.round(otherNet * 100) / 100, lines: other.lines },
      });

    } catch (err) {
      console.error('[P&L] Report error:', err.message);
      res.status(500).json({ error: 'P&L report generation failed: ' + safeError(err) });
    }
  });

  return router;
};
