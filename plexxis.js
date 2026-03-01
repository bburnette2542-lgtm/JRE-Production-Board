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
  _tokenExpiry = Date.now() + ((data.expires_in || 3600) - 60) * 1000; // refresh 60s early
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

  // Handle pagination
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

// ── Get unbilled lots for a specific job ──
const getUnbilledLots = cached('lots', async function (jobNumber) {
  // Pull contracts (lots only)
  const contracts = await plexxisFetch('/contracts', {
    job_number: { $eq: jobNumber },
    contract_type: { $eq: 'Lot' }
  });

  // Pull all invoice details for this job
  const invoiceDetails = await plexxisFetch('/ar_invoice_details', {
    job_number: { $eq: jobNumber }
  });

  // Sum invoiced amounts by contract reference
  const invoiced = {};
  invoiceDetails.forEach(d => {
    invoiced[d.contract_ref] = (invoiced[d.contract_ref] || 0) + (d.line_amount || 0);
  });

  // Pull extras too (change orders under lots)
  const extras = await plexxisFetch('/contracts', {
    job_number: { $eq: jobNumber },
    contract_type: { $like: '%Extra%' }
  });

  // Map extras to their parent lots
  const extrasByLot = {};
  extras.forEach(e => {
    // E-000024-01 → L-000024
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

  // Build lot results — only unbilled
  const lots = [];
  for (const c of contracts) {
    const inv = invoiced[c.reference] || 0;
    const approved = c.approved_amount || 0;
    if (approved <= 0) continue;
    const pct = Math.round((inv / approved) * 100);
    if (pct >= 100) continue; // fully billed, skip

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

// ── Get ALL residential neighborhoods with unbilled lots ──
const getStoneSummary = cached('summary', async function () {
  // Get all active residential jobs
  const statusValues = ['Work in Progress - Green', 'Work in Progress - Yellow', 'Work in Progress - Red'];
  let allJobs = [];

  for (const status of statusValues) {
    const jobs = await plexxisFetch('/jobs', {
      job_status: { $eq: status },
      job_type: { $eq: 'Residential' }
    });
    allJobs = allJobs.concat(jobs);
  }

  // For each job, get unbilled lot count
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

  // Only return neighborhoods that have unbilled lots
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

// ── Get financials for a single job ──
const getJobFinancials = cached('financials', async function (jobNumber) {
  // Pull all contracts for this job (includes Contract, Extras, Change Orders)
  const contracts = await plexxisFetch('/contracts', {
    job_number: { $eq: jobNumber }
  });

  // Pull AR invoices for billing data
  const invoices = await plexxisFetch('/ar_invoices', {
    main_job_number: { $eq: jobNumber }
  });

  // Aggregate approved contracts (exclude Void)
  const approved = contracts.filter(c => c.contract_status !== 'Void');
  const totalApproved = approved.reduce((s, c) => s + (c.approved_amount || 0), 0);
  const budgetLab = approved.reduce((s, c) => s + (c.budget_lab || 0), 0);
  const budgetMat = approved.reduce((s, c) => s + (c.budget_mat || 0), 0);
  const budgetEqp = approved.reduce((s, c) => s + (c.budget_eqp || 0), 0);
  const budgetSub = approved.reduce((s, c) => s + (c.budget_sub || 0), 0);
  const budgetMsc = approved.reduce((s, c) => s + (c.budget_msc || 0), 0);
  const budgetCost = approved.reduce((s, c) => s + (c.budget_cost || 0), 0);

  // Count extras
  const extras = approved.filter(c => c.contract_type !== 'Contract');
  const extrasValue = extras.reduce((s, c) => s + (c.approved_amount || 0), 0);

  // Aggregate invoices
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
    holdback: holdback,
    billed_pct: totalApproved > 0 ? Math.round(totalBilled / totalApproved * 100) : 0,
    collected_pct: totalBilled > 0 ? Math.round(totalPaid / totalBilled * 100) : 0,
  };
});

// ── Get financials for ALL active jobs (batch, cached) ──
const getAllJobFinancials = cached('all-financials', async function () {
  // 1. Get all active, non-closed jobs from Plexxis
  const activeJobs = await plexxisFetch('/jobs', { active_flag: { $eq: 'Y' } });
  const excluded = ['Bonus PIF/NA/Closed'];
  const relevantJobs = activeJobs.filter(j => !excluded.includes(j.job_status));

  // 2. Get ALL contracts (paginated) — one bulk pull
  const allContracts = await plexxisFetch('/contracts', {});

  // 3. Get ALL AR invoices (paginated)
  const allInvoices = await plexxisFetch('/ar_invoices', {});

  // 4. Index contracts by job_number
  const contractsByJob = {};
  allContracts.forEach(c => {
    if (c.contract_status === 'Void') return;
    if (!contractsByJob[c.job_number]) contractsByJob[c.job_number] = [];
    contractsByJob[c.job_number].push(c);
  });

  // 5. Index invoices by main_job_number
  const invoicesByJob = {};
  allInvoices.forEach(i => {
    if (!invoicesByJob[i.main_job_number]) invoicesByJob[i.main_job_number] = [];
    invoicesByJob[i.main_job_number].push(i);
  });

  // 6. Build financials per relevant job
  const results = {};
  for (const job of relevantJobs) {
    const jn = job.job_number;
    const contracts = contractsByJob[jn] || [];
    const invoices = invoicesByJob[jn] || [];

    const totalApproved = contracts.reduce((s, c) => s + (c.approved_amount || 0), 0);
    const budgetCost = contracts.reduce((s, c) => s + (c.budget_cost || 0), 0);
    const budgetLab = contracts.reduce((s, c) => s + (c.budget_lab || 0), 0);
    const budgetMat = contracts.reduce((s, c) => s + (c.budget_mat || 0), 0);
    const budgetEqp = contracts.reduce((s, c) => s + (c.budget_eqp || 0), 0);
    const budgetSub = contracts.reduce((s, c) => s + (c.budget_sub || 0), 0);

    const extras = contracts.filter(c => c.contract_type !== 'Contract');
    const extrasValue = extras.reduce((s, c) => s + (c.approved_amount || 0), 0);

    const totalBilled = invoices.reduce((s, i) => s + (i.full_sales || 0), 0);
    const totalPaid = invoices.reduce((s, i) => s + (i.paid_amount || 0), 0);
    const totalOutstanding = invoices.reduce((s, i) => s + (i.outstanding_amount || 0), 0);
    const holdback = invoices.reduce((s, i) => s + (i.holdback || 0), 0);

    // Skip jobs with no contract data at all
    if (totalApproved === 0 && budgetCost === 0 && totalBilled === 0) continue;

    results[jn] = {
      job_number: jn,
      job_name: job.job_name,
      job_status: job.job_status,
      job_type: job.job_type,
      pm: job.project_manager,
      contract_value: totalApproved,
      budget_cost: budgetCost,
      budget_margin: totalApproved - budgetCost,
      margin_pct: totalApproved > 0 ? Math.round((1 - budgetCost / totalApproved) * 100) : 0,
      budget_lab: budgetLab,
      budget_mat: budgetMat,
      budget_eqp: budgetEqp,
      budget_sub: budgetSub,
      extras_count: extras.length,
      extras_value: extrasValue,
      total_billed: totalBilled,
      total_paid: totalPaid,
      total_outstanding: totalOutstanding,
      holdback: holdback,
      billed_pct: totalApproved > 0 ? Math.round(totalBilled / totalApproved * 100) : 0,
      collected_pct: totalBilled > 0 ? Math.round(totalPaid / totalBilled * 100) : 0,
    };
  }

  return {
    job_count: Object.keys(results).length,
    total_contract_value: Object.values(results).reduce((s, r) => s + r.contract_value, 0),
    total_budget_cost: Object.values(results).reduce((s, r) => s + r.budget_cost, 0),
    total_billed: Object.values(results).reduce((s, r) => s + r.total_billed, 0),
    total_outstanding: Object.values(results).reduce((s, r) => s + r.total_outstanding, 0),
    jobs: results,
  };
});

// ── Clear cache (for manual refresh) ──
function clearCache() {
  Object.keys(_cache).forEach(k => delete _cache[k]);
}

module.exports = { getUnbilledLots, getStoneSummary, getJobFinancials, getAllJobFinancials, clearCache };
