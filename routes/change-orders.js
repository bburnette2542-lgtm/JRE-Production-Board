const express = require('express');
const router = express.Router();

module.exports = function ({ db, stmts, safeError, requireAuth, getPlexxis }) {

  // ═══════════════════════════════════════════════════════════
  // CHANGE ORDERS — Pipeline: identified → priced → submitted → approved → pushed
  // ═══════════════════════════════════════════════════════════

  const CO_STATUSES = ['identified', 'priced', 'submitted', 'approved', 'pushed', 'rejected', 'void'];
  const EDITABLE_STATUSES = ['identified', 'priced', 'submitted', 'approved', 'draft']; // can edit fields
  const VALID_TRANSITIONS = {
    'draft':      ['identified', 'priced', 'approved', 'void'],
    'identified': ['priced', 'void'],
    'priced':     ['submitted', 'approved', 'void'], // can skip submit if internal
    'submitted':  ['approved', 'rejected', 'void'],
    'approved':   ['pushed', 'void'],
    'rejected':   ['priced', 'void'], // can re-price after rejection
    'pushed':     [], // terminal
    'void':       [], // terminal
  };

  // GET /api/change-orders/:jobId — List all COs (local + Plexxis)
  router.get('/api/change-orders/:jobId', requireAuth, async (req, res) => {
    try {
      const jobId = parseInt(req.params.jobId);
      const job = stmts.getJobById.get(jobId);
      if (!job) return res.status(404).json({ error: 'Job not found' });

      // Local draft COs
      const localCOs = stmts.getCOsByJob.all(jobId);

      // Plexxis COs (if job has a job_number)
      let plexxisCOs = [];
      const plexxis = getPlexxis();
      if (plexxis && job.job_number) {
        try {
          const contracts = await plexxis.getJobContracts(job.job_number);
          plexxisCOs = (contracts || []).filter(c => {
            const type = (c.contract_type || '').toLowerCase();
            const desc = (c.description || '').toLowerCase();
            return type.includes('change') || type.includes('extra') || type.includes('co') || desc.includes('change') || desc.includes('co#');
          }).map(c => ({
            id: 'plexxis_' + (c.contract_id || c.id),
            job_id: jobId,
            co_number: c.seq || null,
            description: c.description || c.contract_description || c.contract_name || 'Change Order',
            budget_amount: c.budget_cost || c.committed_amount || c.original_amount || c.budget_value || 0,
            charge_amount: c.committed_amount || c.original_amount || c.contract_value || 0,
            markup_pct: null,
            status: 'pushed',
            plexxis_contract_id: c.contract_id || c.id,
            contract_status: c.contract_status || c.status,
            source: 'plexxis',
          }));
        } catch (e) {
          console.warn('[CO] Plexxis contracts fetch failed:', e.message);
        }
      }

      // Merge: local COs (not pushed) + Plexxis COs
      // Exclude local COs that have been pushed (they'll appear in Plexxis list)
      const local = localCOs.filter(co => co.status !== 'pushed');
      const all = [...local.map(co => ({ ...co, source: 'local' })), ...plexxisCOs];

      // Totals
      const totalBudget = all.reduce((s, co) => s + (co.budget_amount || 0), 0);
      const totalCharge = all.reduce((s, co) => s + (co.charge_amount || 0), 0);
      const avgMarkup = totalBudget > 0 ? ((totalCharge - totalBudget) / totalBudget * 100) : 0;

      res.json({ change_orders: all, totals: { budget: totalBudget, charge: totalCharge, markup_pct: avgMarkup, count: all.length } });
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  // POST /api/change-orders/:jobId — Create new CO (defaults to 'identified')
  router.post('/api/change-orders/:jobId', requireAuth, (req, res) => {
    try {
      const jobId = parseInt(req.params.jobId);
      const { description, budget_amount, charge_amount, detail_lines, status } = req.body;
      if (!description) return res.status(400).json({ error: 'Description required' });

      const budget = budget_amount || 0;
      const charge = charge_amount || 0;
      const markup = budget > 0 ? Math.round(((charge - budget) / budget) * 10000) / 100 : 0;
      const nextNum = stmts.getNextCONumber.get(jobId);
      const initialStatus = (status && CO_STATUSES.includes(status)) ? status : 'identified';

      const result = stmts.insertCO.run({
        job_id: jobId,
        co_number: nextNum.next_num,
        description,
        budget_amount: budget,
        charge_amount: charge,
        markup_pct: markup,
        detail_lines: detail_lines ? JSON.stringify(detail_lines) : null,
        status: initialStatus,
        created_by: req.user.display_name,
      });

      res.json(stmts.getCO.get(result.lastInsertRowid));
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  // PATCH /api/change-orders/:jobId/:coId — Edit CO or transition status
  router.patch('/api/change-orders/:jobId/:coId', requireAuth, (req, res) => {
    try {
      const co = stmts.getCO.get(parseInt(req.params.coId));
      if (!co) return res.status(404).json({ error: 'CO not found' });

      const b = req.body;
      const newStatus = b.status || co.status;

      // Validate status transition
      if (b.status && b.status !== co.status) {
        const allowed = VALID_TRANSITIONS[co.status] || [];
        if (!allowed.includes(b.status)) {
          return res.status(400).json({ error: 'Cannot transition from ' + co.status + ' to ' + b.status + '. Allowed: ' + allowed.join(', ') });
        }
      }

      // Only allow field edits on editable statuses
      if (!EDITABLE_STATUSES.includes(co.status) && !b.status) {
        return res.status(400).json({ error: 'CO in ' + co.status + ' status cannot be edited' });
      }

      const budget = b.budget_amount !== undefined ? b.budget_amount : co.budget_amount;
      const charge = b.charge_amount !== undefined ? b.charge_amount : co.charge_amount;
      const markup = budget > 0 ? Math.round(((charge - budget) / budget) * 10000) / 100 : 0;

      stmts.updateCO.run({
        id: co.id,
        description: b.description !== undefined ? b.description : co.description,
        budget_amount: budget,
        charge_amount: charge,
        markup_pct: markup,
        detail_lines: b.detail_lines ? JSON.stringify(b.detail_lines) : co.detail_lines,
        status: newStatus,
        approved_by: newStatus === 'approved' ? req.user.display_name : co.approved_by,
        approved_at: newStatus === 'approved' ? new Date().toISOString() : co.approved_at,
      });

      // Set submitted/response timestamps
      if (newStatus === 'submitted' && co.status !== 'submitted') {
        db.prepare('UPDATE change_orders SET submitted_to_gc_at = datetime(\'now\') WHERE id = ?').run(co.id);
      }
      if ((newStatus === 'approved' || newStatus === 'rejected') && co.status === 'submitted') {
        db.prepare('UPDATE change_orders SET gc_response_at = datetime(\'now\') WHERE id = ?').run(co.id);
      }

      res.json(stmts.getCO.get(co.id));
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  // DELETE /api/change-orders/:jobId/:coId — Delete CO (not pushed)
  router.delete('/api/change-orders/:jobId/:coId', requireAuth, (req, res) => {
    try {
      const co = stmts.getCO.get(parseInt(req.params.coId));
      if (!co) return res.status(404).json({ error: 'CO not found' });
      if (co.status === 'pushed') return res.status(400).json({ error: 'Cannot delete pushed COs' });
      stmts.deleteCO.run(co.id);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  // POST /api/change-orders/:jobId/:coId/push — Push CO to Plexxis
  router.post('/api/change-orders/:jobId/:coId/push', requireAuth, async (req, res) => {
    try {
      const jobId = parseInt(req.params.jobId);
      const co = stmts.getCO.get(parseInt(req.params.coId));
      if (!co) return res.status(404).json({ error: 'CO not found' });
      if (co.status !== 'approved') return res.status(400).json({ error: 'Can only push approved COs (current: ' + co.status + ')' });

      const plexxis = getPlexxis();
      if (!plexxis) return res.status(400).json({ error: 'Plexxis integration not configured' });

      const job = stmts.getJobById.get(jobId);
      if (!job || !job.job_number) return res.status(400).json({ error: 'Job has no Plexxis job number' });

      // Resolve Plexxis job_id
      let plexxisJobId = null;
      try {
        const pJob = await plexxis.getJobByNumber(job.job_number);
        plexxisJobId = pJob?.job_id || pJob?.id;
      } catch (e) { return res.status(400).json({ error: 'Could not resolve Plexxis job_id: ' + e.message }); }
      if (!plexxisJobId) return res.status(400).json({ error: 'Plexxis job_id not found for ' + job.job_number });

      // Resolve customer_id
      const intake = stmts.getIntake.get(jobId);
      let customerId = null;
      try {
        customerId = await plexxis.resolveCustomerId(intake?.gc_name || job.name);
      } catch (e) { console.warn('[CO Push] customer resolution failed:', e.message); }

      if (!customerId) return res.status(400).json({ error: 'Could not resolve customer_id for contract creation' });

      // Push CO as contract extra
      const contractResp = await plexxis.contractUpsert({ data: [{
        job_id: plexxisJobId,
        customer_id: customerId,
        contract_name: `CO #${co.co_number} — ${co.description}`,
        contract_amount: co.charge_amount || 0,
        status: 'ACTIVE',
      }] });

      if (!plexxis.isUpsertSuccess(contractResp)) {
        return res.status(400).json({ error: 'Plexxis contract_upsert failed: ' + plexxis.extractUpsertError(contractResp) });
      }

      // Extract contractId — check results array (batch format)
      const contractId = (contractResp.results && contractResp.results[0] ? contractResp.results[0].contract_id : null)
        || contractResp.contract_id || contractResp.id;

      // Push detail lines if present
      let detailWarning = null;
      if (contractId && co.detail_lines) {
        try {
          const lines = JSON.parse(co.detail_lines);
          if (lines.length > 0) {
            const detailResp = await plexxis.contractDetailsUpsert({
              data: lines.map(line => ({
                contract_id: contractId,
                description: line.description,
                tab: line.tab || 'Other Costs',
                cost_code: line.cost_code || undefined,
                quantity: line.budget_qty || undefined,
                unit_cost: line.budget_cost || undefined,
                contract_amount: line.charge_qty && line.charge_cost ? line.charge_qty * line.charge_cost : (line.charge_cost || undefined),
              })),
            });
            if (!plexxis.isUpsertSuccess(detailResp)) {
              detailWarning = plexxis.extractUpsertError(detailResp);
              console.warn('[CO Push] detail lines push failed:', detailWarning);
            }
          }
        } catch (detailErr) {
          detailWarning = detailErr.message;
          console.warn('[CO Push] detail lines push failed:', detailErr.message);
        }
      }

      // Mark as pushed
      stmts.updateCOPushed.run({ id: co.id, plexxis_contract_id: contractId || null });

      res.json({ ok: true, contract_id: contractId, detail_warning: detailWarning || undefined, co: stmts.getCO.get(co.id) });
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  return router;
};
