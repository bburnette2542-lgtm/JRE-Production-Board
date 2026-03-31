const express = require('express');
const router = express.Router();

module.exports = function ({ db, stmts, safeError, requireAuth, requireAdmin, IS_PROD, getPlexxis }) {

  // ── Stone: Unbilled lots for a specific neighborhood ──
  router.get('/api/plexxis/stone-lots/:jobNumber', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis integration not configured' });
    try {
      const lots = await plexxis.getUnbilledLots(req.params.jobNumber);
      res.json({ job_number: req.params.jobNumber, lots });
    } catch (err) {
      console.error('Plexxis lots error:', err.message);
      res.status(500).json({ error: 'Failed to fetch Plexxis data' });
    }
  });

  // ── Stone: ALL neighborhoods with unbilled lots ──
  router.get('/api/plexxis/stone-summary', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis integration not configured' });
    try {
      const summary = await plexxis.getStoneSummary();
      res.json(summary);
    } catch (err) {
      console.error('Plexxis summary error:', err.message);
      res.status(500).json({ error: 'Failed to fetch Plexxis data' });
    }
  });

  // DEBUG routes — only registered in non-production environments
  if (!IS_PROD) {

  router.get('/api/plexxis/raw-billing-details/:jobNumber', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
    try {
      const data = await plexxis.getJobProgressBillingDetails(req.params.jobNumber);
      res.json({ count: data.length, first: data[0] || null, all_keys: data[0] ? Object.keys(data[0]) : [] });
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  router.get('/api/plexxis/raw-stone-debug/:jobNumber', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
    try {
      const [subs, details] = await Promise.all([
        plexxis.getJobSubsections(req.params.jobNumber),
        plexxis.getJobProgressBillingDetails(req.params.jobNumber)
      ]);
      const latestDetails = details.filter(b => b.pb_detail_id === b.latest_rev_pb_detail_id);
      res.json({
        subsections_count: subs.length,
        subsections_sample: subs.slice(0, 3),
        billing_details_total: details.length,
        billing_details_latest: latestDetails.length,
        billing_sample: latestDetails.slice(0, 3).map(b => ({
          pb_detail_id: b.pb_detail_id,
          code: b.code,
          contract_ref: b.contract_ref,
          description: b.description,
          total_subcontract: b.total_subcontract,
          outstanding_amount: b.outstanding_amount,
          invoice_amount: b.invoice_amount
        }))
      });
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  router.post('/api/stone/lots/:jobNumber/:contractRef/billed', requireAuth, (req, res) => {
    try {
      const user = req.user?.display_name || req.user?.username || 'Unknown';
      stmts.markStoneLotBilled.run(user, req.params.jobNumber, decodeURIComponent(req.params.contractRef));
      res.json({ ok: true });
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  router.post('/api/stone/lots/:jobNumber/:contractRef/unbilled', requireAuth, (req, res) => {
    try {
      stmts.markStoneLotUnbilled.run(req.params.jobNumber, decodeURIComponent(req.params.contractRef));
      res.json({ ok: true });
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  router.get('/api/plexxis/raw-invoice-details/:jobNumber', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
    try {
      const data = await plexxis.getARInvoiceDetails(req.params.jobNumber);
      const byRef = {};
      data.forEach(d => {
        const ref = d.contract_ref || d.contract_reference || d.ref || '__no_ref__';
        byRef[ref] = (byRef[ref] || 0) + (d.line_amount || 0);
      });
      res.json({
        count: data.length,
        all_keys: data[0] ? Object.keys(data[0]) : [],
        sample: data.slice(0, 5),
        totals_by_ref: byRef
      });
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  router.get('/api/plexxis/raw-contracts/:jobNumber', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
    try {
      const data = await plexxis.getJobContracts(req.params.jobNumber);
      res.json({ count: data.length, all_keys: data[0] ? Object.keys(data[0]) : [], items: data });
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  router.get('/api/plexxis/raw-invoice-billings/:jobNumber', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
    try {
      const { plexxisFetch } = require('../plexxis');
      const endpoints = ['/invoice_billings', '/invoice_billing_details', '/lot_billings', '/lot_billing_details'];
      const results = {};
      for (const ep of endpoints) {
        try {
          const data = await plexxisFetch(ep, { job_number: { $eq: req.params.jobNumber } });
          results[ep] = { count: data.length, sample: data[0] || null };
        } catch (e) {
          results[ep] = { error: e.message };
        }
      }
      res.json(results);
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  router.get('/api/plexxis/raw-projections/:jobNumber', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
    try {
      const data = await plexxis.getJobCostProjections(req.params.jobNumber);
      res.json({ count: data.length, first: data[0] || null, all_keys: data[0] ? Object.keys(data[0]) : [] });
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  } // end DEBUG routes

  router.get('/api/plexxis/job-financials/:jobNumber', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis integration not configured' });
    try {
      const financials = await plexxis.getJobFinancialSummary(req.params.jobNumber);
      res.json(financials);
    } catch (err) {
      console.error('Plexxis financials error:', err.message);
      res.status(500).json({ error: 'Failed to fetch financial data' });
    }
  });

  // ── Reconciliation — Plexxis vs Board ──
  router.get('/api/plexxis/reconciliation', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis integration not configured' });
    try {
      const plexxisJobs = await plexxis.getActiveJobs();
      const boardJobs = stmts.getAllJobsFlat.all();

      const boardByNumber = {};
      const boardWithoutNumber = [];
      boardJobs.forEach(j => {
        if (j.job_number) {
          boardByNumber[j.job_number] = j;
        } else if (j.status !== 'done') {
          boardWithoutNumber.push(j);
        }
      });

      const plexxisByNumber = {};
      plexxisJobs.forEach(j => {
        plexxisByNumber[j.job_number] = j;
      });

      const isTMNumber = (num) => /^\d{3}T-/.test(num || '');

      const missingFromBoard = plexxisJobs.filter(pj => {
        if (boardByNumber[pj.job_number]) return false;
        if (pj.job_type === 'Time & Material') return false;
        return true;
      });

      const matched = [];
      Object.entries(boardByNumber).forEach(([num, bj]) => {
        if (bj.job_track === 'B' || isTMNumber(num)) return;
        const pj = plexxisByNumber[num];
        if (pj) {
          matched.push({
            job_number: num,
            board_name: bj.name,
            plexxis_name: pj.job_name,
            board_status: bj.status,
            plexxis_status: pj.status,
            board_pm: bj.pm,
            plexxis_pm: pj.pm,
            board_division: bj.division,
            plexxis_division: pj.division,
          });
        }
      });

      const notInPlexxis = Object.entries(boardByNumber)
        .filter(([num, bj]) => {
          if (bj.status === 'done') return false;
          if (bj.job_track === 'B' || isTMNumber(num)) return false;
          return !plexxisByNumber[num];
        })
        .map(([num, bj]) => ({ job_number: num, name: bj.name, status: bj.status, pm: bj.pm, division: bj.division }));

      res.json({
        summary: {
          plexxis_active: plexxisJobs.length,
          board_total: boardJobs.filter(j => j.status !== 'done').length,
          matched: matched.length,
          missing_from_board: missingFromBoard.length,
          board_without_number: boardWithoutNumber.length,
          board_not_in_plexxis: notInPlexxis.length,
        },
        missing_from_board: missingFromBoard,
        board_without_number: boardWithoutNumber.map(j => ({ id: j.id, name: j.name, status: j.status, pm: j.pm, division: j.division })),
        board_not_in_plexxis: notInPlexxis,
        matched,
      });
    } catch (err) {
      console.error('Reconciliation error:', err.message);
      res.status(500).json({ error: 'Failed to run reconciliation' });
    }
  });

  router.post('/api/plexxis/refresh', requireAuth, (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis integration not configured' });
    plexxis.clearCache();
    res.json({ success: true, message: 'Plexxis cache cleared' });
  });

  router.get('/api/plexxis/job-statuses', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
    try {
      const statuses = await plexxis.getJobStatuses();
      res.json(statuses);
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  router.get('/api/plexxis/jobs', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
    try {
      const jobs = await plexxis.getJobs();
      res.json(jobs);
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  router.get('/api/plexxis/cost-projections', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
    try {
      const projections = await plexxis.getAllCostProjections();
      res.json(projections);
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  router.get('/api/plexxis/cost-projections/:jobNumber', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
    try {
      const projections = await plexxis.getJobCostProjections(req.params.jobNumber);
      res.json(projections);
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  router.get('/api/plexxis/budget-vs-actual', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
    try {
      const bva = await plexxis.getAllBudgetVsActual();
      res.json(bva);
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  router.get('/api/plexxis/budget-vs-actual/:jobNumber', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
    try {
      const bva = await plexxis.getJobBudgetVsActual(req.params.jobNumber);
      res.json(bva);
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  router.get('/api/plexxis/underperformers', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
    try {
      const threshold = parseFloat(req.query.threshold) || 5;
      const jobs = await plexxis.getUnderperformers(threshold);
      res.json({ threshold_pct: threshold, count: jobs.length, jobs });
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  router.get('/api/plexxis/progress-billings/:jobNumber', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
    try {
      const billings = await plexxis.getJobProgressBillings(req.params.jobNumber);
      res.json(billings);
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  router.get('/api/plexxis/progress-billing-details/:jobNumber', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
    try {
      const details = await plexxis.getJobProgressBillingDetails(req.params.jobNumber);
      res.json(details);
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  router.get('/api/plexxis/job-subsections/:jobNumber', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
    try {
      const subsections = await plexxis.getJobSubsections(req.params.jobNumber);
      res.json(subsections);
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  router.get('/api/plexxis/pm-docs/:jobNumber', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
    try {
      const docs = await plexxis.getJobPMDocs(req.params.jobNumber);
      res.json(docs);
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  router.get('/api/plexxis/ar-invoices', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
    try {
      const invoices = await plexxis.getARInvoices(req.query.jobNumber || null);
      res.json(invoices);
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  router.get('/api/plexxis/divisions', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
    try {
      const divisions = await plexxis.getDivisions();
      res.json(divisions);
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  // ── Job Document Requirements (submittals, RFIs, permits) ──
  router.get('/api/plexxis/job-doc-requirements/:jobNumber', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
    try {
      const reqs = await plexxis.getJobDocumentRequirements(req.params.jobNumber);
      res.json(reqs);
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  // ── Create/Update Job Document Requirements ──
  router.post('/api/plexxis/job-doc-requirements', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
    try {
      const result = await plexxis.jobDocRequirementsUpsert(req.body);
      res.json(result);
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  // ── Upload Reference Document (base64, max 10MB) ──
  router.post('/api/plexxis/upload-reference-document', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
    try {
      const { job_id, job_number, file_data, reference_date, file_name, description, document_type, ref_doc_type_id, job_doc_id } = req.body;
      if (!file_data || !reference_date) {
        return res.status(400).json({ error: 'file_data and reference_date are required' });
      }
      if (!job_id && !job_number) {
        return res.status(400).json({ error: 'job_id or job_number is required' });
      }
      const result = await plexxis.jobReferenceDocumentUpload({
        job_id: job_id || undefined,
        job_number: job_number || undefined,
        file_data,
        reference_date,
        file_name: file_name || undefined,
        description: description || undefined,
        document_type: document_type || undefined,
        ref_doc_type_id: ref_doc_type_id || undefined,
        job_doc_id: job_doc_id || undefined,
      });
      res.json(result);
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  // ── Reference Document Types ──
  router.get('/api/plexxis/reference-doc-types', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
    try {
      const types = await plexxis.getReferenceDocumentTypes();
      res.json(types);
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  // ── Job Reference Documents (uploaded files) ──
  router.get('/api/plexxis/job-reference-docs/:jobNumber', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
    try {
      const docs = await plexxis.getJobReferenceDocuments(req.params.jobNumber);
      res.json(docs);
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  // ── Contracts (Change Orders) ──
  router.get('/api/plexxis/job-contracts/:jobNumber', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
    try {
      const contracts = await plexxis.getJobContracts(req.params.jobNumber);
      res.json(contracts);
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  // ── Admin: Sync team_phones from Plexxis employees endpoint ──
  router.post('/api/admin/sync-team-phones', requireAuth, requireAdmin, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis integration not configured' });
    try {
      const employees = await plexxis.getEmployees();
      const items = Array.isArray(employees) ? employees : (employees?.items || []);
      const active = items.filter(e => {
        const flag = e.active_flag || e.is_active;
        return flag === 'Y' || flag === 1 || flag === true || flag === '1';
      });

      let synced = 0;
      const upsert = db.prepare(`
        INSERT INTO team_phones (username, display_name, phone, role, sms_enabled)
        VALUES (@username, @display_name, @phone, @role, @sms_enabled)
        ON CONFLICT(username) DO UPDATE SET
          display_name = @display_name,
          phone = @phone,
          role = @role
      `);

      const syncAll = db.transaction(() => {
        for (const emp of active) {
          const phone = emp.phone1 || emp.cell_phone || emp.company_cell_phone_number;
          if (!phone) continue;

          // Normalize phone to E.164 format
          let normalized = phone.replace(/[^0-9+]/g, '');
          if (normalized.length === 10) normalized = '+1' + normalized;
          else if (normalized.length === 11 && normalized.startsWith('1')) normalized = '+' + normalized;
          else if (!normalized.startsWith('+')) normalized = '+1' + normalized;

          const empType = (emp.employee_type || '').toLowerCase();
          let role = 'field';
          if (empType.includes('project manager')) role = 'pm';
          else if (empType.includes('admin') || empType.includes('office')) role = 'office';
          else if (empType.includes('estimat')) role = 'estimator';

          const username = (emp.employee_code || emp.code || '').toLowerCase();
          if (!username) continue;

          const displayName = [emp.first_name, emp.last_name].filter(Boolean).join(' ') || username;

          upsert.run({
            username,
            display_name: displayName,
            phone: normalized,
            role,
            sms_enabled: 1,
          });
          synced++;
        }
      });
      syncAll();

      console.log(`[Admin] sync-team-phones: ${synced} employees synced from Plexxis (${active.length} active)`);
      res.json({ synced, active_employees: active.length });
    } catch (err) {
      console.error('[Admin] sync-team-phones error:', err.message);
      res.status(500).json({ error: safeError(err, 'Failed to sync team phones') });
    }
  });

  return router;
};
