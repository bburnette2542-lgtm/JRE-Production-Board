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
// FEATURE: Material Intelligence — Budget vs Actual overview
// ══════════════════════════════════════════════════════════

// Material cost codes in JRE always end in .02 (Rosetta Stone convention)
function isMaterialCode(costCode) {
  if (!costCode) return false;
  return /\.02$/.test(costCode.trim());
}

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
    // Skip burden lines (overhead markup duplicates) and null cost code lines (overhead allocations)
    // Truthy check is intentional: Oracle ORDS can return is_burden as 1, true, or "1"
    if (d.is_burden) continue;
    if (!d.cost_code) continue;

    const budgetRev = (d.cost_budget_revised || 0);
    const posted = (d.cost_actual_posted || 0);
    const committed = (d.cost_actual_committed || 0);

    result.totals.budget_original += (d.cost_budget_original || 0);
    result.totals.budget_revised += budgetRev;
    result.totals.actual_posted += posted;
    result.totals.actual_committed += committed;
    result.totals.actual_total += posted + committed;

    const cc = (d.cost_code || '').trim();
    result.lines.push({
      expense_type: d.expense_type || '',
      cost_code: cc,
      division: d.division || '',
      is_material: isMaterialCode(cc),
      budget_original: d.cost_budget_original || 0,
      budget_extras: d.cost_budget_extras || 0,
      budget_revised: budgetRev,
      actual_posted: posted,
      actual_committed: committed,
      actual_total: posted + committed,
      variance: budgetRev - (posted + committed),
      hours_budget: d.hours_budget_revised || 0,
      hours_actual: d.hours_actual_total || 0,
    });
  }

  result.totals.variance = result.totals.budget_revised - result.totals.actual_total;
  return result;
});

const getMaterialOverview = cached('matoverview', async function () {
  const jobs = await getActiveJobs();
  const overview = [];

  // Process in parallel batches of 10
  const validJobs = jobs.filter(j => j.job_number);
  for (let i = 0; i < validJobs.length; i += 10) {
    const batch = validJobs.slice(i, i + 10);
    const results = await Promise.allSettled(
      batch.map(async (job) => {
        const bva = await getBudgetVsActual(job.job_number);
        const matLines = bva.lines.filter(l => l.is_material);
        if (matLines.length === 0) return null;

        const matBudget = matLines.reduce((s, l) => s + l.budget_revised, 0);
        const matPosted = matLines.reduce((s, l) => s + l.actual_posted, 0);
        const matCommitted = matLines.reduce((s, l) => s + l.actual_committed, 0);
        const matTotal = matPosted + matCommitted;
        const pctUsed = matBudget > 0 ? Math.round((matPosted / matBudget) * 100) : 0;
        const pctWithCommitted = matBudget > 0 ? Math.round((matTotal / matBudget) * 100) : 0;

        return {
          job_number: job.job_number,
          job_name: job.job_name,
          customer: job.customer,
          pm: job.pm,
          division: job.division,
          contract_value: job.original_contract || 0,
          material_budget: matBudget,
          material_posted: matPosted,
          material_committed: matCommitted,
          material_total: matTotal,
          material_variance: matBudget - matPosted,
          material_variance_with_committed: matBudget - matTotal,
          material_pct_used: pctUsed,
          material_pct_with_committed: pctWithCommitted,
          status: pctWithCommitted > 100 ? 'overrun' : pctWithCommitted > 85 ? 'warning' : 'ok',
          cost_codes: matLines.map(l => ({
            cost_code: l.cost_code,
            division: l.division,
            budget: l.budget_revised,
            actual: l.actual_total,
            committed: l.actual_committed,
            variance: l.variance,
          })),
        };
      })
    );

    for (const r of results) {
      if (r.status === 'fulfilled' && r.value) overview.push(r.value);
      if (r.status === 'rejected') console.error('Intel batch error:', r.reason?.message);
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
    total_material_posted: overview.reduce((s, j) => s + j.material_posted, 0),
    total_material_committed: overview.reduce((s, j) => s + j.material_committed, 0),
    jobs: overview,
  };
});


// ── Clear cache ──
function clearCache() {
  Object.keys(_cache).forEach(k => delete _cache[k]);
}


// ══════════════════════════════════════════════════════════
// JOB CREATION — POST helpers
// ══════════════════════════════════════════════════════════

async function plexxisPost(endpoint, body) {
  const token = await getToken();
  const resp = await fetch(PLEXXIS_BASE + endpoint, {
    method: 'POST',
    headers: {
      'Authorization': 'Bearer ' + token,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  if (!resp.ok) {
    const text = await resp.text();
    throw new Error('Plexxis POST ' + endpoint + ' failed (' + resp.status + '): ' + text.substring(0, 300));
  }
  return resp.json();
}

// Generate next available job number for a given single-digit prefix
// Pattern: P + YY + '-' + SSS  e.g. "426-004"
async function getNextJobNumber(prefix) {
  const year = new Date().getFullYear().toString().slice(-2); // "26"
  const pattern = prefix + year + '%';
  const jobs = await plexxisFetch('/jobs', { job_number: { $like: pattern } });

  let maxSeq = 0;
  for (const job of jobs) {
    const num = (job.job_number || '').trim();
    // Matches format like "426-004" — prefix digit + 2-digit year + dash + 3-digit seq
    const m = num.match(/^(\d)(\d{2})-(\d{3})$/);
    if (m && m[1] === prefix && m[2] === year) {
      const seq = parseInt(m[3], 10);
      if (seq > maxSeq) maxSeq = seq;
    }
  }

  const nextSeq = (maxSeq + 1).toString().padStart(3, '0');
  return prefix + year + '-' + nextSeq;
}

// Pull unique customer names from all Plexxis jobs (for autocomplete)
const getCustomers = cached('customers', async function () {
  // Fetch from the /customers master table — these are the exact names/codes
  // that jobs_upsert validates against. Fetching from /jobs gives denormalized
  // strings that won't pass Plexxis validation.
  const token = await getToken();
  let allCustomers = [];
  let offset = 0;
  const limit = 500;

  while (true) {
    const url = `${PLEXXIS_BASE}/customers?limit=${limit}&offset=${offset}`;
    const resp = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` }
    });
    if (!resp.ok) break;
    const data = await resp.json();
    const items = data.items || [];
    allCustomers = allCustomers.concat(items);
    if (!data.hasMore) break;
    offset += limit;
  }

  const names = allCustomers
    .map(c => (c.name || '').trim())
    .filter(Boolean);

  return [...new Set(names)].sort((a, b) => a.localeCompare(b));
});


module.exports = {
  getUnbilledLots,
  getStoneSummary,
  getJobFinancials,
  getActiveJobs,
  getBudgetVsActual,
  getMaterialOverview,
  clearCache,
  plexxisPost,
  getNextJobNumber,
  getCustomers,
};
