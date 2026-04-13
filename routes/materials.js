const express = require('express');
const router = express.Router();
const multer = require('multer');
const XLSX = require('xlsx');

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

  // POST /api/materials/seed — parse uploaded xlsx, overwrite catalog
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

      const wb = XLSX.read(buf, { type: 'buffer', cellDates: true });
      let catalogCount = 0, aliasCount = 0;

      // Parse MASTER MAP sheet
      const masterSheet = wb.Sheets['MASTER MAP'] || wb.Sheets['Master Map'] || wb.Sheets['MasterMap'];
      if (masterSheet) {
        const rows = XLSX.utils.sheet_to_json(masterSheet, { header: 1, defval: null });
        // Clear existing data
        stmts.clearMaterialCatalog.run();

        let sort = 0;
        for (let i = 4; i < rows.length; i++) { // rows 5+ (0-indexed: 4+)
          const row = rows[i];
          if (!row || !row[0]) continue;
          const name = String(row[0] || '').trim();
          // Skip header/divider rows
          if (!name || /^\s/.test(row[0]) || /^Division/i.test(name) || /^Canonical/i.test(name)) continue;

          const expense = String(row[2] || 'M').trim().charAt(0).toUpperCase();
          const costCode = String(row[3] || '').trim();
          const division = String(row[6] || '').trim();
          if (!costCode || !division) continue;

          stmts.insertMaterialCatalog.run({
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
            default_unit_cost: null,
            sort_order: sort++,
            pushed_to_plexxis: 0,
            default_vendor: null,
            default_vendor_code: null,
            manufacturer_system: null,
            submittal_name: null,
            submittal_type: null,
            needs_submittal: 1,
          });
          catalogCount++;
        }
      }

      // Parse ALIAS LOOKUP sheet
      const aliasSheet = wb.Sheets['ALIAS LOOKUP'] || wb.Sheets['Alias Lookup'] || wb.Sheets['AliasLookup'];
      if (aliasSheet) {
        const rows = XLSX.utils.sheet_to_json(aliasSheet, { header: 1, defval: null });
        stmts.clearMaterialAliases.run();

        for (let i = 3; i < rows.length; i++) { // rows 4+ (0-indexed: 3+)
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

      res.json({ ok: true, catalog_count: catalogCount, alias_count: aliasCount,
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
