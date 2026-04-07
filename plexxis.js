// plexxis.js — Plexxis DataVerse API client for JRE Production Portal
// All endpoint paths and field names verified against DataVerse API docs (03/2026)
// Base URL: https://jre.plexxis.software/ords/db1/dataverse
//
// ORDS Query Operators (q parameter on GET endpoints):
//   $eq, $ne, $lt, $lte, $gt, $gte — comparison
//   $like — wildcard matching (use %PIPE%)
//   $between — range: {"AMOUNT":{"$between":[100,500]}}
//   $in, $nin — list: {"RECORD_TYPE":{"$in":["MAT","LAB"]}}
//   $null — null check: {"CODE":{"$null":true}}
//   $and, $or — logical: {"$and":[{...},{...}]}
//   $orderby — sort: {"$orderby":{"REFERENCE_DATE":"asc"}}
//   $date — REQUIRED wrapper for date values: {"$gte":{"$date":"2024-01-08T00:00:00Z"}}
//   Docs: https://support.plexxis.com/hc/en-us/articles/DataVerse-ORDS

const PLEXXIS_BASE = 'https://jre.plexxis.software/ords/db1/dataverse';

// ── Token cache ──
let _token = null;
let _tokenExpiry = 0;

// ── Response cache (5 min TTL, max 200 entries) ──
const _cache = {};
const CACHE_TTL = 5 * 60 * 1000;
const CACHE_MAX_SIZE = 200;

function cached(key, fn) {
  return async function (...args) {
    const cacheKey = key + ':' + JSON.stringify(args);
    const hit = _cache[cacheKey];
    if (hit && Date.now() < hit.expiry) return hit.data;
    try {
      const data = await fn(...args);
      // Evict oldest entries if cache is full
      const keys = Object.keys(_cache);
      if (keys.length >= CACHE_MAX_SIZE) {
        const now = Date.now();
        for (const k of keys) {
          if (now >= _cache[k].expiry) delete _cache[k];
        }
        const remaining = Object.keys(_cache);
        if (remaining.length >= CACHE_MAX_SIZE) {
          remaining.sort((a, b) => _cache[a].expiry - _cache[b].expiry);
          const toRemove = remaining.slice(0, remaining.length - CACHE_MAX_SIZE + 1);
          for (const k of toRemove) delete _cache[k];
        }
      }
      _cache[cacheKey] = { data, expiry: Date.now() + CACHE_TTL };
      return data;
    } catch (err) {
      // On transient Plexxis errors (503/502/504), return stale cache if available
      // rather than crashing the entire route
      if (hit && (err.message.includes('503') || err.message.includes('502') || err.message.includes('504'))) {
        console.warn(`[Plexxis] Transient error on ${key} — serving stale cache (age: ${Math.round((Date.now() - (hit.expiry - CACHE_TTL)) / 1000)}s)`);
        return hit.data;
      }
      throw err;
    }
  };
}

// ── OAuth2 Authentication ──
async function getToken() {
  if (_token && Date.now() < _tokenExpiry) return _token;

  const clientId = process.env.PLEXXIS_CLIENT_ID;
  const clientSecret = process.env.PLEXXIS_CLIENT_SECRET;
  if (!clientId || !clientSecret) throw new Error('PLEXXIS_CLIENT_ID and PLEXXIS_CLIENT_SECRET env vars required');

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

// ── ORDS Query Helpers ──
// Date values in q parameter MUST be wrapped: {"$date":"2026-01-01T00:00:00Z"}
// See: https://support.plexxis.com/hc/en-us/articles/DataVerse-ORDS
function $date(isoStr) { return { $date: isoStr }; }
function $dateRange(field, startISO, endISO) {
  return { [field]: { $between: [$date(startISO), $date(endISO)] } };
}
function $monthsAgo(n) {
  const d = new Date();
  d.setMonth(d.getMonth() - n);
  d.setDate(1); d.setHours(0, 0, 0, 0);
  return d.toISOString();
}

// ── Generic paginated fetch ──
async function plexxisFetch(endpoint, params = {}) {
  const token = await getToken();
  const PAGE_SIZE = 1000;
  const qParam = Object.keys(params).length
    ? '&q=' + encodeURIComponent(JSON.stringify(params))
    : '';

  let items = [];
  let offset = 0;
  let hasMore = true;

  while (hasMore) {
    const url = `${PLEXXIS_BASE}${endpoint}?limit=${PAGE_SIZE}&offset=${offset}${qParam}`;

    // Retry up to 3 times on transient 5xx errors (503/502/504) with exponential backoff
    let resp;
    for (let attempt = 0; attempt <= 3; attempt++) {
      resp = await fetch(url, { headers: { 'Authorization': 'Bearer ' + token } });
      if (resp.ok || ![502, 503, 504].includes(resp.status)) break;
      if (attempt < 3) {
        const delay = [2000, 4000, 8000][attempt];
        console.warn(`[Plexxis] ${resp.status} on ${endpoint} — retrying in ${delay/1000}s... (attempt ${attempt+1}/3)`);
        await new Promise(r => setTimeout(r, delay));
      }
    }

    if (!resp.ok) throw new Error(`Plexxis API error ${resp.status} on ${endpoint}`);
    const data = await resp.json();
    const page = data.items || [];
    items = items.concat(page);
    hasMore = data.hasMore === true && page.length === PAGE_SIZE;
    offset += PAGE_SIZE;
  }

  return items;
}

// ═══════════════════════════════════════════════════════
// PROJECT MANAGEMENT
// ═══════════════════════════════════════════════════════

// GET /jobs
// Fields: active_flag, address1, address2, ar_status, branch_code, branch_name,
//   city, completion_date, control_job_number, job_id, job_name, job_number,
//   job_status, job_type, project_manager, customer_name, customer_code, division,
//   billings_contact_email, bonding_company, bond_lien_deadline, county
const getJobs = cached('jobs', async function (filters = {}) {
  return plexxisFetch('/jobs', filters);
});

const getActiveJobs = cached('active-jobs', async function () {
  const statusValues = [
    'Work in Progress - Green',
    'Work in Progress - Yellow',
    'Work in Progress - Red',
    'Monthly Billing',
    'Retainage'
  ];
  let all = [];
  for (const status of statusValues) {
    const jobs = await plexxisFetch('/jobs', { job_status: { $eq: status } });
    all = all.concat(jobs);
  }
  return all;
});

// GET /job_statuses — Fields: code, job_status_id, name
const getJobStatuses = cached('job-statuses', async function () {
  return plexxisFetch('/job_statuses');
});

// GET /job_budget_vs_actual
// Fields: cost_actual_committed, cost_actual_posted, cost_actual_total,
//   cost_budget_extras, cost_budget_original, cost_budget_pending, cost_budget_revised,
//   cost_code, division, expense_type, hours_actual_committed, hours_actual_posted,
//   hours_actual_total, hours_budget_extras, hours_budget_original, hours_budget_pending,
//   hours_budget_revised, is_burden, job_id, job_number, subsection_code, uuid
const getJobBudgetVsActual = cached('budget-vs-actual', async function (jobNumber) {
  return plexxisFetch('/job_budget_vs_actual', { job_number: { $eq: jobNumber } });
});

const getAllBudgetVsActual = cached('all-budget-vs-actual', async function () {
  return plexxisFetch('/job_budget_vs_actual');
});

// GET /job_budgeted_hours
const getJobBudgetedHours = cached('budgeted-hours', async function (jobNumber) {
  return plexxisFetch('/job_budgeted_hours', { job_number: { $eq: jobNumber } });
});

// GET /budgets
// Fields: branch_code, branch_id, branch_name, budget_cost, budget_dsp, budget_eqp,
//   budget_id, budget_lab, budget_mat, budget_msc, budget_ovr, budget_status,
//   budget_sub, budget_subtotal, budget_type, budget_reference,
//   contract_id, contract_reference, create_date, description,
//   job_id, job_number, modified_date, reference
const getJobBudgets = cached('budgets', async function (jobNumber) {
  return plexxisFetch('/budgets', { job_number: { $eq: jobNumber } });
});

const getAllBudgets = cached('all-budgets', async function () {
  return plexxisFetch('/budgets');
});

// GET /budget_details
// Fields: activity_code, branch_code, branch_id, branch_name, budget_detail_id,
//   budget_id, budget_reference, burden_tax_percent, contract_id, contract_reference,
//   cost_code, create_date, description, detail_section, dimension_code, dimension_id,
//   dimension_uom, expense_type, ext_quantity, hours_per_day, item_code, item_id, job_id
const getJobBudgetDetails = cached('budget-details', async function (jobNumber) {
  return plexxisFetch('/budget_details', { job_number: { $eq: jobNumber } });
});

// GET /cost_projections  ← RICHEST SINGLE ENDPOINT FOR JOB STATUS
// Fields: approved_change_orders, approved_date, branch_code, branch_name,
//   budget_cost, cost_as_of_date, cost_projection_id, cost_projection_reference,
//   cost_to_complete, create_date, customer_code, customer_name, description,
//   estimator, job_active_status, job_group, job_name, job_number, job_status,
//   modified_date, original_contract, pending_change_orders, percent_complete
const getJobCostProjections = cached('cost-projections', async function (jobNumber) {
  return plexxisFetch('/cost_projections', { job_number: { $eq: jobNumber } });
});

const getAllCostProjections = cached('all-cost-projections', async function () {
  return plexxisFetch('/cost_projections');
});

// Filtered: only active jobs (reduces data significantly)
const getActiveCostProjections = cached('active-cost-projections', async function () {
  return plexxisFetch('/cost_projections', { job_active_status: { $eq: 'Active' } });
});

// GET /cost_projection_details
const getJobCostProjectionDetails = cached('cost-projection-details', async function (jobNumber) {
  return plexxisFetch('/cost_projection_details', { job_number: { $eq: jobNumber } });
});

// GET /job_budget_transactions
const getJobBudgetTransactions = cached('budget-transactions', async function (jobNumber) {
  return plexxisFetch('/job_budget_transactions', { job_number: { $eq: jobNumber } });
});

// GET /job_budget_transactions — ALL jobs (bulk, for division margin breakdown)
const getAllJobBudgetTransactions = cached('all-budget-transactions', async function () {
  return plexxisFetch('/job_budget_transactions');
});

// GET /job_cost_balances
const getJobCostBalances = cached('cost-balances', async function (jobNumber) {
  return plexxisFetch('/job_cost_balances', { job_number: { $eq: jobNumber } });
});

// GET /job_cost_balances — date-bounded (last N months, server-side filtered)
const getJobCostBalancesRecent = cached('cost-balances-recent', async function (jobNumber, months) {
  const startDate = $monthsAgo(months || 6);
  return plexxisFetch('/job_cost_balances', {
    $and: [
      { job_number: { $eq: jobNumber } },
      { transaction_date: { $gte: $date(startDate) } }
    ]
  });
});

const getAllCostBalances = cached('all-cost-balances', async function () {
  return plexxisFetch('/job_cost_balances');
});

// GET /job_cost_balances — all jobs, date-bounded (for CEO dashboard)
const getAllCostBalancesRecent = cached('all-cost-balances-recent', async function (months) {
  const startDate = $monthsAgo(months || 6);
  return plexxisFetch('/job_cost_balances', {
    transaction_date: { $gte: $date(startDate) }
  });
});

// GET /contracts
const getJobContracts = cached('contracts', async function (jobNumber) {
  return plexxisFetch('/contracts', { job_number: { $eq: jobNumber } });
});

// GET /contract_details
// Fields: activity_code, branch_code, branch_id, branch_name, burden_tax_percent,
//   charge_qty, charge_qty_uom, contract_detail_id, contract_id, cost_code,
//   create_date, description, detail_section, dimension, dimension_id,
//   dimension_uom, expense_type, item_code, item_id, job_id, job_name, job_number
const getJobContractDetails = cached('contract-details', async function (jobNumber) {
  return plexxisFetch('/contract_details', { job_number: { $eq: jobNumber } });
});

// GET /progress_billings
const getJobProgressBillings = cached('progress-billings', async function (jobNumber) {
  return plexxisFetch('/progress_billings', { job_number: { $eq: jobNumber } });
});

// GET /progress_billing_details
const getJobProgressBillingDetails = cached('progress-billing-details', async function (jobNumber) {
  return plexxisFetch('/progress_billing_details', { job_number: { $eq: jobNumber } });
});

// GET /progress_billing_details — ALL jobs (bulk, for company-level reports)
const getAllProgressBillingDetails = cached('all-progress-billing-details', async function () {
  return plexxisFetch('/progress_billing_details');
});

// GET /contracts — ALL jobs (bulk)
const getAllContracts = cached('all-contracts', async function () {
  return plexxisFetch('/contracts');
});

// GET /job_subsections
// Fields: contract_type, create_date, is_contract, is_extra, job_active_flag,
//   job_id, job_number, job_type, modified_date, sequence,
//   subsection_code, subsection_id, subsection_name
const getJobSubsections = cached('job-subsections', async function (jobNumber) {
  return plexxisFetch('/job_subsections', { job_number: { $eq: jobNumber } });
});

// GET /job_codes
// Fields: cost_code, cost_code_name, is_active, is_budgeted, job_active_flag,
//   job_code_id, job_id, job_number, subsection_code, subsection_name
const getJobCodes = cached('job-codes', async function (jobNumber) {
  return plexxisFetch('/job_codes', { job_number: { $eq: jobNumber } });
});

// GET /job_pm_docs
// Fields: action_requested, contract_ref, customer_code, doc_type,
//   doc_type_description, doc_type_direction, gc_rfi_reference, header_text,
//   internal_revision_number, job_active_flag, job_id, job_number, lock_status,
//   pm_doc_id, probable_cost_effect, probable_time_effect, recommendation,
//   ref_1_name, ref_1_value, ref_2_name, ref_2_value, reference, request_date
const getJobPMDocs = cached('job-pm-docs', async function (jobNumber) {
  return plexxisFetch('/job_pm_docs', { job_number: { $eq: jobNumber } });
});

// GET /job_document_requirements
// Fields: completed_on, create_date, description, due_by, frequency,
//   job_active_flag, job_doc_id, job_id, job_name, job_number,
//   modified_date, seq, status
const getJobDocumentRequirements = cached('job-doc-requirements', async function (jobNumber) {
  return plexxisFetch('/job_document_requirements', { job_number: { $eq: jobNumber } });
});

// GET /divisions — Fields: code, division_id, name
const getDivisions = cached('divisions', async function () {
  return plexxisFetch('/divisions');
});

// GET /cost_codes
// Fields: code, cost_code_id, create_date, default_expense_account,
//   default_expense_type, description, division, is_active,
//   is_control_code, modified_date, parent_cost_code, sequence
const getCostCodes = cached('cost-codes', async function () {
  return plexxisFetch('/cost_codes');
});

// GET /contacts
// Fields: address_line1, address_line2, city, company, contact_id, contact_type,
//   create_date, email, fax, first_name, is_active, job_title, keywords,
//   last_name, modified_date, notes, phone1, phone2, postal_code, province, website
const getContacts = cached('contacts', async function () {
  return plexxisFetch('/contacts');
});

// GET /bid_invitations
// Fields: active_flag, address, architect, architect_email, bid_invitation_id,
//   bid_invitation_status, building_type, category, city, confidential_flag,
//   contract_valid_days, country, create_date, drawing_date, estimator,
//   estimator_email, finish_date, high_risk_flag, hours_type, modified_date,
//   name, notes, physical_size, postal_code, private_flag, profit_percent,
//   projected_start_date, province, record_type, reference, related_bid_status,
//   start_date, stories, structures, suite, union_flag, units
const getBidInvitations = cached('bid-invitations', async function (filters = {}) {
  return plexxisFetch('/bid_invitations', filters);
});

// GET /contact_types
// Fields: contact_type, contact_type_id, create_date, modified_date
const getContactTypes = cached('contact-types', async function () {
  return plexxisFetch('/contact_types');
});

// GET /contract_statuses
// Fields: code, contract_status_id, is_allowed_to_be_invoiced,
//   is_considered_on_hold, is_considered_void, is_included_in_budgets,
//   is_included_in_open_contracts, name, notes
const getContractStatuses = cached('contract-statuses', async function () {
  return plexxisFetch('/contract_statuses');
});

// GET /job_codes_setup
const getJobCodesSetup = cached('job-codes-setup', async function () {
  return plexxisFetch('/job_codes_setup');
});

// GET /job_contacts
const getJobContacts = cached('job-contacts', async function (jobNumber = null) {
  const params = jobNumber ? { job_number: { $eq: jobNumber } } : {};
  return plexxisFetch('/job_contacts', params);
});

// GET /job_contacts — PM assignment for a specific job
const getJobPM = cached('job-pm', async function (jobNumber) {
  const contacts = await plexxisFetch('/job_contacts', {
    job_number: { $eq: jobNumber },
    contact_role: { $eq: 'Project Manager' }
  });
  if (contacts.length === 0) return null;
  const pm = contacts[0];
  return {
    name: [pm.first_name, pm.last_name].filter(Boolean).join(' ') || pm.contact_name || null,
    email: pm.email || null,
    phone: pm.company_cell_phone_number || pm.phone1 || null,
  };
});

// GET /job_custom_info
const getJobCustomInfo = cached('job-custom-info', async function (jobNumber = null) {
  const params = jobNumber ? { job_number: { $eq: jobNumber } } : {};
  return plexxisFetch('/job_custom_info', params);
});

// GET /reference_document_types
// Fields: allowed_for_employee_documents, allowed_for_job_documents,
//   allowed_for_paperfree, description, ref_doc_type_id
const getReferenceDocumentTypes = cached('reference-document-types', async function () {
  return plexxisFetch('/reference_document_types');
});

// GET /system_util — labor activity codes for time tracking & job costing
// Fields: active_flag, code, cost_code, create_date, description, modified_date, sequence
const getSystemUtil = cached('system-util', async function () {
  return plexxisFetch('/system_util');
});

// GET /job_tax_settings
// Fields: active_flag, default_ar_invoice_tax1_code, default_ar_invoice_tax2_code,
//   default_purchasing_tax1_code, default_purchasing_tax2_code, default_signout_tax_code,
//   job_id, job_number, purchasing_*_tax_codes, tax_exempt_flag, use_expense_type_specific_code
const getJobTaxSettings = cached('job-tax-settings', async function (jobNumber = null) {
  const params = jobNumber ? { job_number: { $eq: jobNumber } } : {};
  return plexxisFetch('/job_tax_settings', params);
});

// GET /job_reference_documents
// Fields: create_date, description, document_type, job_active_flag, job_doc_id,
//   job_id, job_name, job_number, modified_date, ref_doc_id, ref_doc_type_id, reference_date
const getJobReferenceDocuments = cached('job-reference-documents', async function (jobNumber = null) {
  const params = jobNumber ? { job_number: { $eq: jobNumber } } : {};
  return plexxisFetch('/job_reference_documents', params);
});

// GET /job_pm_doc_attachments
const getJobPMDocAttachments = cached('job-pm-doc-attachments', async function (jobNumber = null) {
  const params = jobNumber ? { job_number: { $eq: jobNumber } } : {};
  return plexxisFetch('/job_pm_doc_attachments', params);
});

// GET /job_pm_doc_responses
const getJobPMDocResponses = cached('job-pm-doc-responses', async function (jobNumber = null) {
  const params = jobNumber ? { job_number: { $eq: jobNumber } } : {};
  return plexxisFetch('/job_pm_doc_responses', params);
});

// ═══════════════════════════════════════════════════════
// ACCOUNTS RECEIVABLE
// ═══════════════════════════════════════════════════════

const getARInvoices = cached('ar-invoices', async function (jobNumber = null) {
  const params = jobNumber ? { main_job_number: { $eq: jobNumber } } : {};
  return plexxisFetch('/ar_invoices', params);
});

// GET /ar_invoices — date-bounded (last N months, for trend charts)
const getARInvoicesRecent = cached('ar-invoices-recent', async function (jobNumber, months) {
  const startDate = $monthsAgo(months || 6);
  const filters = jobNumber
    ? { $and: [{ main_job_number: { $eq: jobNumber } }, { invoice_date: { $gte: $date(startDate) } }] }
    : { invoice_date: { $gte: $date(startDate) } };
  return plexxisFetch('/ar_invoices', filters);
});

// Filtered: only open invoices (outstanding_amount > 0) for AR calculations
const getOpenARInvoices = cached('open-ar-invoices', async function () {
  return plexxisFetch('/ar_invoices', { outstanding_amount: { $gt: 0 } });
});

const getARInvoiceDetails = cached('ar-invoice-details', async function (jobNumber = null) {
  const params = jobNumber ? { job_number: { $eq: jobNumber } } : {};
  return plexxisFetch('/ar_invoice_details', params);
});

const getARPayments = cached('ar-payments', async function (jobNumber = null) {
  const params = jobNumber ? { job_number: { $eq: jobNumber } } : {};
  return plexxisFetch('/ar_payments', params);
});

const getARPaymentDetails = cached('ar-payment-details', async function (jobNumber = null) {
  const params = jobNumber ? { job_number: { $eq: jobNumber } } : {};
  return plexxisFetch('/ar_payment_details', params);
});

const getCustomers = cached('customers', async function () {
  // Try /customers endpoint directly first (has all customers including new ones with no jobs)
  try {
    const customers = await plexxisFetch('/customers', {});
    if (Array.isArray(customers) && customers.length > 0) {
      const seen = new Map();
      for (const c of customers) {
        const name = c.customer_name || c.name;
        const code = c.customer_code || c.code;
        const id   = c.customer_id || c.id || null;
        if (name && code && !seen.has(code)) seen.set(code, { name, code, customer_id: id });
      }
      return Array.from(seen.values()).sort((a, b) => a.name.localeCompare(b.name));
    }
  } catch (e) {
    console.warn('Plexxis /customers endpoint failed, falling back to /jobs:', e.message);
  }
  // Fallback: extract unique customers from /jobs
  const jobs = await plexxisFetch('/jobs', {});
  const seen = new Map();
  for (const j of jobs) {
    const name = j.customer_name || j.customer;
    const code = j.customer_code || name;
    if (name && !seen.has(code)) seen.set(code, { name, code });
  }
  return Array.from(seen.values()).sort((a, b) => a.name.localeCompare(b.name));
});

// Customer address records.
const getCustomerAddresses = cached('customer-addresses', async function (params = {}) {
  return plexxisFetch('/customer_addresses', params);
});

const getARProgressBillings = cached('ar-progress-billings', async function (jobNumber = null) {
  const params = jobNumber ? { job_number: { $eq: jobNumber } } : {};
  return plexxisFetch('/ar_progress_billings', params);
});

// ═══════════════════════════════════════════════════════
// ACCOUNTS PAYABLE — Views
// ═══════════════════════════════════════════════════════

const getAPInvoices = cached('ap-invoices', async function (jobNumber = null) {
  const params = jobNumber ? { job_number: { $eq: jobNumber } } : {};
  return plexxisFetch('/ap_invoices', params);
});

// AP bill headers — vendor invoices, credits, holdbacks with tax/payment status.
const getAPBills = cached('ap-bills', async function (params = {}) {
  return plexxisFetch('/ap_bills', params);
});

// AP bill detail lines — expenses, items, labor, inventory, burden allocations.
const getAPBillDetails = cached('ap-bill-details', async function (params = {}) {
  return plexxisFetch('/ap_bill_details', params);
});

const getAPPayments = cached('ap-payments', async function () {
  return plexxisFetch('/ap_payments');
});

// AP payment detail line items.
const getAPPaymentDetails = cached('ap-payment-details', async function (params = {}) {
  return plexxisFetch('/ap_payment_details', params);
});

// Expense type classifications.
const getExpenseTypes = cached('expense-types', async function () {
  return plexxisFetch('/expense_types');
});

const getVendors = cached('vendors', async function () {
  return plexxisFetch('/vendors');
});

// Vendor address records.
const getVendorAddresses = cached('vendor-addresses', async function (params = {}) {
  return plexxisFetch('/vendor_addresses', params);
});

// Purchase orders (AP view — /pos endpoint).
const getPOs = cached('pos', async function (params = {}) {
  return plexxisFetch('/pos', params);
});

// PO detail line items (AP view — /po_details endpoint).
const getPODetails = cached('po-details', async function (params = {}) {
  return plexxisFetch('/po_details', params);
});

// ═══════════════════════════════════════════════════════
// GENERAL LEDGER / ACCOUNTING
// ═══════════════════════════════════════════════════════

const getBranchGroups = cached('branch-groups', async function () {
  return plexxisFetch('/branch_groups');
});

const getBranches = cached('branches', async function () {
  return plexxisFetch('/branches');
});

const getGLAccounts = cached('gl-accounts', async function () {
  return plexxisFetch('/gl_accounts');
});

const getGLAccountBalances = cached('gl-account-balances', async function () {
  return plexxisFetch('/gl_account_balances');
});

const getGLBalanceByFiscalPeriod = cached('gl-balance-fiscal-period', async function () {
  return plexxisFetch('/gl_balance_by_fiscal_period');
});

// Filtered version — fetches GL balances for a specific fiscal year with P&L flag
// The unfiltered bulk fetch strips period_debit_balance for large datasets;
// passing the q filter ensures all fields are populated.
const getGLBalanceByFiscalYear = async function (fiscalYear) {
  const cacheKey = 'gl-balance-fy-' + fiscalYear;
  if (_cache[cacheKey] && Date.now() < _cache[cacheKey].expiry) return _cache[cacheKey].data;
  const data = await plexxisFetch('/gl_balance_by_fiscal_period', {
    is_profit_loss_account: { $eq: 1 },
    fiscal_year: { $eq: fiscalYear }
  });
  _cache[cacheKey] = { data, expiry: Date.now() + CACHE_TTL };
  return data;
};

// Fetches balance sheet balances for last completed month (actual) and
// current month (projected). Returns { actual: {cash,ar,ap}, projected: {cash,ar,ap} }
const getGLBalanceSheet = async function (currentYear) {
  const cacheKey = 'gl-balance-sheet-' + currentYear;
  if (_cache[cacheKey] && Date.now() < _cache[cacheKey].expiry) return _cache[cacheKey].data;

  const now = new Date();
  const currentMonth = now.getMonth() + 1;
  const prevMonth = currentMonth > 1 ? currentMonth - 1 : 12;
  const prevYear = currentMonth > 1 ? currentYear : currentYear - 1;
  const monthNames = ['','Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

  // Fetch each account type for current year (covers both periods)
  const types = ['Bank', 'Accounts Receivable', 'Accounts Payable', 'Credit Card'];
  const fetches = [];
  for (const atype of types) {
    fetches.push(
      plexxisFetch('/gl_balance_by_fiscal_period', {
        is_profit_loss_account: { $eq: 0 },
        account_type: { $eq: atype },
        fiscal_year: { $eq: currentYear }
      }).catch(function() { return []; })
    );
    // Also fetch prior year in case previous month is December
    if (prevYear !== currentYear) {
      fetches.push(
        plexxisFetch('/gl_balance_by_fiscal_period', {
          is_profit_loss_account: { $eq: 0 },
          account_type: { $eq: atype },
          fiscal_year: { $eq: prevYear }
        }).catch(function() { return []; })
      );
    }
  }

  const results = await Promise.all(fetches);
  let allRows = [];
  for (const r of results) allRows = allRows.concat(r || []);

  // Build lookup: account_number → { prev: row, curr: row }
  const byAccount = {};
  for (const r of allRows) {
    const acct = r.account_number;
    const fy = parseInt(r.fiscal_year) || 0;
    const fp = parseInt(r.fiscal_period) || 0;
    if (!acct || fp < 1 || fp > 12) continue;
    if (!byAccount[acct]) byAccount[acct] = { prev: null, curr: null, type: r.account_type, name: r.account_name };
    // Previous completed month
    if (fy === prevYear && fp === prevMonth) byAccount[acct].prev = r;
    // Current month (projected)
    if (fy === currentYear && fp === currentMonth) byAccount[acct].curr = r;
  }

  // Sum by category for each period
  var actual = { cash: 0, ar: 0, ap: 0 };
  var projected = { cash: 0, ar: 0, ap: 0 };

  for (const acct of Object.keys(byAccount)) {
    const info = byAccount[acct];
    const atype = info.type;
    var prevBal = info.prev ? (info.prev.debit_balance != null ? info.prev.debit_balance : 0) : null;
    var currBal = info.curr ? (info.curr.debit_balance != null ? info.curr.debit_balance : 0) : null;

    var category = null;
    var flipSign = false;
    if (atype === 'Bank') category = 'cash';
    else if (atype === 'Accounts Receivable') category = 'ar';
    else if (atype === 'Accounts Payable' || atype === 'Credit Card') { category = 'ap'; flipSign = true; }

    if (category) {
      if (prevBal !== null) actual[category] += flipSign ? Math.abs(prevBal) : prevBal;
      if (currBal !== null) projected[category] += flipSign ? Math.abs(currBal) : currBal;
      console.log('[BS] ' + acct + ' ' + info.name + ' (' + atype + ') Prev(P' + prevMonth + '): $' + Math.round(prevBal || 0) + ' Curr(P' + currentMonth + '): $' + Math.round(currBal || 0));
    }
  }

  actual.period = prevMonth;
  actual.label = monthNames[prevMonth] + ' ' + (prevMonth === 12 ? prevYear : currentYear);
  projected.period = currentMonth;
  projected.label = monthNames[currentMonth] + ' ' + currentYear;

  console.log('[BS] Actual (' + actual.label + '): Cash $' + Math.round(actual.cash/1000) + 'K, AR $' + Math.round(actual.ar/1000) + 'K, AP $' + Math.round(actual.ap/1000) + 'K');
  console.log('[BS] Projected (' + projected.label + '): Cash $' + Math.round(projected.cash/1000) + 'K, AR $' + Math.round(projected.ar/1000) + 'K, AP $' + Math.round(projected.ap/1000) + 'K');

  var data = { actual: actual, projected: projected };
  _cache[cacheKey] = { data, expiry: Date.now() + CACHE_TTL };
  return data;
};

const getGLTransactions = cached('gl-transactions', async function (filters = {}) {
  return plexxisFetch('/gl_transactions', filters);
});

const getGLTransactionsWithPayroll = cached('gl-transactions-payroll', async function (filters = {}) {
  return plexxisFetch('/gl_transactions_w_payroll', filters);
});

const getTaxCodes = cached('tax-codes', async function () {
  return plexxisFetch('/tax_codes');
});

const getTaxRates = cached('tax-rates', async function () {
  return plexxisFetch('/tax_rates');
});

// ═══════════════════════════════════════════════════════
// PAYROLL — Views
// ═══════════════════════════════════════════════════════

// Master list of labor activity codes for time tracking and job costing.
const getActivityCodes = cached('activity-codes', async function (params = {}) {
  return plexxisFetch('/activity_codes', params);
});

// Employee records with personal, contact, and payroll information.
const getEmployees = cached('employees', async function (params = {}) {
  return plexxisFetch('/employees', params);
});

// Employee mobile records.
const getEmployeesMb = cached('employees-mb', async function (params = {}) {
  return plexxisFetch('/employees_mb', params);
});

// Employee address records.
const getEmployeeAddresses = cached('employee-addresses', async function (params = {}) {
  return plexxisFetch('/employee_addresses', params);
});

// Employee confidential info (SIN, tax details).
const getEmployeeConfidentialInfo = cached('employee-confidential-info', async function (params = {}) {
  return plexxisFetch('/employee_confidential_info', params);
});

// Employee custom field values.
const getEmployeeCustomInfo = cached('employee-custom-info', async function (params = {}) {
  return plexxisFetch('/employee_custom_info', params);
});

// Employee direct deposit bank account records.
const getEmployeeDdInfo = cached('employee-dd-info', async function (params = {}) {
  return plexxisFetch('/employee_dd_info', params);
});

// Employee document records.
const getEmployeeDocuments = cached('employee-documents', async function (params = {}) {
  return plexxisFetch('/employee_documents', params);
});

// Employee employment history records.
const getEmployeeEmploymentHistory = cached('employee-employment-history', async function (params = {}) {
  return plexxisFetch('/employee_employment_history', params);
});

// Employee payroll item assignments (deductions, benefits, etc.).
const getEmployeePayrollItems = cached('employee-payroll-items', async function (params = {}) {
  return plexxisFetch('/employee_payroll_items', params);
});

// Employee payroll settings (US).
const getEmployeePayrollSettingUs = cached('employee-payroll-setting-us', async function (params = {}) {
  return plexxisFetch('/employee_payroll_setting_us', params);
});

// Employee payroll settings.
const getEmployeePayrollSettings = cached('employee-payroll-settings', async function (params = {}) {
  return plexxisFetch('/employee_payroll_settings', params);
});

// Employee PTO transaction history.
const getEmployeePtoTransactions = cached('employee-pto-transactions', async function (params = {}) {
  return plexxisFetch('/employee_pto_transactions', params);
});

// Employee rate records (hourly/salary, overtime, job cost).
const getEmployeeRates = cached('employee-rates', async function (params = {}) {
  return plexxisFetch('/employee_rates', params);
});

// Job-specific activity codes.
const getJobActivityCodes = cached('job-activity-codes', async function (params = {}) {
  return plexxisFetch('/job_activity_codes', params);
});

// Job certified payroll rates.
const getJobCprRates = cached('job-cpr-rates', async function (params = {}) {
  return plexxisFetch('/job_cpr_rates', params);
});

// Labor expense logs (payroll item expenses — allowances, deductions, etc.).
const getLaborExpenseLogs = cached('labor-expense-logs', async function (params = {}) {
  return plexxisFetch('/labor_expense_logs', params);
});

// Labor time logs (hours, piecework).
const getLaborTimeLogs = cached('labor-time-logs', async function (params = {}) {
  return plexxisFetch('/labor_time_logs', params);
});

// Payroll departments.
const getPayrollDepartments = cached('payroll-departments', async function (params = {}) {
  return plexxisFetch('/payroll_departments', params);
});

// Payroll items (earnings, deductions, benefits).
const getPayrollItems = cached('payroll-items', async function (params = {}) {
  return plexxisFetch('/payroll_items', params);
});

// Time card detail line items.
const getTimeCardDetails = cached('time-card-details', async function (params = {}) {
  return plexxisFetch('/time_card_details', params);
});

// Time card payroll detail records.
const getTimeCardPayrollDetails = cached('time-card-payroll-details', async function (params = {}) {
  return plexxisFetch('/time_card_payroll_details', params);
});

// Time card payroll item records.
const getTimeCardPayrollItems = cached('time-card-payroll-items', async function (params = {}) {
  return plexxisFetch('/time_card_payroll_items', params);
});

// Time card headers.
const getTimeCards = cached('time-cards', async function (params = {}) {
  return plexxisFetch('/time_cards', params);
});

// Legacy alias — kept for backward compat.
const getTimecards = cached('timecards', async function (jobNumber = null) {
  const params = jobNumber ? { job_number: { $eq: jobNumber } } : {};
  return plexxisFetch('/timecards', params);
});

// ═══════════════════════════════════════════════════════
// EQUIPMENT — Views
// ═══════════════════════════════════════════════════════

// Equipment/asset registry — machinery, vehicles, tools, capital assets.
const getEquipment = cached('equipment', async function (params = {}) {
  return plexxisFetch('/equipment', params);
});

// Equipment activity codes.
const getEquipmentActivityCodes = cached('equipment-activity-codes', async function () {
  return plexxisFetch('/equipment_activity_codes');
});

// Equipment custom information fields.
const getEquipmentCustomInfo = cached('equipment-custom-info', async function (params = {}) {
  return plexxisFetch('/equipment_custom_info', params);
});

// Equipment daily work hours by day of week.
const getEquipmentDailyWorkHours = cached('equipment-daily-work-hours', async function (params = {}) {
  return plexxisFetch('/equipment_daily_work_hours', params);
});

// Equipment usage logs — hours, operators, jobs, rates.
const getEquipmentLogs = cached('equipment-logs', async function (params = {}) {
  return plexxisFetch('/equipment_logs', params);
});

// Equipment property key/value pairs.
const getEquipmentProperties = cached('equipment-properties', async function (params = {}) {
  return plexxisFetch('/equipment_properties', params);
});

// Equipment hourly rates and pricing schedules.
const getEquipmentRates = cached('equipment-rates', async function (params = {}) {
  return plexxisFetch('/equipment_rates', params);
});

// ═══════════════════════════════════════════════════════
// INVENTORY — Views
// ═══════════════════════════════════════════════════════

// Master item catalog — materials, supplies, parts, consumables.
const getInventoryItems = cached('inventory-items', async function () {
  // Endpoint is /items (dataverse.items view) — /inventory_items returns 404
  return plexxisFetch('/items');
});

// Item dimension records (sizes, lengths, etc.).
const getItemDimensions = cached('item-dimensions', async function (params = {}) {
  return plexxisFetch('/item_dimensions', params);
});

// Item dimension package records (packaging UOMs, pieces per package).
const getItemDimensionPackages = cached('item-dimension-packages', async function (params = {}) {
  return plexxisFetch('/item_dimension_packages', params);
});

// Item custom information fields.
const getItemCustomInfo = cached('item-custom-info', async function (params = {}) {
  return plexxisFetch('/item_custom_info', params);
});

// Item property values for assignment via property_id1-6.
// Filter by type_code to see properties for a specific item type.
const getItemProperties = cached('item-properties', async function (params = {}) {
  return plexxisFetch('/item_properties', params);
});

// Property slot definitions per item type (which slots 1-6 are configured).
const getItemTypeProperties = cached('item-type-properties', async function (params = {}) {
  return plexxisFetch('/item_type_properties', params);
});

// Current inventory levels by item, dimension, warehouse, and section.
const getInventoryLevels = cached('inventory-levels', async function (params = {}) {
  return plexxisFetch('/inventory_levels', params);
});

// Inventory transaction log — receipts, issues, transfers, adjustments, returns.
const getInventoryTransactions = cached('inventory-transactions', async function (params = {}) {
  return plexxisFetch('/inventory_transactions', params);
});

// Inventory signout headers — material signouts, job returns, crew signouts.
const getInvSignouts = cached('inv-signouts', async function (params = {}) {
  return plexxisFetch('/inv_signouts', params);
});

// Inventory signout detail line items.
const getInvSignoutDetails = cached('inv-signout-details', async function (params = {}) {
  return plexxisFetch('/inv_signout_details', params);
});

// Job-specific item pricing with vendor and pricing details.
const getJobSpecialPricing = cached('job-special-pricing', async function (params = {}) {
  return plexxisFetch('/job_special_pricing', params);
});

// Vendor item pricing with discounts and ratings.
const getVendorItemPricing = cached('vendor-item-pricing', async function (params = {}) {
  return plexxisFetch('/vendor_item_pricing', params);
});

const getPurchaseOrders = cached('purchase-orders', async function (jobNumber = null) {
  const params = jobNumber ? { job_number: { $eq: jobNumber } } : {};
  return plexxisFetch('/purchase_orders', params);
});

// ═══════════════════════════════════════════════════════
// COMPOSITE / BUSINESS LOGIC
// ═══════════════════════════════════════════════════════

// Underperformer Report
// Groups /job_budget_vs_actual by job_number, flags where actual > budget by threshold%
// Enriches with job_name, job_status, customer_name from /cost_projections
const getUnderperformers = cached('underperformers', async function (thresholdPct = 5) {
  const [bva, projections] = await Promise.all([
    getAllBudgetVsActual(),
    getAllCostProjections()
  ]);

  const projMap = {};
  for (const p of projections) projMap[p.job_number] = p;

  const byJob = {};
  for (const row of bva) {
    const jn = row.job_number;
    if (!byJob[jn]) {
      byJob[jn] = {
        job_number: jn,
        job_id: row.job_id,
        division: row.division,
        cost_budget_revised: 0,
        cost_budget_original: 0,
        cost_actual_total: 0,
        cost_actual_committed: 0,
        cost_actual_posted: 0
      };
    }
    byJob[jn].cost_budget_revised   += row.cost_budget_revised   || 0;
    byJob[jn].cost_budget_original  += row.cost_budget_original  || 0;
    byJob[jn].cost_actual_total     += row.cost_actual_total     || 0;
    byJob[jn].cost_actual_committed += row.cost_actual_committed || 0;
    byJob[jn].cost_actual_posted    += row.cost_actual_posted    || 0;
  }

  return Object.values(byJob)
    .filter(j => {
      const budget = j.cost_budget_revised || j.cost_budget_original;
      if (budget <= 0) return false;
      return ((j.cost_actual_total - budget) / budget * 100) >= thresholdPct;
    })
    .map(j => {
      const budget  = j.cost_budget_revised || j.cost_budget_original;
      const actual  = j.cost_actual_total;
      const overPct = ((actual - budget) / budget) * 100;
      const proj    = projMap[j.job_number] || {};
      return {
        job_number:       j.job_number,
        job_name:         proj.job_name      || j.job_number,
        job_status:       proj.job_status    || '',
        customer_name:    proj.customer_name || '',
        division:         j.division,
        percent_complete: proj.percent_complete || null,
        budget,
        actual,
        committed:        j.cost_actual_committed,
        over_amount:      actual - budget,
        over_pct:         Math.round(overPct * 10) / 10
      };
    })
    .sort((a, b) => b.over_pct - a.over_pct);
});

// Full job financial summary — uses cost_projections as primary source
// progress_billings fields: status, invoice_number, invoice_date, thru_date,
//   revision_number, lock_flag, customer_name, main_contract_ref
const getJobFinancialSummary = cached('job-financial', async function (jobNumber) {
  const [projections, bva, progressBillings, billingDetails, contracts] = await Promise.all([
    getJobCostProjections(jobNumber),
    getJobBudgetVsActual(jobNumber),
    getJobProgressBillings(jobNumber),
    getJobProgressBillingDetails(jobNumber),
    getJobContracts(jobNumber)
  ]);

  const proj    = projections[0] || {};
  // Latest progress billing = highest revision_number
  const billing = progressBillings.sort((a, b) => (b.revision_number || 0) - (a.revision_number || 0))[0] || {};

  const totalBudget = bva.reduce((s, r) => s + (r.cost_budget_revised || r.cost_budget_original || 0), 0);
  const totalActual = bva.reduce((s, r) => s + (r.cost_actual_total || 0), 0);
  const totalCommit = bva.reduce((s, r) => s + (r.cost_actual_committed || 0), 0);

  // Contract value from /contracts — committed_amount = Customer Approved/Committed
  // This matches the "Customer Approved Committed" column in Plexxis Job Center > Contracts
  // Excludes Pending COs, includes approved change orders
  const contractValue = contracts.reduce((s, c) => s + (c.committed_amount || 0), 0);

  // Deduplicate to latest revision per SOV line
  // pb_detail_id === latest_rev_pb_detail_id identifies the current revision of each line
  const latestDetails = billingDetails.filter(b => b.pb_detail_id === b.latest_rev_pb_detail_id);

  // Contract value = sum of total_subcontract (SOV scheduled value) on latest revisions
  const sovContract      = latestDetails.reduce((s, b) => s + (b.total_subcontract     || 0), 0);
  // Cumulative billed = total_subcontract - outstanding (NOT invoice_amount which is current app only)
  const totalInvoiced    = latestDetails.reduce((s, b) => s + ((b.total_subcontract || 0) - (b.outstanding_amount || 0)), 0);
  const totalOutstanding = latestDetails.reduce((s, b) => s + (b.outstanding_amount    || 0), 0);
  const totalStoredMat   = latestDetails.reduce((s, b) => s + (b.stored_materials      || 0), 0);
  const totalHoldback    = latestDetails.reduce((s, b) => s + (b.hold_back_outstanding || 0), 0);

  // Breakdown by expense_type from BVA
  const byExpenseType = {};
  for (const row of bva) {
    const et = row.expense_type || 'Other';
    if (!byExpenseType[et]) byExpenseType[et] = { budget: 0, actual: 0, committed: 0 };
    byExpenseType[et].budget    += row.cost_budget_revised || row.cost_budget_original || 0;
    byExpenseType[et].actual    += row.cost_actual_total || 0;
    byExpenseType[et].committed += row.cost_actual_committed || 0;
  }

  return {
    job_number:           jobNumber,
    job_name:             proj.job_name              || '',
    job_status:           proj.job_status            || '',
    customer_name:        proj.customer_name         || '',
    percent_complete:     proj.percent_complete       || 0,
    original_contract:    contractValue || sovContract || proj.original_contract || 0,
    approved_changes:     proj.approved_change_orders || 0,
    pending_changes:      proj.pending_change_orders  || 0,
    budget_cost:          proj.budget_cost           || totalBudget,
    cost_to_complete:     proj.cost_to_complete      || 0,
    total_budget:         totalBudget,
    total_actual:         totalActual,
    total_committed:      totalCommit,
    // Billing from progress_billing_details (more accurate than header)
    billed_to_date:       totalInvoiced,
    balance_to_bill:      totalOutstanding,
    stored_materials:     totalStoredMat,
    holdback_outstanding: totalHoldback,
    // Latest billing header info
    billing_status:       billing.status         || '',
    billing_invoice_num:  billing.invoice_number || '',
    billing_thru_date:    billing.thru_date      || '',
    by_expense_type:      byExpenseType
  };
});

// Stone lot unbilled summary (existing functionality — preserved)
// progress_billing_details fields used:
//   code           — lot/subsection identifier for matching
//   invoice_amount — amount billed on this detail line
//   outstanding_amount — remaining balance (provided directly, no calculation needed)
//   invoice_percent    — % complete
//   stored_materials   — stored material amount (Sky billing relevance)
//   total_approved     — total approved contract value for this line
//   hold_back_amount, hold_back_outstanding — retainage tracking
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

    // Compute extras BEFORE skip check — a fully-billed lot may still have unbilled COs
    const lotExtras = extrasByLot[c.reference] || [];
    const extrasTotal = lotExtras.reduce((s, e) => s + e.approved, 0);
    const extrasInvoiced = lotExtras.reduce((s, e) => s + e.invoiced, 0);

    // Combined totals: lot base + approved COs
    const totalValue = approved + extrasTotal;
    const totalInvoiced = inv + extrasInvoiced;
    const totalOutstanding = totalValue - totalInvoiced;

    // Skip only when everything (lot + all extras) is fully billed
    if (totalOutstanding <= 0) continue;

    const pct = totalValue > 0 ? Math.round((totalInvoiced / totalValue) * 100) : 0;

    lots.push({
      ref: c.reference,
      contract_id: c.contract_id,
      description: c.description,
      approved: approved,
      invoiced: inv,
      outstanding: totalOutstanding,
      invoiced_pct: pct,
      budget_cost: c.budget_cost || 0,
      margin_pct: totalValue > 0 ? Math.round((1 - (c.budget_cost || 0) / totalValue) * 100) : 0,
      extras_count: lotExtras.length,
      extras_value: extrasTotal,
      extras_invoiced: extrasInvoiced,
      ref_date: c.reference_date,
    });
  }

  lots.sort((a, b) => a.ref.localeCompare(b.ref));
  return lots;
});

// Stone neighborhood summary — all Residential WIP jobs with unbilled lots
const getStoneSummary = cached('summary', async function () {
  const statusValues = ['Work in Progress - Green', 'Work in Progress - Yellow', 'Work in Progress - Red'];
  let allJobs = [];

  for (const status of statusValues) {
    const jobs = await plexxisFetch('/jobs', {
      job_status: { $eq: status },
      job_type:   { $eq: 'Residential' }
    });
    allJobs = allJobs.concat(jobs);
  }

  const results = [];
  for (const job of allJobs) {
    try {
      const lots = await getUnbilledLots(job.job_number);
      const totalOutstanding = lots.reduce((s, l) => s + l.outstanding, 0);

      results.push({
        job_number:          job.job_number,
        job_name:            job.job_name,
        customer:            job.customer_name,
        pm:                  job.project_manager,
        city:                job.city,
        total_unbilled_lots: lots.length,
        total_outstanding:   totalOutstanding,
        lots:                lots,
      });
    } catch (e) {
      console.error('Error fetching lots for', job.job_number, e.message);
    }
  }

  const active = results.filter(r => r.total_unbilled_lots > 0);
  active.sort((a, b) => b.total_outstanding - a.total_outstanding);

  return {
    total_neighborhoods:  allJobs.length,
    active_neighborhoods: active.length,
    total_unbilled_lots:  active.reduce((s, r) => s + r.total_unbilled_lots, 0),
    total_outstanding:    active.reduce((s, r) => s + r.total_outstanding, 0),
    neighborhoods:        active,
  };
});

// Clear all cache and force re-auth
function clearCache() {
  Object.keys(_cache).forEach(k => delete _cache[k]);
  _token = null;
  _tokenExpiry = 0;
  console.log('[Plexxis] Cache cleared');
}

// ═══════════════════════════════════════════════════════
// ═══════════════════════════════════════════════════════
// WRITE UTILITIES — POST/upsert to Plexxis
// ═══════════════════════════════════════════════════════

async function plexxisPost(endpoint, payload) {
  const token = await getToken();
  const url = `${PLEXXIS_BASE}${endpoint}`;
  const resp = await fetch(url, {
    method: 'POST',
    headers: {
      'Authorization': 'Bearer ' + token,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });
  if (!resp.ok) {
    const text = await resp.text();
    throw new Error(`Plexxis POST ${endpoint} failed ${resp.status}: ${text}`);
  }
  return resp.json();
}

// ═══════════════════════════════════════════════════════
// PM FUNCTION WRAPPERS — named helpers around plexxisPost
// Docs: DataVerse Project Management - Functions module
// ═══════════════════════════════════════════════════════

// Create/update job records.  Accepts single object or { data: [...] } for batch.
async function jobsUpsert(payload) {
  return plexxisPost('/jobs_upsert', payload);
}

// Create/update budget headers.
// Required for insert: budget_type, job_id (or job_number), description
// Required for update: budget_id (only changed fields needed)
async function budgetUpsert(payload) {
  return plexxisPost('/budget_upsert', payload);
}

// Create/update budget detail lines.
// Required for insert: budget_id  |  Required for update: budget_detail_id
// Wrap multiple lines as { data: [...] } for batch.
async function budgetDetailsUpsert(payload) {
  return plexxisPost('/budget_details_upsert', payload);
}

// Create/update contract records.
// Required for insert: contract_name, job_id, customer_id, contract_amount
// Required for update: contract_id (only changed fields needed)
// contract_type: FIXED_PRICE | TIME_MATERIAL | UNIT_PRICE | COST_PLUS
// status:        DRAFT | PENDING | ACTIVE | COMPLETED | CANCELLED
async function contractUpsert(payload) {
  return plexxisPost('/contract_upsert', payload);
}

// Create/update contract detail lines.
// Required for insert: contract_id  |  Required for update: contract_detail_id
// Style-dependent params — Expense Items: limited set; Classic: full set (costs, charges, production).
// tab: LAB | MAT | EQUIP | DISP | SUB | MISC | OTHER COSTS
async function contractDetailsUpsert(payload) {
  return plexxisPost('/contract_details_upsert', payload);
}

// Change contract status (e.g. DRAFT → ACTIVE).
async function contractChangeStatus(payload) {
  return plexxisPost('/contract_change_status', payload);
}

// Attach a main contract to a job.
async function jobAttachMainContract(payload) {
  return plexxisPost('/job_attach_main_contract', payload);
}

// Create/update contact records.
// Required for insert: first_name (or name)  |  Required for update: contact_id
async function contactsUpsert(payload) {
  return plexxisPost('/contacts_upsert', payload);
}

// Create/update custom job info fields.
async function jobCustomInfoUpsert(payload) {
  return plexxisPost('/job_custom_info_upsert', payload);
}

// Create/update document requirement tracking records.
async function jobDocRequirementsUpsert(payload) {
  return plexxisPost('/job_doc_requirements_upsert', payload);
}

// Upload a reference document to a job.
async function jobReferenceDocumentUpload(payload) {
  return plexxisPost('/job_reference_document_upload', payload);
}

// Create/update job special pricing records (single or batch).
// Required for insert: item_id, job_id, vendor_code, pricing_date
// Required for update: job_special_price_id
// Optional: unit_cost (default 1), cost_uom, date_based_on (PO_DATE|EST_DELIVERY_DATE)
async function jobSpecialPricingUpsert(payload) {
  return plexxisPost('/job_special_pricing_upsert', payload);
}

// Get job summary (POST endpoint — requires job identification in body).
async function getJobSummary(payload) {
  return plexxisPost('/get_job_summary', payload);
}

// Resolve a PM display name to Plexxis internal username (required by jobs_upsert project_manager field).
// Tries to match by last name against /employees endpoint.
async function resolveEmployeeUsername(displayName) {
  if (!displayName) return null;
  try {
    const employees = await getEmployees();
    const items = Array.isArray(employees) ? employees : (employees?.items || []);
    if (items.length === 0) return null;
    const nameLower = displayName.toLowerCase().trim();
    // Try exact match on employee_code, then last name match, then partial name match
    const exact = items.find(e => (e.employee_code || '').toLowerCase() === nameLower);
    if (exact) return exact.employee_code;
    const lastNameMatch = items.find(e => {
      const lastName = (e.last_name || '').toLowerCase();
      const firstName = (e.first_name || '').toLowerCase();
      return lastName === nameLower || firstName === nameLower || `${firstName} ${lastName}` === nameLower || `${lastName}, ${firstName}` === nameLower;
    });
    if (lastNameMatch) return lastNameMatch.employee_code;
    // Partial match
    const partial = items.find(e => {
      const fullName = `${e.first_name || ''} ${e.last_name || ''}`.toLowerCase();
      return fullName.includes(nameLower) || nameLower.includes((e.last_name || '').toLowerCase());
    });
    if (partial) return partial.employee_code;
  } catch (e) {
    console.warn('[Plexxis] Employee username resolution failed:', e.message);
  }
  return null;
}

// Resolve a customer_code (from /jobs) to a customer_id (required by contract_upsert).
// Falls back to null if no customer endpoint is available.
async function resolveCustomerId(customerCode) {
  if (!customerCode) return null;
  try {
    // Try AR customers endpoint first (has customer_id)
    const customers = await plexxisFetch('/customers', { customer_code: { $eq: customerCode } });
    if (customers.length > 0 && customers[0].customer_id) return customers[0].customer_id;
    // If filter didn't work, try fetching all and matching
    if (customers.length === 0) {
      const all = await plexxisFetch('/customers', {});
      const match = all.find(c => (c.customer_code || c.code) === customerCode);
      if (match && (match.customer_id || match.id)) return match.customer_id || match.id;
    }
  } catch (_) {
    // AR module not in scope — fall back to jobs lookup
  }
  try {
    const jobs = await plexxisFetch('/jobs', { customer_code: { $eq: customerCode } });
    if (jobs.length > 0) return jobs[0].customer_id || null;
  } catch (_) {}
  return null;
}

// ═══════════════════════════════════════════════════════
// ACCOUNTS RECEIVABLE FUNCTIONS
// ═══════════════════════════════════════════════════════

// Create/update customer records (single or batch).
// Required for insert: code, name
// Required for update: code (only changed fields needed)
// Optional: account_status, active_flag, customer_group, default_currency,
//   holdback_application, holdback_percent, keywords, payment_discount_percent,
//   payment_method, payment_terms, tax_reg_number
async function customersUpsert(payload) {
  return plexxisPost('/customers_upsert', payload);
}

// Create/update customer address records (single or batch).
// Required: customer_code, address_type
// Optional: address1, address2, city, province/state, postal_code/zip_code,
//   country, phone1, phone2, fax, email, website, intersection, address_notes,
//   billing_flag, shipping_flag, active_flag
// Boolean fields accept true/false or "Y"/"N"/"TRUE"/"FALSE"/"1"/"0"
async function customerAddressesUpsert(payload) {
  return plexxisPost('/customer_addresses_upsert', payload);
}

// ═══════════════════════════════════════════════════════
// ACCOUNTS PAYABLE FUNCTIONS
// ═══════════════════════════════════════════════════════

// Create/update AP bill headers.
// Required for insert: vendor, vendor_ref, invoice_date
// Required for update: ap_bill_id
// type: BILL | CREDIT | CARD | CHEQUE (default BILL)
async function apBillUpsert(payload) {
  return plexxisPost('/ap_bill_upsert', payload);
}

// Create/update AP bill detail lines.
// Required for insert: ap_bill_id, tab ('EXP'), amount
// Required for update: ap_bill_detail_id
async function apBillDetailsUpsert(payload) {
  return plexxisPost('/ap_bill_details_upsert', payload);
}

// Create/update purchase orders.
// Required for insert: vendor_code, and either job_id OR warehouse_code (not both)
// Required for update: po_id
// Optional: po_date, po_delivery_date, po_type (PO|PO_EQUIP|PO_CLEAN|PO_SUB|PO_MISC),
//   purchaser_emp_code, requestor_emp_code
async function poUpsert(payload) {
  return plexxisPost('/po_upsert', payload);
}

// Create/update PO detail line items.
// Required for insert: po_id, item_id, dimension_id, qty
// Required for update: po_detail_id
async function poDetailsUpsert(payload) {
  return plexxisPost('/po_details_upsert', payload);
}

// Change PO status: LOCK, UNLOCK, or CLOSE.
// Required: po_id, action
// PO must be locked before it can be closed.
async function poChangeStatus(payload) {
  return plexxisPost('/po_change_status', payload);
}

// Upload a document to a purchase order.
// Required: po_id, file_data (base64, max 10 MB), reference_date
// Optional: file_name, description, document_type, ref_doc_type_id, date (alias for reference_date)
async function poDocumentUpload(payload) {
  return plexxisPost('/po_document_upload', payload);
}

// Create a PO receipt.
// Required: po_id
// Optional: date (defaults to current date)
async function poReceiptCreate(payload) {
  return plexxisPost('/po_receipt_create', payload);
}

// Change PO receipt status: POST, UNPOST, LOCK, or UNLOCK.
// Required: porct_id, action
// POST/UNPOST for receipts that create GL transactions;
// LOCK/UNLOCK for receipts that don't.
async function poReceiptChangeStatus(payload) {
  return plexxisPost('/po_receipt_change_status', payload);
}

// Update received quantity on PO receipt items (single or batch).
// Required: porct_id, qty, and either porct_detail_id OR po_detail_id
async function poReceiptUpdateReceivedQty(payload) {
  return plexxisPost('/po_receipt_update_received_qty', payload);
}

// Create/update vendor records (single or batch).
// Required for insert: code, name
// Required for update: code (only changed fields needed)
// Boolean fields accept true/false or "Y"/"N"/"TRUE"/"FALSE"/"1"/"0"
async function vendorsUpsert(payload) {
  return plexxisPost('/vendors_upsert', payload);
}

// ═══════════════════════════════════════════════════════
// EQUIPMENT FUNCTIONS
// ═══════════════════════════════════════════════════════

// Create/update equipment time log records (single or batch).
// Required for insert: log_date, eqp_id, quantity
// Required for update: time_log_id
// Optional: job_id/job_number, operator_code/employee_code,
//   activity_code/labor_code/labour_code, cost_code, rate,
//   floor_id, subsection_code
async function equipmentLogsUpsert(payload) {
  return plexxisPost('/equipment_logs_upsert', payload);
}

// ═══════════════════════════════════════════════════════
// INVENTORY FUNCTIONS
// ═══════════════════════════════════════════════════════

// Create an inventory adjustment record.
// Required: warehouse_code
// Optional: date (defaults to current date)
async function invAdjustmentCreate(payload) {
  return plexxisPost('/inv_adjustment_create', payload);
}

// Create/update inventory adjustment detail lines (single or batch).
// Required for insert: inv_adjustment_id, item_id, dimension_id, package_id, qty
// Required for update: inv_adjustment_detail_id
// Optional: unit_cost, amount
async function invAdjustmentDetailsUpsert(payload) {
  return plexxisPost('/inv_adjustment_details_upsert', payload);
}

// Change inventory adjustment status: LOCK, UNLOCK, POST, or UNPOST.
// Required: inv_adjustment_id, action
// LOCK creates inventory transactions; POST creates GL transactions.
// Must unpost before unlocking; posting requires GL batch + warehouse.
async function invAdjustmentChangeStatus(payload) {
  return plexxisPost('/inv_adjustment_change_status', payload);
}

// Create/update inventory signout records (single or batch).
// Required for insert: signout_type (SIGNOUT|JOBRET|CREW), warehouse_id
// Required for update: inv_signout_id
// Optional: job_id (for SIGNOUT/JOBRET), crew_id (for CREW),
//   signout_date, reference, notes
async function invSignoutUpsert(payload) {
  return plexxisPost('/inv_signout_upsert', payload);
}

// Create/update inventory signout detail lines (single or batch).
// Required for insert: inv_signout_id, item_id, dimension_id, qty
// Required for update: inv_signout_detail_id
// Optional: package_id, cost_code, subsection_code, unit_cost
// Signout must be unlocked to modify details.
async function invSignoutDetailsUpsert(payload) {
  return plexxisPost('/inv_signout_details_upsert', payload);
}

// Change inventory signout status: LOCK, UNLOCK, POST, or UNPOST.
// Required: inv_signout_id, action
// Works with signouts, job returns, and crew signouts.
// Voided documents cannot be modified; must unpost before unlocking.
async function invSignoutChangeStatus(payload) {
  return plexxisPost('/inv_signout_change_status', payload);
}

// Upload a document to an inventory signout (base64, max 10 MB).
// Required: inv_signout_id, file_data, reference_date
// Optional: file_name, description, document_type, ref_doc_type_id, date
async function invSignoutDocumentUpload(payload) {
  return plexxisPost('/inv_signout_document_upload', payload);
}

// Create/update material item master records (single or batch).
// Required for insert: code, description, type_code, main_uom (or order_unit_of_measure)
// Required for update: item_id or code
// Items always created with record_type 'MAT'.
// Optional: supplier_code, unit_cost, default_cost_code/cost_code, estimating_uom,
//   manufacturer, notes, is_active, is_non_stock_item, inactive_date, property_id1-6
async function itemsUpsert(payload) {
  return plexxisPost('/items_upsert', payload);
}

// Create/update item dimension records (single or batch).
// Required for insert: item_id, code (or dimension_code), dimension (or unit),
//   dimension_uom (or uom)
// Required for update: dimension_id
// item_id is immutable after creation.
// Optional: default_package_uom, default_units_per_pkg, is_active
async function itemDimensionsUpsert(payload) {
  return plexxisPost('/item_dimensions_upsert', payload);
}

// Create/update item dimension package records (single or batch).
// Required for insert: dimension_id, package_uom, pieces_per_package (>0), is_default
// Required for update: package_id
// dimension_id is immutable after creation.
// Boolean flags (active_flag, default_flag, po_flag, inventory_flag) accept Y/N/1/0/TRUE/FALSE.
async function itemDimensionPackagesUpsert(payload) {
  return plexxisPost('/item_dimension_packages_upsert', payload);
}

// Create/update item custom info fields (single or batch).
// Required: item identifier (item_id, item_code, or item), field_name, field_value
// field_name must be defined in Custom_Columns.
async function itemCustomInfoUpsert(payload) {
  return plexxisPost('/item_custom_info_upsert', payload);
}

// Create/update vendor item pricing records (single or batch).
// Required for insert: item_id, vendor_code, pricing_date
// Required for update: vendor_item_id
// Optional: unit_cost (default 1), cost_uom, discount_percent,
//   rating (A|B|C|D), vendor_item_code
async function vendorItemPricingUpsert(payload) {
  return plexxisPost('/vendor_item_pricing_upsert', payload);
}

// ═══════════════════════════════════════════════════════
// PAYROLL FUNCTIONS
// ═══════════════════════════════════════════════════════

// Insert/update activity codes.
// Required for insert: code, description
// Required for update: code
async function activityCodesUpsert(payload) {
  return plexxisPost('/activity_codes_upsert', payload);
}

// Insert/update employee records.
// Required for insert: code, first_name, employee_type, payroll_department
// Required for update: code
async function employeesUpsert(payload) {
  return plexxisPost('/employees_upsert', payload);
}

// Insert/update employee custom info fields.
// Required: employee_code (or employee), field_name, field_value
async function employeeCustomInfoUpsert(payload) {
  return plexxisPost('/employee_custom_info_upsert', payload);
}

// Insert/update employee direct deposit bank account records.
// Required for insert: employee_code, transfer_amount (when FLAT/PERCENT)
// Required for update: employee_dd_account_id
async function employeeDdInfoUpsert(payload) {
  return plexxisPost('/employee_dd_info_upsert', payload);
}

// Upload a document for an employee (base64-encoded, max 10 MB).
// Required: employee_code, file_data
async function employeeDocumentUpload(payload) {
  return plexxisPost('/employee_document_upload', payload);
}

// Insert/update employee payroll items (deductions, benefits, etc.).
// Required for insert: employee_code, payroll_item_id
// Required for update: employee_payroll_item_id
async function employeePayrollItemsUpsert(payload) {
  return plexxisPost('/employee_payroll_items_upsert', payload);
}

// Insert/update employee rate records (hourly/salary).
// Required for insert: employee_code, effective_date, one of hourly_rate/annual_salary/use_union_hourly_rate
// Required for update: uuid OR (employee_code + effective_date + rate type)
async function employeeRatesUpsert(payload) {
  return plexxisPost('/employee_rates_upsert', payload);
}

// Insert/update employee state tax withholding setup.
// Required for insert: employee_code, state, effective_date
// Required for update: uuid OR (employee_code + state + effective_date)
async function employeeTaxSetupUpsert(payload) {
  return plexxisPost('/employee_tax_setup_upsert', payload);
}

// Add a manual PTO adjustment for an employee.
// Required: date, employee_code, hours, and a payroll item field
async function addEmployeePtoAdjustment(payload) {
  return plexxisPost('/add_employee_pto_adjustment', payload);
}

// Retrieve PTO balances for employees as of a specific date.
// Optional: date, employee_code/employee_codes, payroll_item_id/payroll_item
async function getEmployeePtoBalances(payload) {
  return plexxisPost('/get_employee_pto_balances', payload);
}

// Insert/update labor expense logs (payroll item expenses).
// Required for insert: log_date, employee_code, payroll_item_code, quantity
// Required for update: expense_log_id
async function laborExpenseLogsUpsert(payload) {
  return plexxisPost('/labor_expense_logs_upsert', payload);
}

// Insert/update labor time logs (hours/piecework).
// Required for insert: log_date, employee_code, quantity
// Required for update: time_log_id
async function laborTimeLogsUpsert(payload) {
  return plexxisPost('/labor_time_logs_upsert', payload);
}

// ═══════════════════════════════════════════════════════
// ACCOUNTING FUNCTIONS — GL entry upserts
// ═══════════════════════════════════════════════════════

// Create/update GL entry headers.
// Required for insert: transaction_date, description
// Required for update: gl_entry_id
async function glEntryUpsert(payload) {
  return plexxisPost('/gl_entry_upsert', payload);
}

// Create/update GL entry detail lines.
// Required for insert: gl_entry_id, description, account (gl_account/account_number/account_id), debit_amount or credit_amount
// Required for update: gl_entry_id + gl_entry_detail_id
async function glEntryDetailsUpsert(payload) {
  return plexxisPost('/gl_entry_details_upsert', payload);
}

// Generate the next sequential job number for a given trade prefix
// Format: {prefix}{YY}-{NNN}  e.g.  526-001
async function getNextJobNumber(prefix, isTM = false) {
  const yy = String(new Date().getFullYear()).slice(-2);
  const base = `${prefix}${yy}`;

  // Fetch all jobs whose number starts with this base
  const jobs = await plexxisFetch('/jobs', {
    job_number: { $like: `${base}-%` }
  });

  let maxSeq = 0;
  for (const j of jobs) {
    const match = (j.job_number || '').match(/-(\d+)$/);
    if (match) maxSeq = Math.max(maxSeq, parseInt(match[1], 10));
  }

  const next = String(maxSeq + 1).padStart(3, '0');
  return `${base}-${next}`;
}

// Fetch a single job record from Plexxis by job number
// Used for track auto-detection (reads job_type field)
async function getJobByNumber(jobNumber) {
  const results = await plexxisFetch('/jobs', {
    job_number: { $eq: jobNumber }
  });
  return results[0] || null;
}

// Map Plexxis job_type to board track
// Track A = Lump Sum / GMP / Commercial
// Track B = Time & Material
// Track C = Residential / Builder PO
function detectTrackFromJobType(jobType) {
  if (!jobType) return 'A';
  const t = jobType.toLowerCase();
  if (t.includes('time') || t.includes('material') || t === 't&m') return 'B';
  if (t === 'residential') return 'C';
  return 'A';
}

// ═══════════════════════════════════════════════════════
// ROSETTA STONE: Division → Plexxis cost code prefix map
// Source: JRE Rosetta Stone §2 — Full Trade → Cost Code Map
// Used to scope BVA material lines to the specific trade being billed,
// preventing multi-trade jobs (e.g. Cedarfield EIFS + Windows) from
// inflating Cost to Release by including unrelated trade material costs.
// ═══════════════════════════════════════════════════════

const DIVISION_COST_CODE_MAP = {
  'Unit Masonry':        ['04.20'],
  'EIFS/Stucco':         ['07.20', '09.24'],
  'Siding & Trim':       ['07.46'],
  'Stone':               ['04.72'],
  'Air & Water Barrier': ['07.27'],
  'Joint Sealants':      ['07.92'],
  'Waterproofing':       ['07.10'],
  'Comm/Res Repairs':    ['18.00', '17.00'],
};

// Returns the cost code prefixes for a given board division.
// Returns null for unmapped divisions (Package Project, etc.) —
// callers treat null as "use all material lines" (safe fallback).
function getDivisionCostCodePrefixes(division) {
  return DIVISION_COST_CODE_MAP[division] || null;
}

// Returns Cost to Release scoped to the specified division's cost codes.
// For mapped divisions: only BVA lines whose cost_code starts with a
// known prefix for that trade are included.
// For unmapped divisions (Package Project, etc.): falls back to all
// material lines (expense_type includes 'material'), same as before.
async function getTradeMatCost(jobNumber, division) {
  const bva = await getJobBudgetVsActual(jobNumber);
  const prefixes = getDivisionCostCodePrefixes(division);

  const matLines = bva.filter(l => {
    const isMat = (l.expense_type || '').toLowerCase().includes('material');
    if (!isMat) return false;
    if (!prefixes) return true; // unmapped division — include all material lines
    const cc = (l.cost_code || '').trim();
    return prefixes.some(p => cc.startsWith(p));
  });

  return matLines.reduce((s, l) =>
    s + (l.cost_actual_posted || 0) + (l.cost_actual_committed || 0), 0);
}

// EXPORTS
// ═══════════════════════════════════════════════════════
module.exports = {
  getToken,
  // Project Management
  getJobs, getActiveJobs, getJobStatuses,
  getJobBudgetVsActual, getAllBudgetVsActual,
  getJobBudgetedHours,
  getJobBudgets, getAllBudgets, getJobBudgetDetails,
  getJobCostProjections, getAllCostProjections, getActiveCostProjections, getJobCostProjectionDetails,
  getJobBudgetTransactions, getAllJobBudgetTransactions,
  getJobCostBalances, getJobCostBalancesRecent, getAllCostBalances, getAllCostBalancesRecent,
  getJobContracts, getJobContractDetails, getAllContracts,
  getJobProgressBillings, getJobProgressBillingDetails, getAllProgressBillingDetails,
  getJobSubsections, getJobCodes,
  getJobPMDocs, getJobDocumentRequirements,
  getDivisions, getCostCodes, getContacts,
  getBidInvitations, getContactTypes, getContractStatuses,
  getJobCodesSetup, getJobContacts, getJobPM, getJobCustomInfo,
  getReferenceDocumentTypes, getSystemUtil,
  getJobTaxSettings, getJobReferenceDocuments,
  getJobPMDocAttachments, getJobPMDocResponses,
  // Accounts Receivable
  getARInvoices, getARInvoicesRecent, getOpenARInvoices, getARInvoiceDetails,
  getARPayments, getARPaymentDetails,
  getCustomers, getCustomerAddresses, getARProgressBillings,
  // General Ledger / Accounting
  getBranchGroups, getBranches,
  getGLAccounts, getGLAccountBalances, getGLBalanceByFiscalPeriod, getGLBalanceByFiscalYear, getGLBalanceSheet,
  getGLTransactions, getGLTransactionsWithPayroll,
  getTaxCodes, getTaxRates,
  // Accounts Payable — Views
  getAPInvoices, getAPBills, getAPBillDetails,
  getAPPayments, getAPPaymentDetails,
  getExpenseTypes, getVendors, getVendorAddresses,
  getPOs, getPODetails,
  // Payroll — Views
  getActivityCodes, getEmployees, getEmployeesMb,
  getEmployeeAddresses, getEmployeeConfidentialInfo,
  getEmployeeCustomInfo, getEmployeeDdInfo,
  getEmployeeDocuments, getEmployeeEmploymentHistory,
  getEmployeePayrollItems, getEmployeePayrollSettingUs,
  getEmployeePayrollSettings, getEmployeePtoTransactions,
  getEmployeeRates, getJobActivityCodes, getJobCprRates,
  getLaborExpenseLogs, getLaborTimeLogs,
  getPayrollDepartments, getPayrollItems,
  getTimeCardDetails, getTimeCardPayrollDetails,
  getTimeCardPayrollItems, getTimeCards,
  getTimecards,
  // Payroll — Functions
  activityCodesUpsert, employeesUpsert,
  employeeCustomInfoUpsert, employeeDdInfoUpsert,
  employeeDocumentUpload, employeePayrollItemsUpsert,
  employeeRatesUpsert, employeeTaxSetupUpsert,
  addEmployeePtoAdjustment, getEmployeePtoBalances,
  laborExpenseLogsUpsert, laborTimeLogsUpsert,
  // Equipment — Views
  getEquipment, getEquipmentActivityCodes, getEquipmentCustomInfo,
  getEquipmentDailyWorkHours, getEquipmentLogs,
  getEquipmentProperties, getEquipmentRates,
  // Equipment — Functions
  equipmentLogsUpsert,
  // Inventory — Views
  getInventoryItems, getItemDimensions, getItemDimensionPackages,
  getItemCustomInfo, getItemProperties, getItemTypeProperties,
  getInventoryLevels, getInventoryTransactions,
  getInvSignouts, getInvSignoutDetails,
  getJobSpecialPricing, getVendorItemPricing,
  getPurchaseOrders,
  // Composite
  getUnderperformers, getJobFinancialSummary,
  getUnbilledLots, getStoneSummary,
  // Utility
  clearCache,
  // Write / Job Creation
  plexxisPost, getNextJobNumber, getJobByNumber, detectTrackFromJobType,
  // PM Functions — named upsert wrappers
  jobsUpsert, budgetUpsert, budgetDetailsUpsert,
  contractUpsert, contractDetailsUpsert, contractChangeStatus,
  jobAttachMainContract, contactsUpsert,
  jobCustomInfoUpsert, jobDocRequirementsUpsert,
  jobReferenceDocumentUpload, jobSpecialPricingUpsert,
  getJobSummary, resolveCustomerId, resolveEmployeeUsername,
  // AR Functions
  customersUpsert, customerAddressesUpsert,
  // AP Functions
  apBillUpsert, apBillDetailsUpsert,
  poUpsert, poDetailsUpsert, poChangeStatus,
  poDocumentUpload, poReceiptCreate, poReceiptChangeStatus,
  poReceiptUpdateReceivedQty, vendorsUpsert,
  // Inventory Functions
  invAdjustmentCreate, invAdjustmentDetailsUpsert, invAdjustmentChangeStatus,
  invSignoutUpsert, invSignoutDetailsUpsert, invSignoutChangeStatus,
  invSignoutDocumentUpload,
  itemsUpsert, itemDimensionsUpsert, itemDimensionPackagesUpsert,
  itemCustomInfoUpsert, vendorItemPricingUpsert,
  // Accounting Functions — GL entry upserts
  glEntryUpsert, glEntryDetailsUpsert,
// ═══════════════════════════════════════════════════════
// RESPONSE VALIDATION HELPERS — Use these in ALL route files
// Plexxis returns success as STRING "true"/"false", not boolean.
// Batch responses wrap results in arrays. These handle all cases.
// ═══════════════════════════════════════════════════════

function isUpsertSuccess(resp) {
  if (!resp) return false;
  // Top-level explicit failure
  if (resp.success === false || resp.success === 'false') return false;
  // Batch response: check if any items succeeded
  if (resp.total_processed !== undefined) return resp.successful > 0;
  // Results array: check first item
  if (resp.results && resp.results.length > 0) {
    var first = resp.results[0];
    if (first.success === false || first.success === 'false') return false;
  }
  // Top-level explicit success
  if (resp.success === true || resp.success === 'true') return true;
  // Has an ID field — likely succeeded
  if (resp.id || resp.job_id || resp.contract_id || resp.budget_id || resp.po_id || resp.ap_bill_id) return true;
  // Ambiguous — treat as failure (safe default)
  return false;
}

function extractUpsertError(resp) {
  if (!resp) return 'No response from Plexxis';
  if (resp.error) return resp.error;
  if (resp.results && resp.results.length > 0) {
    return resp.results.filter(function(r) { return r.error; }).map(function(r) { return r.error; }).join('; ') || JSON.stringify(resp);
  }
  return JSON.stringify(resp).substring(0, 200);
}

  // Billing — trade-scoped cost
  getTradeMatCost, getDivisionCostCodePrefixes, DIVISION_COST_CODE_MAP,
  // Response validation
  isUpsertSuccess, extractUpsertError,
};
