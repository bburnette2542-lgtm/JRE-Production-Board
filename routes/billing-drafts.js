// ═══════════════════════════════════════════
// BILLING DRAFTS — PM submits billing draft, Brian reviews (P1 Sprint Item 5)
// ═══════════════════════════════════════════
const express = require('express');

module.exports = function ({ db, stmts, safeError, requireAuth, getPlexxis }) {
  const router = express.Router();

  // ── Create billing draft from Plexxis SOV lines ──
  router.post('/api/billing-drafts/:jobId', requireAuth, async (req, res) => {
    const jobId = parseInt(req.params.jobId);
    const job = stmts.getJobById.get(jobId);
    if (!job) return res.status(404).json({ error: 'Job not found' });

    const now = new Date();
    const cycleMonth = req.body.cycle_month || (now.getMonth() + 1);
    const cycleYear = req.body.cycle_year || now.getFullYear();

    try {
      // Create draft header
      const result = stmts.createBillingDraft.run({
        job_id: jobId,
        job_number: job.job_number,
        cycle_month: cycleMonth,
        cycle_year: cycleYear,
        status: 'draft',
        notes: req.body.notes || null,
        submitted_by: req.user.id
      });
      const draftId = result.lastInsertRowid;

      // Load SOV lines from Plexxis progress_billing_details
      const plexxis = getPlexxis();
      let lines = [];
      if (plexxis && job.job_number) {
        try {
          const details = await plexxis.getJobProgressBillingDetails(job.job_number);
          const latest = details.filter(d => d.pb_detail_id === d.latest_rev_pb_detail_id);
          let sort = 0;
          for (const d of latest) {
            const scheduled = d.total_subcontract || 0;
            const previousBilled = scheduled - (d.outstanding_amount || 0);
            stmts.insertBillingDraftLine.run({
              draft_id: draftId,
              sov_line_ref: d.contract_ref || d.code || String(d.pb_detail_id),
              description: d.description || d.contract_ref || 'Line ' + (sort + 1),
              scheduled_value: scheduled,
              previous_billed: previousBilled,
              current_pct: 0,
              current_amount: 0,
              stored_materials: d.stored_materials || 0,
              total_completed: previousBilled,
              balance_to_finish: d.outstanding_amount || 0,
              sort_order: sort++
            });
          }
          lines = stmts.getBillingDraftLines.all(draftId);
        } catch (e) {
          console.warn('[BillingDrafts] Failed to load SOV from Plexxis:', e.message);
        }
      }

      const draft = stmts.getBillingDraftById.get(draftId);
      res.json({ draft, lines });
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  // ── Get drafts for a job ──
  router.get('/api/billing-drafts/:jobId', requireAuth, (req, res) => {
    try {
      const drafts = stmts.getBillingDraftsByJob.all(parseInt(req.params.jobId));
      res.json(drafts);
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  // ── Get draft detail (with lines) ──
  router.get('/api/billing-drafts/detail/:draftId', requireAuth, (req, res) => {
    try {
      const draft = stmts.getBillingDraftById.get(parseInt(req.params.draftId));
      if (!draft) return res.status(404).json({ error: 'Draft not found' });
      const lines = stmts.getBillingDraftLines.all(draft.id);
      res.json({ draft, lines });
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  // ── Update draft lines (PM enters percentages) ──
  router.patch('/api/billing-drafts/:draftId', requireAuth, (req, res) => {
    const draftId = parseInt(req.params.draftId);
    const draft = stmts.getBillingDraftById.get(draftId);
    if (!draft) return res.status(404).json({ error: 'Draft not found' });
    if (draft.status !== 'draft' && draft.status !== 'rejected') {
      return res.status(400).json({ error: 'Cannot edit a ' + draft.status + ' draft' });
    }

    const { lines, notes } = req.body;
    if (!lines || !Array.isArray(lines)) return res.status(400).json({ error: 'Lines array required' });

    try {
      // Save notes if provided
      if (notes !== undefined) {
        db.prepare("UPDATE billing_drafts SET notes=?, updated_at=datetime('now') WHERE id=?").run(notes, draftId);
      }
      // Delete existing lines and re-insert
      stmts.deleteBillingDraftLines.run(draftId);
      let totalProposed = 0;
      for (const l of lines) {
        // This Period $ = (Scheduled × %) - Previous Billed
        const totalAtPct = (l.scheduled_value || 0) * (l.current_pct || 0) / 100;
        const currentAmt = l.current_amount || Math.max(0, totalAtPct - (l.previous_billed || 0));
        const totalCompleted = (l.previous_billed || 0) + currentAmt + (l.stored_materials || 0);
        const balance = (l.scheduled_value || 0) - totalCompleted;
        stmts.insertBillingDraftLine.run({
          draft_id: draftId,
          sov_line_ref: l.sov_line_ref || '',
          description: l.description || '',
          scheduled_value: l.scheduled_value || 0,
          previous_billed: l.previous_billed || 0,
          current_pct: l.current_pct || 0,
          current_amount: currentAmt,
          stored_materials: l.stored_materials || 0,
          total_completed: totalCompleted,
          balance_to_finish: balance,
          sort_order: l.sort_order || 0
        });
        totalProposed += currentAmt;
      }
      stmts.updateBillingDraftTotal.run({ id: draftId, total: totalProposed });
      const updated = stmts.getBillingDraftById.get(draftId);
      const updatedLines = stmts.getBillingDraftLines.all(draftId);
      res.json({ draft: updated, lines: updatedLines });
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  // ── Submit draft for review ──
  router.post('/api/billing-drafts/:draftId/submit', requireAuth, (req, res) => {
    const draft = stmts.getBillingDraftById.get(parseInt(req.params.draftId));
    if (!draft) return res.status(404).json({ error: 'Draft not found' });
    try {
      db.prepare("UPDATE billing_drafts SET status='submitted', submitted_at=datetime('now'), updated_at=datetime('now') WHERE id=?").run(draft.id);
      res.json(stmts.getBillingDraftById.get(draft.id));
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  // ── Approve draft (admin/Brian) → creates billing request ──
  router.post('/api/billing-drafts/:draftId/approve', requireAuth, (req, res) => {
    const draft = stmts.getBillingDraftById.get(parseInt(req.params.draftId));
    if (!draft) return res.status(404).json({ error: 'Draft not found' });
    try {
      stmts.updateBillingDraftStatus.run({
        id: draft.id, status: 'approved',
        reviewed_by: req.user.id,
        review_notes: req.body.notes || null
      });

      // Create a billing request so it appears in Billing tab → Billing Requests
      const job = stmts.getJobById.get(draft.job_id);
      if (job) {
        const lines = stmts.getBillingDraftLines.all(draft.id);
        const totalProposed = lines.reduce(function(s, l) { return s + (l.current_amount || 0); }, 0);
        const linesSummary = lines.filter(function(l) { return l.current_amount > 0; }).map(function(l) {
          return l.description + ': $' + Math.round(l.current_amount).toLocaleString() + ' (' + (l.current_pct || 0) + '%)';
        }).join('; ');
        stmts.insertBillingRequest.run({
          job_id: draft.job_id,
          job_number: job.job_number || null,
          job_name: job.name,
          requested_by: 'billing-draft',
          via: 'billing-draft',
          amount_type: 'dollar',
          amount_value: totalProposed,
          notes: 'Approved billing draft ' + draft.cycle_month + '/' + draft.cycle_year + ' — $' + Math.round(totalProposed).toLocaleString() + '. Lines: ' + linesSummary
        });
      }

      res.json(stmts.getBillingDraftById.get(draft.id));
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  // ── Reject draft (admin/Brian) ──
  router.post('/api/billing-drafts/:draftId/reject', requireAuth, (req, res) => {
    const draft = stmts.getBillingDraftById.get(parseInt(req.params.draftId));
    if (!draft) return res.status(404).json({ error: 'Draft not found' });
    try {
      stmts.updateBillingDraftStatus.run({
        id: draft.id, status: 'rejected',
        reviewed_by: req.user.id,
        review_notes: req.body.notes || 'Rejected — please revise'
      });
      res.json(stmts.getBillingDraftById.get(draft.id));
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  // ── Revise approved draft — creates new revision linked to original ──
  router.post('/api/billing-drafts/:draftId/revise', requireAuth, (req, res) => {
    const draftId = parseInt(req.params.draftId);
    const original = stmts.getBillingDraftById.get(draftId);
    if (!original) return res.status(404).json({ error: 'Draft not found' });
    if (original.status !== 'approved' && original.status !== 'rejected') {
      return res.status(400).json({ error: 'Only approved or rejected drafts can be revised' });
    }

    try {
      // Create new draft as revision
      const result = stmts.createBillingDraft.run({
        job_id: original.job_id,
        job_number: original.job_number,
        cycle_month: original.cycle_month,
        cycle_year: original.cycle_year,
        status: 'draft',
        notes: 'Revision of draft #' + draftId + (req.body.notes ? ' — ' + req.body.notes : ''),
        submitted_by: req.user.id
      });
      const newDraftId = result.lastInsertRowid;

      // Copy lines from original
      const originalLines = stmts.getBillingDraftLines.all(draftId);
      for (const l of originalLines) {
        stmts.insertBillingDraftLine.run({
          draft_id: newDraftId,
          sov_line_ref: l.sov_line_ref,
          description: l.description,
          scheduled_value: l.scheduled_value,
          previous_billed: l.previous_billed,
          current_pct: l.current_pct,
          current_amount: l.current_amount,
          stored_materials: l.stored_materials,
          total_completed: l.total_completed,
          balance_to_finish: l.balance_to_finish,
          sort_order: l.sort_order
        });
      }

      const totalProposed = originalLines.reduce(function(s, l) { return s + (l.current_amount || 0); }, 0);
      stmts.updateBillingDraftTotal.run({ id: newDraftId, total: totalProposed });

      const newDraft = stmts.getBillingDraftById.get(newDraftId);
      const newLines = stmts.getBillingDraftLines.all(newDraftId);
      res.json({ draft: newDraft, lines: newLines });
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  // ── Admin: Get all pending drafts ──
  router.get('/api/billing-drafts-pending', requireAuth, (req, res) => {
    try {
      const drafts = stmts.getPendingBillingDrafts.all();
      res.json(drafts);
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  return router;
};
