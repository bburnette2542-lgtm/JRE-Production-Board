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
const CACHE_TTL = 5 * 60 * 1000;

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

// ── Get unbilled lots for a specific job ──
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
      approved,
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

// ── Get ALL residential neighborhoods with unbilled lots ──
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
        lots,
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

// ── Get financials for a single job (contract/billing view) ──
const getJobFinancials = cached('financials', async function (jobNumber) {
  const contracts = await plexxisFetch('/contracts', {
    job_number: { $eq: jobNumber }
  });

  const invoices = await plexxisFetch('/ar_invoices', {
    main_job_number: { $eq: jobNumber }
  });

  const approved = contracts.filter(c => c.contract_status !== 'Void');
  const totalApproved = approved.reduce((s, c) => s + (c.approved_amount || 0), 0);
  const budgetLab = approved.reduce((s, c) => s + (c.budget_lab || 0), 0);
  const budgetMat = approved.reduce((s, c) => s + (c.budget_mat || 0), 0);
  const budgetEqp = approved.reduce((s, c) => s + (c.budget_eqp || 0), 0);
  const budgetSub = approved.reduce((s, c) => s + (c.budget_sub || 0), 0);
  const budgetMsc = approved.reduce((s, c) => s + (c.budget_msc || 0), 0);
  const budgetCost = approved.reduce((s, c) => s + (c.budget_cost || 0), 0);

  const extras = approved.filter(c => c.contract_type !== 'Contract');
  const extrasValue = extras.reduce((s, c) => s + (c.approved_amount || 0), 0);

  const totalBilled = invoices.reduce((s, i) => s + (i.full_sales || 0), 0);
  const totalPaid = invoices.reduce((s, i) => s + (i.paid_amount || 0), 0);
  const totalOutstanding = invoices.reduce((s, i) => s + (i.outstanding_amount || 0), 0);
  const holdback = invoices.reduce((s, i) => s + (i.holdback || 0), 0);

  return {
    job_number: jobNumber,
    contract_value: totalApproved,
    budget_cost: budgetCost,
    budget_margin: totalApproved - budgetCost,
    margin_pct: totalApproved > 0 ? Math.round((1 - budgetCost / totalApproved) * 100) : 0,
    budget_lab: budgetLab,
    budget_mat: budgetMat,
    budget_eqp: budgetEqp,
    budget_sub: budgetSub,
    budget_msc: budgetMsc,
    extras_count: extras.length,
    extras_value: extrasValue,
    total_billed: totalBilled,
    total_paid: totalPaid,
    total_outstanding: totalOutstanding,
    holdback,
    billed_pct: totalApproved > 0 ? Math.round(totalBilled / totalApproved * 100) : 0,
    collected_pct: totalBilled > 0 ? Math.round(totalPaid / totalBilled * 100) : 0,
  };
});

// ── Get financials for a batch of job numbers ──
async function getBatchFinancials(jobNumbers) {
  if (!jobNumbers || !jobNumbers.length) return { job_count: 0, jobs: {} };

  const results = {};
  const batchSize = 10;
  
  for (let i = 0; i < jobNumbers.length; i += batchSize) {
    const batch = jobNumbers.slice(i, i + batchSize);
    const promises = batch.map(async (jn) => {
      try {
        const fin = await getJobFinancials(jn);
        if (fin.contract_value === 0 && fin.budget_cost === 0 && fin.total_billed === 0) return null;
        return fin;
      } catch (e) {
        console.error('Financials error for', jn, e.message);
        return null;
      }
    });
    const batchResults = await Promise.all(promises);
    batchResults.forEach(r => { if (r) results[r.job_number] = r; });
  }

  return {
    job_count: Object.keys(results).length,
    total_contract_value: Object.values(results).reduce((s, r) => s + r.contract_value, 0),
    total_budget_cost: Object.values(results).reduce((s, r) => s + r.budget_cost, 0),
    total_billed: Object.values(results).reduce((s, r) => s + r.total_billed, 0),
    total_outstanding: Object.values(results).reduce((s, r) => s + r.total_outstanding, 0),
    jobs: results,
  };
}

// ══════════════════════════════════════════════════════════════
// BUDGET VS ACTUAL (actual cost tracking from Plexxis)
// Uses /job_budget_vs_actual endpoint
// ══════════════════════════════════════════════════════════════

const getJobBudgetVsActual = cached('bva', async function (jobNumber) {
  const rows = await plexxisFetch('/job_budget_vs_actual', {
    job_number: { $eq: jobNumber }
  });

  const byType = {};
  let totalBudgetRevised = 0, totalActualPosted = 0, totalActualCommitted = 0;
  let totalActualTotal = 0, totalBudgetOriginal = 0, totalBudgetExtras = 0;

  for (const r of rows) {
    const type = r.expense_type || 'Other';
    if (!byType[type]) {
      byType[type] = {
        expense_type: type,
        budget_original: 0, budget_extras: 0, budget_revised: 0,
        actual_committed: 0, actual_posted: 0, actual_total: 0,
        hours_budget: 0, hours_actual: 0,
      };
    }
    const t = byType[type];
    t.budget_original += r.cost_budget_original || 0;
    t.budget_extras += r.cost_budget_extras || 0;
    t.budget_revised += r.cost_budget_revised || 0;
    t.actual_committed += r.cost_actual_committed || 0;
    t.actual_posted += r.cost_actual_posted || 0;
    t.actual_total += r.cost_actual_total || 0;
    t.hours_budget += r.hours_budget_revised || 0;
    t.hours_actual += r.hours_actual_total || 0;

    totalBudgetOriginal += r.cost_budget_original || 0;
    totalBudgetExtras += r.cost_budget_extras || 0;
    totalBudgetRevised += r.cost_budget_revised || 0;
    totalActualPosted += r.cost_actual_posted || 0;
    totalActualCommitted += r.cost_actual_committed || 0;
    totalActualTotal += r.cost_actual_total || 0;
  }

  const byDivision = {};
  for (const r of rows) {
    const div = r.division || 'Not Specified';
    if (!byDivision[div]) {
      byDivision[div] = { division: div, budget_revised: 0, actual_total: 0, actual_posted: 0, actual_committed: 0 };
    }
    const d = byDivision[div];
    d.budget_revised += r.cost_budget_revised || 0;
    d.actual_total += r.cost_actual_total || 0;
    d.actual_posted += r.cost_actual_posted || 0;
    d.actual_committed += r.cost_actual_committed || 0;
  }

  const variance = totalBudgetRevised - totalActualTotal;
  const rnd = v => Math.round(v * 100) / 100;

  return {
    job_number: jobNumber,
    summary: {
      budget_original: rnd(totalBudgetOriginal),
      budget_extras: rnd(totalBudgetExtras),
      budget_revised: rnd(totalBudgetRevised),
      actual_posted: rnd(totalActualPosted),
      actual_committed: rnd(totalActualCommitted),
      actual_total: rnd(totalActualTotal),
      variance: rnd(variance),
      variance_pct: totalBudgetRevised > 0 ? Math.round((variance / totalBudgetRevised) * 100) : 0,
    },
    by_expense_type: Object.values(byType).map(t => ({
      ...t,
      budget_original: rnd(t.budget_original), budget_extras: rnd(t.budget_extras),
      budget_revised: rnd(t.budget_revised), actual_committed: rnd(t.actual_committed),
      actual_posted: rnd(t.actual_posted), actual_total: rnd(t.actual_total),
      variance: rnd(t.budget_revised - t.actual_total),
    })),
    by_division: Object.values(byDivision)
      .filter(d => d.budget_revised !== 0 || d.actual_total !== 0)
      .map(d => ({
        ...d,
        budget_revised: rnd(d.budget_revised), actual_total: rnd(d.actual_total),
        actual_posted: rnd(d.actual_posted), actual_committed: rnd(d.actual_committed),
        variance: rnd(d.budget_revised - d.actual_total),
      })),
    raw_count: rows.length,
  };
});

async function getBatchBudgetVsActual(jobNumbers) {
  if (!jobNumbers || !jobNumbers.length) return { job_count: 0, jobs: {} };

  const results = {};
  const batchSize = 10;
  
  for (let i = 0; i < jobNumbers.length; i += batchSize) {
    const batch = jobNumbers.slice(i, i + batchSize);
    const promises = batch.map(async (jn) => {
      try {
        const bva = await getJobBudgetVsActual(jn);
        if (bva.raw_count === 0) return null;
        return bva;
      } catch (e) {
        console.error('BVA error for', jn, e.message);
        return null;
      }
    });
    const batchResults = await Promise.all(promises);
    batchResults.forEach(r => { if (r) results[r.job_number] = r; });
  }

  return { job_count: Object.keys(results).length, jobs: results };
}

// ── Clear cache (for manual refresh) ──
function clearCache() {
  Object.keys(_cache).forEach(k => delete _cache[k]);
}

// ── Generic POST call ──
async function plexxisPost(endpoint, body) {
  const token = await getToken();
  const url = PLEXXIS_BASE + endpoint;
  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  const text = await resp.text();
  let data;
  try { data = JSON.parse(text); } catch (e) { data = { raw: text }; }
  if (!resp.ok) throw new Error('Plexxis POST error: ' + resp.status + ' on ' + endpoint + ' — ' + (data.error || data.raw || ''));
  return data;
}

// ── Trade prefix mapping ──
const TRADE_PREFIX_MAP = {
  'Unit Masonry':        { prefix: '1', divisions: ['UNIT MASONRY'] },
  'Joint Sealants':      { prefix: '2', divisions: ['JOINT SEALANTS'] },
  'Air & Water Barrier': { prefix: '2', divisions: ['FLUID-APPLIED AB'] },
  'Siding & Trim':       { prefix: '3', divisions: ['SIDING'] },
  'EIFS':                { prefix: '4', divisions: ['EIFS'] },
  'Stucco':              { prefix: '4', divisions: ['PORTLAND CEMENT S'] },
  'Comm Repairs':        { prefix: '5', divisions: ['COMMERCIAL REPAIRS'] },
  'Res Repairs':         { prefix: '5', divisions: ['RESIDENTIAL REPAIRS'] },
  'Stone':               { prefix: '6', divisions: ['NATURAL STONE VENEER'] },
  'Package Project':     { prefix: '7', divisions: [] },
};

// ── Get next available job number for a trade prefix ──
async function getNextJobNumber(prefix) {
  const year = String(new Date().getFullYear()).slice(-2);
  const pattern = prefix + year;
  
  const jobs = await plexxisFetch('/jobs', {
    job_number: { $like: pattern + '%' }
  });
  
  let highest = 0;
  for (const job of jobs) {
    const parts = job.job_number.split('-');
    if (parts.length === 2) {
      const seq = parseInt(parts[1]);
      if (!isNaN(seq) && seq > highest) highest = seq;
    }
  }
  
  const next = String(highest + 1).padStart(3, '0');
  return prefix + year + '-' + next;
}

// ── PM name mapping (board display name → Plexxis full name) ──
const PM_NAME_MAP = {
  'Gladwell': 'Michael S. Gladwell',
  'Weaver': 'Jesse A. Weaver',
  'Butner': 'William C. Butner',
  'Castellanos': 'Arnold M. Castellanos',
  'Bankston': 'Christopher S. Bankston',
  'Hunter': 'Edward H. Hunter',
};

// ── Create job in Plexxis ──
async function createJobInPlexxis({ job_number, job_name, job_type, customer, division, project_manager, start_date, est_completion_date, city }) {
  const body = {
    job_number,
    job_name,
    job_type: job_type || 'Commercial',
    branch: 'GENERAL',
    customer: customer || '',
  };
  
  if (division) body.division = division;
  if (project_manager && PM_NAME_MAP[project_manager]) {
    body.project_manager = PM_NAME_MAP[project_manager];
  } else if (project_manager) {
    body.project_manager = project_manager;
  }
  if (start_date) body.start_date = start_date;
  if (est_completion_date) body.est_completion_date = est_completion_date;
  if (city) body.city = city;
  body.province = 'VA';
  
  const result = await plexxisPost('/jobs_upsert', body);
  return result;
}

module.exports = {
  getUnbilledLots, getStoneSummary,
  getJobFinancials, getBatchFinancials,
  getJobBudgetVsActual, getBatchBudgetVsActual,
  clearCache, getNextJobNumber, createJobInPlexxis,
  TRADE_PREFIX_MAP, PM_NAME_MAP,
  plexxisFetchPublic: plexxisFetch,
};
