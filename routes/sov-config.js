const express = require('express');
const router = express.Router();

module.exports = function ({ db, stmts, safeError, requireAuth, getPlexxis }) {

  // ═══════════════════════════════════════════════════════════
  // SOV CONFIG — Strategic billing line editor + Plexxis push
  // ═══════════════════════════════════════════════════════════

  // GET /api/sov-config/:jobId — Get all SOV lines + stats
  router.get('/api/sov-config/:jobId', requireAuth, (req, res) => {
    try {
      const jobId = parseInt(req.params.jobId);
      const job = stmts.getJobById.get(jobId);
      if (!job) return res.status(404).json({ error: 'Job not found' });

      const lines = stmts.getSovConfigLines.all(jobId);
      const stats = stmts.getSovConfigStats.get(jobId) || { total_lines: 0, total_amount: 0, pushed_count: 0 };

      // Get contract value for comparison
      const intake = stmts.getIntake.get(jobId);
      const contractValue = intake?.contract_value || 0;

      res.json({
        lines,
        stats: {
          ...stats,
          contract_value: contractValue,
          variance: stats.total_amount - contractValue,
        },
        sov_config_status: job.sov_config_status || 'not_started',
      });
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  // POST /api/sov-config/:jobId/lines — Add a new SOV line
  router.post('/api/sov-config/:jobId/lines', requireAuth, (req, res) => {
    try {
      const jobId = parseInt(req.params.jobId);
      const job = stmts.getJobById.get(jobId);
      if (!job) return res.status(404).json({ error: 'Job not found' });

      const { description, code, group_name, contract_amount, actual_cost_ref, notes } = req.body;
      if (!description) return res.status(400).json({ error: 'Description required' });

      // Determine next line number
      const existing = stmts.getSovConfigLines.all(jobId);
      const maxLine = existing.reduce((max, l) => Math.max(max, l.line_number || 0), 0);

      const amount = contract_amount || 0;
      const costRef = actual_cost_ref || 0;
      const margin = amount > 0 && costRef > 0 ? Math.round(((amount - costRef) / amount) * 10000) / 100 : null;

      const result = stmts.insertSovConfigLine.run({
        job_id: jobId,
        line_number: maxLine + 1,
        description,
        code: code || null,
        group_name: group_name || null,
        contract_amount: amount,
        actual_cost_ref: costRef || null,
        margin_pct: margin,
        notes: notes || null,
        created_by: req.user.display_name,
      });

      // Update job SOV status
      if (job.sov_config_status === 'not_started') {
        db.prepare("UPDATE jobs SET sov_config_status = 'in_progress', updated_at = datetime('now') WHERE id = ?").run(jobId);
      }

      const line = stmts.getSovConfigLine.get(result.lastInsertRowid);
      res.json(line);
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  // PATCH /api/sov-config/:jobId/lines/:lineId — Edit a SOV line
  router.patch('/api/sov-config/:jobId/lines/:lineId', requireAuth, (req, res) => {
    try {
      const lineId = parseInt(req.params.lineId);
      const line = stmts.getSovConfigLine.get(lineId);
      if (!line) return res.status(404).json({ error: 'SOV line not found' });
      if (line.job_id !== parseInt(req.params.jobId)) return res.status(403).json({ error: 'Line does not belong to this job' });

      const { description, code, group_name, contract_amount, actual_cost_ref, notes } = req.body;

      const amount = contract_amount !== undefined ? contract_amount : line.contract_amount;
      const costRef = actual_cost_ref !== undefined ? actual_cost_ref : line.actual_cost_ref;
      const margin = amount > 0 && costRef > 0 ? Math.round(((amount - costRef) / amount) * 10000) / 100 : null;

      stmts.updateSovConfigLine.run({
        id: lineId,
        description: description !== undefined ? description : line.description,
        code: code !== undefined ? code : line.code,
        group_name: group_name !== undefined ? group_name : line.group_name,
        contract_amount: amount,
        actual_cost_ref: costRef,
        margin_pct: margin,
        notes: notes !== undefined ? notes : line.notes,
      });

      // If line was previously pushed, mark as needing re-push
      if (line.pushed_to_plexxis) {
        db.prepare('UPDATE sov_config_lines SET pushed_to_plexxis = 0, updated_at = datetime(\'now\') WHERE id = ?').run(lineId);
      }

      res.json(stmts.getSovConfigLine.get(lineId));
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  // DELETE /api/sov-config/:jobId/lines/:lineId — Remove a SOV line
  router.delete('/api/sov-config/:jobId/lines/:lineId', requireAuth, (req, res) => {
    try {
      const lineId = parseInt(req.params.lineId);
      const line = stmts.getSovConfigLine.get(lineId);
      if (!line) return res.status(404).json({ error: 'SOV line not found' });
      if (line.job_id !== parseInt(req.params.jobId)) return res.status(403).json({ error: 'Line does not belong to this job' });

      stmts.deleteSovConfigLine.run(lineId);
      res.json({ ok: true });
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  // POST /api/sov-config/:jobId/seed-from-budget — Seed SOV lines from worksheet items
  router.post('/api/sov-config/:jobId/seed-from-budget', requireAuth, (req, res) => {
    try {
      const jobId = parseInt(req.params.jobId);
      const job = stmts.getJobById.get(jobId);
      if (!job) return res.status(404).json({ error: 'Job not found' });

      const existing = stmts.getSovConfigLines.all(jobId);
      if (existing.length > 0) return res.status(400).json({ error: 'SOV lines already exist. Delete them first to re-seed.' });

      const worksheetItems = stmts.getWorksheetItems.all(jobId);
      if (worksheetItems.length === 0) return res.status(400).json({ error: 'No worksheet items found. Upload a budget first.' });

      // Group by cost_code + tab to create summary SOV lines
      const groups = {};
      for (const item of worksheetItems) {
        const key = `${item.cost_code}|${item.tab}`;
        if (!groups[key]) {
          groups[key] = {
            code: item.cost_code,
            tab: item.tab,
            category: item.category,
            totalCost: 0,
            descriptions: [],
          };
        }
        groups[key].totalCost += item.extended_cost || 0;
        if (item.description && !groups[key].descriptions.includes(item.description)) {
          groups[key].descriptions.push(item.description);
        }
      }

      // Create SOV lines — PM will edit these
      let lineNum = 1;
      const created = [];

      // Add a Preconstruction & Mobilization line as a starting template
      const intake = stmts.getIntake.get(jobId);
      const contractValue = intake?.contract_value || 0;

      for (const [key, group] of Object.entries(groups)) {
        const desc = group.descriptions.length <= 3
          ? group.descriptions.join(', ')
          : `${group.category || group.tab} — ${group.descriptions.length} items`;

        const result = stmts.insertSovConfigLine.run({
          job_id: jobId,
          line_number: lineNum++,
          description: desc,
          code: group.code,
          group_name: group.tab,
          contract_amount: group.totalCost,  // Start with actual cost — PM inflates from here
          actual_cost_ref: group.totalCost,
          margin_pct: 0,
          notes: null,
          created_by: req.user.display_name,
        });
        created.push(stmts.getSovConfigLine.get(result.lastInsertRowid));
      }

      // Update job status
      db.prepare("UPDATE jobs SET sov_config_status = 'in_progress', updated_at = datetime('now') WHERE id = ?").run(jobId);

      res.json({
        lines: created,
        message: `Seeded ${created.length} SOV lines from ${worksheetItems.length} worksheet items. Edit amounts and descriptions to match your billing strategy.`,
      });
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  // PATCH /api/sov-config/:jobId/reorder — Reorder lines
  router.patch('/api/sov-config/:jobId/reorder', requireAuth, (req, res) => {
    try {
      const jobId = parseInt(req.params.jobId);
      const { order } = req.body; // Array of { id, line_number }
      if (!Array.isArray(order)) return res.status(400).json({ error: 'order array required' });

      const reorder = db.transaction(() => {
        for (const item of order) {
          stmts.reorderSovConfigLines.run({ id: item.id, line_number: item.line_number });
        }
      });
      reorder();

      res.json({ ok: true, lines: stmts.getSovConfigLines.all(jobId) });
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  // POST /api/sov-config/:jobId/push-to-plexxis — Push SOV lines as contract details
  router.post('/api/sov-config/:jobId/push-to-plexxis', requireAuth, async (req, res) => {
    try {
      const jobId = parseInt(req.params.jobId);
      const job = stmts.getJobById.get(jobId);
      if (!job) return res.status(404).json({ error: 'Job not found' });

      const plexxis = getPlexxis();
      if (!plexxis) return res.status(400).json({ error: 'Plexxis integration not configured' });

      // Get contract ID from genesis intake
      const intake = stmts.getIntake.get(jobId);
      if (!intake?.plexxis_contract_id) {
        return res.status(400).json({ error: 'No Plexxis contract found. Push budget to Plexxis first via Genesis.' });
      }

      const lines = stmts.getSovConfigLines.all(jobId);
      if (lines.length === 0) return res.status(400).json({ error: 'No SOV lines to push' });

      // Resolve Plexxis job_id from job_number
      let plexxisJobId = null;
      if (job.job_number) {
        try {
          const jobData = await plexxis.getJobByNumber(job.job_number);
          plexxisJobId = jobData?.job_id || jobData?.id;
        } catch (e) {
          console.warn('[SOV Push] Could not resolve Plexxis job_id:', e.message);
        }
      }

      const contractId = parseInt(intake.plexxis_contract_id);
      const results = { pushed: 0, failed: 0, errors: [] };

      // Push contract detail lines
      const payload = {
        data: lines.map((line, idx) => ({
          contract_id: contractId,
          description: line.description,
          contract_amount: line.contract_amount,
          cost_code: line.code || undefined,
          seq: line.line_number || (idx + 1),
          group_name: line.group_name || undefined,
        })),
      };

      try {
        const resp = await plexxis.contractDetailsUpsert(payload);

        // Process response — Plexxis returns results array
        if (resp && resp.results) {
          for (let i = 0; i < resp.results.length; i++) {
            const r = resp.results[i];
            if (r.success === 'true' || r.success === true) {
              const detailId = r.contract_detail_id || r.id || null;
              stmts.updateSovConfigLinePushed.run({
                id: lines[i].id,
                plexxis_contract_detail_id: detailId,
              });
              results.pushed++;
            } else {
              results.failed++;
              results.errors.push(`Line ${i + 1} (${lines[i].description}): ${r.error || 'Unknown error'}`);
            }
          }
        } else if (resp && (resp.success === 'true' || resp.success === true || resp.inserted > 0)) {
          // Bulk success without individual results
          for (const line of lines) {
            stmts.updateSovConfigLinePushed.run({ id: line.id, plexxis_contract_detail_id: null });
          }
          results.pushed = lines.length;
        } else {
          results.failed = lines.length;
          results.errors.push(resp?.error || 'Plexxis returned unexpected response');
        }
      } catch (pushErr) {
        results.failed = lines.length;
        results.errors.push(pushErr.message);
      }

      // Try to activate contract if all lines pushed
      if (results.pushed > 0 && results.failed === 0) {
        try {
          await plexxis.contractChangeStatus({
            contract_id: contractId,
            status: 'ACTIVE',
          });
        } catch (statusErr) {
          // Non-fatal — contract stays DRAFT but lines are pushed
          results.errors.push(`Contract activation failed (non-fatal): ${statusErr.message}`);
        }
      }

      // Update job status
      const newStatus = results.pushed > 0 && results.failed === 0 ? 'pushed' : 'complete';
      db.prepare("UPDATE jobs SET sov_config_status = ?, updated_at = datetime('now') WHERE id = ?").run(newStatus, jobId);

      // Store push status on job
      const pushStatus = {
        sov_lines_pushed: results.pushed,
        sov_lines_failed: results.failed,
        errors: results.errors,
        pushed_at: new Date().toISOString(),
        pushed_by: req.user.display_name,
      };
      db.prepare("UPDATE jobs SET plexxis_setup_status = ?, updated_at = datetime('now') WHERE id = ?")
        .run(JSON.stringify(pushStatus), jobId);

      res.json(results);
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  return router;
};
