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

// ── Generic POST call ──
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

// ── Board division → trade prefix ──
const TRADE_PREFIX = {
  'Unit Masonry': '1',
  'Joint Sealants': '2',
  'Air & Water Barrier': '2',
  'Siding & Trim': '3',
  'EIFS/Stucco': '4',
  'Comm/Res Repairs': '5',
  'Stone': '6',
  'Package Project': '7',
};

// ── Board division → Plexxis division name ──
const PLEXXIS_DIVISION = {
  'Unit Masonry': 'UNIT MASONRY',
  'Joint Sealants': 'JOINT SEALANTS',
  'Air & Water Barrier': 'FLUID-APPLIED AB',
  'Siding & Trim': 'SIDING',
  'EIFS/Stucco': 'EIFS',
  'Comm/Res Repairs': 'COMMERCIAL REPAIRS',
  'Stone': 'NATURAL STONE VENEER',
  'Package Project': 'NA',
};

// ── Generate next job number for a trade ──
async function getNextJobNumber(division) {
  const prefix = TRADE_PREFIX[division];
  if (!prefix) throw new Error('Unknown division for job numbering: ' + division);

  const yy = String(new Date().getFullYear()).slice(-2);
  const pattern = prefix + yy;

  const existing = await plexxisFetch('/jobs', {
    job_number: { $like: pattern + '%' }
  });

  let maxSeq = 0;
  for (const j of existing) {
    const parts = (j.job_number || '').split('-');
    if (parts.length === 2) {
      const seq = parseInt(parts[1]);
      if (!isNaN(seq) && seq > maxSeq) maxSeq = seq;
    }
  }

  return prefix + yy + '-' + String(maxSeq + 1).padStart(3, '0');
}

// ── Create job in Plexxis ──
async function createJobInPlexxis({ jobName, jobType, customer, division, pm, startDate, endDate, location, originalContract }) {
  const jobNumber = await getNextJobNumber(division);
  const plexxisDivision = PLEXXIS_DIVISION[division] || 'NA';

  const payload = {
    job_number: jobNumber,
    job_name: jobName,
    job_type: jobType || 'Commercial',
    branch: 'GENERAL',
    customer: customer || '',
    division: plexxisDivision,
  };

  if (pm) payload.project_manager = pm;
  if (startDate) payload.start_date = startDate;
  if (endDate) payload.est_completion_date = endDate;
  if (location) payload.city = location;
  if (originalContract) payload.original_contract = originalContract;

  const result = await plexxisPost('/jobs_upsert', payload);
  return { job_number: jobNumber, plexxis_response: result };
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

// ── Get financial summary for ANY job (1A: Budget vs. Actual) ──
const getJobFinancials = cached('financials', async function (jobNumber) {
  // Pull ALL contracts for this job (lots, base, extras — everything)
  const contracts = await plexxisFetch('/contracts', {
    job_number: { $eq: jobNumber }
  });

  // Pull all invoice details for this job
  const invoiceDetails = await plexxisFetch('/ar_invoice_details', {
    job_number: { $eq: jobNumber }
  });

  // Aggregate totals
  let contractValue = 0;
  let budgetCost = 0;
  let changeOrders = 0;
  let originalContract = 0;

  const costCodeBreakdown = {};

  for (const c of contracts) {
    const approved = c.approved_amount || 0;
    const budget = c.budget_cost || 0;
    contractValue += approved;
    budgetCost += budget;

    // Track original vs change orders
    const ctype = (c.contract_type || '').toLowerCase();
    if (ctype.includes('extra') || ctype.includes('change')) {
      changeOrders += approved;
    } else {
      originalContract += approved;
    }

    // Cost code breakdown if available
    const cc = c.cost_code || 'Unassigned';
    if (!costCodeBreakdown[cc]) costCodeBreakdown[cc] = { approved: 0, budget: 0, billed: 0 };
    costCodeBreakdown[cc].approved += approved;
    costCodeBreakdown[cc].budget += budget;
  }

  // Sum billed amounts
  let billedToDate = 0;
  for (const d of invoiceDetails) {
    billedToDate += d.line_amount || 0;
    const cc = d.cost_code || 'Unassigned';
    if (costCodeBreakdown[cc]) {
      costCodeBreakdown[cc].billed += d.line_amount || 0;
    }
  }

  const outstanding = contractValue - billedToDate;
  const marginPct = contractValue > 0 ? Math.round((1 - budgetCost / contractValue) * 100) : 0;
  const billedPct = contractValue > 0 ? Math.round((billedToDate / contractValue) * 100) : 0;

  return {
    job_number: jobNumber,
    contract_value: contractValue,
    original_contract: originalContract,
    change_orders: changeOrders,
    budget_cost: budgetCost,
    billed_to_date: billedToDate,
    outstanding: outstanding,
    margin_pct: marginPct,
    billed_pct: billedPct,
    contract_count: contracts.length,
    invoice_count: invoiceDetails.length,
  };
});

// ── Get ALL WIP jobs from Plexxis (1C: Reconciliation) ──
const getWIPJobs = cached('wip', async function () {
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
    job_status: j.job_status,
    job_type: j.job_type,
    customer: j.customer_name,
    pm: j.project_manager,
    city: j.city,
    division: j.division,
    original_contract: j.original_contract || 0,
  }));
});

// ── Clear cache (for manual refresh) ──
function clearCache() {
  Object.keys(_cache).forEach(k => delete _cache[k]);
}

module.exports = { getUnbilledLots, getStoneSummary, getJobFinancials, getWIPJobs, getNextJobNumber, createJobInPlexxis, clearCache };
