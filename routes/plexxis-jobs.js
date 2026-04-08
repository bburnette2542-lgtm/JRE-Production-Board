// ═══════════════════════════════════════════════════════════
// PLEXXIS JOB CREATION
// ═══════════════════════════════════════════════════════════
const express = require('express');

// Division prefix → single digit for job number generation
const DIVISION_PREFIX = {
  'Unit Masonry':                     '1',
  'Joint Sealants':                   '2',
  'Fluid-Applied Air Barrier':        '2',
  'Siding/Misc':                      '3',
  'EIFS/Stucco':                      '4',
  'Coatings':                         '4',
  'Commercial & Residential Repairs': '5',
  'Stone':                            '6',
  'Package Project':                  '7',
};

// Budget placeholder ranges — T&M or unknown-value jobs
// budget_range: 'small' ($0-5k, mid $2,500) | 'medium' ($5k-20k, mid $12,500) | 'large' (PM enters value)
const BUDGET_RANGE_MIDPOINTS = { small: 2500, medium: 12500 };

// Cost code structure for repair/T&M budgets
// Residential = 17.xx, Commercial = 18.xx
function buildBudgetLines(budget_id, baseCode, label, totalValue) {
  const v = totalValue;
  return [
    { budget_id, cost_code: `${baseCode}.00`, description: `${label} Equipment`,  tab: 'Other Costs', expense_type: 'Equipment',     cost: Math.round(v * 0.05) },
    { budget_id, cost_code: `${baseCode}.01`, description: `${label} Labor`,       tab: 'LAB',         expense_type: 'Labor',          cost: Math.round(v * 0.20) },
    { budget_id, cost_code: `${baseCode}.02`, description: `${label} Material`,    tab: 'MAT',         expense_type: 'Material',        cost: Math.round(v * 0.20) },
    { budget_id, cost_code: `${baseCode}.04`, description: `${label} Sub Labor`,   tab: 'LAB',         expense_type: 'Sub-Contract',    cost: Math.round(v * 0.30) },
  ];
}

module.exports = function({ db, stmts, safeError, requireAuth, getPlexxis, initGenesisSteps }) {
  const router = express.Router();

  // GET /api/plexxis/customers — autocomplete list
  // Tries /customers endpoint first (includes new customers), falls back to /jobs extraction
  router.get('/api/plexxis/customers', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
    try {
      const customers = await plexxis.getCustomers();
      res.json(customers);
    } catch (e) {
      console.error('Customers fetch error:', e.message);
      res.status(500).json({ error: safeError(e) });
    }
  });

  // GET /api/plexxis/vendors — vendor autocomplete list for material lines
  router.get('/api/plexxis/vendors', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
    try {
      const vendors = await plexxis.getVendors();
      res.json(vendors);
    } catch (e) {
      console.error('Vendors fetch error:', e.message);
      res.status(500).json({ error: safeError(e) });
    }
  });

  // POST /api/plexxis/create-job — generate number, create in Plexxis + board
  router.post('/api/plexxis/create-job', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });

    const {
      name, location, division, sub_trade, crew, labor_type,
      pm, site_super, status, start_date, end_date,
      notes, next_milestone, customer, customer_code, job_type,
      contract_value,   // known lump-sum value (or null)
      budget_range,     // 'small' | 'medium' | 'large' — for T&M / unknown
      budget_value,     // PM-entered value when budget_range === 'large'
    } = req.body;

    if (!name)     return res.status(400).json({ error: 'Job name required' });
    if (!customer && !customer_code) return res.status(400).json({ error: 'Customer/GC required for Plexxis' });
    if (!division) return res.status(400).json({ error: 'Division required' });

    // Use customer_code if provided (more reliable than name for Plexxis validation)
    const plexxisCustomer = customer_code || customer;

    const prefix = DIVISION_PREFIX[division] || '5';
    const today  = new Date().toISOString().split('T')[0];
    const isTM   = (job_type === 'Time & Material');

    // Determine track from job_type
    const job_track = plexxis.detectTrackFromJobType(job_type || 'Commercial');

    try {
      // 1 ── Generate job number (526-XXX format)
      const job_number = await plexxis.getNextJobNumber(prefix, isTM);

      // 2 ── Create job in Plexxis — look up default branch dynamically
      let branchCode = null;
      const branches = await plexxis.getBranches();
      const brItems = Array.isArray(branches) ? branches : (branches?.items || []);
      if (brItems.length > 0) branchCode = brItems[0].name || brItems[0].code;

      const jobResp = await plexxis.plexxisPost('/jobs_upsert', {
        job_number,
        job_name:             name,
        job_type:             job_type || 'Commercial',
        branch_name:          branchCode || 'GENERAL',
        customer_code:        plexxisCustomer,
        project_manager:      pm   || null,
        address1:             location || null,
        start_date:           start_date || null,
        est_completion_date:  end_date   || null,
        original_contract:    contract_value || 0,
        original_estimate:    contract_value || 0,
      });
      if (!plexxis.isUpsertSuccess(jobResp)) {
        throw new Error('Plexxis job creation failed: ' + plexxis.extractUpsertError(jobResp));
      }
      const verified = await plexxis.getJobByNumber(job_number);
      if (!verified) throw new Error('Job ' + job_number + ' not found in Plexxis after upsert');

      // 3 ── Create budget header
      let budget_id = null;
      try {
        const budgetResp = await plexxis.plexxisPost('/budget_upsert', {
          budget_type:    'Contract Budget',
          job_number:     job_number,
          description:    name,
          reference_date: today,
        });
        // Response shape varies; try common paths
        budget_id = budgetResp?.budget_id
          || budgetResp?.items?.[0]?.budget_id
          || budgetResp?.id
          || null;
      } catch (be) {
        console.warn('Budget creation warning (non-fatal):', be.message);
      }

      // 4 ── Budget detail lines are now handled by Genesis push (routes/genesis.js)
      // which pushes real worksheet items instead of placeholder estimates.
      // The budget header above is kept so Genesis can reuse the budget_id.

      // 5 ── Create board job
      const result = stmts.createJob.run({
        name,
        location:        location        || null,
        division,
        crew:            crew            || null,
        labor_type:      labor_type      || null,
        pm:              pm              || null,
        site_super:      site_super      || null,
        status:          status          || 'pending',
        start_date:      start_date      || null,
        end_date:        end_date        || null,
        progress:        0,
        notes:           notes           || null,
        next_milestone:  next_milestone  || null,
        parent_id:       null,
        created_by:      req.user.id,
        job_number,
        material_status: 'not_started',
        material_path:   isTM ? null : (job_type === 'Residential' ? 'residential_stone' : 'standard'),
        job_track,
      });

      const job = stmts.getJobById.get(result.lastInsertRowid);
      if (initGenesisSteps) try { initGenesisSteps(job.id); } catch(e2) { console.error('Genesis init failed:', e2.message); }
      res.json({ success: true, job_number, job });
    } catch (e) {
      console.error('create-job error:', e.message);
      res.status(500).json({ error: safeError(e) });
    }
  });

  return router;
};

module.exports.DIVISION_PREFIX = DIVISION_PREFIX;
