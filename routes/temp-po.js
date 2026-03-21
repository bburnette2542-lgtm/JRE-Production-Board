const express = require('express');
const router = express.Router();

module.exports = function ({ db, stmts, safeError, requireAuth, getPlexxis }) {

  // ═══════════════════════════════════════════════════════════
  // TEMP PURCHASE ORDERS — Material confirmation → PO pipeline
  // ═══════════════════════════════════════════════════════════

  // GET /api/temp-po/dashboard/sla — Jobs needing material confirmation (for dashboard)
  // NOTE: Must be before :jobId routes to avoid "dashboard" being parsed as jobId
  router.get('/api/temp-po/dashboard/sla', requireAuth, (req, res) => {
    try {
      const jobs = stmts.getJobsNeedingConfirmation.all();
      const now = new Date();
      const results = jobs.map(j => {
        const created = new Date(j.created_at);
        const daysSince = Math.floor((now - created) / (1000 * 60 * 60 * 24));
        const daysLeft = Math.max(0, 2 - daysSince);
        return {
          ...j,
          days_since_created: daysSince,
          days_left: daysLeft,
          overdue: daysLeft === 0,
          po_status: j.po_status || 'none',
        };
      });
      res.json({ jobs: results, overdue: results.filter(r => r.overdue).length, pending: results.length });
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  // GET /api/temp-po/:jobId — Get temp PO for a job (with items)
  router.get('/api/temp-po/:jobId', requireAuth, (req, res) => {
    try {
      const jobId = parseInt(req.params.jobId);
      const po = stmts.getTempPO.get(jobId);
      if (!po) return res.json(null);

      po.items = stmts.getTempPOItems.all(po.id);
      res.json(po);
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  // POST /api/temp-po/:jobId — Create or update temp PO with confirmed items
  router.post('/api/temp-po/:jobId', requireAuth, (req, res) => {
    try {
      const jobId = parseInt(req.params.jobId);
      const job = stmts.getJobById.get(jobId);
      if (!job) return res.status(404).json({ error: 'Job not found' });

      const { items } = req.body;
      if (!items || items.length === 0) return res.status(400).json({ error: 'No items provided' });

      // Calculate total
      const total = items.reduce((sum, item) => sum + ((item.qty || 0) * (item.unit_cost || 0)), 0);

      // 2-day deadline from now
      const deadline = new Date();
      deadline.setDate(deadline.getDate() + 2);

      // Upsert the temp PO
      stmts.upsertTempPO.run({
        job_id: jobId,
        status: 'draft',
        total,
        confirm_deadline: deadline.toISOString(),
        created_by: req.user.display_name,
      });

      const po = stmts.getTempPO.get(jobId);

      // Clear old items and insert new
      stmts.deleteTempPOItems.run(po.id);
      for (const item of items) {
        stmts.insertTempPOItem.run({
          temp_po_id: po.id,
          worksheet_item_id: item.worksheet_item_id || null,
          description: item.description || '',
          resolved_product: item.resolved_product || null,
          resolved_manufacturer: item.resolved_manufacturer || null,
          qty: item.qty || null,
          unit: item.unit || null,
          unit_cost: item.unit_cost || null,
          extended_cost: (item.qty || 0) * (item.unit_cost || 0),
          cost_code: item.cost_code || null,
        });
      }

      // Update total
      db.prepare('UPDATE temp_purchase_orders SET total = ?, updated_at = datetime(\'now\') WHERE id = ?').run(total, po.id);

      // Return updated PO with items
      const updated = stmts.getTempPO.get(jobId);
      updated.items = stmts.getTempPOItems.all(updated.id);
      res.json(updated);
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  // PATCH /api/temp-po/:jobId/status — Update temp PO status
  router.patch('/api/temp-po/:jobId/status', requireAuth, async (req, res) => {
    try {
      const jobId = parseInt(req.params.jobId);
      const { status } = req.body;
      const validStatuses = ['draft', 'pending_submittal', 'submitted', 'approved', 'ordered'];
      if (!validStatuses.includes(status)) return res.status(400).json({ error: 'Invalid status' });

      const po = stmts.getTempPO.get(jobId);
      if (!po) return res.status(404).json({ error: 'No temp PO found for this job' });

      if (status === 'approved') {
        // Mark approved
        stmts.updateTempPOApproved.run(jobId);

        // Update job material status to 'approved'
        db.prepare('UPDATE jobs SET material_status = ?, submittal_approved_date = datetime(\'now\'), updated_at = datetime(\'now\') WHERE id = ?')
          .run('approved', jobId);

        // Try to push to Plexxis as a PO
        const job = stmts.getJobById.get(jobId);
        const plexxis = getPlexxis();
        if (plexxis && job && job.job_number) {
          try {
            const poItems = stmts.getTempPOItems.all(po.id);
            // Push PO to Plexxis
            const plexxisPO = await plexxis.createPurchaseOrder({
              job_number: job.job_number,
              description: `Material PO — ${job.name}`,
              items: poItems.map(item => ({
                description: `${item.resolved_product} (${item.resolved_manufacturer})`,
                quantity: item.qty || 0,
                unit: item.unit || 'EA',
                unit_cost: item.unit_cost || 0,
                cost_code: item.cost_code || '',
              })),
            });

            if (plexxisPO && plexxisPO.po_id) {
              stmts.updateTempPOPushed.run(plexxisPO.po_id, jobId);
            }
          } catch (err) {
            console.error('Plexxis PO push failed (non-fatal):', err.message);
            // Non-fatal — PO still approved locally
          }
        }
      } else {
        stmts.updateTempPOStatus.run(status, jobId);

        // Update material status based on PO status
        if (status === 'pending_submittal') {
          db.prepare('UPDATE jobs SET material_status = ?, updated_at = datetime(\'now\') WHERE id = ?')
            .run('submittals_pending', jobId);
        } else if (status === 'submitted') {
          db.prepare('UPDATE jobs SET material_status = ?, submittal_sent_date = datetime(\'now\'), updated_at = datetime(\'now\') WHERE id = ?')
            .run('submittals_sent', jobId);
        }
      }

      const updated = stmts.getTempPO.get(jobId);
      updated.items = stmts.getTempPOItems.all(updated.id);
      res.json(updated);
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  // ═══════════════════════════════════════════════════════════
  // WORKSHEET API — Summary endpoints for Financials tab
  // ═══════════════════════════════════════════════════════════

  // GET /api/worksheet/:jobId/summary — Cost breakdown for financials
  router.get('/api/worksheet/:jobId/summary', requireAuth, (req, res) => {
    try {
      const jobId = parseInt(req.params.jobId);
      const summary = stmts.getWorksheetSummary.all(jobId);

      const totals = { material: 0, labor: 0, equipment: 0, sub: 0, total: 0 };
      for (const row of summary) {
        const cost = row.total_with_tax || row.total_cost || 0;
        if (row.tab === 'MAT' || row.expense_type === 'Material') totals.material += cost;
        else if (row.tab === 'LAB' || row.expense_type === 'Labor') totals.labor += cost;
        else if (row.tab === 'EQP' || row.expense_type === 'Equipment') totals.equipment += cost;
        else if (row.tab === 'SUB' || row.expense_type === 'Sub-Contract') totals.sub += cost;
        totals.total += cost;
      }

      res.json({ summary, totals, line_count: summary.reduce((s, r) => s + r.line_count, 0) });
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  // GET /api/worksheet/:jobId/items — Material items for confirmation
  router.get('/api/worksheet/:jobId/items', requireAuth, (req, res) => {
    try {
      const items = stmts.getWorksheetItems.all(parseInt(req.params.jobId));
      res.json(items);
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  return router;
};
