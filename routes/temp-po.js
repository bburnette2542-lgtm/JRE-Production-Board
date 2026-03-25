const express = require('express');
const router = express.Router();

module.exports = function ({ db, stmts, safeError, requireAuth, getPlexxis }) {

  // ═══════════════════════════════════════════════════════════
  // TEMP PURCHASE ORDERS — Material specs → vendor-grouped POs
  // ═══════════════════════════════════════════════════════════

  // GET /api/temp-po/dashboard/sla — Jobs needing material confirmation (for dashboard)
  router.get('/api/temp-po/dashboard/sla', requireAuth, (req, res) => {
    try {
      const jobs = stmts.getJobsNeedingConfirmation.all();
      const now = new Date();
      const results = jobs.map(j => {
        const created = new Date(j.created_at);
        const daysSince = Math.floor((now - created) / (1000 * 60 * 60 * 24));
        const daysLeft = Math.max(0, 2 - daysSince);
        return { ...j, days_since_created: daysSince, days_left: daysLeft, overdue: daysLeft === 0, po_status: j.po_status || 'none' };
      });
      res.json({ jobs: results, overdue: results.filter(r => r.overdue).length, pending: results.length });
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  // GET /api/temp-po/:jobId — Get ALL temp POs for a job (with items)
  router.get('/api/temp-po/:jobId', requireAuth, (req, res) => {
    try {
      const jobId = parseInt(req.params.jobId);
      const pos = stmts.getTempPOsByJob.all(jobId);
      for (const po of pos) {
        po.items = stmts.getTempPOItems.all(po.id);
      }
      // Return array of POs (backward compat: frontend can check if array)
      res.json(pos.length > 0 ? pos : null);
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  // POST /api/temp-po/:jobId — Create a single temp PO with provided items (legacy/manual)
  router.post('/api/temp-po/:jobId', requireAuth, (req, res) => {
    try {
      const jobId = parseInt(req.params.jobId);
      const job = stmts.getJobById.get(jobId);
      if (!job) return res.status(404).json({ error: 'Job not found' });

      const { items, vendor_name } = req.body;
      if (!items || items.length === 0) return res.status(400).json({ error: 'No items provided' });

      const total = items.reduce((sum, item) => sum + ((item.qty || 0) * (item.unit_cost || 0)), 0);
      const deadline = new Date();
      deadline.setDate(deadline.getDate() + 2);

      const result = stmts.insertTempPO.run({
        job_id: jobId,
        vendor_name: vendor_name || null,
        scope_group: null,
        status: 'draft',
        total,
        confirm_deadline: deadline.toISOString(),
        created_by: req.user.display_name,
      });

      const po = stmts.getTempPOById.get(result.lastInsertRowid);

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
          product_spec_id: item.product_spec_id || null,
          pm_notes: item.pm_notes || null,
          vendor: item.vendor || null,
        });
      }

      db.prepare('UPDATE temp_purchase_orders SET total = ?, updated_at = datetime(\'now\') WHERE id = ?').run(total, po.id);

      const updated = stmts.getTempPOById.get(po.id);
      updated.items = stmts.getTempPOItems.all(updated.id);
      res.json(updated);
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  // POST /api/temp-po/:jobId/generate-from-specs — Auto-generate POs grouped by vendor
  router.post('/api/temp-po/:jobId/generate-from-specs', requireAuth, (req, res) => {
    try {
      const jobId = parseInt(req.params.jobId);
      const job = stmts.getJobById.get(jobId);
      if (!job) return res.status(404).json({ error: 'Job not found' });

      // Get product specs (excluding N/A items)
      const specs = stmts.getProductSpecs.all(jobId).filter(s => s.spec_status !== 'not_applicable');
      if (specs.length === 0) return res.status(400).json({ error: 'No material specs found. Load material lines first.' });

      // Get worksheet items for qty/cost lookup
      const wsItems = stmts.getWorksheetItems.all(jobId);
      const wsLookup = {};
      for (const w of wsItems) { wsLookup[w.id] = w; }

      // Group specs by vendor
      const groups = {};
      for (const spec of specs) {
        const vendor = spec.vendor || 'General';
        if (!groups[vendor]) groups[vendor] = [];
        groups[vendor].push(spec);
      }

      // Delete existing auto-generated POs for this job (regenerate fresh)
      const existingPOs = stmts.getTempPOsByJob.all(jobId);
      for (const po of existingPOs) {
        stmts.deleteTempPOItems.run(po.id);
        stmts.deleteTempPO.run(po.id);
      }

      const deadline = new Date();
      deadline.setDate(deadline.getDate() + 2);

      const created = [];

      for (const [vendor, vendorSpecs] of Object.entries(groups)) {
        // Calculate total for this vendor group
        let groupTotal = 0;
        const items = vendorSpecs.map(spec => {
          const ws = spec.worksheet_item_id ? wsLookup[spec.worksheet_item_id] : null;
          const qty = ws ? ws.qty : null;
          const unit = ws ? ws.unit : null;
          const unitCost = ws ? ws.unit_cost : null;
          const extCost = (qty || 0) * (unitCost || 0);
          groupTotal += extCost;
          return {
            worksheet_item_id: spec.worksheet_item_id,
            description: spec.generic_description,
            resolved_product: spec.pm_notes || null,   // PM notes become the product specification
            resolved_manufacturer: spec.brand || null,
            qty, unit, unit_cost: unitCost,
            extended_cost: extCost,
            cost_code: ws ? ws.cost_code : null,
            product_spec_id: spec.id,
            pm_notes: spec.pm_notes || null,
            vendor: spec.vendor || null,
          };
        });

        // Create the PO
        const poResult = stmts.insertTempPO.run({
          job_id: jobId,
          vendor_name: vendor === 'General' ? null : vendor,
          scope_group: vendor,
          status: 'draft',
          total: groupTotal,
          confirm_deadline: deadline.toISOString(),
          created_by: req.user.display_name,
        });

        const po = stmts.getTempPOById.get(poResult.lastInsertRowid);

        // Insert items
        for (const item of items) {
          stmts.insertTempPOItem.run({ temp_po_id: po.id, ...item });
        }

        po.items = stmts.getTempPOItems.all(po.id);
        created.push(po);
      }

      res.json({ pos: created, message: `Created ${created.length} PO(s) grouped by vendor` });
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  // PATCH /api/temp-po/:jobId/status — Update temp PO status (accepts po_id in body)
  router.patch('/api/temp-po/:jobId/status', requireAuth, async (req, res) => {
    try {
      const jobId = parseInt(req.params.jobId);
      const { status, po_id } = req.body;
      const validStatuses = ['draft', 'pending_submittal', 'submitted', 'approved', 'ordered'];
      if (!validStatuses.includes(status)) return res.status(400).json({ error: 'Invalid status' });

      // Find the PO — by po_id if provided, otherwise first PO for job
      let po;
      if (po_id) {
        po = stmts.getTempPOById.get(po_id);
      } else {
        po = stmts.getTempPO.get(jobId);
      }
      if (!po) return res.status(404).json({ error: 'No temp PO found' });

      if (status === 'approved') {
        stmts.updateTempPOApproved.run(po.id);

        db.prepare('UPDATE jobs SET material_status = ?, submittal_approved_date = datetime(\'now\'), updated_at = datetime(\'now\') WHERE id = ?')
          .run('approved', jobId);

        // Push to Plexxis using real poUpsert + poDetailsUpsert
        const job = stmts.getJobById.get(jobId);
        const plexxis = getPlexxis();
        if (plexxis && job && job.job_number) {
          try {
            // Resolve Plexxis job_id
            let plexxisJobId = null;
            try {
              const pJob = await plexxis.getJobByNumber(job.job_number);
              plexxisJobId = pJob?.job_id || pJob?.id;
            } catch (e) { console.warn('[TempPO] Could not resolve Plexxis job_id:', e.message); }

            if (plexxisJobId) {
              const poItems = stmts.getTempPOItems.all(po.id);
              const poResp = await plexxis.poUpsert({
                job_id: plexxisJobId,
                po_type: 'PO',
                vendor_code: po.vendor_name || 'MISC',
              });

              const plexxisPoId = poResp?.po_id || poResp?.id;
              if (plexxisPoId) {
                for (const item of poItems) {
                  try {
                    await plexxis.poDetailsUpsert({
                      po_id: plexxisPoId,
                      item_id: item.cost_code || 'MISC',
                      dimension_id: item.unit || 'EA',
                      qty: item.qty || 0,
                    });
                  } catch (detailErr) {
                    console.warn('[TempPO] PO detail push failed:', detailErr.message);
                  }
                }
                stmts.updateTempPOPushed.run(String(plexxisPoId), po.id);
              }
            }
          } catch (err) {
            console.error('Plexxis PO push failed (non-fatal):', err.message);
          }
        }
      } else {
        stmts.updateTempPOStatus.run(status, po.id);

        if (status === 'pending_submittal') {
          db.prepare('UPDATE jobs SET material_status = ?, updated_at = datetime(\'now\') WHERE id = ?')
            .run('submittals_pending', jobId);
        } else if (status === 'submitted') {
          db.prepare('UPDATE jobs SET material_status = ?, submittal_sent_date = datetime(\'now\'), updated_at = datetime(\'now\') WHERE id = ?')
            .run('submittals_sent', jobId);
        }
      }

      const updated = stmts.getTempPOById.get(po.id);
      updated.items = stmts.getTempPOItems.all(updated.id);
      res.json(updated);
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  // ═══════════════════════════════════════════════════════════
  // WORKSHEET API — Summary endpoints for Financials tab
  // ═══════════════════════════════════════════════════════════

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
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  router.get('/api/worksheet/:jobId/items', requireAuth, (req, res) => {
    try {
      const items = stmts.getWorksheetItems.all(parseInt(req.params.jobId));
      res.json(items);
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  return router;
};
