// plexxis.js — Plexxis API client for JRE Production Board
// Handles OAuth2, contract/invoice queries, and response caching

const PLEXXIS_BASE = 'https://jre.plexxis.software/ords/db1/dataverse';

let _token = null;
let _tokenExpiry = 0;

// ── OAuth2 Authentication ──
async function getToken() {
  if (_token && Date.now() < _tokenExpiry) return _token;

  const clientId = process.env.PLEXXIS_CLIENT_ID;
  const clientSecret = process.env.PLEXXIS_CLIENT_SECRET;
  if (!clientId || !clientSecret) throw new Error('PLEXXIS_CLIENT_ID and PLEXXIS_CLIENT_SECRET required');

  const encoded = Buffer.from(clientId + ':' + clientSecret).toString('base64');
  const resp = await fetch(PLEXXIS_BASE + '/oauth/token', {
    method: 'POST',
    headers: {
      'Authorization': 'Basic ' + encoded,
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body: 'grant_type=client_credentials'
  });

  if (!resp.ok) throw new Error('Plexxis auth failed: ' + resp.status);
  const data = await resp.json();
  _token = data.access_token;
  _tokenExpiry = Date.now() + ((data.expires_in || 3600) - 60) * 1000;
  return _token;
}

// ── Generic API call ──
async function plexxisFetch(endpoint, query = {}) {
  const token = await getToken();
  const q = Object.keys(query).length ? '&q=' + encodeURIComponent(JSON.stringify(query)) : '';
  const url = PLEXXIS_BASE + endpoint + '?limit=500' + q;
  const resp = await fetch(url, { headers: { 'Authorization': 'Bearer ' + token } });
  if (!resp.ok) throw new Error('Plexxis API error: ' + resp.status + ' on ' + endpoint);
  const data = await resp.json();

  let items = data.items || [];
  let next = data.hasMore ? data.next : null;
  while (next) {
    const nextResp = await fetch(next.$ref || next, { headers: { 'Authorization': 'Bearer ' + token } });
    if (!nextResp.ok) break;
    const nextData = await nextResp.json();
    items = items.concat(nextData.items || []);
    next = nextData.hasMore ? nextData.next : null;
  }

  return items;
}

// ── Simple cache ──
const _cache = {};
const CACHE_TTL = 5 * 60 * 1000; // 5 minutes

function cached(key, fn) {
  return async function (...args) {
    const cacheKey = key + ':' + JSON.stringify(args);
    const entry = _cache[cacheKey];
    if (entry && Date.now() - entry.ts < CACHE_TTL) return entry.data;
    const data = await fn(...args);
    _cache[cacheKey] = { data, ts: Date.now() };
    return data;
  };
}

// ══════════════════════════════════════════════════════════
// FEATURE 1A: Job Financials — Budget vs. Actual for any job
// ══════════════════════════════════════════════════════════

const getJobFinancials = cached('financials', async function (jobNumber) {
  // Pull ALL contracts for this job (lots, base, extras, everything)
  const allContracts = await plexxisFetch('/contracts', {
    job_number: { $eq: jobNumber }
  });

  // Pull all invoice details for this job
  const invoiceDetails = await plexxisFetch('/ar_invoice_details', {
    job_number: { $eq: jobNumber }
  });

  // Sum invoiced amounts by contract reference
  const invoicedByRef = {};
  let totalBilled = 0;
  invoiceDetails.forEach(d => {
    const amt = d.line_amount || 0;
    invoicedByRef[d.contract_ref] = (invoicedByRef[d.contract_ref] || 0) + amt;
    totalBilled += amt;
  });

  // Calculate contract totals
  let contractValue = 0;
  let budgetCost = 0;
  let baseContractValue = 0;
  let extrasValue = 0;
  let extrasCount = 0;

  const contractLines = [];

  for (const c of allContracts) {
    const approved = c.approved_amount || 0;
    const budget = c.budget_cost || 0;
    const billed = invoicedByRef[c.reference] || 0;
    const isExtra = (c.contract_type || '').toLowerCase().includes('extra');

    contractValue += approved;
    budgetCost += budget;

    if (isExtra) {
      extrasValue += approved;
      extrasCount++;
    } else {
      baseContractValue += approved;
    }

    if (approved > 0) {
      contractLines.push({
        ref: c.reference,
        description: c.description || '',
        type: c.contract_type || 'Base',
        approved,
        budget,
        billed,
        outstanding: approved - billed,
        billed_pct: approved > 0 ? Math.round((billed / approved) * 100) : 0,
        margin_pct: approved > 0 ? Math.round((1 - budget / approved) * 100) : 0,
      });
    }
  }

  const outstanding = contractValue - totalBilled;
  const projectedMargin = contractValue > 0 ? Math.round((1 - budgetCost / contractValue) * 100) : 0;
  const billedPct = contractValue > 0 ? Math.round((totalBilled / contractValue) * 100) : 0;

  return {
    job_number: jobNumber,
    contract_value: contractValue,
    base_contract: baseContractValue,
    extras_value: extrasValue,
    extras_count: extrasCount,
    budget_cost: budgetCost,
    projected_margin_pct: projectedMargin,
    projected_margin_dollars: contractValue - budgetCost,
    total_billed: totalBilled,
    outstanding,
    billed_pct: billedPct,
    contract_lines: contractLines.sort((a, b) => a.ref.localeCompare(b.ref)),
  };
});


// ══════════════════════════════════════════════════════════
// FEATURE 1B: Stone Lot Panel — unbilled lots for a job
// ══════════════════════════════════════════════════════════

const getUnbilledLots = cached('lots', async function (jobNumber) {
  const contracts = await plexxisFetch('/contracts', {
    job_number: { $eq: jobNumber },
    contract_type: { $eq: 'Lot' }
  });

  const invoiceDetails = await plexxisFetch('/ar_invoice_details', {
    job_number: { $eq: jobNumber }
  });

  const invoiced = {};
  invoiceDetails.forEach(d => {
    invoiced[d.contract_ref] = (invoiced[d.contract_ref] || 0) + (d.line_amount || 0);
  });

  const extras = await plexxisFetch('/contracts', {
    job_number: { $eq: jobNumber },
    contract_type: { $like: '%Extra%' }
  });

  const extrasByLot = {};
  extras.forEach(e => {
    const parentRef = 'L-' + e.reference.split('-')[1];
    if (!extrasByLot[parentRef]) extrasByLot[parentRef] = [];
    const inv = invoiced[e.reference] || 0;
    extrasByLot[parentRef].push({
      ref: e.reference,
      description: e.description,
      approved: e.approved_amount || 0,
      invoiced: inv,
      outstanding: (e.approved_amount || 0) - inv,
    });
  });

  const lots = [];
  for (const c of contracts) {
    const inv = invoiced[c.reference] || 0;
    const approved = c.approved_amount || 0;
    if (approved <= 0) continue;
    const pct = Math.round((inv / approved) * 100);
    if (pct >= 100) continue;

    const lotExtras = extrasByLot[c.reference] || [];
    const extrasTotal = lotExtras.reduce((s, e) => s + e.approved, 0);
    const extrasInvoiced = lotExtras.reduce((s, e) => s + e.invoiced, 0);

    lots.push({
      ref: c.reference,
      contract_id: c.contract_id,
      description: c.description,
      approved: approved,
      invoiced: inv,
      outstanding: approved - inv,
      invoiced_pct: pct,
      budget_cost: c.budget_cost || 0,
      margin_pct: approved > 0 ? Math.round((1 - (c.budget_cost || 0) / approved) * 100) : 0,
      extras_count: lotExtras.length,
      extras_value: extrasTotal,
      extras_invoiced: extrasInvoiced,
      ref_date: c.reference_date,
    });
  }

  lots.sort((a, b) => a.ref.localeCompare(b.ref));
  return lots;
});


// ══════════════════════════════════════════════════════════
// FEATURE 1B: Stone Summary — all neighborhoods w/ unbilled lots
// ══════════════════════════════════════════════════════════

const getStoneSummary = cached('summary', async function () {
  const statusValues = ['Work in Progress - Green', 'Work in Progress - Yellow', 'Work in Progress - Red'];
  let allJobs = [];

  for (const status of statusValues) {
    const jobs = await plexxisFetch('/jobs', {
      job_status: { $eq: status },
      job_type: { $eq: 'Residential' }
    });
    allJobs = allJobs.concat(jobs);
  }

  const results = [];
  for (const job of allJobs) {
    try {
      const lots = await getUnbilledLots(job.job_number);
      const totalOutstanding = lots.reduce((s, l) => s + l.outstanding, 0);

      results.push({
        job_number: job.job_number,
        job_name: job.job_name,
        customer: job.customer_name,
        pm: job.project_manager,
        city: job.city,
        total_unbilled_lots: lots.length,
        total_outstanding: totalOutstanding,
        lots: lots,
      });
    } catch (e) {
      console.error('Error fetching lots for', job.job_number, e.message);
    }
  }

  const active = results.filter(r => r.total_unbilled_lots > 0);
  active.sort((a, b) => b.total_outstanding - a.total_outstanding);

  return {
    total_neighborhoods: allJobs.length,
    active_neighborhoods: active.length,
    total_unbilled_lots: active.reduce((s, r) => s + r.total_unbilled_lots, 0),
    total_outstanding: active.reduce((s, r) => s + r.total_outstanding, 0),
    neighborhoods: active,
  };
});


// ══════════════════════════════════════════════════════════
// FEATURE 1C: Reconciliation — Plexxis vs Board comparison
// ══════════════════════════════════════════════════════════

const getActiveJobs = cached('activeJobs', async function () {
  const statusValues = [
    'Work in Progress - Green',
    'Work in Progress - Yellow',
    'Work in Progress - Red',
    'Monthly Billing'
  ];
  let allJobs = [];

  for (const status of statusValues) {
    const jobs = await plexxisFetch('/jobs', {
      job_status: { $eq: status }
    });
    allJobs = allJobs.concat(jobs);
  }

  return allJobs.map(j => ({
    job_number: j.job_number,
    job_name: j.job_name,
    customer: j.customer_name,
    pm: j.project_manager,
    status: j.job_status,
    job_type: j.job_type,
    division: j.division,
    city: j.city,
    start_date: j.start_date,
    est_completion: j.est_completion_date,
    original_contract: j.original_contract || 0,
  }));
});


// ══════════════════════════════════════════════════════════
// Material SOV Breakdown — for Billing Engine
// ══════════════════════════════════════════════════════════

const getMaterialBreakdown = cached('matbreakdown', async function (jobNumber) {
  // Step 1: Get the job's financials (contract value, total budget cost)
  const financials = await getJobFinancials(jobNumber);
  if (!financials || financials.contract_value === 0) {
    return { has_sov: false, contract_value: 0, material_billable: 0, material_cost: 0, margin_amount: 0, margin_pct: 0 };
  }

  // Step 2: Pull budget(s) for this job
  let budgets = [];
  try {
    budgets = await plexxisFetch('/budgets', { job_number: { $eq: jobNumber } });
  } catch (e) {
    // budgets endpoint might not exist or return empty — fall back
  }

  // Step 3: If we have budgets, pull budget details and filter for material lines
  let materialBudgetCost = 0;
  let totalBudgetCost = 0;
  let hasBudgetDetails = false;

  for (const budget of budgets) {
    const budgetId = budget.budget_id || budget.id;
    if (!budgetId) continue;

    try {
      const details = await plexxisFetch('/budget_details', { budget_id: { $eq: budgetId } });
      if (details && details.length > 0) {
        hasBudgetDetails = true;
        for (const d of details) {
          const cost = d.total_cost || (d.quantity || 0) * (d.unit_cost || 0);
          totalBudgetCost += cost;

          // Material lines: tab = "MAT" OR cost code ends in .02
          const isMaterial = (d.tab && d.tab.toUpperCase() === 'MAT') ||
            (d.expense_type && d.expense_type.toLowerCase() === 'material') ||
            (d.cost_code && d.cost_code.match(/\.02$/));

          if (isMaterial) {
            materialBudgetCost += cost;
          }
        }
      }
    } catch (e) {
      // budget_details query failed — continue
    }
  }

  const contractValue = financials.contract_value;
  const budgetCost = financials.budget_cost || totalBudgetCost;

  // If we have budget details with material breakdown, calculate proportional billable
  if (hasBudgetDetails && totalBudgetCost > 0 && materialBudgetCost > 0) {
    // Material's share of the contract value = (material_cost / total_budget_cost) × contract_value
    const materialBillable = Math.round((materialBudgetCost / totalBudgetCost) * contractValue);
    const marginAmount = materialBillable - materialBudgetCost;
    const marginPct = materialBillable > 0 ? Math.round((marginAmount / materialBillable) * 100) : 0;

    return {
      has_sov: true,
      contract_value: contractValue,
      budget_cost: budgetCost,
      material_billable: materialBillable,
      material_cost: materialBudgetCost,
      material_pct_of_contract: Math.round((materialBillable / contractValue) * 100),
      margin_amount: marginAmount,
      margin_pct: marginPct,
      total_budget_cost: totalBudgetCost,
    };
  }

  // Fallback: we have contract data from Plexxis but no budget detail breakdown
  // Use budget_cost from contracts as a proxy for total cost
  // Material cost estimated from budget_cost × material ratio
  if (budgetCost > 0) {
    // We know the total budget but not the material split
    // Return contract/budget data so the server can apply the 54% rule
    return {
      has_sov: false,
      contract_value: contractValue,
      budget_cost: budgetCost,
      material_billable: 0,
      material_cost: 0,
      margin_amount: 0,
      margin_pct: 0,
    };
  }

  return {
    has_sov: false,
    contract_value: contractValue,
    budget_cost: 0,
    material_billable: 0,
    material_cost: 0,
    margin_amount: 0,
    margin_pct: 0,
  };
});


// ── Clear cache ──
function clearCache() {
  Object.keys(_cache).forEach(k => delete _cache[k]);
}

module.exports = {
  getUnbilledLots,
  getStoneSummary,
  getJobFinancials,
  getMaterialBreakdown,
  getActiveJobs,
  clearCache,
};
