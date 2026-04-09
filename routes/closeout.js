const express = require('express');
const router = express.Router();

module.exports = function ({ db, stmts, safeError, requireAuth }) {

  // ═══════════════════════════════════════════════════════════
  // PUNCH LIST CRUD
  // ═══════════════════════════════════════════════════════════

  // GET /api/jobs/:jobId/punch-list
  router.get('/api/jobs/:jobId/punch-list', requireAuth, (req, res) => {
    try {
      const items = stmts.getPunchItemsByJob.all(parseInt(req.params.jobId));
      res.json(items);
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  // POST /api/jobs/:jobId/punch-list
  router.post('/api/jobs/:jobId/punch-list', requireAuth, (req, res) => {
    try {
      const jobId = parseInt(req.params.jobId);
      const job = stmts.getJobById.get(jobId);
      if (!job) return res.status(404).json({ error: 'Job not found' });

      const { description, location, assigned_to, priority, due_date, notes } = req.body;
      if (!description) return res.status(400).json({ error: 'Description is required' });

      const result = stmts.insertPunchItem.run({
        job_id: jobId,
        description: description,
        location: location || null,
        reported_by: req.user.display_name,
        assigned_to: assigned_to || null,
        priority: priority || 'normal',
        status: 'open',
        due_date: due_date || null,
        notes: notes || null,
      });

      const item = stmts.getPunchItemById.get(result.lastInsertRowid);
      res.json({ success: true, item });
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  // PATCH /api/jobs/:jobId/punch-list/:id
  router.patch('/api/jobs/:jobId/punch-list/:id', requireAuth, (req, res) => {
    try {
      const item = stmts.getPunchItemById.get(parseInt(req.params.id));
      if (!item) return res.status(404).json({ error: 'Punch item not found' });

      const b = req.body;
      stmts.updatePunchItem.run({
        id: item.id,
        description: b.description !== undefined ? b.description : item.description,
        location: b.location !== undefined ? b.location : item.location,
        assigned_to: b.assigned_to !== undefined ? b.assigned_to : item.assigned_to,
        priority: b.priority !== undefined ? b.priority : item.priority,
        status: b.status !== undefined ? b.status : item.status,
        due_date: b.due_date !== undefined ? b.due_date : item.due_date,
        completed_date: b.status === 'complete' ? new Date().toISOString() : item.completed_date,
        completed_by: b.status === 'complete' ? req.user.display_name : item.completed_by,
        photos: b.photos !== undefined ? b.photos : item.photos,
        notes: b.notes !== undefined ? b.notes : item.notes,
      });

      const updated = stmts.getPunchItemById.get(item.id);
      res.json({ success: true, item: updated });
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  // DELETE /api/jobs/:jobId/punch-list/:id
  router.delete('/api/jobs/:jobId/punch-list/:id', requireAuth, (req, res) => {
    try {
      stmts.deletePunchItem.run(parseInt(req.params.id));
      res.json({ success: true });
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  // POST /api/jobs/:jobId/punch-list/bulk-complete — bulk mark complete
  router.post('/api/jobs/:jobId/punch-list/bulk-complete', requireAuth, (req, res) => {
    try {
      const { ids } = req.body;
      if (!ids || ids.length === 0) return res.status(400).json({ error: 'No IDs provided' });

      let updated = 0;
      for (const id of ids) {
        const item = stmts.getPunchItemById.get(id);
        if (item && item.status !== 'complete') {
          stmts.updatePunchItem.run({
            id: item.id,
            description: item.description,
            location: item.location,
            assigned_to: item.assigned_to,
            priority: item.priority,
            status: 'complete',
            due_date: item.due_date,
            completed_date: new Date().toISOString(),
            completed_by: req.user.display_name,
            photos: item.photos,
            notes: item.notes,
          });
          updated++;
        }
      }
      res.json({ success: true, updated });
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  // ═══════════════════════════════════════════════════════════
  // CLOSEOUT TRACKING
  // ═══════════════════════════════════════════════════════════

  // GET /api/jobs/:jobId/closeout
  router.get('/api/jobs/:jobId/closeout', requireAuth, (req, res) => {
    try {
      const jobId = parseInt(req.params.jobId);
      const closeout = stmts.getCloseout.get(jobId);
      const punchCount = stmts.getOpenPunchCountByJob.get(jobId);
      res.json({
        closeout: closeout || { job_id: jobId },
        open_punch_count: punchCount ? punchCount.count : 0,
      });
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  // PATCH /api/jobs/:jobId/closeout
  router.patch('/api/jobs/:jobId/closeout', requireAuth, (req, res) => {
    try {
      const jobId = parseInt(req.params.jobId);
      const existing = stmts.getCloseout.get(jobId) || {};
      const b = req.body;

      stmts.upsertCloseout.run({
        job_id: jobId,
        punch_list_submitted_at: b.punch_list_submitted_at !== undefined ? b.punch_list_submitted_at : (existing.punch_list_submitted_at || null),
        punch_list_completed_at: b.punch_list_completed_at !== undefined ? b.punch_list_completed_at : (existing.punch_list_completed_at || null),
        final_inspection_date: b.final_inspection_date !== undefined ? b.final_inspection_date : (existing.final_inspection_date || null),
        final_inspection_passed: b.final_inspection_passed !== undefined ? b.final_inspection_passed : (existing.final_inspection_passed || 0),
        final_lien_waiver_status: b.final_lien_waiver_status !== undefined ? b.final_lien_waiver_status : (existing.final_lien_waiver_status || 'not_started'),
        retainage_amount: b.retainage_amount !== undefined ? b.retainage_amount : (existing.retainage_amount || null),
        retainage_release_date: b.retainage_release_date !== undefined ? b.retainage_release_date : (existing.retainage_release_date || null),
        retainage_invoice_sent: b.retainage_invoice_sent !== undefined ? b.retainage_invoice_sent : (existing.retainage_invoice_sent || 0),
        warranty_start_date: b.warranty_start_date !== undefined ? b.warranty_start_date : (existing.warranty_start_date || null),
        warranty_end_date: b.warranty_end_date !== undefined ? b.warranty_end_date : (existing.warranty_end_date || null),
        substantial_completion_date: b.substantial_completion_date !== undefined ? b.substantial_completion_date : (existing.substantial_completion_date || null),
        final_completion_date: b.final_completion_date !== undefined ? b.final_completion_date : (existing.final_completion_date || null),
        as_built_submitted: b.as_built_submitted !== undefined ? b.as_built_submitted : (existing.as_built_submitted || 0),
        close_out_docs_submitted: b.close_out_docs_submitted !== undefined ? b.close_out_docs_submitted : (existing.close_out_docs_submitted || 0),
        notes: b.notes !== undefined ? b.notes : (existing.notes || null),
      });

      const updated = stmts.getCloseout.get(jobId);
      res.json({ success: true, closeout: updated });
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  // GET /api/closeout/summary — all jobs with open punch items or pending closeout
  router.get('/api/closeout/summary', requireAuth, (req, res) => {
    try {
      const jobs = stmts.getCloseoutSummary.all();
      res.json(jobs);
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  return router;
};
