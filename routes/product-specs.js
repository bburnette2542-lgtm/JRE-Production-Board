const express = require('express');
const router = express.Router();

module.exports = function ({ db, stmts, safeError, requireAuth }) {

  // ═══════════════════════════════════════════════════════════
  // PRODUCT SPECS — Brand/product specification per material line
  // ═══════════════════════════════════════════════════════════

  // GET /api/product-specs/:jobId — Get all product specs + stats
  router.get('/api/product-specs/:jobId', requireAuth, (req, res) => {
    try {
      const jobId = parseInt(req.params.jobId);
      const specs = stmts.getProductSpecs.all(jobId);
      const stats = stmts.getProductSpecStats.get(jobId) || { total: 0, specified_count: 0, na_count: 0, unspecified_count: 0 };
      res.json({ specs, stats });
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  // POST /api/product-specs/:jobId/generate — Auto-populate from worksheet MAT items
  router.post('/api/product-specs/:jobId/generate', requireAuth, (req, res) => {
    try {
      const jobId = parseInt(req.params.jobId);
      const job = stmts.getJobById.get(jobId);
      if (!job) return res.status(404).json({ error: 'Job not found' });

      const existing = stmts.getProductSpecs.all(jobId);
      if (existing.length > 0) return res.status(400).json({ error: 'Product specs already exist. Delete them first to regenerate.' });

      const worksheetItems = stmts.getWorksheetItems.all(jobId);
      const materialItems = worksheetItems.filter(item =>
        item.tab === 'MAT' || item.expense_type === 'Material'
      );

      if (materialItems.length === 0) return res.status(400).json({ error: 'No material items found in worksheet.' });

      let sortOrder = 0;
      const created = [];
      for (const item of materialItems) {
        const result = stmts.insertProductSpec.run({
          job_id: jobId,
          worksheet_item_id: item.id,
          generic_description: item.description,
          brand: null,
          product_name: null,
          product_notes: null,
          spec_status: 'unspecified',
          specified_by: null,
          sort_order: sortOrder++,
        });
        created.push(stmts.getProductSpec.get(result.lastInsertRowid));
      }

      res.json({
        specs: created,
        message: `Generated ${created.length} product specs from material items. Use the brand dropdown to specify products.`,
      });
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  // PATCH /api/product-specs/:jobId/lines/:lineId — PM specifies brand/product
  router.patch('/api/product-specs/:jobId/lines/:lineId', requireAuth, (req, res) => {
    try {
      const lineId = parseInt(req.params.lineId);
      const spec = stmts.getProductSpec.get(lineId);
      if (!spec) return res.status(404).json({ error: 'Product spec not found' });
      if (spec.job_id !== parseInt(req.params.jobId)) return res.status(403).json({ error: 'Spec does not belong to this job' });

      const { brand, product_name, product_notes, vendor, pm_notes, spec_status } = req.body;

      const newStatus = spec_status || ((brand || pm_notes) ? 'specified' : spec.spec_status);

      stmts.updateProductSpec.run({
        id: lineId,
        brand: brand !== undefined ? brand : spec.brand,
        product_name: product_name !== undefined ? product_name : spec.product_name,
        product_notes: product_notes !== undefined ? product_notes : spec.product_notes,
        vendor: vendor !== undefined ? vendor : spec.vendor,
        pm_notes: pm_notes !== undefined ? pm_notes : spec.pm_notes,
        spec_status: newStatus,
        specified_by: req.user.display_name,
        specified_at: new Date().toISOString(),
      });

      res.json(stmts.getProductSpec.get(lineId));
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  // POST /api/product-specs/:jobId/bulk-specify — Set brand for all matching items
  router.post('/api/product-specs/:jobId/bulk-specify', requireAuth, (req, res) => {
    try {
      const jobId = parseInt(req.params.jobId);
      const { category_pattern, brand, product_name } = req.body;
      if (!category_pattern || !brand) return res.status(400).json({ error: 'category_pattern and brand required' });

      // Use LIKE pattern to match descriptions containing the category
      const pattern = `%${category_pattern}%`;
      const result = stmts.bulkUpdateProductSpecBrand.run({
        job_id: jobId,
        description_pattern: pattern,
        brand,
        product_name: product_name || null,
        specified_by: req.user.display_name,
      });

      const specs = stmts.getProductSpecs.all(jobId);
      const stats = stmts.getProductSpecStats.get(jobId);
      res.json({ updated: result.changes, specs, stats });
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  // DELETE /api/product-specs/:jobId — Clear all specs for regeneration
  router.delete('/api/product-specs/:jobId', requireAuth, (req, res) => {
    try {
      const jobId = parseInt(req.params.jobId);
      stmts.deleteProductSpecsByJob.run(jobId);
      res.json({ ok: true });
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  // ═══════════════════════════════════════════════════════════
  // BRAND CATALOG — Known brands per material category
  // ═══════════════════════════════════════════════════════════

  // GET /api/brand-catalog — Get all brands (optionally filtered by category)
  router.get('/api/brand-catalog', requireAuth, (req, res) => {
    try {
      const { category } = req.query;
      const brands = category
        ? stmts.getBrandCatalogByCategory.all(category)
        : stmts.getBrandCatalog.all();
      res.json(brands);
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  // POST /api/brand-catalog — Add a new brand
  router.post('/api/brand-catalog', requireAuth, (req, res) => {
    try {
      const { category, brand_name, common_products } = req.body;
      if (!category || !brand_name) return res.status(400).json({ error: 'category and brand_name required' });

      stmts.insertBrandCatalog.run({
        category,
        brand_name,
        common_products: Array.isArray(common_products) ? JSON.stringify(common_products) : (common_products || null),
      });

      res.json({ ok: true });
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  // POST /api/brand-catalog/seed — Seed brand catalog from known divisions
  router.post('/api/brand-catalog/seed', requireAuth, (req, res) => {
    try {
      const seedData = [
        // EIFS / Stucco
        { category: 'EIFS', brand_name: 'Dryvit', common_products: JSON.stringify(['Genesis DG', 'Outsulation', 'NewBrick', 'Backstop NT']) },
        { category: 'EIFS', brand_name: 'Sto', common_products: JSON.stringify(['StoTherm', 'Gold Coat', 'Primer/Adhesive', 'StoGuard']) },
        { category: 'EIFS', brand_name: 'Parex', common_products: JSON.stringify(['Parex DPR', 'LaHabra', 'Parex EIFS System']) },
        { category: 'EIFS', brand_name: 'Master Wall', common_products: JSON.stringify(['Master Wall CI', 'Master Wall One Coat']) },
        // Siding & Trim
        { category: 'Siding', brand_name: 'James Hardie', common_products: JSON.stringify(['HardiePlank', 'HardiePanel', 'HardieTrim', 'HardieSoffit']) },
        { category: 'Siding', brand_name: 'LP SmartSide', common_products: JSON.stringify(['SmartSide Panel', 'SmartSide Lap', 'SmartSide Trim']) },
        { category: 'Siding', brand_name: 'Boral TruExterior', common_products: JSON.stringify(['TruExterior Trim', 'TruExterior Siding']) },
        { category: 'Siding', brand_name: 'Nichiha', common_products: JSON.stringify(['NichiPanel', 'NichiBoard', 'Vintage Wood']) },
        // Masonry
        { category: 'Masonry', brand_name: 'Boral', common_products: JSON.stringify(['Brick', 'Stone Veneer', 'Thin Brick']) },
        { category: 'Masonry', brand_name: 'General Shale', common_products: JSON.stringify(['Brick', 'Thin Brick', 'Stone']) },
        { category: 'Masonry', brand_name: 'Eldorado Stone', common_products: JSON.stringify(['Stone Veneer', 'Brick Veneer']) },
        { category: 'Masonry', brand_name: 'ProVia', common_products: JSON.stringify(['Manufactured Stone']) },
        // Stone
        { category: 'Stone', brand_name: 'Eldorado', common_products: JSON.stringify(['LedgeCut33', 'Cliffstone', 'RoughCut', 'TundraBrick']) },
        { category: 'Stone', brand_name: 'Cultured Stone', common_products: JSON.stringify(['Pro-Fit Alpine', 'Country Ledgestone']) },
        { category: 'Stone', brand_name: 'Coronado', common_products: JSON.stringify(['Tuscan Villa Stone', 'Country Rubble']) },
        // Air & Water Barrier
        { category: 'Air & Water Barrier', brand_name: 'Henry', common_products: JSON.stringify(['Blueskin VP100', 'Air-Bloc All Weather']) },
        { category: 'Air & Water Barrier', brand_name: 'GCP Applied Technologies', common_products: JSON.stringify(['Perm-A-Barrier', 'Ice & Water Shield']) },
        { category: 'Air & Water Barrier', brand_name: 'Carlisle', common_products: JSON.stringify(['CCW-705', 'Barri-Air']) },
        { category: 'Air & Water Barrier', brand_name: 'VaproShield', common_products: JSON.stringify(['WrapShield SA', 'SlopeShield SA']) },
        // Joint Sealants
        { category: 'Joint Sealants', brand_name: 'Tremco', common_products: JSON.stringify(['Dymonic 100', 'Spectrem 1', 'Vulkem 116']) },
        { category: 'Joint Sealants', brand_name: 'Sika', common_products: JSON.stringify(['Sikaflex 15LM', 'Sikaflex 1a']) },
        { category: 'Joint Sealants', brand_name: 'Pecora', common_products: JSON.stringify(['890NST', 'Dynaflex 230', '895NST']) },
        // Waterproofing
        { category: 'Waterproofing', brand_name: 'Carlisle', common_products: JSON.stringify(['MiraDRAIN', 'CCW Miradri']) },
        { category: 'Waterproofing', brand_name: 'Henry', common_products: JSON.stringify(['790-11', 'Air-Bloc 33MR']) },
        { category: 'Waterproofing', brand_name: 'Tremco', common_products: JSON.stringify(['TREMproof', 'Watchdog Waterproofing']) },
        // Coatings
        { category: 'Coatings', brand_name: 'Sherwin-Williams', common_products: JSON.stringify(['Loxon XP', 'Conflex XL', 'Duration Exterior']) },
        { category: 'Coatings', brand_name: 'Benjamin Moore', common_products: JSON.stringify(['Ultra Spec EXT', 'Regal Select']) },
        { category: 'Coatings', brand_name: 'PPG', common_products: JSON.stringify(['SpeedHide Exterior', 'Manor Hall']) },
      ];

      const insert = db.transaction(() => {
        for (const item of seedData) {
          stmts.insertBrandCatalog.run(item);
        }
      });
      insert();

      res.json({ ok: true, seeded: seedData.length });
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  return router;
};
