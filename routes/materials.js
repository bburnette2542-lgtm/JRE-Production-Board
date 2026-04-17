const express = require('express');
const router = express.Router();
const multer = require('multer');
const XLSX = require('xlsx');

const PDFDocument = require('pdfkit');
const { PDFDocument: PDFLib } = require('pdf-lib');

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } });

module.exports = function ({ db, stmts, safeError, requireAuth, requireAdmin, getPlexxis }) {

  // ═══════════════════════════════════════════════════════════
  // MATERIAL CATALOG — CRUD
  // ═══════════════════════════════════════════════════════════

  // GET /api/materials/catalog — all active items (optional ?division=EIFS&q=search)
  router.get('/api/materials/catalog', requireAuth, (req, res) => {
    try {
      const { division, q } = req.query;
      let items;
      if (q) {
        const like = '%' + q + '%';
        items = stmts.searchMaterialCatalog.all(like, like, like, like);
        if (division) items = items.filter(i => i.division === division);
      } else if (division) {
        items = stmts.getMaterialCatalogByDivision.all(division);
      } else {
        items = stmts.getMaterialCatalog.all();
      }
      // Group by division for easy consumption
      const divisions = [...new Set(items.map(i => i.division))].sort();
      res.json({ items, count: items.length, divisions });
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  // GET /api/materials/catalog/:id — single item
  router.get('/api/materials/catalog/:id', requireAuth, (req, res) => {
    try {
      const item = stmts.getMaterialCatalogById.get(parseInt(req.params.id));
      if (!item) return res.status(404).json({ error: 'Item not found' });
      const aliases = stmts.getAliasesForCanonical.all(item.canonical_name);
      res.json({ item, aliases });
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  // POST /api/materials/catalog — add new item
  router.post('/api/materials/catalog', requireAuth, (req, res) => {
    const { canonical_name, plexxis_item_code, expense_type, cost_code, uom, cost_uom,
            division, category, item_dimension, aliases, notes, default_unit_cost, sort_order,
            default_vendor, default_vendor_code, manufacturer_system, submittal_name, submittal_type,
            needs_submittal } = req.body;
    if (!canonical_name || !division || !cost_code || !expense_type) {
      return res.status(400).json({ error: 'canonical_name, division, cost_code, expense_type required' });
    }
    try {
      stmts.insertMaterialCatalog.run({
        canonical_name, plexxis_item_code: plexxis_item_code || null,
        expense_type, cost_code, uom: uom || 'EA', cost_uom: cost_uom || null,
        division, category: category || null, item_dimension: item_dimension || null,
        aliases: aliases || null, active: 1, notes: notes || null,
        default_unit_cost: default_unit_cost != null ? Number(default_unit_cost) : null,
        sort_order: sort_order || 0, pushed_to_plexxis: 0,
        default_vendor: default_vendor || null,
        default_vendor_code: default_vendor_code || null,
        manufacturer_system: manufacturer_system || null,
        submittal_name: submittal_name || null,
        submittal_type: submittal_type || null,
        needs_submittal: needs_submittal != null ? (needs_submittal ? 1 : 0) : 1,
        default_manufacturer: req.body.default_manufacturer || null,
      });
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  // PATCH /api/materials/catalog/:id — edit item
  router.patch('/api/materials/catalog/:id', requireAuth, (req, res) => {
    const id = parseInt(req.params.id);
    try {
      const existing = stmts.getMaterialCatalogById.get(id);
      if (!existing) return res.status(404).json({ error: 'Item not found' });

      const updated = {
        id,
        canonical_name: req.body.canonical_name !== undefined ? req.body.canonical_name : existing.canonical_name,
        plexxis_item_code: req.body.plexxis_item_code !== undefined ? req.body.plexxis_item_code : existing.plexxis_item_code,
        expense_type: req.body.expense_type !== undefined ? req.body.expense_type : existing.expense_type,
        cost_code: req.body.cost_code !== undefined ? req.body.cost_code : existing.cost_code,
        uom: req.body.uom !== undefined ? req.body.uom : existing.uom,
        cost_uom: req.body.cost_uom !== undefined ? req.body.cost_uom : existing.cost_uom,
        division: req.body.division !== undefined ? req.body.division : existing.division,
        category: req.body.category !== undefined ? req.body.category : existing.category,
        item_dimension: req.body.item_dimension !== undefined ? req.body.item_dimension : existing.item_dimension,
        aliases: req.body.aliases !== undefined ? req.body.aliases : existing.aliases,
        active: req.body.active !== undefined ? (req.body.active ? 1 : 0) : existing.active,
        notes: req.body.notes !== undefined ? req.body.notes : existing.notes,
        default_unit_cost: req.body.default_unit_cost !== undefined ? Number(req.body.default_unit_cost) : existing.default_unit_cost,
        sort_order: req.body.sort_order !== undefined ? req.body.sort_order : existing.sort_order,
        pushed_to_plexxis: req.body.pushed_to_plexxis !== undefined ? (req.body.pushed_to_plexxis ? 1 : 0) : existing.pushed_to_plexxis,
        default_vendor: req.body.default_vendor !== undefined ? req.body.default_vendor : existing.default_vendor,
        default_vendor_code: req.body.default_vendor_code !== undefined ? req.body.default_vendor_code : existing.default_vendor_code,
        manufacturer_system: req.body.manufacturer_system !== undefined ? req.body.manufacturer_system : existing.manufacturer_system,
        submittal_name: req.body.submittal_name !== undefined ? req.body.submittal_name : existing.submittal_name,
        submittal_type: req.body.submittal_type !== undefined ? req.body.submittal_type : existing.submittal_type,
        needs_submittal: req.body.needs_submittal !== undefined ? (req.body.needs_submittal ? 1 : 0) : existing.needs_submittal,
        default_manufacturer: req.body.default_manufacturer !== undefined ? req.body.default_manufacturer : existing.default_manufacturer,
      };
      stmts.updateMaterialCatalog.run(updated);
      res.json({ ok: true, item: stmts.getMaterialCatalogById.get(id) });
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  // DELETE /api/materials/catalog/:id — soft delete
  router.delete('/api/materials/catalog/:id', requireAuth, (req, res) => {
    try {
      stmts.deleteMaterialCatalog.run(parseInt(req.params.id));
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  // ═══════════════════════════════════════════════════════════
  // MANUFACTURER SYSTEMS — CRUD (Pipeline Spec A4)
  // ═══════════════════════════════════════════════════════════

  // GET /api/materials/systems — all active systems (optional ?division=EIFS)
  router.get('/api/materials/systems', requireAuth, (req, res) => {
    try {
      const { division } = req.query;
      const items = division
        ? stmts.getManufacturerSystemsByDivision.all(division)
        : stmts.getManufacturerSystems.all();
      res.json({ systems: items, count: items.length });
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  // GET /api/materials/systems/:id — single system
  router.get('/api/materials/systems/:id', requireAuth, (req, res) => {
    try {
      const sys = stmts.getManufacturerSystemById.get(parseInt(req.params.id));
      if (!sys) return res.status(404).json({ error: 'System not found' });
      res.json({ system: sys });
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  // POST /api/materials/systems — add new system
  router.post('/api/materials/systems', requireAuth, (req, res) => {
    const { system_name, division, manufacturer, has_system_submittal, system_document_id, notes } = req.body;
    if (!system_name || !division || !manufacturer) {
      return res.status(400).json({ error: 'system_name, division, manufacturer required' });
    }
    try {
      const result = stmts.insertManufacturerSystem.run({
        system_name, division, manufacturer,
        has_system_submittal: has_system_submittal ? 1 : 0,
        system_document_id: system_document_id || null,
        active: 1, notes: notes || null,
      });
      res.json({ ok: true, id: result.lastInsertRowid });
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  // PATCH /api/materials/systems/:id — edit system
  router.patch('/api/materials/systems/:id', requireAuth, (req, res) => {
    const id = parseInt(req.params.id);
    try {
      const existing = stmts.getManufacturerSystemById.get(id);
      if (!existing) return res.status(404).json({ error: 'System not found' });
      const updated = {
        id,
        system_name: req.body.system_name !== undefined ? req.body.system_name : existing.system_name,
        division: req.body.division !== undefined ? req.body.division : existing.division,
        manufacturer: req.body.manufacturer !== undefined ? req.body.manufacturer : existing.manufacturer,
        has_system_submittal: req.body.has_system_submittal !== undefined ? (req.body.has_system_submittal ? 1 : 0) : existing.has_system_submittal,
        system_document_id: req.body.system_document_id !== undefined ? req.body.system_document_id : existing.system_document_id,
        active: req.body.active !== undefined ? (req.body.active ? 1 : 0) : existing.active,
        notes: req.body.notes !== undefined ? req.body.notes : existing.notes,
      };
      stmts.updateManufacturerSystem.run(updated);
      res.json({ ok: true, system: stmts.getManufacturerSystemById.get(id) });
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  // DELETE /api/materials/systems/:id — soft delete
  router.delete('/api/materials/systems/:id', requireAuth, (req, res) => {
    try {
      stmts.deleteManufacturerSystem.run(parseInt(req.params.id));
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  // ═══════════════════════════════════════════════════════════
  // MANUFACTURER SYSTEM ITEMS — CRUD (Pipeline Spec A5)
  // ═══════════════════════════════════════════════════════════

  // GET /api/materials/systems/:id/items — items in a system
  router.get('/api/materials/systems/:id/items', requireAuth, (req, res) => {
    try {
      const items = stmts.getSystemItems.all(parseInt(req.params.id));
      res.json({ items, count: items.length });
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  // GET /api/materials/catalog/:id/systems — which systems a catalog item belongs to
  router.get('/api/materials/catalog/:id/systems', requireAuth, (req, res) => {
    try {
      const items = stmts.getSystemItemByCatalogId.all(parseInt(req.params.id));
      res.json({ systems: items, count: items.length });
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  // POST /api/materials/system-items — add catalog item to a system
  router.post('/api/materials/system-items', requireAuth, (req, res) => {
    const { system_id, catalog_id, manufacturer_product_name, manufacturer_sku } = req.body;
    if (!system_id || !catalog_id) {
      return res.status(400).json({ error: 'system_id and catalog_id required' });
    }
    try {
      const result = stmts.insertSystemItem.run({
        system_id: parseInt(system_id),
        catalog_id: parseInt(catalog_id),
        manufacturer_product_name: manufacturer_product_name || null,
        manufacturer_sku: manufacturer_sku || null,
      });
      // Sync manufacturer_system on catalog item
      const sys = stmts.getManufacturerSystemById.get(parseInt(system_id));
      if (sys) {
        db.prepare('UPDATE material_catalog SET manufacturer_system=?, submittal_name=? WHERE id=?')
          .run(sys.system_name, manufacturer_product_name || null, parseInt(catalog_id));
      }
      res.json({ ok: true, id: result.lastInsertRowid });
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  // PATCH /api/materials/system-items/:id — update item mapping
  router.patch('/api/materials/system-items/:id', requireAuth, (req, res) => {
    const id = parseInt(req.params.id);
    try {
      const existing = stmts.getSystemItemById.get(id);
      if (!existing) return res.status(404).json({ error: 'System item not found' });
      stmts.updateSystemItem.run({
        id,
        manufacturer_product_name: req.body.manufacturer_product_name !== undefined ? req.body.manufacturer_product_name : existing.manufacturer_product_name,
        manufacturer_sku: req.body.manufacturer_sku !== undefined ? req.body.manufacturer_sku : existing.manufacturer_sku,
      });
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  // DELETE /api/materials/system-items/:id — hard delete
  router.delete('/api/materials/system-items/:id', requireAuth, (req, res) => {
    try {
      const item = stmts.getSystemItemById.get(parseInt(req.params.id));
      stmts.deleteSystemItem.run(parseInt(req.params.id));
      // Clear manufacturer_system on catalog item if no other system mappings remain
      if (item) {
        const remaining = stmts.getSystemItemByCatalogId.all(item.catalog_id);
        if (remaining.length === 0) {
          db.prepare('UPDATE material_catalog SET manufacturer_system=NULL, submittal_name=NULL WHERE id=?').run(item.catalog_id);
        }
      }
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  // ═══════════════════════════════════════════════════════════
  // ALIAS SEARCH
  // ═══════════════════════════════════════════════════════════

  // GET /api/materials/aliases?q=rollershield — search aliases, return canonical match
  router.get('/api/materials/aliases', requireAuth, (req, res) => {
    const { q, division } = req.query;
    if (!q) return res.status(400).json({ error: 'q parameter required' });
    try {
      const like = '%' + q + '%';
      let results = stmts.searchMaterialAlias.all(like);
      if (division) results = results.filter(r => r.division === division || !r.division);

      // For each alias match, look up the canonical catalog item
      const enriched = results.map(alias => {
        const catalogItem = stmts.getMaterialCatalogByName.get(alias.canonical_name, alias.division);
        return { ...alias, catalog_item: catalogItem || null };
      });
      res.json({ results: enriched, count: enriched.length });
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  // GET /api/materials/resolve?name=RS SM WRB&division=EIFS — resolve a name to canonical
  router.get('/api/materials/resolve', requireAuth, (req, res) => {
    const { name, division } = req.query;
    if (!name) return res.status(400).json({ error: 'name parameter required' });
    try {
      // 1. Try exact match in catalog
      if (division) {
        const exact = stmts.getMaterialCatalogByName.get(name, division);
        if (exact) return res.json({ match: 'exact', item: exact });
      }

      // 2. Try alias lookup
      const alias = stmts.getAliasByExact.get(name, division || '');
      if (alias) {
        const catalogItem = stmts.getMaterialCatalogByName.get(alias.canonical_name, alias.division || division);
        if (catalogItem) return res.json({ match: 'alias', item: catalogItem, alias: alias.alias });
      }

      // 3. Try fuzzy search in catalog
      const like = '%' + name + '%';
      const fuzzy = stmts.searchMaterialCatalog.all(like, like, like, like);
      const divFiltered = division ? fuzzy.filter(i => i.division === division) : fuzzy;
      if (divFiltered.length > 0) return res.json({ match: 'fuzzy', item: divFiltered[0], candidates: divFiltered.length });

      res.json({ match: 'none', item: null });
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  // ═══════════════════════════════════════════════════════════
  // SEED FROM XLSX — Upload Material Mapping Framework
  // ═══════════════════════════════════════════════════════════

  // POST /api/materials/seed — parse uploaded xlsx
  // Query param ?mode=replace (default) clears catalog first
  // Query param ?mode=merge adds/updates without clearing existing items
  router.post('/api/materials/seed', requireAuth, upload.single('file'), (req, res) => {
    try {
      let buf;
      if (req.file) {
        buf = req.file.buffer;
      } else if (req.body.file_data) {
        buf = Buffer.from(req.body.file_data, 'base64');
      } else {
        return res.status(400).json({ error: 'File required (multipart or base64 file_data)' });
      }

      const mode = (req.query.mode || req.body.mode || 'replace').toLowerCase();
      const wb = XLSX.read(buf, { type: 'buffer', cellDates: true });
      let catalogCount = 0, aliasCount = 0, updatedCount = 0;

      // Upsert by canonical_name + division (for merge mode)
      const upsertCatalog = db.prepare(`INSERT INTO material_catalog
        (canonical_name, plexxis_item_code, expense_type, cost_code, uom, cost_uom, division, category, item_dimension, aliases, active, notes, default_unit_cost, sort_order, pushed_to_plexxis, default_vendor, default_vendor_code, manufacturer_system, submittal_name, submittal_type, needs_submittal, default_manufacturer, updated_at)
        VALUES (@canonical_name, @plexxis_item_code, @expense_type, @cost_code, @uom, @cost_uom, @division, @category, @item_dimension, @aliases, @active, @notes, @default_unit_cost, @sort_order, 0, @default_vendor, @default_vendor_code, @manufacturer_system, @submittal_name, @submittal_type, @needs_submittal, @default_manufacturer, datetime('now'))
        ON CONFLICT(canonical_name, plexxis_item_code) DO UPDATE SET
          expense_type=excluded.expense_type, cost_code=excluded.cost_code,
          uom=excluded.uom, cost_uom=excluded.cost_uom, division=excluded.division,
          category=excluded.category, item_dimension=excluded.item_dimension,
          aliases=excluded.aliases, active=excluded.active, notes=excluded.notes,
          default_unit_cost=excluded.default_unit_cost,
          default_vendor=COALESCE(excluded.default_vendor, material_catalog.default_vendor),
          default_vendor_code=COALESCE(excluded.default_vendor_code, material_catalog.default_vendor_code),
          manufacturer_system=COALESCE(excluded.manufacturer_system, material_catalog.manufacturer_system),
          default_manufacturer=COALESCE(excluded.default_manufacturer, material_catalog.default_manufacturer),
          submittal_name=COALESCE(excluded.submittal_name, material_catalog.submittal_name),
          submittal_type=COALESCE(excluded.submittal_type, material_catalog.submittal_type),
          needs_submittal=excluded.needs_submittal,
          updated_at=datetime('now')`);

      // Parse MASTER MAP sheet
      // Column layout: A=Name, B=Plexxis Code, C=Expense Type, D=Cost Code,
      //   E=UOM, F=Cost UOM, G=Division, H=Category, I=Dimension, J=Aliases,
      //   K=Active, L=Notes, M=Default Vendor, N=Default Manufacturer
      const masterSheet = wb.Sheets['MASTER MAP'] || wb.Sheets['Master Map'] || wb.Sheets['MasterMap'];
      if (masterSheet) {
        const rows = XLSX.utils.sheet_to_json(masterSheet, { header: 1, defval: null });

        if (mode === 'replace') {
          stmts.clearMaterialCatalog.run();
        }

        let sort = 0;
        // Find existing max sort_order for merge mode
        if (mode === 'merge') {
          try { sort = db.prepare('SELECT MAX(sort_order) as mx FROM material_catalog').get().mx || 0; } catch(e) {}
        }

        for (let i = 4; i < rows.length; i++) {
          const row = rows[i];
          if (!row || !row[0]) continue;
          const name = String(row[0] || '').trim();
          if (!name || /^\s/.test(row[0]) || /^Division/i.test(name) || /^Canonical/i.test(name)) continue;

          const expense = String(row[2] || 'M').trim().charAt(0).toUpperCase();
          const costCode = String(row[3] || '').trim();
          const division = String(row[6] || '').trim();
          if (!costCode || !division) continue;

          const params = {
            canonical_name: name,
            plexxis_item_code: row[1] ? String(row[1]).trim() : null,
            expense_type: expense,
            cost_code: costCode,
            uom: row[4] ? String(row[4]).trim() : 'EA',
            cost_uom: row[5] ? String(row[5]).trim() : null,
            division: division,
            category: row[7] ? String(row[7]).trim() : null,
            item_dimension: row[8] ? String(row[8]).trim() : null,
            aliases: row[9] ? String(row[9]).trim() : null,
            active: row[10] != null ? (row[10] ? 1 : 0) : 1,
            notes: row[11] ? String(row[11]).trim() : null,
            default_unit_cost: row[12] != null && !isNaN(Number(row[12])) ? Number(row[12]) : null,
            default_vendor: row[13] ? String(row[13]).trim() : null,
            default_vendor_code: row[14] ? String(row[14]).trim() : null,
            default_manufacturer: row[15] ? String(row[15]).trim() : null,
            manufacturer_system: row[16] ? String(row[16]).trim() : null,
            submittal_name: row[17] ? String(row[17]).trim() : null,
            submittal_type: row[18] ? String(row[18]).trim() : null,
            needs_submittal: row[19] != null ? (row[19] ? 1 : 0) : 1,
            sort_order: sort++,
          };

          if (mode === 'merge') {
            try { const r = upsertCatalog.run(params); if (r.changes > 0) updatedCount++; } catch(e) {}
          } else {
            stmts.insertMaterialCatalog.run(params);
          }
          catalogCount++;
        }
      }

      // Parse ALIAS LOOKUP sheet
      const aliasSheet = wb.Sheets['ALIAS LOOKUP'] || wb.Sheets['Alias Lookup'] || wb.Sheets['AliasLookup'];
      if (aliasSheet) {
        const rows = XLSX.utils.sheet_to_json(aliasSheet, { header: 1, defval: null });
        if (mode === 'replace') stmts.clearMaterialAliases.run();

        for (let i = 3; i < rows.length; i++) {
          const row = rows[i];
          if (!row || !row[0]) continue;
          const alias = String(row[0] || '').trim();
          const canonical = String(row[1] || '').trim();
          if (!alias || !canonical || /^\s/.test(row[0]) || /^Alias/i.test(alias)) continue;

          stmts.insertMaterialAlias.run({
            alias: alias,
            canonical_name: canonical,
            plexxis_item_code: row[2] ? String(row[2]).trim() : null,
            division: row[3] ? String(row[3]).trim() : null,
            cost_code: row[4] ? String(row[4]).trim() : null,
          });
          aliasCount++;
        }
      }

      res.json({ ok: true, mode: mode, catalog_count: catalogCount, updated_count: updatedCount, alias_count: aliasCount,
        sheets_found: { master_map: !!masterSheet, alias_lookup: !!aliasSheet } });
    } catch (err) {
      console.error('Material seed error:', err);
      res.status(500).json({ error: safeError(err) });
    }
  });

  // ═══════════════════════════════════════════════════════════
  // PUSH TO PLEXXIS — Create items in Plexxis inventory
  // ═══════════════════════════════════════════════════════════

  // POST /api/materials/push-to-plexxis — push all active unpushed items
  // Body: { item_ids?: number[], dry_run?: boolean }
  // dry_run=true returns what WOULD be pushed without actually calling Plexxis
  router.post('/api/materials/push-to-plexxis', requireAuth, async (req, res) => {
    const { item_ids, dry_run } = req.body;

    try {
      let items;
      if (item_ids && Array.isArray(item_ids) && item_ids.length > 0) {
        items = item_ids.map(id => stmts.getMaterialCatalogById.get(id)).filter(Boolean);
      } else {
        items = stmts.getUnpushedMaterials.all();
      }

      if (items.length === 0) return res.json({ ok: true, pushed: 0, failed: 0, message: 'No items to push' });

      // Dry run: show what would be pushed without calling Plexxis
      if (dry_run) {
        const preview = items.map(item => ({
          id: item.id,
          canonical_name: item.canonical_name,
          plexxis_item_code: item.plexxis_item_code,
          expense_type: item.expense_type,
          cost_code: item.cost_code,
          uom: item.uom,
          item_dimension: item.item_dimension,
          division: item.division,
          default_vendor: item.default_vendor,
          default_vendor_code: item.default_vendor_code,
          manufacturer_system: item.manufacturer_system,
          submittal_name: item.submittal_name,
          needs_submittal: item.needs_submittal,
          has_code: !!item.plexxis_item_code,
        }));
        const withCode = preview.filter(p => p.has_code);
        const withoutCode = preview.filter(p => !p.has_code);
        const byDivision = {};
        preview.forEach(p => { byDivision[p.division] = (byDivision[p.division] || 0) + 1; });
        return res.json({
          ok: true, dry_run: true, total: items.length,
          ready_to_push: withCode.length, missing_code: withoutCode.length,
          by_division: byDivision,
          items: preview,
        });
      }

      const plexxis = getPlexxis();
      if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });

      let pushed = 0, failed = 0;
      const errors = [];

      for (const item of items) {
        if (!item.plexxis_item_code) {
          errors.push({ id: item.id, name: item.canonical_name, error: 'No Plexxis item code' });
          failed++;
          continue;
        }

        try {
          // Create item in Plexxis
          const itemResp = await plexxis.itemsUpsert({
            data: [{
              code: item.plexxis_item_code,
              description: item.canonical_name,
              type_code: 'MAT',
              main_uom: item.uom || 'EA',
              is_active: true,
            }]
          });

          if (!plexxis.isUpsertSuccess(itemResp)) {
            const errMsg = plexxis.extractUpsertError(itemResp);
            // "already exists" is success
            if (!/already\s*exist/i.test(errMsg)) {
              errors.push({ id: item.id, name: item.canonical_name, error: errMsg });
              failed++;
              continue;
            }
          }

          // Create dimension if we have one
          if (item.item_dimension) {
            try {
              await plexxis.itemDimensionsUpsert({
                data: [{
                  item_code: item.plexxis_item_code,
                  code: item.item_dimension,
                  dimension: item.item_dimension,
                  dimension_uom: item.uom || 'EA',
                }]
              });
            } catch (dimErr) {
              // Non-fatal — item was created, dimension failed
              console.warn('[Materials] Dimension upsert warning for', item.plexxis_item_code, ':', dimErr.message);
            }
          }

          stmts.markMaterialPushed.run(item.id);
          pushed++;
        } catch (pushErr) {
          errors.push({ id: item.id, name: item.canonical_name, error: pushErr.message });
          failed++;
        }
      }

      res.json({ ok: true, pushed, failed, total: items.length, errors: errors.slice(0, 20) });
    } catch (err) {
      console.error('Material push error:', err);
      res.status(500).json({ error: safeError(err) });
    }
  });

  // GET /api/materials/stats — catalog statistics
  router.get('/api/materials/stats', requireAuth, (req, res) => {
    try {
      const total = db.prepare('SELECT COUNT(*) as c FROM material_catalog WHERE active = 1').get().c;
      const pushed = db.prepare('SELECT COUNT(*) as c FROM material_catalog WHERE active = 1 AND pushed_to_plexxis = 1').get().c;
      const byDivision = db.prepare('SELECT division, COUNT(*) as count FROM material_catalog WHERE active = 1 GROUP BY division ORDER BY division').all();
      const byType = db.prepare('SELECT expense_type, COUNT(*) as count FROM material_catalog WHERE active = 1 GROUP BY expense_type').all();
      const aliasCount = db.prepare('SELECT COUNT(*) as c FROM material_aliases').get().c;
      res.json({ total, pushed, unpushed: total - pushed, alias_count: aliasCount, by_division: byDivision, by_type: byType });
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  // ═══════════════════════════════════════════════════════════
  // DOCUMENT LIBRARY — Upload, Browse, Search (Pipeline Spec B1-B5)
  // ═══════════════════════════════════════════════════════════

  // GET /api/documents/library — browse/search documents
  // Query params: ?manufacturer=Masterwall&division=EIFS&type=spec_sheet&q=search
  router.get('/api/documents/library', requireAuth, (req, res) => {
    try {
      const { manufacturer, division, type, q } = req.query;
      let docs;
      if (q) {
        const like = '%' + q + '%';
        docs = stmts.searchDocuments.all(like, like, like, like, like);
      } else if (manufacturer) {
        docs = stmts.getDocumentsByManufacturer.all(manufacturer);
      } else if (division) {
        docs = stmts.getDocumentsByDivision.all(division);
      } else if (type) {
        docs = stmts.getDocumentsByType.all(type);
      } else {
        docs = stmts.getDocuments.all();
      }
      // Apply additional filters if combined
      if (q && manufacturer) docs = docs.filter(d => d.manufacturer === manufacturer);
      if (q && division) docs = docs.filter(d => d.division === division);
      const manufacturers = [...new Set(docs.map(d => d.manufacturer).filter(Boolean))].sort();
      const divisions = [...new Set(docs.map(d => d.division).filter(Boolean))].sort();
      res.json({ documents: docs, count: docs.length, manufacturers, divisions });
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  // GET /api/documents/library/:id — document metadata
  router.get('/api/documents/library/:id', requireAuth, (req, res) => {
    try {
      const doc = stmts.getDocumentMeta.get(parseInt(req.params.id));
      if (!doc) return res.status(404).json({ error: 'Document not found' });
      res.json({ document: doc });
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  // GET /api/documents/library/:id/download — download PDF file
  router.get('/api/documents/library/:id/download', requireAuth, (req, res) => {
    try {
      const doc = stmts.getDocumentById.get(parseInt(req.params.id));
      if (!doc || !doc.file_data) return res.status(404).json({ error: 'Document not found' });
      res.setHeader('Content-Type', doc.mime_type || 'application/pdf');
      res.setHeader('Content-Disposition', 'inline; filename="' + (doc.file_name || 'document.pdf') + '"');
      res.setHeader('Content-Length', doc.file_data.length);
      res.send(doc.file_data);
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  // POST /api/documents/library — upload new document (admin)
  router.post('/api/documents/library', requireAuth, upload.single('file'), (req, res) => {
    try {
      let fileData, fileName, fileSize, mimeType;
      if (req.file) {
        fileData = req.file.buffer;
        fileName = req.file.originalname;
        fileSize = req.file.size;
        mimeType = req.file.mimetype;
      } else if (req.body.file_data) {
        fileData = Buffer.from(req.body.file_data, 'base64');
        fileName = req.body.file_name || 'document.pdf';
        fileSize = fileData.length;
        mimeType = req.body.mime_type || 'application/pdf';
      } else {
        return res.status(400).json({ error: 'File required (multipart or base64 file_data)' });
      }

      const { title, manufacturer, product_name, document_type, division, tags } = req.body;
      if (!title) return res.status(400).json({ error: 'title required' });

      const result = stmts.insertDocument.run({
        title, manufacturer: manufacturer || null, product_name: product_name || null,
        document_type: document_type || 'spec_sheet', division: division || null,
        file_data: fileData, file_name: fileName, file_size: fileSize,
        mime_type: mimeType, tags: tags || null,
        uploaded_by: req.user ? req.user.display_name || req.user.username : 'admin',
      });
      res.json({ ok: true, id: result.lastInsertRowid });
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  // PATCH /api/documents/library/:id — update metadata/tags
  router.patch('/api/documents/library/:id', requireAuth, (req, res) => {
    const id = parseInt(req.params.id);
    try {
      const existing = stmts.getDocumentMeta.get(id);
      if (!existing) return res.status(404).json({ error: 'Document not found' });
      stmts.updateDocumentMeta.run({
        id,
        title: req.body.title !== undefined ? req.body.title : existing.title,
        manufacturer: req.body.manufacturer !== undefined ? req.body.manufacturer : existing.manufacturer,
        product_name: req.body.product_name !== undefined ? req.body.product_name : existing.product_name,
        document_type: req.body.document_type !== undefined ? req.body.document_type : existing.document_type,
        division: req.body.division !== undefined ? req.body.division : existing.division,
        tags: req.body.tags !== undefined ? req.body.tags : existing.tags,
      });
      res.json({ ok: true, document: stmts.getDocumentMeta.get(id) });
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  // DELETE /api/documents/library/:id — soft delete
  router.delete('/api/documents/library/:id', requireAuth, (req, res) => {
    try {
      stmts.deleteDocument.run(parseInt(req.params.id));
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  // ═══════════════════════════════════════════════════════════
  // ═══════════════════════════════════════════════════════════
  // SUBMITTAL ELIGIBLE ITEMS — for a job's budget
  // ═══════════════════════════════════════════════════════════

  // GET /api/jobs/:jobId/submittal-items — budget items that need submittals
  router.get('/api/jobs/:jobId/submittal-items', requireAuth, (req, res) => {
    try {
      const jobId = parseInt(req.params.jobId);
      // Get worksheet items and join with catalog to check needs_submittal
      const items = db.prepare(`
        SELECT w.id, w.description, w.plexxis_item_code, w.cost_code, w.expense_type, w.qty, w.unit, w.extended_cost,
               mc.id as catalog_id, mc.canonical_name, mc.division, mc.category, mc.needs_submittal,
               mc.manufacturer_system, mc.default_vendor, mc.submittal_name
        FROM job_worksheet_items w
        LEFT JOIN material_catalog mc ON w.plexxis_item_code = mc.plexxis_item_code AND mc.active = 1
        WHERE w.job_id = ?
        ORDER BY mc.division, mc.sort_order, w.description
      `).all(jobId);

      const eligible = items.filter(i => i.needs_submittal === 1);
      const divisions = [...new Set(eligible.map(i => i.division).filter(Boolean))].sort();

      res.json({ items: eligible, all_items: items.length, eligible_count: eligible.length, divisions });
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  // ═══════════════════════════════════════════════════════════
  // JOB MANUFACTURER SYSTEMS — Pipeline Spec C2
  // PM selects which system to use per division per job
  // ═══════════════════════════════════════════════════════════

  // GET /api/jobs/:jobId/systems — systems selected for a job
  router.get('/api/jobs/:jobId/systems', requireAuth, (req, res) => {
    try {
      const systems = stmts.getJobSystems.all(parseInt(req.params.jobId));
      res.json({ systems, count: systems.length });
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  // POST /api/jobs/:jobId/systems — select a system for a division
  router.post('/api/jobs/:jobId/systems', requireAuth, (req, res) => {
    const jobId = parseInt(req.params.jobId);
    const { division, system_id } = req.body;
    if (!division || !system_id) return res.status(400).json({ error: 'division and system_id required' });
    try {
      // Remove existing selection for this division (one system per division per job)
      stmts.deleteJobSystemByJobDiv.run(jobId, division);
      stmts.insertJobSystem.run({
        job_id: jobId, division, system_id: parseInt(system_id),
        selected_by: req.user ? req.user.display_name || req.user.username : 'admin',
      });
      const updated = stmts.getJobSystems.all(jobId);
      res.json({ ok: true, systems: updated });
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  // DELETE /api/jobs/:jobId/systems/:division — remove system selection
  router.delete('/api/jobs/:jobId/systems/:division', requireAuth, (req, res) => {
    try {
      stmts.deleteJobSystemByJobDiv.run(parseInt(req.params.jobId), req.params.division);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  // ═══════════════════════════════════════════════════════════
  // ═══════════════════════════════════════════════════════════
  // NOTIFICATIONS — AP Bridge + general
  // ═══════════════════════════════════════════════════════════

  router.get('/api/notifications', requireAuth, (req, res) => {
    try {
      const userId = req.user ? req.user.username || req.user.display_name : 'all';
      const notifications = stmts.getNotificationsForUser.all(userId);
      const unread = stmts.getUnreadCount.get(userId).c;
      res.json({ notifications, unread });
    } catch (err) { res.status(500).json({ error: safeError(err) }); }
  });

  router.patch('/api/notifications/:id/read', requireAuth, (req, res) => {
    try { stmts.markNotificationRead.run(parseInt(req.params.id)); res.json({ ok: true }); }
    catch (err) { res.status(500).json({ error: safeError(err) }); }
  });

  router.patch('/api/notifications/:id/action', requireAuth, (req, res) => {
    try { stmts.markNotificationActioned.run(parseInt(req.params.id)); res.json({ ok: true }); }
    catch (err) { res.status(500).json({ error: safeError(err) }); }
  });

  // POST /api/invoices/:invoiceId/approve — PM approves matched invoice
  router.post('/api/invoices/:invoiceId/approve', requireAuth, (req, res) => {
    try {
      const invoiceId = parseInt(req.params.invoiceId);
      db.prepare("UPDATE vendor_invoices SET pm_approved = 1, pm_approved_by = ?, pm_approved_at = datetime('now') WHERE id = ?")
        .run(req.user ? req.user.display_name || req.user.username : 'admin', invoiceId);
      // Mark any related notifications as actioned
      db.prepare("UPDATE notifications SET actioned = 1 WHERE reference_id = ? AND reference_type = 'invoice'")
        .run(invoiceId);
      res.json({ ok: true });
    } catch (err) { res.status(500).json({ error: safeError(err) }); }
  });

  // POST /api/invoices/:invoiceId/dispute — PM disputes matched invoice
  router.post('/api/invoices/:invoiceId/dispute', requireAuth, (req, res) => {
    try {
      const invoiceId = parseInt(req.params.invoiceId);
      const { notes } = req.body;
      db.prepare("UPDATE vendor_invoices SET pm_approved = 0, pm_dispute_notes = ?, pm_approved_by = ?, pm_approved_at = datetime('now') WHERE id = ?")
        .run(notes || '', req.user ? req.user.display_name || req.user.username : 'admin', invoiceId);
      db.prepare("UPDATE notifications SET actioned = 1 WHERE reference_id = ? AND reference_type = 'invoice'")
        .run(invoiceId);
      res.json({ ok: true });
    } catch (err) { res.status(500).json({ error: safeError(err) }); }
  });

  // ═══════════════════════════════════════════════════════════
  // MANUFACTURERS — CRUD (Billing-Driven Procurement)
  // ═══════════════════════════════════════════════════════════

  router.get('/api/manufacturers', requireAuth, (req, res) => {
    try {
      res.json({ manufacturers: stmts.getManufacturers.all() });
    } catch (err) { res.status(500).json({ error: safeError(err) }); }
  });

  router.get('/api/manufacturers/:id', requireAuth, (req, res) => {
    try {
      const mfr = stmts.getManufacturerById.get(parseInt(req.params.id));
      if (!mfr) return res.status(404).json({ error: 'Manufacturer not found' });
      res.json({ manufacturer: mfr });
    } catch (err) { res.status(500).json({ error: safeError(err) }); }
  });

  router.post('/api/manufacturers', requireAuth, (req, res) => {
    const { name, contact_name, contact_email, contact_phone, lead_time_days, ships_to_sky, payment_terms, notes } = req.body;
    if (!name) return res.status(400).json({ error: 'name required' });
    try {
      const result = stmts.insertManufacturer.run({
        name, contact_name: contact_name || null, contact_email: contact_email || null,
        contact_phone: contact_phone || null, lead_time_days: lead_time_days || 7,
        ships_to_sky: ships_to_sky != null ? (ships_to_sky ? 1 : 0) : 1,
        payment_terms: payment_terms || null, notes: notes || null, active: 1,
      });
      res.json({ ok: true, id: result.lastInsertRowid });
    } catch (err) { res.status(500).json({ error: safeError(err) }); }
  });

  router.patch('/api/manufacturers/:id', requireAuth, (req, res) => {
    const id = parseInt(req.params.id);
    try {
      const existing = stmts.getManufacturerById.get(id);
      if (!existing) return res.status(404).json({ error: 'Manufacturer not found' });
      stmts.updateManufacturer.run({
        id, name: req.body.name !== undefined ? req.body.name : existing.name,
        contact_name: req.body.contact_name !== undefined ? req.body.contact_name : existing.contact_name,
        contact_email: req.body.contact_email !== undefined ? req.body.contact_email : existing.contact_email,
        contact_phone: req.body.contact_phone !== undefined ? req.body.contact_phone : existing.contact_phone,
        lead_time_days: req.body.lead_time_days !== undefined ? req.body.lead_time_days : existing.lead_time_days,
        ships_to_sky: req.body.ships_to_sky !== undefined ? (req.body.ships_to_sky ? 1 : 0) : existing.ships_to_sky,
        payment_terms: req.body.payment_terms !== undefined ? req.body.payment_terms : existing.payment_terms,
        notes: req.body.notes !== undefined ? req.body.notes : existing.notes,
        active: req.body.active !== undefined ? (req.body.active ? 1 : 0) : existing.active,
      });
      res.json({ ok: true, manufacturer: stmts.getManufacturerById.get(id) });
    } catch (err) { res.status(500).json({ error: safeError(err) }); }
  });

  router.delete('/api/manufacturers/:id', requireAuth, (req, res) => {
    try { stmts.deleteManufacturer.run(parseInt(req.params.id)); res.json({ ok: true }); }
    catch (err) { res.status(500).json({ error: safeError(err) }); }
  });

  // DISPATCH ALIAS RESOLVER — Pipeline Spec C9
  // Resolves canonical name to manufacturer alias for doc search
  // ═══════════════════════════════════════════════════════════

  // GET /api/materials/resolve-alias?catalog_id=1&job_id=5
  // Returns the manufacturer product name if a system is selected for this job+division
  // Otherwise returns the catalog submittal_name or canonical_name
  router.get('/api/materials/resolve-alias', requireAuth, (req, res) => {
    try {
      const { catalog_id, job_id } = req.query;
      if (!catalog_id) return res.status(400).json({ error: 'catalog_id required' });

      const catItem = stmts.getMaterialCatalogById.get(parseInt(catalog_id));
      if (!catItem) return res.status(404).json({ error: 'Catalog item not found' });

      let resolvedName = catItem.canonical_name;
      let source = 'canonical';

      // If job_id provided, check if a system is selected for this item's division
      if (job_id) {
        const jobSys = stmts.getJobSystemByDivision.get(parseInt(job_id), catItem.division);
        if (jobSys) {
          // Look up the manufacturer product name from system_items
          const sysItems = db.prepare(
            'SELECT manufacturer_product_name FROM manufacturer_system_items WHERE system_id=? AND catalog_id=?'
          ).get(jobSys.system_id, catItem.id);
          if (sysItems && sysItems.manufacturer_product_name) {
            resolvedName = sysItems.manufacturer_product_name;
            source = 'system_item';
          } else {
            // Fall back to catalog submittal_name
            if (catItem.submittal_name) {
              resolvedName = catItem.submittal_name;
              source = 'submittal_name';
            }
          }
        }
      }

      // If no system match, try catalog's submittal_name
      if (source === 'canonical' && catItem.submittal_name) {
        resolvedName = catItem.submittal_name;
        source = 'submittal_name';
      }

      res.json({
        catalog_id: catItem.id,
        canonical_name: catItem.canonical_name,
        resolved_name: resolvedName,
        source,
        division: catItem.division,
        manufacturer_system: catItem.manufacturer_system,
      });
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  // GET /api/materials/resolve-aliases?job_id=5&division=EIFS
  // Bulk resolve all items in a division for a job
  router.get('/api/materials/resolve-aliases', requireAuth, (req, res) => {
    try {
      const { job_id, division } = req.query;
      if (!job_id || !division) return res.status(400).json({ error: 'job_id and division required' });

      const items = db.prepare(
        'SELECT id, canonical_name, submittal_name, division FROM material_catalog WHERE division=? AND active=1 AND needs_submittal=1 ORDER BY sort_order'
      ).all(division);

      const jobSys = stmts.getJobSystemByDivision.get(parseInt(job_id), division);
      const sysItemMap = {};
      if (jobSys) {
        const sysItems = db.prepare('SELECT catalog_id, manufacturer_product_name FROM manufacturer_system_items WHERE system_id=?').all(jobSys.system_id);
        sysItems.forEach(si => { sysItemMap[si.catalog_id] = si.manufacturer_product_name; });
      }

      const resolved = items.map(item => {
        let name = item.canonical_name;
        let source = 'canonical';
        if (sysItemMap[item.id]) { name = sysItemMap[item.id]; source = 'system_item'; }
        else if (item.submittal_name) { name = item.submittal_name; source = 'submittal_name'; }
        return { catalog_id: item.id, canonical_name: item.canonical_name, resolved_name: name, source };
      });

      res.json({
        job_id: parseInt(job_id), division,
        system: jobSys ? jobSys.system_name : null,
        items: resolved, count: resolved.length,
      });
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  // ═══════════════════════════════════════════════════════════
  // ASSEMBLE PDF — Pipeline Spec C7
  // Cover sheet (generated via pdfkit) + spec docs (merged via pdf-lib)
  // ═══════════════════════════════════════════════════════════

  // GET /api/submittal-packages/:id/pdf — download assembled PDF
  router.get('/api/submittal-packages/:id/pdf', requireAuth, async (req, res) => {
    const pkgId = parseInt(req.params.id);
    try {
      const pkg = stmts.getSubmittalById.get(pkgId);
      if (!pkg) return res.status(404).json({ error: 'Package not found' });

      let cs = {};
      try { cs = JSON.parse(pkg.cover_sheet_data) || {}; } catch(e) {}

      // Step 1: Generate cover sheet PDF with pdfkit
      const coverPdfBuffer = await new Promise((resolve, reject) => {
        const doc = new PDFDocument({ size: 'LETTER', margin: 50 });
        const chunks = [];
        doc.on('data', c => chunks.push(c));
        doc.on('end', () => resolve(Buffer.concat(chunks)));
        doc.on('error', reject);

        // Header
        doc.fontSize(22).font('Helvetica-Bold').fillColor('#003366').text('JRE', 50, 50);
        doc.fontSize(10).font('Helvetica').fillColor('#666').text('Exterior Wall Systems, Inc.', 50, 75);
        doc.fontSize(9).fillColor('#555').text(cs.address || 'PO Box 2979', 400, 50, { align: 'right' });
        doc.text(cs.city_state_zip || 'Chesterfield, VA 23832', { align: 'right' });
        doc.text('Phone: ' + (cs.phone || '(804) 794-6502'), { align: 'right' });
        doc.text('Fax: ' + (cs.fax || '(804) 794-6584'), { align: 'right' });
        doc.text(cs.website || 'www.jre-inc.com', { align: 'right' });

        // Line
        doc.moveTo(50, 105).lineTo(562, 105).strokeColor('#003366').lineWidth(2).stroke();

        // Submittal Transmittal
        let y = 125;
        doc.fontSize(14).font('Helvetica-Bold').fillColor('#003366').text('Submittal Transmittal', 50, y);
        y += 30;

        function field(label, value, yPos) {
          doc.fontSize(10).font('Helvetica-Bold').fillColor('#003366').text(label, 50, yPos);
          doc.font('Helvetica').fillColor('#333').text(value || '', 190, yPos);
          return yPos + 18;
        }

        y = field('Submittal #:', cs.submittal_number, y);
        y = field('Date:', cs.date || new Date().toISOString().split('T')[0], y);
        y = field('Job #:', cs.job_number, y);
        y = field('Job Name:', cs.job_name, y);

        y += 10;
        doc.fontSize(12).font('Helvetica-Bold').fillColor('#003366').text('To', 50, y);
        y += 20;
        y = field('Name:', cs.to_name, y);
        y = field('Company:', cs.to_company, y);
        if (cs.to_email) y = field('Email:', cs.to_email, y);

        y += 10;
        doc.fontSize(12).font('Helvetica-Bold').fillColor('#003366').text('From', 50, y);
        y += 20;
        y = field('Name:', cs.from_name, y);
        y = field('Title:', cs.from_title || 'Project Manager', y);

        y += 10;
        doc.fontSize(12).font('Helvetica-Bold').fillColor('#003366').text('Submittal Details', 50, y);
        y += 20;
        y = field('Reason:', cs.reason || 'For Review', y);
        y = field('Delivery:', cs.delivery_method || 'E-mail', y);
        y = field('Spec Section:', cs.spec_section, y);
        y = field('Subject:', cs.subject, y);
        if (cs.system_name) y = field('System:', cs.system_name, y);
        y = field('Type:', (cs.submittal_type || '').charAt(0).toUpperCase() + (cs.submittal_type || '').slice(1), y);

        // Approval box
        y += 20;
        doc.rect(150, y, 262, 50).strokeColor('#003366').lineWidth(2).stroke();
        doc.fontSize(10).font('Helvetica-Bold').fillColor('#003366').text('APPROVAL STATUS', 150, y + 10, { width: 262, align: 'center' });
        doc.fontSize(16).text(cs.approval_status || 'For Your Approval', 150, y + 28, { width: 262, align: 'center' });

        // Footer
        doc.fontSize(8).font('Helvetica').fillColor('#999').text(
          (cs.company || 'JRE Exterior Wall Systems, Inc.') + ' | ' + (cs.address || '') + ', ' + (cs.city_state_zip || '') + ' | ' + (cs.phone || ''),
          50, 720, { align: 'center', width: 512 }
        );

        doc.end();
      });

      // Step 2: Merge cover sheet with linked document library PDFs
      const items = stmts.getSubmittalItems.all(pkgId);
      const docIds = [...new Set(items.map(i => i.document_library_id).filter(Boolean))];

      const merged = await PDFLib.create();

      // Add cover sheet
      const coverDoc = await PDFLib.load(coverPdfBuffer);
      const coverPages = await merged.copyPages(coverDoc, coverDoc.getPageIndices());
      coverPages.forEach(p => merged.addPage(p));

      // Add spec docs
      for (const docId of docIds) {
        const libDoc = stmts.getDocumentById.get(docId);
        if (libDoc && libDoc.file_data && libDoc.mime_type === 'application/pdf') {
          try {
            const specDoc = await PDFLib.load(libDoc.file_data);
            const specPages = await merged.copyPages(specDoc, specDoc.getPageIndices());
            specPages.forEach(p => merged.addPage(p));
          } catch (mergeErr) {
            console.warn('[Submittal PDF] Could not merge doc', docId, ':', mergeErr.message);
          }
        }
      }

      const pdfBytes = await merged.save();

      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', 'inline; filename="' + (pkg.submittal_number || 'submittal') + '.pdf"');
      res.setHeader('Content-Length', pdfBytes.length);
      res.send(Buffer.from(pdfBytes));
    } catch (err) {
      console.error('[Submittal PDF] Error:', err);
      res.status(500).json({ error: safeError(err) });
    }
  });

  // ═══════════════════════════════════════════════════════════
  // GENERATE SUBMITTAL — Pipeline Spec C5 (system) + C6 (individual)
  // Auto-links documents from library to package items
  // ═══════════════════════════════════════════════════════════

  // POST /api/submittal-packages/:id/auto-link-docs — match docs to items
  router.post('/api/submittal-packages/:id/auto-link-docs', requireAuth, (req, res) => {
    const pkgId = parseInt(req.params.id);
    try {
      const pkg = stmts.getSubmittalById.get(pkgId);
      if (!pkg) return res.status(404).json({ error: 'Package not found' });

      const items = stmts.getSubmittalItems.all(pkgId);
      const allDocs = stmts.getDocuments.all();
      let linked = 0;

      if (pkg.submittal_type === 'system' && pkg.system_id) {
        // System submittal: find the system guide/spec PDF for this manufacturer
        const sys = stmts.getManufacturerSystemById.get(pkg.system_id);
        if (sys) {
          const systemDoc = allDocs.find(d =>
            d.manufacturer && d.manufacturer.toLowerCase() === sys.manufacturer.toLowerCase() &&
            (d.document_type === 'system_guide' || d.document_type === 'spec_sheet')
          );
          if (systemDoc) {
            // Link the system doc to all items (or first item as the system doc)
            if (items.length > 0 && !items[0].document_library_id) {
              db.prepare('UPDATE submittal_package_items SET document_library_id=? WHERE id=?').run(systemDoc.id, items[0].id);
              linked++;
            }
          }
        }
      } else {
        // Individual submittal: match docs per item by manufacturer/product name
        for (const item of items) {
          if (item.document_library_id) continue; // Already linked

          // Try to find a matching doc by product name, canonical name, or tags
          const name = (item.description || item.canonical_name || '').toLowerCase();
          const matchDoc = allDocs.find(d => {
            if (!d.manufacturer && !d.product_name && !d.tags) return false;
            const prodMatch = d.product_name && name.indexOf(d.product_name.toLowerCase()) >= 0;
            const tagMatch = d.tags && d.tags.split(',').some(t => name.indexOf(t.trim().toLowerCase()) >= 0);
            const mfrMatch = d.manufacturer && name.indexOf(d.manufacturer.toLowerCase()) >= 0;
            return prodMatch || tagMatch || mfrMatch;
          });

          if (matchDoc) {
            db.prepare('UPDATE submittal_package_items SET document_library_id=? WHERE id=?').run(matchDoc.id, item.id);
            linked++;
          }
        }
      }

      // Reload items with linked docs
      const updatedItems = stmts.getSubmittalItems.all(pkgId);
      const withDocs = updatedItems.filter(i => i.document_library_id);
      const withoutDocs = updatedItems.filter(i => !i.document_library_id);

      res.json({
        ok: true, linked, total: items.length,
        with_docs: withDocs.length, without_docs: withoutDocs.length,
        items: updatedItems,
      });
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  // ═══════════════════════════════════════════════════════════
  // COVER SHEET GENERATOR — Pipeline Spec C4
  // ═══════════════════════════════════════════════════════════

  // POST /api/submittal-packages/:id/cover-sheet — generate cover sheet data
  router.post('/api/submittal-packages/:id/cover-sheet', requireAuth, (req, res) => {
    const id = parseInt(req.params.id);
    try {
      const pkg = stmts.getSubmittalById.get(id);
      if (!pkg) return res.status(404).json({ error: 'Package not found' });
      const job = stmts.getJobById.get(pkg.job_id);
      if (!job) return res.status(404).json({ error: 'Job not found' });

      // Get GC contact
      const contacts = stmts.getContactsByJob.all(pkg.job_id);
      const gc = contacts.find(c => c.role === 'gc' || c.role === 'general_contractor') || contacts[0] || {};

      // Spec section mapping
      const specMap = {
        'EIFS': { section: '07 20 00', subject: 'EIFS Materials' },
        'STONE': { section: '04 72 00', subject: 'Cast Stone / Manufactured Stone Veneer' },
        'MASONRY': { section: '04 20 00', subject: 'Unit Masonry' },
        'STUCCO': { section: '09 24 00', subject: 'Portland Cement Plastering' },
        'SEALANT': { section: '07 92 00', subject: 'Joint Sealants' },
        'WRB': { section: '07 26 00', subject: 'Vapor Retarders / Air Barriers' },
        'SIDING': { section: '07 46 00', subject: 'Fiber Cement Siding' },
      };

      // Parse existing cover_sheet_data if any
      let existing = {};
      try { existing = JSON.parse(pkg.cover_sheet_data) || {}; } catch(e) {}

      const division = existing.division || pkg.spec_section || '';
      const divKey = division.replace(/[^A-Z]/g, '').toUpperCase();
      const spec = specMap[divKey] || specMap[division] || { section: pkg.spec_section || '', subject: pkg.title };

      // Override with request body if provided
      const overrides = req.body || {};

      const coverSheet = {
        // JRE Company Info
        company: 'JRE Exterior Wall Systems, Inc.',
        address: 'PO Box 2979',
        city_state_zip: 'Chesterfield, VA 23832',
        phone: '(804) 794-6502',
        fax: '(804) 794-6584',
        website: 'www.jre-inc.com',

        // Submittal Info
        submittal_number: pkg.submittal_number || '',
        date: new Date().toISOString().split('T')[0],
        job_number: job.job_number || '',
        job_name: job.name || '',

        // To (GC)
        to_name: overrides.to_name || gc.name || '',
        to_company: overrides.to_company || gc.company || '',
        to_address: overrides.to_address || '',
        to_email: overrides.to_email || gc.email || '',

        // From
        from_name: overrides.from_name || job.pm || 'Brian Burnette',
        from_title: 'Project Manager',

        // Submittal Details
        reason: 'For Review',
        approval_status: 'For Your Approval',
        delivery_method: 'E-mail',
        spec_section: overrides.spec_section || spec.section,
        subject: overrides.subject || spec.subject,

        // System info
        system_name: existing.system || null,
        submittal_type: pkg.submittal_type || 'individual',
      };

      // Save cover sheet data back to package
      stmts.updateSubmittalCoverSheet.run(JSON.stringify(coverSheet), id);

      res.json({ ok: true, cover_sheet: coverSheet });
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  // GET /api/submittal-packages/:id/cover-sheet — get cover sheet HTML preview
  router.get('/api/submittal-packages/:id/cover-sheet', requireAuth, (req, res) => {
    const id = parseInt(req.params.id);
    try {
      const pkg = stmts.getSubmittalById.get(id);
      if (!pkg) return res.status(404).json({ error: 'Package not found' });

      let cs = {};
      try { cs = JSON.parse(pkg.cover_sheet_data) || {}; } catch(e) {}

      if (!cs.submittal_number) {
        return res.status(400).json({ error: 'Cover sheet not generated yet. POST first.' });
      }

      const html = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Submittal ${cs.submittal_number}</title>
<style>
  body{font-family:'Segoe UI',Arial,sans-serif;margin:0;padding:40px;color:#222;max-width:800px;margin:0 auto}
  .header{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:3px solid #003366;padding-bottom:16px;margin-bottom:24px}
  .logo-block{font-size:22px;font-weight:700;color:#003366;letter-spacing:1px}
  .logo-block .sub{font-size:11px;color:#666;font-weight:400;letter-spacing:0}
  .company-info{text-align:right;font-size:11px;color:#555;line-height:1.6}
  .field-grid{display:grid;grid-template-columns:140px 1fr;gap:4px 12px;font-size:13px;line-height:1.8}
  .field-label{font-weight:600;color:#003366}
  .field-value{color:#333}
  .section{margin-bottom:20px}
  .section-title{font-size:14px;font-weight:700;color:#003366;border-bottom:1px solid #ccc;padding-bottom:4px;margin-bottom:8px}
  .approval-box{border:2px solid #003366;padding:12px 16px;margin-top:24px;text-align:center}
  .approval-box .label{font-size:12px;color:#003366;font-weight:600;text-transform:uppercase;letter-spacing:1px}
  .approval-box .status{font-size:18px;font-weight:700;color:#003366;margin-top:4px}
  .footer{margin-top:32px;padding-top:12px;border-top:1px solid #ddd;font-size:10px;color:#999;text-align:center}
</style></head><body>
  <div class="header">
    <div class="logo-block">JRE<div class="sub">Exterior Wall Systems, Inc.</div></div>
    <div class="company-info">${cs.address||''}<br>${cs.city_state_zip||''}<br>Phone: ${cs.phone||''}<br>Fax: ${cs.fax||''}<br>${cs.website||''}</div>
  </div>

  <div class="section">
    <div class="section-title">Submittal Transmittal</div>
    <div class="field-grid">
      <span class="field-label">Submittal #:</span><span class="field-value">${cs.submittal_number||''}</span>
      <span class="field-label">Date:</span><span class="field-value">${cs.date||''}</span>
      <span class="field-label">Job #:</span><span class="field-value">${cs.job_number||''}</span>
      <span class="field-label">Job Name:</span><span class="field-value">${cs.job_name||''}</span>
    </div>
  </div>

  <div class="section">
    <div class="section-title">To</div>
    <div class="field-grid">
      <span class="field-label">Name:</span><span class="field-value">${cs.to_name||''}</span>
      <span class="field-label">Company:</span><span class="field-value">${cs.to_company||''}</span>
      ${cs.to_address?'<span class="field-label">Address:</span><span class="field-value">'+cs.to_address+'</span>':''}
      ${cs.to_email?'<span class="field-label">Email:</span><span class="field-value">'+cs.to_email+'</span>':''}
    </div>
  </div>

  <div class="section">
    <div class="section-title">From</div>
    <div class="field-grid">
      <span class="field-label">Name:</span><span class="field-value">${cs.from_name||''}</span>
      <span class="field-label">Title:</span><span class="field-value">${cs.from_title||''}</span>
    </div>
  </div>

  <div class="section">
    <div class="section-title">Submittal Details</div>
    <div class="field-grid">
      <span class="field-label">Reason:</span><span class="field-value">${cs.reason||''}</span>
      <span class="field-label">Delivery Method:</span><span class="field-value">${cs.delivery_method||''}</span>
      <span class="field-label">Spec Section:</span><span class="field-value">${cs.spec_section||''}</span>
      <span class="field-label">Subject:</span><span class="field-value">${cs.subject||''}</span>
      ${cs.system_name?'<span class="field-label">System:</span><span class="field-value">'+cs.system_name+'</span>':''}
      <span class="field-label">Type:</span><span class="field-value">${(cs.submittal_type||'').charAt(0).toUpperCase()+(cs.submittal_type||'').slice(1)}</span>
    </div>
  </div>

  <div class="approval-box">
    <div class="label">Approval Status</div>
    <div class="status">${cs.approval_status||'For Your Approval'}</div>
  </div>

  <div class="footer">${cs.company||''} &middot; ${cs.address||''}, ${cs.city_state_zip||''} &middot; ${cs.phone||''}</div>
</body></html>`;

      if (req.query.format === 'json') {
        return res.json({ cover_sheet: cs });
      }
      res.setHeader('Content-Type', 'text/html');
      res.send(html);
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  // ═══════════════════════════════════════════════════════════
  // SUBMITTAL PACKAGES — Pipeline Spec C1
  // ═══════════════════════════════════════════════════════════

  // GET /api/submittal-packages/:jobId — list packages for a job
  router.get('/api/submittal-packages/:jobId', requireAuth, (req, res) => {
    try {
      const packages = stmts.getSubmittalsByJob.all(parseInt(req.params.jobId));
      res.json({ packages, count: packages.length });
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  // GET /api/submittal-packages/detail/:id — single package with items
  router.get('/api/submittal-packages/detail/:id', requireAuth, (req, res) => {
    try {
      const pkg = stmts.getSubmittalById.get(parseInt(req.params.id));
      if (!pkg) return res.status(404).json({ error: 'Package not found' });
      const items = stmts.getSubmittalItems.all(pkg.id);
      try { pkg.cover_sheet_data = JSON.parse(pkg.cover_sheet_data); } catch(e) { /* leave as string */ }
      res.json({ package: pkg, items });
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  // POST /api/submittal-packages — create new package
  router.post('/api/submittal-packages', requireAuth, (req, res) => {
    const { job_id, spec_section, title, submittal_type, system_id, submitted_to, cover_sheet_data, items } = req.body;
    if (!job_id || !title) return res.status(400).json({ error: 'job_id and title required' });
    try {
      const nextNum = stmts.getNextSubmittalNumber.get(parseInt(job_id)).next_num;
      const submittal_number = 'SU-' + job_id + '-' + String(nextNum).padStart(5, '0');

      const result = stmts.insertSubmittal.run({
        job_id: parseInt(job_id), submittal_number, spec_section: spec_section || null,
        title, submittal_type: submittal_type || 'individual',
        system_id: system_id || null, status: 'draft', submitted_to: submitted_to || null,
        cover_sheet_data: cover_sheet_data ? JSON.stringify(cover_sheet_data) : null,
        created_by: req.user ? req.user.display_name || req.user.username : 'admin',
      });
      const pkgId = result.lastInsertRowid;

      // Insert items if provided
      if (items && Array.isArray(items)) {
        items.forEach(function(item, idx) {
          stmts.insertSubmittalItem.run({
            package_id: pkgId, catalog_id: item.catalog_id || null,
            description: item.description || null,
            document_library_id: item.document_library_id || null,
            sort_order: idx,
          });
        });
      }

      res.json({ ok: true, id: pkgId, submittal_number });
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  // PATCH /api/submittal-packages/:id/status — update status
  router.patch('/api/submittal-packages/:id/status', requireAuth, (req, res) => {
    const id = parseInt(req.params.id);
    try {
      const existing = stmts.getSubmittalById.get(id);
      if (!existing) return res.status(404).json({ error: 'Package not found' });
      stmts.updateSubmittalStatus.run({
        id,
        status: req.body.status || existing.status,
        submitted_at: req.body.submitted_at || existing.submitted_at,
        responded_at: req.body.responded_at || existing.responded_at,
        response_notes: req.body.response_notes || existing.response_notes,
      });
      // Also update submitted_to if provided
      if (req.body.submitted_to) {
        db.prepare('UPDATE submittal_packages SET submitted_to=? WHERE id=?').run(req.body.submitted_to, id);
      }
      res.json({ ok: true, package: stmts.getSubmittalById.get(id) });
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  // DELETE /api/submittal-packages/:id — delete package and items
  router.delete('/api/submittal-packages/:id', requireAuth, (req, res) => {
    try {
      const id = parseInt(req.params.id);
      stmts.deleteSubmittalItemsByPackage.run(id);
      stmts.deleteSubmittal.run(id);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  return router;
};
