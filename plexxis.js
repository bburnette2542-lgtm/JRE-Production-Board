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

// ── Generic API call with pagination ──
async function plexxisFetch(endpoint, query = {}, limit = 500) {
  const token = await getToken();
  const q = Object.keys(query).length ? '&q=' + encodeURIComponent(JSON.stringify(query)) : '';
  const url = PLEXXIS_BASE + endpoint + '?limit=' + limit + q;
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
// Stone Lot Functions (existing)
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
// Material Intelligence Functions (new)
// ══════════════════════════════════════════════════════════

// Get budget details for a specific job
const getBudgetDetails = cached('budget', async function (jobNumber) {
  const details = await plexxisFetch('/budget_details', {
    job_number: { $eq: jobNumber }
  });

  const summary = {
    job_number: jobNumber,
    job_name: details.length > 0 ? details[0].job_name : jobNumber,
    lines: [],
    totals: { material: 0, labor: 0, equipment: 0, subcontract: 0, other: 0, total: 0 }
  };

  for (const d of details) {
    const cost = d.total_cost || 0;
    const expType = (d.expense_type || '').toLowerCase();

    if (expType.includes('material')) summary.totals.material += cost;
    else if (expType.includes('labor')) summary.totals.labor += cost;
    else if (expType.includes('equipment')) summary.totals.equipment += cost;
    else if (expType.includes('sub')) summary.totals.subcontract += cost;
    else summary.totals.other += cost;
    summary.totals.total += cost;

    summary.lines.push({
      budget_detail_id: d.budget_detail_id,
      description: d.description,
      cost_code: d.cost_code,
      expense_type: d.expense_type,
      tab: d.tab,
      item_id: d.item_id,
      item_code: d.item_code,
      quantity: d.quantity,
      uom: d.uom,
      unit_cost: d.unit_cost,
      total_cost: cost,
      dimension_code: d.dimension_code,
    });
  }

  return summary;
});

// Get budget vs actual for a job
const getBudgetVsActual = cached('bva', async function (jobNumber) {
  const data = await plexxisFetch('/job_budget_vs_actual', {
    job_number: { $eq: jobNumber }
  });

  const result = {
    job_number: jobNumber,
    job_name: data.length > 0 ? data[0].job_name : jobNumber,
    lines: [],
    totals: {
      budget_original: 0, budget_revised: 0,
      actual_posted: 0, actual_committed: 0, actual_total: 0,
      variance: 0
    }
  };

  for (const d of data) {
    const budgetRev = (d.cost_budget_revised || 0);
    const actualTotal = (d.cost_actual_total || 0);

    result.totals.budget_original += (d.cost_budget_original || 0);
    result.totals.budget_revised += budgetRev;
    result.totals.actual_posted += (d.cost_actual_posted || 0);
    result.totals.actual_committed += (d.cost_actual_committed || 0);
    result.totals.actual_total += actualTotal;

    result.lines.push({
      expense_type: d.expense_type,
      cost_code: d.cost_code,
      division: d.division,
      budget_original: d.cost_budget_original || 0,
      budget_extras: d.cost_budget_extras || 0,
      budget_revised: budgetRev,
      actual_posted: d.cost_actual_posted || 0,
      actual_committed: d.cost_actual_committed || 0,
      actual_total: actualTotal,
      variance: budgetRev - actualTotal,
      hours_budget: d.hours_budget_revised || 0,
      hours_actual: d.hours_actual_total || 0,
    });
  }

  result.totals.variance = result.totals.budget_revised - result.totals.actual_total;
  return result;
});

// Get all active WIP jobs from Plexxis
const getActiveJobs = cached('activejobs', async function () {
  const statusValues = ['Work in Progress - Green', 'Work in Progress - Yellow', 'Work in Progress - Red'];
  let allJobs = [];

  for (const status of statusValues) {
    const jobs = await plexxisFetch('/jobs', { job_status: { $eq: status } });
    allJobs = allJobs.concat(jobs);
  }

  return allJobs.map(j => ({
    job_id: j.job_id,
    job_number: j.job_number,
    job_name: j.job_name,
    job_type: j.job_type,
    job_status: j.job_status,
    customer: j.customer_name,
    pm: j.project_manager,
    division: j.division,
    original_contract: j.original_contract,
    original_estimate: j.original_estimate,
  }));
});

// Material overview: budget vs actual for material lines across all active jobs
const getMaterialOverview = cached('matoverview', async function () {
  const jobs = await getActiveJobs();
  const overview = [];

  for (const job of jobs) {
    if (!job.job_number) continue;
    try {
      const bva = await getBudgetVsActual(job.job_number);
      const matLines = bva.lines.filter(l =>
        (l.expense_type || '').toLowerCase().includes('material')
      );
      if (matLines.length === 0) continue;

      const matBudget = matLines.reduce((s, l) => s + l.budget_revised, 0);
      const matActual = matLines.reduce((s, l) => s + l.actual_total, 0);
      const matCommitted = matLines.reduce((s, l) => s + l.actual_committed, 0);
      const pctUsed = matBudget > 0 ? Math.round((matActual / matBudget) * 100) : 0;

      overview.push({
        job_number: job.job_number,
        job_name: job.job_name,
        customer: job.customer,
        pm: job.pm,
        division: job.division,
        contract_value: job.original_contract || 0,
        material_budget: matBudget,
        material_actual: matActual,
        material_committed: matCommitted,
        material_variance: matBudget - matActual,
        material_pct_used: pctUsed,
        status: pctUsed > 100 ? 'overrun' : pctUsed > 85 ? 'warning' : 'ok',
        cost_codes: matLines.map(l => ({
          cost_code: l.cost_code,
          division: l.division,
          budget: l.budget_revised,
          actual: l.actual_total,
          committed: l.actual_committed,
          variance: l.variance,
        })),
      });
    } catch (e) {
      console.error('Intel error for', job.job_number, e.message);
    }
  }

  overview.sort((a, b) => {
    const order = { overrun: 0, warning: 1, ok: 2 };
    if (order[a.status] !== order[b.status]) return order[a.status] - order[b.status];
    return b.material_pct_used - a.material_pct_used;
  });

  return {
    total_jobs: overview.length,
    overruns: overview.filter(j => j.status === 'overrun').length,
    warnings: overview.filter(j => j.status === 'warning').length,
    total_material_budget: overview.reduce((s, j) => s + j.material_budget, 0),
    total_material_actual: overview.reduce((s, j) => s + j.material_actual, 0),
    jobs: overview,
  };
});

function clearCache() {
  Object.keys(_cache).forEach(k => delete _cache[k]);
}

module.exports = {
  getUnbilledLots,
  getStoneSummary,
  getBudgetDetails,
  getBudgetVsActual,
  getActiveJobs,
  getMaterialOverview,
  clearCache
};
