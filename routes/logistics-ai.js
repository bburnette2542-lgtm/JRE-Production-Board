const express = require('express');
const router = express.Router();

let Anthropic;
try { Anthropic = require('@anthropic-ai/sdk'); } catch (e) {
  console.error('[LOGISTICS-AI] @anthropic-ai/sdk not installed:', e.message);
}

module.exports = function ({ db, stmts, safeError, requireAuth }) {

  // ── List persisted suggestions ──
  router.get('/api/logistics/ai/suggestions', requireAuth, (req, res) => {
    try {
      const status = req.query.status || 'pending';
      const suggestions = db.prepare(
        `SELECT * FROM logistics_ai_suggestions WHERE status = ? AND (expires_at IS NULL OR expires_at > datetime('now')) ORDER BY CASE urgency WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, generated_at DESC`
      ).all(status);
      res.json(suggestions);
    } catch (e) {
      res.status(500).json({ error: safeError(e, 'Failed to load suggestions') });
    }
  });

  // ── Accept or dismiss a suggestion ──
  router.patch('/api/logistics/ai/suggestions/:id', requireAuth, (req, res) => {
    try {
      const { status } = req.body; // 'accepted' or 'dismissed'
      if (!['accepted', 'dismissed'].includes(status)) return res.status(400).json({ error: 'Status must be accepted or dismissed' });
      const field = status === 'accepted' ? 'accepted' : 'dismissed';
      db.prepare(`UPDATE logistics_ai_suggestions SET status=?, ${field}_by=?, ${field}_at=datetime('now') WHERE id=?`)
        .run(status, req.user.display_name || req.user.username, req.params.id);
      res.json({ updated: true });
    } catch (e) {
      res.status(500).json({ error: safeError(e, 'Failed to update suggestion') });
    }
  });

  // ── Generate AI ordering suggestions ──
  router.post('/api/logistics/ai/ordering-suggestions', requireAuth, async (req, res) => {
    try {
      if (!process.env.ANTHROPIC_API_KEY || !Anthropic) {
        return res.status(503).json({ error: 'AI not configured — set ANTHROPIC_API_KEY' });
      }

      // 1. Sky Queue jobs needing orders (within 21 days)
      const skyJobs = db.prepare(`
        SELECT j.id, j.name, j.job_number, j.division, j.pm, j.material_status, j.start_date,
               CAST((julianday(j.start_date) - julianday('now')) AS INTEGER) as days_to_start
        FROM jobs j
        WHERE j.material_status IN ('approved','queued')
          AND j.status IN ('active','pending')
          AND j.parent_id IS NULL
          AND CAST((julianday(j.start_date) - julianday('now')) AS INTEGER) < 21
        ORDER BY j.start_date
      `).all();

      // 2. Product specs for these jobs
      const jobSpecs = {};
      for (const job of skyJobs) {
        const specs = db.prepare(`
          SELECT ps.generic_description, ps.brand, ps.product_name, ps.vendor, ps.pm_notes,
                 wi.qty, wi.unit, wi.unit_cost, wi.extended_cost
          FROM product_specs ps
          LEFT JOIN job_worksheet_items wi ON ps.worksheet_item_id = wi.id
          WHERE ps.job_id = ? AND ps.spec_status = 'specified'
        `).all(job.id);
        if (specs.length > 0) jobSpecs[job.job_number || job.name] = { job, specs };
      }

      // 3. On-hand inventory
      const inventory = db.prepare(`
        SELECT fp.part_number, fp.description, fp.category, fp.vendor as default_vendor, fp.avg_cost,
               fi.qty_on_hand, fi.qty_available, fi.qty_on_order, fi.location_name
        FROM fb_parts fp
        LEFT JOIN fb_inventory fi ON fp.part_number = fi.part_number
        WHERE fi.qty_on_hand > 0 OR fi.qty_on_order > 0
      `).all();

      // 4. Outstanding POs
      const outstandingPOs = db.prepare(`
        SELECT po.vendor_name, po.status, po.total,
               GROUP_CONCAT(pi.description, '; ') as items
        FROM temp_purchase_orders po
        JOIN temp_po_items pi ON pi.temp_po_id = po.id
        WHERE po.status IN ('draft','ordered','approved')
        GROUP BY po.id
      `).all();

      // 5. Storage capacity
      const storage = db.prepare(`SELECT name, sq_feet, max_pallets, current_utilization FROM storage_locations`).all();
      const avgUtil = storage.length > 0 ? storage.reduce((s, l) => s + (l.current_utilization || 0), 0) / storage.length : 0;

      // 6. Vendor profiles
      const vendors = db.prepare(`SELECT name, min_order_amount, min_order_qty, lead_time_days, payment_terms, preferred, categories FROM vendor_profiles`).all();

      // Build context for Claude
      const context = {
        jobs_needing_materials: Object.entries(jobSpecs).map(([key, val]) => ({
          job: key,
          job_name: val.job.name,
          division: val.job.division,
          days_to_start: val.job.days_to_start,
          material_status: val.job.material_status,
          specs: val.specs.map(s => ({
            description: s.generic_description,
            brand: s.brand,
            vendor: s.vendor,
            qty: s.qty,
            unit: s.unit,
            unit_cost: s.unit_cost,
          }))
        })),
        on_hand_inventory: inventory.slice(0, 50),
        outstanding_pos: outstandingPOs,
        warehouse_utilization: Math.round(avgUtil) + '%',
        storage_capacity: storage,
        vendor_profiles: vendors,
      };

      const systemPrompt = `You are Erin's logistics AI assistant at James River Exteriors (JRE), a specialty exterior contractor.
Your role: analyze material needs across active jobs and suggest optimal purchase orders.

RULES:
- Group items by vendor for efficient ordering
- Respect vendor minimum order quantities when known
- Flag urgency based on days_to_start (< 7 days = CRITICAL, 7-14 = HIGH, 14-21 = MEDIUM)
- Consider warehouse capacity — do not suggest orders that exceed available space
- If on-hand inventory covers a need, say so (no order needed)
- If a PO is already outstanding for a vendor+item combo, note it and skip
- Suggest the most cost-effective vendor when alternatives exist
- Be specific with quantities and estimated costs

OUTPUT FORMAT (strict JSON, no markdown):
{
  "suggestions": [
    {
      "type": "order",
      "urgency": "critical",
      "vendor": "vendor name",
      "job_number": "XXX-XXX",
      "job_name": "Job Name",
      "items": [{"description": "item desc", "qty": 10, "unit": "EA", "estimated_cost": 500}],
      "reasoning": "1-2 sentence explanation",
      "total_estimated": 500
    }
  ],
  "inventory_alerts": [
    {"part_number": "XX-XXX", "description": "desc", "alert": "low_stock"}
  ],
  "summary": "2-3 sentence executive summary for Erin"
}`;

      const client = new Anthropic();
      let response;
      try {
        response = await client.messages.create({
          model: 'claude-sonnet-4-6',
          max_tokens: 2000,
          system: systemPrompt,
          messages: [{ role: 'user', content: 'Analyze the following logistics data and generate ordering suggestions:\n\n' + JSON.stringify(context, null, 2) }],
        });
      } catch (modelErr) {
        console.warn(`[LOGISTICS-AI] Primary model failed, trying fallback...`);
        response = await client.messages.create({
          model: 'claude-sonnet-4-20250514',
          max_tokens: 2000,
          system: systemPrompt,
          messages: [{ role: 'user', content: 'Analyze the following logistics data and generate ordering suggestions:\n\n' + JSON.stringify(context, null, 2) }],
        });
      }

      const text = response.content.map(b => b.text || '').join('');
      const clean = text.replace(/```json|```/g, '').trim();
      let result;
      try { result = JSON.parse(clean); } catch (parseErr) {
        console.error('[LOGISTICS-AI] Failed to parse Claude response:', clean.substring(0, 200));
        return res.status(500).json({ error: 'AI returned invalid format' });
      }

      // Persist suggestions
      const insertSugg = db.prepare(`INSERT INTO logistics_ai_suggestions (suggestion_type, urgency, job_id, job_number, job_name, vendor, items, reasoning, total_estimated, expires_at) VALUES (?,?,?,?,?,?,?,?,?,datetime('now','+48 hours'))`);
      const persisted = [];
      for (const s of (result.suggestions || [])) {
        const jobMatch = skyJobs.find(j => j.job_number === s.job_number || j.name === s.job_name);
        const r = insertSugg.run('order', s.urgency || 'medium', jobMatch ? jobMatch.id : null, s.job_number || null, s.job_name || null, s.vendor || null, JSON.stringify(s.items || []), s.reasoning || '', s.total_estimated || 0);
        persisted.push({ id: r.lastInsertRowid, ...s });
      }

      console.log(`[LOGISTICS-AI] Generated ${persisted.length} ordering suggestions`);
      res.json({ suggestions: persisted, inventory_alerts: result.inventory_alerts || [], summary: result.summary || '' });
    } catch (e) {
      console.error('[LOGISTICS-AI] ordering-suggestions error:', e.message);
      res.status(500).json({ error: 'AI suggestion failed: ' + e.message });
    }
  });

  // ── AI Equipment Review ──
  router.post('/api/logistics/ai/equipment-review', requireAuth, async (req, res) => {
    try {
      if (!process.env.ANTHROPIC_API_KEY || !Anthropic) {
        return res.status(503).json({ error: 'AI not configured' });
      }

      const equipment = db.prepare(`SELECT ei.*, j.name as job_name, j.status as job_status, j.end_date FROM equipment_items ei LEFT JOIN jobs j ON ei.job_id = j.id WHERE ei.status IN ('on_site','on_order','approved')`).all();
      const scaffolding = db.prepare(`SELECT sr.*, j.name as job_name, j.status as job_status, j.end_date FROM scaffolding_requests sr LEFT JOIN jobs j ON sr.job_id = j.id WHERE sr.status IN ('on_site','approved','scheduled')`).all();

      const client = new Anthropic();
      const response = await client.messages.create({
        model: 'claude-sonnet-4-6',
        max_tokens: 1500,
        system: 'You are an equipment management AI for James River Exteriors. Review active equipment and scaffolding and flag: overdue returns, rate optimization (switch daily to weekly/monthly), equipment on completed jobs, high-cost items. Output JSON: {"alerts": [{"type": "overdue|optimization|unused|cost", "item": "desc", "job": "name", "detail": "explanation", "urgency": "high|medium|low"}], "summary": "2 sentence summary"}',
        messages: [{ role: 'user', content: JSON.stringify({ equipment, scaffolding }) }],
      });

      const text = response.content.map(b => b.text || '').join('');
      const clean = text.replace(/```json|```/g, '').trim();
      res.json(JSON.parse(clean));
    } catch (e) {
      console.error('[LOGISTICS-AI] equipment-review error:', e.message);
      res.status(500).json({ error: 'Equipment review failed: ' + e.message });
    }
  });

  return router;
};
