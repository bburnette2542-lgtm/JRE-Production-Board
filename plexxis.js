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

// ── Generic API call (GET) ──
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

// ── Generic API POST ──
async function plexxisPost(endpoint, body) {
  const token = await getToken();
  const url = PLEXXIS_BASE + endpoint;
  const resp = await fetch(url, {
    method: 'POST',
    headers: {
      'Authorization': 'Bearer ' + token,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(body)
  });
  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    throw new Error('Plexxis POST error: ' + resp.status + ' on ' + endpoint + ' — ' + errText);
  }
  return resp.json();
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
// NEW: Get financials (budget vs actual) for ALL active jobs
// ══════════════════════════════════════════════════════════
const getAllJobFinancials = cached('all-financials', async function () {
  // Get all WIP jobs from Plexxis
  const statusValues = ['Work in Progress - Green', 'Work in Progress - Yellow', 'Work in Progress - Red'];
  let allJobs = [];

  for (const status of statusValues) {
    const jobs = await plexxisFetch('/jobs', { job_status: { $eq: status } });
    allJobs = allJobs.concat(jobs);
  }

  const results = {};

  for (const job of allJobs) {
    try {
      // Get all contracts for this job (base + extras)
      const contracts = await plexxisFetch('/contracts', {
        job_number: { $eq: job.job_number }
      });

      // Get all invoices for this job
      const invoices = await plexxisFetch('/ar_invoices', {
        job_number: { $eq: job.job_number }
      });

      // Get budget details if available
      const budgets = await plexxisFetch('/budgets', {
        job_number: { $eq: job.job_number }
      });

      // Sum contract values
      let contractValue = 0;
      let extrasCount = 0;
      let extrasValue = 0;
      for (const c of contracts) {
        const amt = c.approved_amount || c.original_amount || 0;
        if (c.contract_type && c.contract_type.toLowerCase().includes('extra')) {
          extrasCount++;
          extrasValue += amt;
        }
        contractValue += amt;
      }

      // Sum budget costs by category
      let budgetCost = 0;
      let budgetLab = 0;
      let budgetMat = 0;
      let budgetEqp = 0;
      let budgetSub = 0;
      let budgetOther = 0;

      for (const b of budgets) {
        const cost = b.budget_cost || b.total_cost || 0;
        budgetCost += cost;

        // Categorize by tab or expense_type
        const tab = (b.tab || '').toUpperCase();
        const expType = (b.expense_type || '').toLowerCase();
        if (tab === 'LAB' || expType === 'labor') budgetLab += cost;
        else if (tab === 'MAT' || expType === 'material') budgetMat += cost;
        else if (expType === 'equipment') budgetEqp += cost;
        else if (expType === 'sub-contract' || expType === 'subcontract') budgetSub += cost;
        else budgetOther += cost;
      }

      // If no budget details, try job-level budget fields
      if (budgetCost === 0 && job.budget_cost) {
        budgetCost = job.budget_cost;
      }
      // If contract value is 0, try job-level fields
      if (contractValue === 0) {
        contractValue = job.original_contract || job.contract_value || 0;
      }

      // Sum invoices
      let totalBilled = 0;
      let totalPaid = 0;
      let totalOutstanding = 0;
      let holdback = 0;

      for (const inv of invoices) {
        totalBilled += inv.invoice_amount || inv.total_amount || 0;
        totalPaid += inv.paid_amount || inv.amount_paid || 0;
        totalOutstanding += inv.outstanding_amount || inv.balance || 0;
        holdback += inv.holdback_amount || inv.retainage || 0;
      }

      const budgetMargin = contractValue - budgetCost;
      const marginPct = contractValue > 0 ? Math.round((budgetMargin / contractValue) * 100) : 0;
      const billedPct = contractValue > 0 ? Math.round((totalBilled / contractValue) * 100) : 0;

      results[job.job_number] = {
        job_number: job.job_number,
        job_name: job.job_name,
        contract_value: contractValue,
        budget_cost: budgetCost,
        budget_margin: budgetMargin,
        margin_pct: marginPct,
        budget_lab: budgetLab,
        budget_mat: budgetMat,
        budget_eqp: budgetEqp,
        budget_sub: budgetSub,
        budget_other: budgetOther,
        total_billed: totalBilled,
        total_paid: totalPaid,
        total_outstanding: totalOutstanding,
        holdback: holdback,
        billed_pct: billedPct,
        extras_count: extrasCount,
        extras_value: extrasValue,
      };
    } catch (e) {
      console.error('Financials error for', job.job_number, e.message);
    }
  }

  return results;
});

// ══════════════════════════════════════════════════════════
// NEW: Get unique customer names from Plexxis
// ══════════════════════════════════════════════════════════
const getCustomers = cached('customers', async function () {
  const jobs = await plexxisFetch('/jobs', {});
  const names = new Set();
  for (const j of jobs) {
    const name = j.customer_name || j.customer || '';
    if (name) names.add(name);
  }
  return [...names].sort();
});

// ══════════════════════════════════════════════════════════
// NEW: Generate next job number for a trade prefix
// ══════════════════════════════════════════════════════════
async function generateJobNumber(tradePrefix) {
  const yy = String(new Date().getFullYear()).slice(-2);
  const prefix = tradePrefix + yy;

  // Query Plexxis for existing jobs with this prefix
  const existing = await plexxisFetch('/jobs', {
    job_number: { $like: prefix + '%' }
  });

  // Find highest sequential number
  let highest = 0;
  for (const j of existing) {
    const parts = (j.job_number || '').split('-');
    if (parts.length === 2) {
      const seq = parseInt(parts[1], 10);
      if (seq > highest) highest = seq;
    }
  }

  const next = String(highest + 1).padStart(3, '0');
  return prefix + '-' + next;
}

// ══════════════════════════════════════════════════════════
// NEW: Create a job in Plexxis
// ══════════════════════════════════════════════════════════

// Map board division + sub_trade to Plexxis trade prefix and division name
const TRADE_MAP = {
  'Unit Masonry':        { prefix: '1', division: 'UNIT MASONRY' },
  'Joint Sealants':      { prefix: '2', division: 'JOINT SEALANTS' },
  'Air & Water Barrier': { prefix: '2', division: 'FLUID-APPLIED AB' },
  'Siding & Trim':       { prefix: '3', division: 'SIDING' },
  'EIFS':                { prefix: '4', division: 'EIFS' },
  'Stucco':              { prefix: '4', division: 'PORTLAND CEMENT S' },
  'EIFS/Stucco':         { prefix: '4', division: 'EIFS' }, // default to EIFS if no sub_trade
  'Comm Repairs':        { prefix: '5', division: 'COMMERCIAL REPAIRS' },
  'Res Repairs':         { prefix: '5', division: 'RESIDENTIAL REPAIRS' },
  'Comm/Res Repairs':    { prefix: '5', division: 'COMMERCIAL REPAIRS' }, // default
  'Stone':               { prefix: '6', division: 'NATURAL STONE VENEER' },
  'Package Project':     { prefix: '7', division: 'NA' },
};

async function createPlexxisJob({ name, customer, job_type, division, sub_trade, pm, start_date, end_date, location }) {
  // Resolve the trade key
  const tradeKey = sub_trade || division;
  const trade = TRADE_MAP[tradeKey] || TRADE_MAP[division];
  if (!trade) throw new Error('Unknown trade: ' + tradeKey);

  // Generate job number
  const jobNumber = await generateJobNumber(trade.prefix);

  // PM name mapping — board uses last names, Plexxis may use full names
  // We send what we have; Plexxis will accept it
  const payload = {
    job_number: jobNumber,
    job_name: name,
    job_type: job_type || 'Commercial',
    branch: 'GENERAL',
    customer: customer,
    project_manager: pm || null,
    start_date: start_date || null,
    est_completion_date: end_date || null,
    city: location || null,
    division: trade.division,
  };

  // POST to Plexxis
  const result = await plexxisPost('/jobs_upsert', payload);

  return {
    job_number: jobNumber,
    plexxis_result: result,
    trade_prefix: trade.prefix,
    division_name: trade.division,
  };
}

// ── Clear cache (for manual refresh) ──
function clearCache() {
  Object.keys(_cache).forEach(k => delete _cache[k]);
}

module.exports = {
  getUnbilledLots,
  getStoneSummary,
  getAllJobFinancials,
  getCustomers,
  generateJobNumber,
  createPlexxisJob,
  clearCache,
};
