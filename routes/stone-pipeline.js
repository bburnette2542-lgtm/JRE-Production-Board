const express = require('express');
const router = express.Router();

module.exports = function ({ db, stmts, safeError, requireAuth, requireAdmin, getPlexxis }) {

  // ── List all neighborhoods with Plexxis enrichment ──
  router.get('/api/stone-pipeline', requireAuth, async (req, res) => {
    try {
      const neighborhoods = stmts.getAllNeighborhoods.all();

      // Enrich with Plexxis contracted lot counts
      let plexxisLots = {};
      const plexxis = getPlexxis ? getPlexxis() : null;
      if (plexxis) {
        try {
          const summary = await plexxis.getStoneSummary();
          for (const hood of (summary.neighborhoods || [])) {
            plexxisLots[hood.job_number] = {
              contracted_lots: hood.lots ? hood.lots.length : 0,
              billed_lots: hood.lots ? hood.lots.filter(l => l.invoiced > 0).length : 0,
              unbilled_lots: hood.total_unbilled_lots || 0,
              total_outstanding: hood.total_outstanding || 0,
            };
          }
        } catch (e) {
          console.warn('[Stone Pipeline] Plexxis enrichment failed:', e.message);
        }
      }

      const enriched = neighborhoods.map(n => {
        const px = plexxisLots[n.job_number] || {};
        const contracted = px.contracted_lots || 0;
        const unreleased = Math.max(0, n.total_planned_lots - contracted);
        const pipeline_value = unreleased * n.avg_lot_value;
        return {
          ...n,
          contracted_lots: contracted,
          billed_lots: px.billed_lots || 0,
          unbilled_lots: px.unbilled_lots || 0,
          unreleased_lots: unreleased,
          pipeline_value,
          plexxis_outstanding: px.total_outstanding || 0,
        };
      });

      const summary = {
        total_neighborhoods: enriched.length,
        total_planned: enriched.reduce((s, n) => s + n.total_planned_lots, 0),
        total_contracted: enriched.reduce((s, n) => s + n.contracted_lots, 0),
        total_unreleased: enriched.reduce((s, n) => s + n.unreleased_lots, 0),
        total_pipeline_value: enriched.reduce((s, n) => s + n.pipeline_value, 0),
        total_hard_outstanding: enriched.reduce((s, n) => s + n.plexxis_outstanding, 0),
        by_builder: {},
      };

      for (const n of enriched) {
        if (!summary.by_builder[n.builder]) {
          summary.by_builder[n.builder] = { planned: 0, contracted: 0, unreleased: 0, pipeline: 0 };
        }
        summary.by_builder[n.builder].planned += n.total_planned_lots;
        summary.by_builder[n.builder].contracted += n.contracted_lots;
        summary.by_builder[n.builder].unreleased += n.unreleased_lots;
        summary.by_builder[n.builder].pipeline += n.pipeline_value;
      }

      res.json({ neighborhoods: enriched, summary });
    } catch (err) {
      console.error('[Stone Pipeline] error:', err.message);
      res.status(500).json({ error: safeError(err, 'Failed to load stone pipeline') });
    }
  });

  // ── Create neighborhood ──
  router.post('/api/stone-pipeline', requireAuth, (req, res) => {
    try {
      const result = stmts.createNeighborhood.run({
        neighborhood_name: req.body.neighborhood_name,
        builder: req.body.builder,
        job_number: req.body.job_number || null,
        total_planned_lots: req.body.total_planned_lots || 0,
        avg_lot_value: req.body.avg_lot_value || 0,
        product_type: req.body.product_type || 'stone',
        phase: req.body.phase || null,
        notes: req.body.notes || null,
        source_url: req.body.source_url || null,
        last_verified: req.body.last_verified || new Date().toISOString().split('T')[0],
      });
      res.json({ id: result.lastInsertRowid, ...req.body });
    } catch (err) {
      res.status(500).json({ error: safeError(err, 'Failed to create neighborhood') });
    }
  });

  // ── Update neighborhood ──
  router.put('/api/stone-pipeline/:id', requireAuth, (req, res) => {
    try {
      stmts.updateNeighborhood.run({ id: Number(req.params.id), ...req.body });
      const updated = stmts.getNeighborhoodById.get(Number(req.params.id));
      res.json(updated);
    } catch (err) {
      res.status(500).json({ error: safeError(err, 'Failed to update neighborhood') });
    }
  });

  // ── Delete neighborhood (admin only) ──
  router.delete('/api/stone-pipeline/:id', requireAuth, requireAdmin, (req, res) => {
    try {
      stmts.deleteNeighborhood.run(Number(req.params.id));
      res.json({ deleted: true });
    } catch (err) {
      res.status(500).json({ error: safeError(err, 'Failed to delete neighborhood') });
    }
  });

  return router;
};
