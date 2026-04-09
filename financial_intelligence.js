// ═══════════════════════════════════════════════════════════
// JRE Financial Intelligence Engine
// Historical baselines: 2022-2025 P&L + Balance Sheet
// Committed costs: OFF by default (toggle in UI). Posted only.
// Report date: always last day of current calendar month.
// ═══════════════════════════════════════════════════════════

const MONTH_NAMES = ['January','February','March','April','May','June','July','August','September','October','November','December'];

const MONTHLY_GM_BASELINE = [
  { month: 'January',   avg: 31.7, std: 4.2  },
  { month: 'February',  avg: 24.3, std: 3.5  },
  { month: 'March',     avg: 25.9, std: 5.7  },
  { month: 'April',     avg: 26.9, std: 4.9  },
  { month: 'May',       avg: 24.8, std: 2.7  },
  { month: 'June',      avg: 24.4, std: 7.2  },
  { month: 'July',      avg: 28.0, std: 5.9  },
  { month: 'August',    avg: 17.6, std: 18.9 },
  { month: 'September', avg: 29.1, std: 7.7  },
  { month: 'October',   avg: 27.5, std: 5.1  },
  { month: 'November',  avg: 25.2, std: 2.4  },
  { month: 'December',  avg: 30.8, std: 5.0  },
];

const SEASONALITY_SHARES = [6.58,7.19,8.17,8.53,8.16,9.33,9.47,8.42,10.16,8.94,8.16,6.90];

const ANNUAL_HISTORY = {
  2022: { revenue:12964105, gm_pct:24.4, net_pct:2.4,  equipment_pct:5.2, sub_pct:29.3, labor_pct:10.6, materials_pct:28.4, net_income:312411,  overhead:2812083 },
  2023: { revenue:14208331, gm_pct:29.0, net_pct:6.9,  equipment_pct:2.9, sub_pct:27.7, labor_pct:8.1,  materials_pct:30.2, net_income:979608,  overhead:3046172 },
  2024: { revenue:17596378, gm_pct:29.1, net_pct:9.9,  equipment_pct:3.8, sub_pct:32.7, labor_pct:6.3,  materials_pct:26.3, net_income:1749608, overhead:3319669 },
  2025: { revenue:20058823, gm_pct:23.6, net_pct:4.5,  equipment_pct:7.9, sub_pct:35.6, labor_pct:5.2,  materials_pct:25.9, net_income:911940,  overhead:3764230 },
};

const BALANCE_SHEET_HISTORY = {
  2022: { cash:-115017,  ar:2699828, under_billing:667494, over_billing:270722  },
  2023: { cash:448600,   ar:2895497, under_billing:553363, over_billing:515200  },
  2024: { cash:566645,   ar:4267627, under_billing:110910, over_billing:728709  },
  2025: { cash:1661632,  ar:4305834, under_billing:21075,  over_billing:1488363 },
};

const WIN_CONDITIONS = {
  gm_pct_target:28.0, gm_pct_floor:24.0,
  net_pct_target:8.0, net_pct_floor:4.0,
  equipment_pct_max:5.0, sub_pct_max:30.0,
  cash_months_target:3.0, cash_months_floor:1.5,
  backlog_months_target:6.0, backlog_months_floor:3.0,
  ar_days_target:45.0, ar_days_max:60.0,
  revenue_target_annual:22000000,
};

const MONTHLY_OVERHEAD_RATE = 313686;

function fmt(n) {
  if (typeof n !== 'number') return '0';
  if (n >= 1000000) return (n / 1000000).toFixed(1) + 'M';
  if (n >= 1000) return Math.round(n / 1000) + 'K';
  return Math.round(n).toString();
}

// ── SCORING FUNCTIONS ──

function scoreGrossMargin(currentGmPct, monthIdx) {
  const b = MONTHLY_GM_BASELINE[monthIdx];
  const stdDevs = b.std > 0 ? (currentGmPct - b.avg) / b.std : 0;
  let score;
  if (stdDevs >= 0.5) score = 20;
  else if (stdDevs >= 0.0) score = 17;
  else if (stdDevs >= -0.5) score = 14;
  else if (stdDevs >= -1.0) score = 11;
  else if (stdDevs >= -1.5) score = 7;
  else if (stdDevs >= -2.0) score = 4;
  else score = 1;
  return { score, label: 'Gross Margin', current: currentGmPct, target: WIN_CONDITIONS.gm_pct_target,
    historical_avg: b.avg, std_devs_from_avg: Math.round(stdDevs * 10) / 10,
    note: b.month + ' historical avg: ' + b.avg.toFixed(1) + '% ±' + b.std.toFixed(1) + '%' };
}

function scoreCashFlow(cashBalance, arBalance, monthlyRevenue) {
  const cashMonths = MONTHLY_OVERHEAD_RATE > 0 ? cashBalance / MONTHLY_OVERHEAD_RATE : 0;
  const arDays = monthlyRevenue > 0 ? (arBalance / monthlyRevenue * 30) : 0;
  let base;
  if (cashMonths >= 3.0) base = 20;
  else if (cashMonths >= 2.0) base = 15;
  else if (cashMonths >= 1.0) base = 9;
  else if (cashMonths >= 0.5) base = 4;
  else base = 1;
  const arMod = arDays > 60 ? -3 : arDays > 45 ? -1 : 0;
  const score = Math.max(0, Math.min(20, base + arMod));
  return { score, label: 'Cash Flow', cash_balance: cashBalance,
    cash_months: Math.round(cashMonths * 10) / 10, ar_days: Math.round(arDays),
    target_months: WIN_CONDITIONS.cash_months_target,
    note: 'Cash covers ' + cashMonths.toFixed(1) + ' months of overhead. AR at ' + Math.round(arDays) + ' days.' };
}

function scoreBacklog(totalRemaining, currentMonthRevenue, monthIdx) {
  const share = (SEASONALITY_SHARES[monthIdx] || 8) / 100;
  const annualPace = share > 0 ? currentMonthRevenue / share : currentMonthRevenue * 12;
  const monthlyBurn = annualPace / 12;
  const backlogMonths = monthlyBurn > 0 ? totalRemaining / monthlyBurn : 0;
  let score;
  if (backlogMonths >= 6.0) score = 20;
  else if (backlogMonths >= 4.0) score = 15;
  else if (backlogMonths >= 3.0) score = 10;
  else if (backlogMonths >= 2.0) score = 6;
  else if (backlogMonths >= 1.0) score = 3;
  else score = 0;
  const neededFor6mo = Math.max(0, WIN_CONDITIONS.backlog_months_target * monthlyBurn - totalRemaining);
  return { score, label: 'Backlog Health', backlog_months: Math.round(backlogMonths * 10) / 10,
    total_backlog: totalRemaining, annual_pace: Math.round(annualPace),
    monthly_burn: Math.round(monthlyBurn), needed_for_6mo: Math.round(neededFor6mo),
    target_months: WIN_CONDITIONS.backlog_months_target,
    note: backlogMonths.toFixed(1) + ' months of backlog at current pace ($' + fmt(totalRemaining) + ' remaining).' };
}

function scoreCostStructure(equipmentPct, subPct) {
  let eq;
  if (equipmentPct < 3.0) eq = 10;
  else if (equipmentPct < 5.0) eq = 8;
  else if (equipmentPct < 7.0) eq = 5;
  else if (equipmentPct < 10.0) eq = 3;
  else eq = 1;
  let sub;
  if (subPct < 27.0) sub = 10;
  else if (subPct < 30.0) sub = 8;
  else if (subPct < 33.0) sub = 5;
  else if (subPct < 37.0) sub = 3;
  else sub = 1;
  return { score: eq + sub, label: 'Cost Control',
    equipment_pct: Math.round(equipmentPct * 10) / 10, sub_pct: Math.round(subPct * 10) / 10,
    equipment_target: WIN_CONDITIONS.equipment_pct_max, sub_target: WIN_CONDITIONS.sub_pct_max,
    note: 'Equipment: ' + equipmentPct.toFixed(1) + '% of revenue (target <5%). Sub: ' + subPct.toFixed(1) + '% (target <30%).' };
}

function scoreBillingEfficiency(netPosition, totalCostsPosted, redJobCount, totalJobCount) {
  const netPct = totalCostsPosted > 0 ? (netPosition / totalCostsPosted) * 100 : 0;
  const redPct = totalJobCount > 0 ? (redJobCount / totalJobCount) * 100 : 0;
  let pos;
  if (netPct >= 5.0) pos = 10;
  else if (netPct >= 0.0) pos = 8;
  else if (netPct >= -2.0) pos = 5;
  else if (netPct >= -5.0) pos = 3;
  else pos = 1;
  let health;
  if (redPct < 10) health = 10;
  else if (redPct < 20) health = 8;
  else if (redPct < 30) health = 5;
  else if (redPct < 40) health = 3;
  else health = 1;
  return { score: pos + health, label: 'Billing Efficiency', net_position: netPosition,
    net_pct_of_cost: Math.round(netPct * 10) / 10, red_job_pct: Math.round(redPct),
    note: 'Net position: ' + (netPct >= 0 ? '+' : '') + netPct.toFixed(1) + '% of costs. ' + redJobCount + '/' + totalJobCount + ' jobs underwater.' };
}

function deriveGrade(total) {
  if (total >= 90) return { letter: 'A', label: 'Excellent' };
  if (total >= 80) return { letter: 'B+', label: 'Strong' };
  if (total >= 70) return { letter: 'B', label: 'Solid' };
  if (total >= 60) return { letter: 'C+', label: 'Fair' };
  if (total >= 50) return { letter: 'C', label: 'Caution' };
  if (total >= 35) return { letter: 'D', label: 'Elevated Risk' };
  return { letter: 'F', label: 'Critical' };
}

// ── ACTION ITEMS GENERATOR ──

function generateActions(metrics, scores) {
  const actions = { days30: [], months6: [], months12: [] };

  // 30-day actions
  if (scores.margin.current < WIN_CONDITIONS.gm_pct_floor) {
    actions.days30.push({ severity: 'red', category: 'Gross Margin Alert',
      text: 'Current GM at ' + metrics.currentGmPct.toFixed(1) + '% vs ' + WIN_CONDITIONS.gm_pct_floor + '% floor. Review cost overruns on active jobs this week. Target: recapture 2-3 points through billing corrections and CO opportunities.' });
  }
  if (metrics.equipmentPct > WIN_CONDITIONS.equipment_pct_max) {
    actions.days30.push({ severity: metrics.equipmentPct > 8 ? 'red' : 'yellow', category: 'Equipment Audit',
      text: 'Equipment at ' + metrics.equipmentPct.toFixed(1) + '% of revenue vs 5% target. Audit active equipment assignments this week.' });
  }
  if (metrics.redJobCount > 0) {
    const pct = metrics.totalActiveJobs > 0 ? Math.round(metrics.redJobCount / metrics.totalActiveJobs * 100) : 0;
    actions.days30.push({ severity: metrics.redJobCount >= 4 ? 'red' : 'yellow', category: 'Job Recovery — RED Jobs',
      text: metrics.redJobCount + ' of ' + metrics.totalActiveJobs + ' active jobs (' + pct + '%) are underwater. PM meeting this week to review change order opportunities or billing corrections.' });
  }
  if (metrics.yellowJobCount > 0) {
    actions.days30.push({ severity: 'yellow', category: 'Monitor — Yellow Jobs',
      text: metrics.yellowJobCount + ' jobs are profitable overall but bleeding >$3K this period. Confirm all are current on pay app submissions.' });
  }

  // 6-month actions
  if (scores.cashflow.cash_months < WIN_CONDITIONS.cash_months_target) {
    actions.months6.push({ severity: scores.cashflow.cash_months < WIN_CONDITIONS.cash_months_floor ? 'red' : 'yellow',
      category: 'Cash Reserve Build',
      text: 'Cash at ' + scores.cashflow.cash_months + ' months of overhead (target: ' + WIN_CONDITIONS.cash_months_target + '). Build to ' + WIN_CONDITIONS.cash_months_target + ' months over next 2 billing cycles.' });
  }
  if (metrics.subPct > WIN_CONDITIONS.sub_pct_max) {
    actions.months6.push({ severity: 'yellow', category: 'Rebalance Sub Spend',
      text: 'Sub at ' + metrics.subPct.toFixed(1) + '% of revenue (target: <30%). Evaluate self-performed scopes to displace specialty subs.' });
  }
  if (scores.cashflow.ar_days > WIN_CONDITIONS.ar_days_target) {
    actions.months6.push({ severity: scores.cashflow.ar_days > WIN_CONDITIONS.ar_days_max ? 'red' : 'yellow',
      category: 'AR Collection Push',
      text: 'AR at ' + scores.cashflow.ar_days + ' days (target: <45). Weekly follow-up for all invoices over 30 days.' });
  }

  // 12-month actions
  actions.months12.push({ severity: 'info', category: 'Revenue Target',
    text: 'Annualized pace: $' + fmt(metrics.annualPace) + ' (target: $' + fmt(WIN_CONDITIONS.revenue_target_annual) + '). Monthly billing needed: $' + fmt(Math.round(WIN_CONDITIONS.revenue_target_annual / 12)) + '.' });
  actions.months12.push({ severity: 'info', category: 'Margin Recovery Path',
    text: '2025 net margin: 4.5% on $20M = $912K. 2024 benchmark: 9.9% on $17.6M = $1.75M. Path: hold equipment <5%, sub <30%, sustain GM >27% → ~$1.7M net income on $22M revenue.' });

  return actions;
}

// ── WIN CONDITIONS BUILDER ──

function buildWinConditions(metrics, scores) {
  return [
    { key: 'gm_pct', label: 'Gross Margin %', target: '>=' + WIN_CONDITIONS.gm_pct_target + '%', current: metrics.currentGmPct.toFixed(1) + '%', met: metrics.currentGmPct >= WIN_CONDITIONS.gm_pct_target, warning: metrics.currentGmPct >= WIN_CONDITIONS.gm_pct_floor && metrics.currentGmPct < WIN_CONDITIONS.gm_pct_target },
    { key: 'cash_months', label: 'Cash Months', target: '>=' + WIN_CONDITIONS.cash_months_target + ' months', current: scores.cashflow.cash_months + ' months', met: scores.cashflow.cash_months >= WIN_CONDITIONS.cash_months_target, warning: scores.cashflow.cash_months >= WIN_CONDITIONS.cash_months_floor && scores.cashflow.cash_months < WIN_CONDITIONS.cash_months_target },
    { key: 'backlog', label: 'Backlog Months', target: '>=' + WIN_CONDITIONS.backlog_months_target + ' months', current: scores.backlog.backlog_months + ' months', met: scores.backlog.backlog_months >= WIN_CONDITIONS.backlog_months_target, warning: scores.backlog.backlog_months >= WIN_CONDITIONS.backlog_months_floor && scores.backlog.backlog_months < WIN_CONDITIONS.backlog_months_target },
    { key: 'equipment', label: 'Equipment %', target: '<=' + WIN_CONDITIONS.equipment_pct_max + '% of revenue', current: metrics.equipmentPct.toFixed(1) + '%', met: metrics.equipmentPct <= WIN_CONDITIONS.equipment_pct_max, warning: metrics.equipmentPct > WIN_CONDITIONS.equipment_pct_max && metrics.equipmentPct <= 7.0 },
    { key: 'sub', label: 'Subcontractor %', target: '<=' + WIN_CONDITIONS.sub_pct_max + '% of revenue', current: metrics.subPct.toFixed(1) + '%', met: metrics.subPct <= WIN_CONDITIONS.sub_pct_max, warning: metrics.subPct > WIN_CONDITIONS.sub_pct_max && metrics.subPct <= 33.0 },
    { key: 'ar_days', label: 'AR Days', target: '<=' + WIN_CONDITIONS.ar_days_target + ' days', current: scores.cashflow.ar_days + ' days', met: scores.cashflow.ar_days <= WIN_CONDITIONS.ar_days_target, warning: scores.cashflow.ar_days > WIN_CONDITIONS.ar_days_target && scores.cashflow.ar_days <= WIN_CONDITIONS.ar_days_max },
  ];
}

// ── MAIN REPORT BUILDER ──

async function buildReport(plexxis, options) {
  const includeCommitted = (options && options.includeCommitted) || false;
  const now = new Date();
  const monthIdx = now.getMonth();
  const year = now.getFullYear();
  const lastDay = new Date(year, monthIdx + 1, 0);
  const reportDateStr = lastDay.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });

  console.log('[FI] Building report for', MONTH_NAMES[monthIdx], year, '— committed:', includeCommitted);

  // Plexxis API calls with individual error handling — continue with partial data
  const warnings = [];
  let allJobs = [], allBVA = [], allBillingDetails = [], allContracts = [], allCostProjections = [];
  let glBalanceRows = [];

  try { allJobs = await plexxis.getActiveJobs(); }
  catch (e) { console.warn('[FI] getActiveJobs failed:', e.message); warnings.push('Jobs endpoint unavailable — using cached data'); }

  try { allBVA = await plexxis.getAllBudgetVsActual(); }
  catch (e) { console.warn('[FI] getAllBVA failed:', e.message); warnings.push('Budget vs Actual data unavailable'); }

  try { allBillingDetails = await plexxis.getAllProgressBillingDetails(); }
  catch (e) { console.warn('[FI] getAllBillingDetails failed:', e.message); warnings.push('Billing details unavailable'); }

  try { allContracts = await plexxis.getAllContracts(); }
  catch (e) { console.warn('[FI] getAllContracts failed:', e.message); warnings.push('Contract data unavailable'); }

  // Cost projections — used for original_contract fallback and cost_to_complete
  try { allCostProjections = await plexxis.getAllCostProjections(); }
  catch (e) { console.warn('[FI] getAllCostProjections failed:', e.message); }

  // GL balance for monthly revenue breakdown (2026+)
  if (year >= 2026) {
    try { glBalanceRows = await plexxis.getGLBalanceByFiscalYear(year); }
    catch (e) { console.warn('[FI] getGLBalanceByFiscalYear failed:', e.message); }
  }

  // Live AR data for cash flow scoring (prefer filtered endpoint)
  var liveARBalance = null;
  try {
    var arInvoices = await (plexxis.getOpenARInvoices ? plexxis.getOpenARInvoices() : plexxis.getARInvoices());
    if (arInvoices && arInvoices.length > 0) {
      liveARBalance = 0;
      for (var ari = 0; ari < arInvoices.length; ari++) {
        var inv = arInvoices[ari];
        var bal = inv.outstanding_amount != null ? inv.outstanding_amount : ((inv.invoice_amount || 0) - (inv.amount_paid || 0));
        if (bal > 0) liveARBalance += bal;
      }
      console.log('[FI] Live AR balance: $' + Math.round(liveARBalance / 1000) + 'K from ' + arInvoices.length + ' invoices');
    }
  } catch (e) { console.warn('[FI] getARInvoices failed:', e.message); }

  // All AR invoices (paid + unpaid) for accurate per-job billedToDate
  // Uses full_sales (gross billing before holdback) keyed by main_job_number
  // This correctly handles residential builder jobs (Track C) that bill via AR
  // invoices rather than progress_billing_details
  var arBilledByJob = {};
  try {
    var allARInvoices = await plexxis.getARInvoices();
    for (var aii = 0; aii < allARInvoices.length; aii++) {
      var ainv = allARInvoices[aii];
      var ajn = ainv.main_job_number;
      if (!ajn) continue;
      arBilledByJob[ajn] = (arBilledByJob[ajn] || 0) + (ainv.full_sales || 0);
    }
    console.log('[FI] AR billing totals built for', Object.keys(arBilledByJob).length, 'jobs from', allARInvoices.length, 'invoices');

    // Last 90 days of billing per job — used for monthly velocity signal
    // This replaces the fake "currentAppBill" from progress_billing_details
    var recentBillingByJob = {};
    var ninetyDaysAgo = new Date(now);
    ninetyDaysAgo.setDate(ninetyDaysAgo.getDate() - 90);
    for (var rbi = 0; rbi < allARInvoices.length; rbi++) {
      var rbinv = allARInvoices[rbi];
      var rbjn = rbinv.main_job_number;
      if (!rbjn) continue;
      var rbdate = new Date(rbinv.invoice_date || '');
      if (rbdate >= ninetyDaysAgo) {
        recentBillingByJob[rbjn] = (recentBillingByJob[rbjn] || 0) + (rbinv.full_sales || 0);
      }
    }
  } catch (e) { console.warn('[FI] getARInvoices (all) failed:', e.message); }

  // Fall back to local job data if Plexxis /jobs endpoint failed
  if (allJobs.length === 0 && options && options.localJobs) {
    allJobs = options.localJobs.map(j => ({ job_number: j.job_number, job_name: j.name, project_manager: j.pm, job_active_status: 'Active' }));
    console.log('[FI] Using', allJobs.length, 'local jobs as fallback');
  }

  console.log('[FI] Fetched:', allJobs.length, 'jobs,', allBVA.length, 'BVA rows,', allBillingDetails.length, 'billing details,', allContracts.length, 'contracts', warnings.length > 0 ? '('+warnings.length+' warnings)' : '');

  // Index by job number
  const bvaByJob = {};
  for (const row of allBVA) {
    if (row.is_burden) continue;
    const jn = row.job_number;
    if (!bvaByJob[jn]) bvaByJob[jn] = [];
    bvaByJob[jn].push(row);
  }
  const billingByJob = {};
  for (const d of allBillingDetails) {
    const jn = d.job_number;
    if (!billingByJob[jn]) billingByJob[jn] = [];
    billingByJob[jn].push(d);
  }
  // Contract values by job — take the LARGEST committed_amount per job_number.
  // Stone jobs: /contracts returns individual lot contracts ($5-15K each) plus potentially
  // a parent contract. Taking MAX gets the parent or the sum should be used.
  // Package jobs: returns parent + scope contracts with same job_number.
  // Standard jobs: typically one contract.
  // Also sum all lot contracts to catch stone neighborhoods with no parent contract.
  const contractByJob = {};
  const contractSumByJob = {};
  for (const c of allContracts) {
    const jn = c.job_number;
    if (!jn) continue;
    const amt = c.committed_amount || c.approved_amount || 0;
    // Track max (for parent contracts)
    if (!contractByJob[jn] || amt > contractByJob[jn]) {
      contractByJob[jn] = amt;
    }
    // Track sum (for stone lot jobs where total = sum of all lots)
    contractSumByJob[jn] = (contractSumByJob[jn] || 0) + amt;
  }

  // Index cost projections by job_number — use for original_contract fallback
  // and to detect stone/residential jobs where progress_billing_details has no data
  const projByJob = {};
  for (const p of allCostProjections) {
    if (p.job_number && !projByJob[p.job_number]) projByJob[p.job_number] = p;
  }

  // Build per-job report
  const jobsReport = [];
  let totalBilledToDate = 0, totalCostToDate = 0, totalMonthlyBilling = 0, totalContractValue = 0;
  let periodEquipmentCost = 0, periodSubCost = 0;

  // Company-wide expense type breakdown
  const expenseBreakdown = {
    equipment: { budget: 0, posted: 0, committed: 0 },
    material:  { budget: 0, posted: 0, committed: 0 },
    labor:     { budget: 0, posted: 0, committed: 0 },
    sub:       { budget: 0, posted: 0, committed: 0 },
    overhead:  { budget: 0, posted: 0, committed: 0 },
    other:     { budget: 0, posted: 0, committed: 0 },
  };

  // Helper: categorize BVA row by expense type + cost code fallback
  function categorizeBVA(r) {
    var et = (r.expense_type || '').toLowerCase();
    var cc = r.cost_code || r.subsection_code || '';
    if (et.includes('equipment') || et === 'eqp') return 'equipment';
    if (et.includes('material') || et === 'mat' || /\.02$/.test(cc)) return 'material';
    if (et.includes('labor') || et === 'lab' || /\.01$/.test(cc)) return 'labor';
    if (et.includes('sub') || /\.04$/.test(cc)) return 'sub';
    if (et.includes('overhead') || et.includes('burden')) return 'overhead';
    return 'other';
  }

  // Deduplicate allJobs by job_number — package projects return parent + scopes
  // with the same job_number, causing BVA/billing/contract data to be counted multiple times.
  const seenJobs = new Set();
  for (const job of allJobs) {
    const jn = job.job_number;
    if (!jn) continue;
    if (seenJobs.has(jn)) continue;
    seenJobs.add(jn);
    const bvaRows = bvaByJob[jn] || [];
    const costPosted = bvaRows.reduce(function (s, r) { return s + (r.cost_actual_posted || 0); }, 0);
    const costCommitted = bvaRows.reduce(function (s, r) { return s + (r.cost_actual_committed || 0); }, 0);
    const costToDate = includeCommitted ? costPosted + costCommitted : costPosted;

    // Billing — use AR invoices as primary source (works for all job types)
    // Fall back to progress_billing_details deduped sum if no AR data for this job
    const details = (billingByJob[jn] || []).filter(function (d) { return d.pb_detail_id === d.latest_rev_pb_detail_id; });
    const pbBilled = details.reduce(function (s, d) { return s + ((d.total_subcontract || 0) - (d.outstanding_amount || 0)); }, 0);
    let billedToDate = arBilledByJob[jn] || pbBilled;
    const currentAppBill = details.reduce(function (s, d) { return s + (d.invoice_amount || 0); }, 0);

    // Contract value priority:
    // 1. cost_projections.original_contract (most reliable, has full contract)
    // 2. SUM of all contracts per job (catches stone lots: 80 lots × $5K = $400K)
    // 3. MAX single contract (fallback for standard jobs)
    // 4. job.original_contract from /jobs endpoint
    const proj = projByJob[jn];
    const projContract = proj ? (proj.original_contract || 0) : 0;
    const sumContract = contractSumByJob[jn] || 0;
    const maxContract = contractByJob[jn] || 0;
    // Use the largest of projections vs sum — projections is most reliable but
    // for stone jobs the sum of lot contracts may be higher and more accurate
    const contractValue = Math.max(projContract, sumContract, maxContract) || (job.original_contract || 0);
    const backlogAmt = Math.max(0, contractValue - billedToDate);

    const netPosition = billedToDate - costToDate;

    // ── Monthly velocity: use last 90 days of AR invoices / 3 ──
    // Replaces the old "totalCost / monthsElapsed" which fabricated huge bleed
    // numbers by dividing multi-year job costs by just 4 months of 2026
    var monthsElapsed = monthIdx + 1; // e.g., April = 4
    var monthlyBillingEst = Math.round((recentBillingByJob[jn] || 0) / 3);
    // Monthly cost: use last 90 days billing as proxy for cost pace (billing tracks cost
    // for healthy jobs). For jobs with no recent billing, fall back to a realistic
    // job-lifetime average (cost / max 12 months to avoid dividing years of cost by 4)
    var jobLifetimeMonths = Math.max(12, monthsElapsed);
    var monthlyCostEst = monthlyBillingEst > 0
      ? Math.round(monthlyBillingEst * (costPosted / Math.max(billedToDate, 1)))
      : Math.round(costPosted / jobLifetimeMonths);
    var monthlyNetEst = monthlyBillingEst - monthlyCostEst;

    // ── Classification: red/yellow/green/retainage ──
    // Retainage jobs are demobilized (work complete, awaiting final payment).
    // They naturally have high costs + no recent billing — NOT a problem.
    // Monthly Billing jobs are in the billing queue — not stale by definition.
    var isRetainage = (job.job_status || '').toLowerCase() === 'retainage';
    var isMonthlyBilling = (job.job_status || '').toLowerCase() === 'monthly billing';
    let status = 'green';
    var billingActive = (recentBillingByJob[jn] || 0) > 0;
    // Also treat billing as "active" if billing-to-cost ratio is healthy (≥80%).
    // Jobs with $1.8M cost and $1.5M billed aren't "cold" — they're on a normal cycle.
    var billingRatioHealthy = costToDate > 10000 && billedToDate >= costToDate * 0.8;
    var hasSignificantBacklog = backlogAmt > 10000;
    if (isRetainage) {
      // Retainage: work done, waiting for final retainage release — not actionable
      status = 'retainage';
    } else if (netPosition < 0) {
      // Underwater: cost exceeds billing — always red
      status = 'red';
    } else if (!billingActive && !billingRatioHealthy && !isMonthlyBilling && hasSignificantBacklog && billedToDate > 0) {
      // Billing has gone cold on a job with money still left to bill — yellow
      // Skip if Monthly Billing status (in billing queue) or billing ratio is healthy
      status = 'yellow';
    }
    // Green: net positive with active billing, or new job not yet billed

    // ── Action Needed tags ──
    var actionNeeded = null;
    if (status === 'red') {
      if (billedToDate === 0 && costPosted > 0) {
        actionNeeded = 'never_billed';
      } else if (Math.abs(netPosition) > 50000) {
        actionNeeded = 'urgent';
      } else {
        actionNeeded = 'still_bleeding';
      }
    } else if (status === 'yellow') {
      actionNeeded = backlogAmt > 50000 ? 'urgent' : 'stale';
    }
    if (billedToDate > contractValue && contractValue > 0) {
      actionNeeded = 'overbilled';
    }

    // Bleed as % of contract — now based on net position not fake monthly rate
    var bleedPctOfContract = contractValue > 0 ? Math.round(Math.abs(monthlyNetEst) / contractValue * 1000) / 10 : 0;

    // Track expense type breakdown (company-wide + per-job)
    var jobEquip = 0, jobMat = 0, jobLabor = 0, jobSub = 0;
    for (const r of bvaRows) {
      const posted = r.cost_actual_posted || 0;
      const committed = r.cost_actual_committed || 0;
      const budget = r.cost_budget_revised || r.cost_budget_original || 0;
      var bucket = categorizeBVA(r);
      expenseBreakdown[bucket].budget += budget;
      expenseBreakdown[bucket].posted += posted;
      expenseBreakdown[bucket].committed += committed;
      if (bucket === 'equipment') { periodEquipmentCost += posted; jobEquip += posted; }
      else if (bucket === 'material') { jobMat += posted; }
      else if (bucket === 'labor') { jobLabor += posted; }
      else if (bucket === 'sub') { periodSubCost += posted; jobSub += posted; }
    }

    totalBilledToDate += billedToDate;
    totalCostToDate += costToDate;
    totalMonthlyBilling += currentAppBill;
    totalContractValue += contractValue;

    jobsReport.push({
      job_number: jn, job_name: job.job_name || jn, pm: job.project_manager || '',
      job_status: job.job_status || '',
      contract: Math.round(contractValue), billed_to_date: Math.round(billedToDate),
      cost_to_date: Math.round(costToDate), cost_with_committed: Math.round(costPosted + costCommitted),
      backlog: Math.round(backlogAmt), net_position: Math.round(netPosition),
      monthly_billing: Math.round(monthlyBillingEst), monthly_cost: Math.round(monthlyCostEst),
      monthly_net: Math.round(monthlyNetEst),
      status: status, action_needed: actionNeeded,
      bleed_pct_of_contract: bleedPctOfContract,
      equipment_cost: Math.round(jobEquip), material_cost: Math.round(jobMat),
      labor_cost: Math.round(jobLabor), sub_cost: Math.round(jobSub)
    });
  }

  // Sort: red first, then yellow, then green
  jobsReport.sort(function (a, b) {
    var rank = { red: 0, yellow: 1, green: 2 };
    var diff = rank[a.status] - rank[b.status];
    return diff !== 0 ? diff : a.net_position - b.net_position;
  });

  var redJobs = jobsReport.filter(function (j) { return j.status === 'red'; });
  var yellowJobs = jobsReport.filter(function (j) { return j.status === 'yellow'; });

  // PM summary — with red exposure, yellow bleed, and worst job
  var pmMap = {};
  for (var j of jobsReport) {
    var pm = j.pm || 'Unassigned';
    if (!pmMap[pm]) pmMap[pm] = { pm: pm, totalJobs: 0, redCount: 0, yellowCount: 0, greenCount: 0,
      netPosition: 0, monthlyBleed: 0, contractValue: 0,
      redExposure: 0, yellowBleed: 0, worstJob: null, worstJobNet: 0 };
    pmMap[pm].totalJobs++;
    pmMap[pm].netPosition += j.net_position;
    pmMap[pm].monthlyBleed += j.monthly_net;
    pmMap[pm].contractValue += j.contract;
    if (j.status === 'red') {
      pmMap[pm].redCount++;
      pmMap[pm].redExposure += j.net_position; // negative number
    } else if (j.status === 'yellow') {
      pmMap[pm].yellowCount++;
      pmMap[pm].yellowBleed += j.monthly_net; // negative number
    } else {
      pmMap[pm].greenCount++;
    }
    // Track worst job (most negative net position)
    if (j.net_position < pmMap[pm].worstJobNet) {
      pmMap[pm].worstJob = { job_number: j.job_number, job_name: j.job_name, net_position: j.net_position };
      pmMap[pm].worstJobNet = j.net_position;
    }
  }
  var pmSummary = Object.values(pmMap).filter(function (p) { return p.pm !== 'Unassigned'; }).sort(function (a, b) { return a.netPosition - b.netPosition; });

  // ── Monthly Revenue Breakdown from GL (real P&L data for 2026+) ──
  var monthlyRevBreakdown = [];
  var ytdEquipmentFromGL = 0; // sum of 5200.x accounts YTD
  var ytdSubFromGL = 0;       // sum of 5500.x accounts YTD
  if (glBalanceRows.length > 0) {
    var byMonth = {};
    for (var gi = 0; gi < glBalanceRows.length; gi++) {
      var gr = glBalanceRows[gi];
      var gp = parseInt(gr.fiscal_period);
      if (gp < 1 || gp > 12 || gp === 13) continue;
      if (!byMonth[gp]) byMonth[gp] = { revenue: 0, cogs: 0 };
      var gamt = gr.period_debit_balance_c != null ? gr.period_debit_balance_c : (gr.period_debit_balance || 0);
      var gtype = (gr.account_type || '').toLowerCase();
      var gacct = (gr.account_number || '').toString();
      if (gtype === 'income') byMonth[gp].revenue += Math.abs(gamt);
      else if (gtype === 'cost of goods sold') {
        byMonth[gp].cogs += gamt;
        // Accumulate equipment (5200.x) and sub (5500.x) for accurate % of revenue
        if (gacct.startsWith('5200')) ytdEquipmentFromGL += gamt;
        else if (gacct.startsWith('5500')) ytdSubFromGL += gamt;
      }
    }
    var mPeriods = Object.keys(byMonth).map(Number).sort(function (a, b) { return a - b; });
    for (var mi = 0; mi < mPeriods.length; mi++) {
      var mp = mPeriods[mi];
      var mrev = byMonth[mp].revenue;
      var mcogs = byMonth[mp].cogs;
      var mgp = mrev - mcogs;
      monthlyRevBreakdown.push({
        month: mp, month_name: MONTH_NAMES[mp - 1],
        revenue: Math.round(mrev), cogs: Math.round(mcogs),
        gross_profit: Math.round(mgp),
        gm_pct: mrev > 0 ? Math.round(mgp / mrev * 1000) / 10 : 0,
      });
    }
    // Filter out months with no actual data (future months showing $0)
    monthlyRevBreakdown = monthlyRevBreakdown.filter(function(m) {
      return m.revenue > 0 || m.cogs > 0;
    });
    console.log('[FI] Monthly GL breakdown: ' + monthlyRevBreakdown.length + ' months with data');
  }

  // Calculate aggregate metrics
  var totalBacklog = totalContractValue - totalBilledToDate;
  var revenueSignal = totalMonthlyBilling > 0 ? totalMonthlyBilling : (totalCostToDate > 0 ? totalCostToDate / 0.75 : 0);
  // Use GL-based YTD margin if available, otherwise estimate from billing vs cost
  var currentGmPct;
  if (monthlyRevBreakdown.length > 0) {
    // Use real YTD numbers from GL
    var ytdRev = 0, ytdCogs = 0;
    for (var yri = 0; yri < monthlyRevBreakdown.length; yri++) {
      ytdRev += monthlyRevBreakdown[yri].revenue;
      ytdCogs += monthlyRevBreakdown[yri].cogs;
    }
    currentGmPct = ytdRev > 0 ? ((ytdRev - ytdCogs) / ytdRev * 100) : ANNUAL_HISTORY[2025].gm_pct;
  } else {
    // Estimate: use billing vs total cost (not divided by job count — that was a bug)
    var grossProfit = revenueSignal > 0 ? (totalBilledToDate - totalCostToDate) : 0;
    currentGmPct = totalBilledToDate > 0 ? (grossProfit / totalBilledToDate * 100) : ANNUAL_HISTORY[2025].gm_pct;
  }
  // Equipment & sub %: compare against total billed (cumulative) or GL YTD revenue, not monthly billing
  var revBase = 0;
  if (monthlyRevBreakdown.length > 0) {
    for (var rbi = 0; rbi < monthlyRevBreakdown.length; rbi++) revBase += monthlyRevBreakdown[rbi].revenue;
  }
  // Equipment & sub %: use GL YTD actuals when available (period-matched to revenue)
  // Fall back to BVA cumulative only when GL data is absent
  var equipmentPct, subPct;
  if (revBase > 0 && ytdEquipmentFromGL > 0) {
    // GL path: both numerator and denominator are YTD — matches Plexxis P&L exactly
    equipmentPct = ytdEquipmentFromGL / revBase * 100;
    subPct = ytdSubFromGL > 0 ? (ytdSubFromGL / revBase * 100) : ANNUAL_HISTORY[2025].sub_pct;
    console.log('[FI] Cost structure from GL: equipment=$' + Math.round(ytdEquipmentFromGL/1000) + 'K (' + equipmentPct.toFixed(1) + '%), sub=$' + Math.round(ytdSubFromGL/1000) + 'K (' + (subPct).toFixed(1) + '%) of $' + Math.round(revBase/1000) + 'K revenue');
  } else if (revBase > 0) {
    // Fallback: BVA cumulative — less accurate but better than nothing
    equipmentPct = periodEquipmentCost / revBase * 100;
    subPct = periodSubCost / revBase * 100;
  } else {
    equipmentPct = ANNUAL_HISTORY[2025].equipment_pct;
    subPct = ANNUAL_HISTORY[2025].sub_pct;
  }
  var share = (SEASONALITY_SHARES[monthIdx] || 8) / 100;
  var annualPace = share > 0 ? totalMonthlyBilling / share : totalMonthlyBilling * 12;
  // Use live AR data if available, else fall back to 2025 historical
  var cashBalance = BALANCE_SHEET_HISTORY[2025].cash; // Cash still from balance sheet (no live endpoint yet)
  var arBalance = liveARBalance != null ? liveARBalance : BALANCE_SHEET_HISTORY[2025].ar;

  // Score everything
  var scoreMargin = scoreGrossMargin(currentGmPct, monthIdx);
  var scoreCash = scoreCashFlow(cashBalance, arBalance, totalMonthlyBilling);
  var sBacklog = scoreBacklog(totalBacklog, totalMonthlyBilling, monthIdx);
  var scoreCost = scoreCostStructure(equipmentPct, subPct);
  var scoreBilling = scoreBillingEfficiency(totalBilledToDate - totalCostToDate, totalCostToDate, redJobs.length, jobsReport.length);
  var totalScore = scoreMargin.score + scoreCash.score + sBacklog.score + scoreCost.score + scoreBilling.score;
  var grade = deriveGrade(totalScore);

  var metrics = {
    monthIdx: monthIdx, reportDateStr: reportDateStr,
    currentGmPct: Math.round(currentGmPct * 10) / 10,
    totalMonthlyBilling: Math.round(totalMonthlyBilling),
    totalMonthlyCost: Math.round(totalCostToDate / Math.max(monthIdx + 1, 1)),
    totalBilledToDate: Math.round(totalBilledToDate),
    totalCostToDate: Math.round(totalCostToDate),
    totalContractValue: Math.round(totalContractValue),
    totalBacklog: Math.round(totalBacklog),
    annualPace: Math.round(annualPace),
    equipmentPct: Math.round(equipmentPct * 10) / 10,
    subPct: Math.round(subPct * 10) / 10,
    redJobCount: redJobs.length,
    yellowJobCount: yellowJobs.length,
    greenJobCount: jobsReport.length - redJobs.length - yellowJobs.length,
    totalActiveJobs: jobsReport.length,
    totalScore: totalScore,
    // Expense type breakdown — budget/posted/committed per category with pctOfTotal
    costBreakdown: (function () {
      var totalPosted = expenseBreakdown.equipment.posted + expenseBreakdown.material.posted + expenseBreakdown.labor.posted + expenseBreakdown.sub.posted + expenseBreakdown.overhead.posted + expenseBreakdown.other.posted;
      function makeBucket(b) {
        return { budget: Math.round(b.budget), actual: Math.round(b.posted), committed: Math.round(b.committed), pctOfTotal: totalPosted > 0 ? Math.round(b.posted / totalPosted * 1000) / 10 : 0 };
      }
      return {
        equipment: makeBucket(expenseBreakdown.equipment),
        material:  makeBucket(expenseBreakdown.material),
        labor:     makeBucket(expenseBreakdown.labor),
        sub:       makeBucket(expenseBreakdown.sub),
        overhead:  makeBucket(expenseBreakdown.overhead),
        other:     makeBucket(expenseBreakdown.other),
      };
    })(),
  };

  // ── Backlog Supplemental Schedule ──
  var backlogSupplemental = null;
  var stoneNeighborhoods = (options && options.stoneNeighborhoods) || [];
  var repairJobNumbers = (options && options.repairJobNumbers) || [];

  // Always compute backlog supplemental — use historical averages as conservative floor
  // Historical data (2023-2025, 3 years):
  //   Stone residential completed: $5,028,245.84 → $1,676,082/yr annual run rate
  //   Repair/maintenance completed: $3,160,829.77 → $1,053,610/yr → $87,801/mo
  var STONE_ANNUAL_HIST = 1676082;   // $5,028,245.84 / 3 years
  var REPAIR_ANNUAL_HIST = 1053610;  // $3,160,829.77 / 3 years
  var REPAIR_MONTHLY_HIST = 87801;   // annual / 12

  {
    // Stone pipeline: unreleased lots × avg value per builder
    var stoneByBuilder = {};
    var totalPipelineValue = 0;
    var totalUnreleasedLots = 0;

    for (var si = 0; si < stoneNeighborhoods.length; si++) {
      var n = stoneNeighborhoods[si];
      var njn = n.job_number;
      var avgVal = n.avg_lot_value || 0;
      var contractedForJob = contractSumByJob[njn] || 0;
      var contractedLots = avgVal > 0 ? Math.round(contractedForJob / avgVal) : 0;
      var unreleased = Math.max(0, (n.total_planned_lots || 0) - contractedLots);
      var pipelineVal = unreleased * avgVal;

      totalPipelineValue += pipelineVal;
      totalUnreleasedLots += unreleased;

      var builder = n.builder || 'Unknown';
      if (!stoneByBuilder[builder]) stoneByBuilder[builder] = { planned: 0, contracted: 0, unreleased: 0, pipeline: 0 };
      stoneByBuilder[builder].planned += n.total_planned_lots || 0;
      stoneByBuilder[builder].contracted += contractedLots;
      stoneByBuilder[builder].unreleased += unreleased;
      stoneByBuilder[builder].pipeline += pipelineVal;
    }

    // If no neighborhood data, use conservative historical annual estimate
    // Scale by remaining months in year for pipeline value
    var remainingMonths = 12 - monthIdx;
    var stoneBasis = totalPipelineValue > 0 ? 'lots' : 'historical';
    if (totalPipelineValue === 0) {
      totalPipelineValue = Math.round(STONE_ANNUAL_HIST * remainingMonths / 12);
    }

    // Repair/maintenance soft backlog
    var repairBilledTotal = 0;
    var repairJobCount = 0;
    for (var ri = 0; ri < jobsReport.length; ri++) {
      if (repairJobNumbers.indexOf(jobsReport[ri].job_number) >= 0) {
        repairBilledTotal += jobsReport[ri].billed_to_date;
        repairJobCount++;
      }
    }
    // Use higher of: current TTM rate or historical average (conservative floor)
    var repairMonthlyRate = repairBilledTotal > 0 ? Math.round(repairBilledTotal / 12) : 0;
    var repairMonthlyUsed = Math.max(repairMonthlyRate, REPAIR_MONTHLY_HIST);
    var repairBasis = repairMonthlyRate >= REPAIR_MONTHLY_HIST ? 'TTM' : 'historical avg';
    var repairSoftBacklog = Math.round(repairMonthlyUsed * 4 * 0.65);

    var adjustedTotal = totalBacklog + totalPipelineValue + repairSoftBacklog;
    var monthlyBurn = sBacklog.monthly_burn || 1;
    var adjustedMonths = monthlyBurn > 0 ? Math.round(adjustedTotal / monthlyBurn * 10) / 10 : 0;

    backlogSupplemental = {
      contracted_backlog: Math.round(totalBacklog),
      stone_pipeline: {
        value: Math.round(totalPipelineValue),
        unreleased_lots: totalUnreleasedLots,
        by_builder: stoneByBuilder,
        basis: stoneBasis,
      },
      repair_maintenance: {
        trailing_12mo: Math.round(repairBilledTotal),
        monthly_rate: repairMonthlyUsed,
        soft_backlog: repairSoftBacklog,
        job_count: repairJobCount,
        basis: repairBasis,
      },
      adjusted_total: Math.round(adjustedTotal),
      adjusted_months: adjustedMonths,
      contracted_months: Math.round((sBacklog.backlog_months || 0) * 10) / 10,
    };
    console.log('[FI] Backlog supplemental: contracted $' + Math.round(totalBacklog/1000) + 'K + pipeline $' + Math.round(totalPipelineValue/1000) + 'K (' + stoneBasis + ') + repair $' + Math.round(repairSoftBacklog/1000) + 'K (' + repairBasis + ') = adjusted $' + Math.round(adjustedTotal/1000) + 'K (' + adjustedMonths + ' months)');
  }

  var actions = generateActions(metrics, { margin: scoreMargin, cashflow: scoreCash, backlog: sBacklog, cost: scoreCost, billing: scoreBilling });

  // Add supplemental backlog action if meaningful gap
  if (backlogSupplemental && backlogSupplemental.adjusted_months - backlogSupplemental.contracted_months > 0.5) {
    actions.months6.push({
      severity: 'info',
      category: 'Backlog Supplemental',
      text: 'Adjusted backlog: $' + (backlogSupplemental.adjusted_total >= 1000000 ? (backlogSupplemental.adjusted_total / 1000000).toFixed(1) + 'M' : Math.round(backlogSupplemental.adjusted_total / 1000) + 'K') +
        ' (' + backlogSupplemental.adjusted_months + ' months) vs contracted $' +
        (backlogSupplemental.contracted_backlog >= 1000000 ? (backlogSupplemental.contracted_backlog / 1000000).toFixed(1) + 'M' : Math.round(backlogSupplemental.contracted_backlog / 1000) + 'K') +
        ' (' + backlogSupplemental.contracted_months + ' months). Stone pipeline adds $' +
        (backlogSupplemental.stone_pipeline.value >= 1000000 ? (backlogSupplemental.stone_pipeline.value / 1000000).toFixed(1) + 'M' : Math.round(backlogSupplemental.stone_pipeline.value / 1000) + 'K') +
        ' from ' + backlogSupplemental.stone_pipeline.unreleased_lots + ' unreleased lots.'
    });
  }

  var winConditions = buildWinConditions(metrics, { cashflow: scoreCash, backlog: sBacklog });

  console.log('[FI] Report complete — score:', totalScore, '/', 100, '(' + grade.letter + ')');

  return {
    meta: { report_date: reportDateStr, month_name: MONTH_NAMES[monthIdx], month_idx: monthIdx, year: year, generated_at: new Date().toISOString(), include_committed: includeCommitted, warnings: warnings },
    score: { total: totalScore, grade: grade.letter, status_label: grade.label, traffic_light: totalScore >= 75 ? 'green' : totalScore >= 50 ? 'yellow' : 'red',
      dimensions: { margin: scoreMargin, cashflow: scoreCash, backlog: sBacklog, cost: scoreCost, billing: scoreBilling } },
    metrics: metrics, backlog_supplemental: backlogSupplemental, pm_summary: pmSummary, jobs_report: jobsReport, monthly_revenue: monthlyRevBreakdown,
    job_costing_summary: {
      total_jobs: jobsReport.length,
      red_count: redJobs.length, yellow_count: yellowJobs.length,
      green_count: jobsReport.length - redJobs.length - yellowJobs.length,
      red_exposure: Math.round(redJobs.reduce(function (s, j) { return s + j.net_position; }, 0)),
      yellow_monthly_bleed: Math.round(yellowJobs.reduce(function (s, j) { return s + j.monthly_net; }, 0)),
      total_net_position: Math.round(totalBilledToDate - totalCostToDate),
      month_label: MONTH_NAMES[monthIdx],
    },
    actions: actions, win_conditions: winConditions,
    historical: {
      annual_summary: Object.entries(ANNUAL_HISTORY).map(function (e) { return Object.assign({ year: parseInt(e[0]) }, e[1], { balance: BALANCE_SHEET_HISTORY[e[0]] || {} }); }),
      monthly_gm_baseline: MONTHLY_GM_BASELINE,
      seasonality_shares: SEASONALITY_SHARES,
    },
  };
}

module.exports = { buildReport, MONTHLY_GM_BASELINE, SEASONALITY_SHARES, ANNUAL_HISTORY, BALANCE_SHEET_HISTORY, WIN_CONDITIONS, MONTH_NAMES };
