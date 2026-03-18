const express = require('express');
const router = express.Router();

module.exports = function ({ db, stmts, safeError, requireAuth, requireAdmin }) {

  router.post('/api/inventory/sync', (req, res) => {
    const syncSecret = process.env.FISHBOWL_SYNC_SECRET;
    if (syncSecret && req.query.secret !== syncSecret && req.headers['x-sync-secret'] !== syncSecret) {
      return res.status(403).json({ error: 'Invalid sync secret' });
    }

    const { parts, inventory } = req.body;
    if (!parts && !inventory) return res.status(400).json({ error: 'No data to sync' });

    const logResult = stmts.createSyncLog.run('push', 'running');
    const logId = logResult.lastInsertRowid;
    let partCount = 0, invCount = 0;
    const errors = [];

    try {
      db.transaction(() => {
        if (parts && Array.isArray(parts)) {
          for (const p of parts) {
            try {
              const prefix = (p.part_number || p.num || '').split('-')[0].toUpperCase();
              const categoryMap = { ST: 'Stone', ES: 'EIFS/Stucco', CW: 'Coatings', BA: 'Beads/Accessories', MI: 'Siding/Misc', SF: 'Fasteners', JR: 'JRE Items' };
              const category = categoryMap[prefix] || 'Other';

              stmts.upsertPart.run({
                fb_part_id: p.id || p.partId || null,
                part_number: p.part_number || p.num || p.partNumber,
                description: p.description || p.desc || '',
                category,
                uom: p.uom || p.unitOfMeasure || 'EA',
                active: p.active !== false && p.activeFlag !== false ? 1 : 0,
                avg_cost: p.avg_cost || p.avgCost || 0,
                std_cost: p.std_cost || p.stdCost || 0,
                last_cost: p.last_cost || p.lastCost || 0,
                vendor: p.vendor || p.defaultVendor || null,
              });
              partCount++;
            } catch (e) {
              errors.push(`Part ${p.part_number || p.num}: ${e.message}`);
            }
          }
        }

        if (inventory && Array.isArray(inventory)) {
          stmts.clearInventory.run();
          for (const inv of inventory) {
            try {
              stmts.upsertInventory.run({
                part_number: inv.part_number || inv.partNumber || inv.num,
                location_name: inv.location || inv.locationName || 'Main',
                qty_on_hand: inv.qty_on_hand || inv.qtyOnHand || 0,
                qty_allocated: inv.qty_allocated || inv.qtyAllocated || 0,
                qty_available: inv.qty_available || inv.qtyAvailable || 0,
                qty_on_order: inv.qty_on_order || inv.qtyOnOrder || 0,
              });
              invCount++;
            } catch (e) {
              errors.push(`Inventory ${inv.part_number || inv.num}: ${e.message}`);
            }
          }
        }
      })();

      stmts.updateSyncLog.run('completed', partCount, invCount, errors.length ? errors.join('; ') : null, logId);
      console.log(`  Fishbowl sync: ${partCount} parts, ${invCount} inventory records${errors.length ? ', ' + errors.length + ' errors' : ''}`);
      res.json({ success: true, parts_synced: partCount, inventory_synced: invCount, errors: errors.length });
    } catch (err) {
      stmts.updateSyncLog.run('failed', partCount, invCount, err.message, logId);
      console.error('Sync error:', err);
      res.status(500).json({ error: 'Sync failed: ' + err.message });
    }
  });

  router.get('/api/inventory/summary', requireAuth, (req, res) => {
    try {
      const categories = stmts.getInventorySummary.all();
      const totalParts = stmts.getPartsCount.get();
      const withStock = stmts.getPartsWithStock.get();
      const lastSync = stmts.getLastSync.get();
      const pendingCounts = stmts.getPendingCounts.all();

      res.json({
        total_parts: totalParts.count,
        parts_with_stock: withStock.count,
        categories,
        last_sync: lastSync || null,
        pending_cycle_counts: pendingCounts.length,
        sync_status: lastSync ? 'connected' : 'awaiting_first_sync',
      });
    } catch (err) {
      console.error('Inventory summary error:', err);
      res.status(500).json({ error: 'Failed to load inventory summary' });
    }
  });

  router.get('/api/inventory/parts', requireAuth, (req, res) => {
    try {
      const { category, search } = req.query;
      let parts;
      if (search) {
        const term = '%' + search + '%';
        parts = stmts.searchParts.all(term, term);
      } else if (category && category !== 'All') {
        parts = stmts.getPartsByCategory.all(category);
      } else {
        parts = stmts.getAllParts.all();
      }
      res.json(parts);
    } catch (err) {
      console.error('Parts fetch error:', err);
      res.status(500).json({ error: 'Failed to load parts' });
    }
  });

  router.get('/api/inventory/parts/:partNumber', requireAuth, (req, res) => {
    try {
      const part = stmts.getPartByNumber.get(req.params.partNumber);
      if (!part) return res.status(404).json({ error: 'Part not found' });
      const inventory = stmts.getInventoryForPart.all(req.params.partNumber);
      const counts = stmts.getCountsByPart.all(req.params.partNumber);
      res.json({ ...part, inventory, count_history: counts });
    } catch (err) {
      console.error('Part detail error:', err);
      res.status(500).json({ error: 'Failed to load part detail' });
    }
  });

  router.get('/api/inventory/counts', requireAuth, (req, res) => {
    try {
      const status = req.query.status;
      const counts = status === 'pending' ? stmts.getPendingCounts.all() : stmts.getCounts.all();
      res.json(counts);
    } catch (err) {
      console.error('Counts fetch error:', err);
      res.status(500).json({ error: 'Failed to load counts' });
    }
  });

  router.post('/api/inventory/counts', requireAuth, (req, res) => {
    const { part_number, location_name, counted_qty, notes } = req.body;
    if (!part_number || counted_qty === undefined) return res.status(400).json({ error: 'Part number and counted quantity required' });
    try {
      const part = stmts.getPartByNumber.get(part_number);
      const partDesc = part ? part.description : '';
      const invRows = stmts.getInventoryForPart.all(part_number);
      const systemQty = invRows.reduce((s, r) => s + r.qty_on_hand, 0);
      const variance = counted_qty - systemQty;
      const variancePct = systemQty > 0 ? Math.round((variance / systemQty) * 100) : (counted_qty > 0 ? 100 : 0);

      const result = stmts.createCount.run({
        part_number, part_description: partDesc, location_name: location_name || 'Main',
        system_qty: systemQty, counted_qty, variance, variance_pct: variancePct,
        counted_by: req.user.id, counted_by_name: req.user.display_name || 'Unknown',
        notes: notes || null, status: 'pending',
      });

      res.json({
        id: result.lastInsertRowid, part_number, system_qty: systemQty,
        counted_qty, variance, variance_pct: variancePct, status: 'pending',
      });
    } catch (err) {
      console.error('Count create error:', err);
      res.status(500).json({ error: 'Failed to record count' });
    }
  });

  router.post('/api/inventory/counts/:id/approve', requireAuth, (req, res) => {
    const id = parseInt(req.params.id);
    if (isNaN(id)) return res.status(400).json({ error: 'Invalid count id' });
    try { stmts.updateCountStatus.run('approved', req.user.id, id); res.json({ success: true }); }
    catch (err) { res.status(500).json({ error: 'Failed to approve count' }); }
  });

  router.post('/api/inventory/counts/:id/reject', requireAuth, (req, res) => {
    const id = parseInt(req.params.id);
    if (isNaN(id)) return res.status(400).json({ error: 'Invalid count id' });
    try { stmts.updateCountStatus.run('rejected', req.user.id, id); res.json({ success: true }); }
    catch (err) { res.status(500).json({ error: 'Failed to reject count' }); }
  });

  router.get('/api/inventory/sync-status', requireAuth, (req, res) => {
    try {
      const lastSync = stmts.getLastSync.get();
      const recent = stmts.getRecentSyncs.all();
      res.json({ last_sync: lastSync || null, recent_syncs: recent });
    } catch (err) { res.status(500).json({ error: 'Failed to load sync status' }); }
  });

  router.get('/api/inventory/storage', requireAuth, (req, res) => {
    try {
      const locations = stmts.getStorageLocations.all();
      const summary = stmts.getStorageSummary.all();
      res.json({ locations, summary });
    } catch (err) { res.status(500).json({ error: 'Failed to load storage data' }); }
  });

  router.post('/api/inventory/storage', requireAuth, (req, res) => {
    const { name, description, facility, zone_type, sq_feet, covered, conditioned, max_pallets, current_utilization, notes } = req.body;
    if (!name || !facility) return res.status(400).json({ error: 'Name and facility required' });
    try {
      stmts.upsertStorageLocation.run({
        name, description: description || null, facility, zone_type: zone_type || null,
        sq_feet: sq_feet || 0, covered: covered ? 1 : 0, conditioned: conditioned ? 1 : 0,
        max_pallets: max_pallets || 0, current_utilization: current_utilization || 0, notes: notes || null,
      });
      const locations = stmts.getStorageLocations.all();
      const summary = stmts.getStorageSummary.all();
      res.json({ success: true, locations, summary });
    } catch (err) {
      console.error('Storage upsert error:', err);
      res.status(500).json({ error: 'Failed to save storage location' });
    }
  });

  router.delete('/api/inventory/storage/:id', requireAuth, requireAdmin, (req, res) => {
    const loc = stmts.getStorageById.get(req.params.id);
    if (!loc) return res.status(404).json({ error: 'Storage location not found' });
    try {
      stmts.deleteStorageLocation.run(req.params.id);
      res.json({ success: true });
    } catch (err) {
      console.error('Storage delete error:', err);
      res.status(500).json({ error: 'Failed to delete storage location' });
    }
  });

  return router;
};
