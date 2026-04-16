const express = require('express');
const router = express.Router();

module.exports = function ({ db, stmts, safeError, requireAuth, requireAdmin, getPlexxis }) {

  // ═══════════════════════════════════════════════════════════
  // SKY LOGISTICS COMMAND CENTER — Cross-Job Dashboard
  // ═══════════════════════════════════════════════════════════

  router.get('/api/sky/dashboard', requireAuth, (req, res) => {
    try {
      // 1. Pending POs — approved POs across all jobs, grouped by manufacturer
      // Manufacturer comes from PO items' resolved_manufacturer, or the job's division mapped to a manufacturer
      var pendingPOs = db.prepare(`
        SELECT tpo.id as po_id, tpo.job_id, tpo.vendor_name, tpo.manufacturer, tpo.total, tpo.status,
               tpo.target_delivery_date, j.name as job_name, j.job_number, j.division,
               COUNT(tpi.id) as item_count,
               GROUP_CONCAT(DISTINCT tpi.resolved_manufacturer) as item_manufacturers,
               GROUP_CONCAT(DISTINCT tpi.cost_code) as item_cost_codes,
               GROUP_CONCAT(tpi.description, '||') as item_descriptions
        FROM temp_purchase_orders tpo
        JOIN jobs j ON tpo.job_id = j.id
        LEFT JOIN temp_po_items tpi ON tpi.temp_po_id = tpo.id
        WHERE tpo.status IN ('approved','sent')
          AND j.status IN ('active','pending')
          AND (tpo.sky_status IS NULL OR tpo.sky_status = 'needs_order')
        GROUP BY tpo.id
        ORDER BY j.name
      `).all();

      // Division-to-manufacturer fallback mapping
      var divMfrMap = {
        'EIFS': 'Masterwall', 'Stucco': 'Masterwall', 'EIFS/Stucco': 'Masterwall',
        'Stone': 'Provia', 'Manufactured Stone Veneer': 'Provia', 'Natural Stone Veneer': 'Provia',
        'Siding': 'Nichiha', 'Siding & Trim': 'Nichiha',
        'Masonry': 'Boral', 'Unit Masonry': 'Boral',
        'Sheet Metal': 'Metal Alliance', 'Sheet Metal Flashing': 'Metal Alliance',
        'Joint Sealants': 'Pecora', 'Sealant': 'Pecora', 'Sealants': 'Pecora',
      };

      // Cost-code prefix to manufacturer — fallback when division doesn't match
      var costCodeMfrMap = {
        '07.20': 'Masterwall',  // EIFS
        '09.24': 'Masterwall',  // Stucco
        '04.72': 'Provia',      // Stone veneer
        '04.20': 'Boral',       // Masonry
        '07.46': 'Nichiha',     // Siding
        '07.92': 'Pecora',      // Sealants
        '07.26': 'DuPont',      // WRB
        '07.62': 'Metal Alliance', // Sheet metal
      };

      var byManufacturer = {};
      for (var po of pendingPOs) {
        // Determine manufacturer: PO header > PO items > division mapping > cost code > vendor
        var mfr = po.manufacturer;
        if (!mfr && po.item_manufacturers) {
          var mfrList = po.item_manufacturers.split(',').filter(function(m) { return m && m !== 'null' && m !== ''; });
          if (mfrList.length > 0) mfr = mfrList[0];
        }
        if (!mfr && po.division) mfr = divMfrMap[po.division] || null;
        // Cost code fallback — check the first cost code from PO items
        if (!mfr && po.item_cost_codes) {
          var codes = po.item_cost_codes.split(',').filter(function(c) { return c && c !== 'null'; });
          for (var ci = 0; ci < codes.length && !mfr; ci++) {
            var prefix = (codes[ci] || '').substring(0, 5);
            if (costCodeMfrMap[prefix]) mfr = costCodeMfrMap[prefix];
          }
        }
        if (!mfr) mfr = po.vendor_name || 'Unassigned';

        // Collect item descriptions for display
        var itemDescs = [];
        if (po.item_descriptions) {
          itemDescs = po.item_descriptions.split('||').filter(function(d) { return d && d !== 'null'; }).slice(0, 8);
        }

        if (!byManufacturer[mfr]) byManufacturer[mfr] = { manufacturer: mfr, jobs: [], total_amount: 0, total_items: 0 };
        byManufacturer[mfr].jobs.push({
          po_id: po.po_id, job_id: po.job_id, job_name: po.job_name, job_number: po.job_number,
          total: po.total, item_count: po.item_count, target_delivery_date: po.target_delivery_date,
          items_preview: itemDescs,
        });
        byManufacturer[mfr].total_amount += (po.total || 0);
        byManufacturer[mfr].total_items += (po.item_count || 0);
      }

      // 2. Sky Inventory Summary by zone
      var inventorySummary = [];
      try { inventorySummary = stmts.getSkyInventorySummary.all(); } catch (e) { /* empty */ }

      // Also get sky_zones for capacity info
      var zones = [];
      try { zones = stmts.getSkyZones.all(); } catch (e) { /* empty */ }

      var zoneSummary = zones.map(function(z) {
        var inv = inventorySummary.find(function(i) { return i.sky_zone === z.zone_code; });
        return {
          zone_code: z.zone_code, zone_name: z.zone_name, default_division: z.default_division,
          max_capacity_sqft: z.max_capacity_sqft,
          current_utilization_pct: z.current_utilization_pct,
          item_count: inv ? inv.item_count : 0,
          total_qty: inv ? inv.total_qty : 0,
          zone_value: inv ? Math.round(inv.zone_value || 0) : 0,
        };
      });

      // 3. Incoming — Sky truck orders in transit + job POs Sky has ordered
      var incoming = [];
      try {
        // Job POs marked as 'ordered' by Sky (waiting for manufacturer shipment)
        var orderedJobPOs = db.prepare(`
          SELECT tpo.id, tpo.vendor_name as manufacturer_name, tpo.total as total_amount,
                 tpo.sky_ordered_at as order_date, tpo.target_delivery_date as estimated_delivery_date,
                 'job_po' as source, j.name as job_name, j.job_number,
                 COUNT(tpi.id) as item_count, 1 as job_count
          FROM temp_purchase_orders tpo
          JOIN jobs j ON tpo.job_id = j.id
          LEFT JOIN temp_po_items tpi ON tpi.temp_po_id = tpo.id
          WHERE tpo.sky_status = 'ordered' AND j.status IN ('active','pending')
          GROUP BY tpo.id
        `).all();
        incoming = orderedJobPOs;

        var skyTruckPOs = db.prepare(`
          SELECT spo.*, 'sky_truck' as source, COUNT(spoi.id) as item_count,
                 COUNT(DISTINCT spoi.job_id) as job_count
          FROM sky_purchase_orders spo
          LEFT JOIN sky_purchase_order_items spoi ON spoi.sky_po_id = spo.id
          WHERE spo.status IN ('released','in_transit')
          GROUP BY spo.id
          ORDER BY spo.estimated_delivery_date ASC
        `).all();
        incoming = incoming.concat(skyTruckPOs);
      } catch (e) { /* empty */ }

      // 4. Outbound — Delivery requests
      var outbound = [];
      try { outbound = stmts.getAllPendingDeliveryRequests.all(); } catch (e) { /* empty */ }

      // Enrich outbound with items
      for (var dr of outbound) {
        try { dr.items = stmts.getDeliveryRequestItems.all(dr.id); } catch (e) { dr.items = []; }
      }

      // 5. Totals
      var totalInventoryValue = zoneSummary.reduce(function(s, z) { return s + z.zone_value; }, 0);
      var totalCapacityPct = zones.length > 0 ? Math.round(zoneSummary.reduce(function(s, z) { return s + z.current_utilization_pct; }, 0) / zones.length) : 0;

      res.json({
        pending_orders: Object.values(byManufacturer),
        pending_order_count: pendingPOs.length,
        inventory: zoneSummary,
        total_inventory_value: totalInventoryValue,
        total_capacity_pct: totalCapacityPct,
        incoming: incoming,
        outbound: outbound,
      });
    } catch (e) {
      console.error('[Sky Dashboard] Error:', e.message);
      res.status(500).json({ error: safeError(e, 'Failed to load Sky dashboard') });
    }
  });

  // ═══════════════════════════════════════════════════════════
  // BUILD TRUCK ORDER — Combine multiple job POs into one manufacturer order
  // ═══════════════════════════════════════════════════════════

  router.post('/api/sky/build-order', requireAuth, (req, res) => {
    try {
      var b = req.body;
      if (!b.manufacturer_name) return res.status(400).json({ error: 'manufacturer_name required' });
      if (!b.items || b.items.length === 0) return res.status(400).json({ error: 'items required' });

      // Look up manufacturer for lead time
      var mfr = stmts.getManufacturerByName.get(b.manufacturer_name);
      var leadDays = mfr ? mfr.lead_time_days : 7;

      var totalAmount = b.items.reduce(function(s, i) { return s + ((i.qty || 0) * (i.unit_cost || 0)); }, 0);
      var estDelivery = new Date();
      estDelivery.setDate(estDelivery.getDate() + leadDays);

      var result = stmts.insertSkyPO.run({
        manufacturer_id: mfr ? mfr.id : null,
        manufacturer_name: b.manufacturer_name,
        order_date: new Date().toISOString().split('T')[0],
        estimated_delivery_date: estDelivery.toISOString().split('T')[0],
        freight_cost: b.freight_cost || null,
        freight_method: b.freight_method || null,
        total_amount: totalAmount,
        status: 'draft',
        released_by: null,
        notes: b.notes || null,
      });

      var skyPoId = result.lastInsertRowid;

      for (var item of b.items) {
        stmts.insertSkyPOItem.run({
          sky_po_id: skyPoId,
          job_po_id: item.job_po_id || null,
          job_po_item_id: item.job_po_item_id || null,
          job_id: item.job_id || null,
          job_number: item.job_number || null,
          catalog_id: item.catalog_id || null,
          description: item.description || '',
          specs_notes: item.specs_notes || null,
          qty: item.qty || 0,
          unit: item.unit || 'EA',
          unit_cost: item.unit_cost || 0,
          extended: (item.qty || 0) * (item.unit_cost || 0),
          sky_zone: item.sky_zone || null,
          status: 'pending',
        });
      }

      var skyPO = stmts.getSkyPOById.get(skyPoId);
      skyPO.items = stmts.getSkyPOItems.all(skyPoId);
      res.json(skyPO);
    } catch (e) {
      console.error('[Sky Build Order] Error:', e.message);
      res.status(500).json({ error: safeError(e) });
    }
  });

  // ═══════════════════════════════════════════════════════════
  // RELEASE ORDER — Send Sky PO to manufacturer
  // ═══════════════════════════════════════════════════════════

  router.post('/api/sky/orders/:id/release', requireAuth, (req, res) => {
    try {
      var skyPO = stmts.getSkyPOById.get(parseInt(req.params.id));
      if (!skyPO) return res.status(404).json({ error: 'Sky PO not found' });
      if (skyPO.status !== 'draft') return res.status(400).json({ error: 'Can only release draft orders' });

      // Calculate estimated delivery from manufacturer lead time
      var mfr = stmts.getManufacturerByName.get(skyPO.manufacturer_name);
      var leadDays = mfr ? mfr.lead_time_days : 7;
      var estDelivery = new Date();
      estDelivery.setDate(estDelivery.getDate() + leadDays);

      db.prepare("UPDATE sky_purchase_orders SET status='released', released_by=?, released_at=datetime('now'), estimated_delivery_date=?, updated_at=datetime('now') WHERE id=?")
        .run(req.user.display_name, estDelivery.toISOString().split('T')[0], skyPO.id);

      // Create notification
      var items = stmts.getSkyPOItems.all(skyPO.id);
      var jobCount = new Set(items.map(function(i) { return i.job_id; }).filter(Boolean)).size;
      stmts.insertNotification.run({
        user_id: 'all', type: 'sky_order_released',
        title: skyPO.manufacturer_name + ' order released',
        message: skyPO.manufacturer_name + ' order released — ETA ' + estDelivery.toISOString().split('T')[0] + ' — ' + jobCount + ' job(s) — $' + Math.round(skyPO.total_amount || 0).toLocaleString(),
        job_id: null, reference_id: skyPO.id, reference_type: 'sky_po'
      });

      var updated = stmts.getSkyPOById.get(skyPO.id);
      updated.items = stmts.getSkyPOItems.all(skyPO.id);
      res.json(updated);
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  // ═══════════════════════════════════════════════════════════
  // SKY PURCHASE ORDER CRUD
  // ═══════════════════════════════════════════════════════════

  router.get('/api/sky/orders', requireAuth, (req, res) => {
    try {
      var status = req.query.status;
      var orders = status ? stmts.getSkyPOsByStatus.all(status) : stmts.getAllSkyPOs.all();
      for (var o of orders) {
        o.items = stmts.getSkyPOItems.all(o.id);
      }
      res.json(orders);
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  router.get('/api/sky/orders/:id', requireAuth, (req, res) => {
    try {
      var order = stmts.getSkyPOById.get(parseInt(req.params.id));
      if (!order) return res.status(404).json({ error: 'Sky PO not found' });
      order.items = stmts.getSkyPOItems.all(order.id);
      res.json(order);
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  router.patch('/api/sky/orders/:id', requireAuth, (req, res) => {
    try {
      var order = stmts.getSkyPOById.get(parseInt(req.params.id));
      if (!order) return res.status(404).json({ error: 'Sky PO not found' });
      var b = req.body;
      var fields = ['manufacturer_name', 'estimated_delivery_date', 'freight_cost', 'freight_method', 'total_amount', 'notes', 'status'];
      var sets = [];
      var vals = [];
      for (var f of fields) {
        if (b[f] !== undefined) {
          sets.push(f + ' = ?');
          vals.push(b[f]);
        }
      }
      if (sets.length > 0) {
        vals.push(order.id);
        db.prepare("UPDATE sky_purchase_orders SET " + sets.join(', ') + ", updated_at = datetime('now') WHERE id = ?").run.apply(null, vals);
      }
      var updated = stmts.getSkyPOById.get(order.id);
      updated.items = stmts.getSkyPOItems.all(order.id);
      res.json(updated);
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  router.delete('/api/sky/orders/:id', requireAuth, (req, res) => {
    try {
      var order = stmts.getSkyPOById.get(parseInt(req.params.id));
      if (!order) return res.status(404).json({ error: 'Sky PO not found' });
      if (order.status !== 'draft') return res.status(400).json({ error: 'Can only delete draft orders' });
      db.prepare('DELETE FROM sky_purchase_order_items WHERE sky_po_id = ?').run(order.id);
      db.prepare('DELETE FROM sky_purchase_orders WHERE id = ?').run(order.id);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  // ═══════════════════════════════════════════════════════════
  // SKY RECEIVING — Truck arrives at Sky
  // ═══════════════════════════════════════════════════════════

  router.post('/api/sky/orders/:id/receive', requireAuth, (req, res) => {
    try {
      var skyPO = stmts.getSkyPOById.get(parseInt(req.params.id));
      if (!skyPO) return res.status(404).json({ error: 'Sky PO not found' });

      var receivedItems = req.body.items;
      if (!receivedItems || receivedItems.length === 0) return res.status(400).json({ error: 'items required' });

      var today = new Date().toISOString().split('T')[0];
      var allReceived = true;

      for (var ri of receivedItems) {
        if (!ri.sky_po_item_id) continue;

        // Update Sky PO item
        stmts.updateSkyPOItemReceived.run({
          id: ri.sky_po_item_id,
          received_qty: ri.received_qty || 0,
          received_date: today,
          received_by: req.user.display_name,
        });

        // Get the item details for inventory
        var poItem = db.prepare('SELECT * FROM sky_purchase_order_items WHERE id = ?').get(ri.sky_po_item_id);
        if (!poItem) continue;

        if ((ri.received_qty || 0) < (poItem.qty || 0)) allReceived = false;

        // Create sky_inventory entry
        var zone = ri.sky_zone || poItem.sky_zone || 'Z5';
        stmts.insertSkyInventory.run({
          catalog_id: poItem.catalog_id || null,
          plexxis_item_code: null,
          description: poItem.description,
          job_id: poItem.job_id,
          job_number: poItem.job_number,
          sky_zone: zone,
          qty_on_hand: ri.received_qty || 0,
          qty_remaining: ri.received_qty || 0,
          received_date: today,
          sky_po_id: skyPO.id,
          unit_cost: poItem.unit_cost || 0,
          total_value: (ri.received_qty || 0) * (poItem.unit_cost || 0),
          status: 'stored',
        });

        // Notify PM
        if (poItem.job_id) {
          var job = stmts.getJobById.get(poItem.job_id);
          if (job) {
            stmts.insertNotification.run({
              user_id: (job.pm || '').toLowerCase().split(' ')[0] || 'all',
              type: 'material_received',
              title: 'Material received at Sky',
              message: (ri.received_qty || 0) + ' ' + (poItem.unit || 'EA') + ' ' + poItem.description + ' received at Sky ' + zone + ' for ' + job.name,
              job_id: poItem.job_id,
              reference_id: skyPO.id,
              reference_type: 'sky_po',
            });
          }
        }
      }

      // If all items on the PO are received, mark PO as received
      if (allReceived) {
        stmts.updateSkyPODelivered.run({
          id: skyPO.id,
          actual_delivery_date: today,
        });
      }

      var updated = stmts.getSkyPOById.get(skyPO.id);
      updated.items = stmts.getSkyPOItems.all(skyPO.id);
      res.json({ success: true, sky_po: updated });
    } catch (e) {
      console.error('[Sky Receiving] Error:', e.message);
      res.status(500).json({ error: safeError(e) });
    }
  });

  // ═══════════════════════════════════════════════════════════
  // SKY INVENTORY
  // ═══════════════════════════════════════════════════════════

  router.get('/api/sky/inventory', requireAuth, (req, res) => {
    try {
      var jobId = req.query.job_id ? parseInt(req.query.job_id) : null;
      var zone = req.query.zone || null;
      var inventory;
      if (jobId) {
        inventory = stmts.getSkyInventoryByJob.all(jobId);
      } else if (zone) {
        inventory = stmts.getSkyInventoryByZone.all(zone);
      } else {
        inventory = stmts.getAllSkyInventory.all();
      }
      res.json(inventory);
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  router.get('/api/sky/inventory/summary', requireAuth, (req, res) => {
    try {
      var summary = stmts.getSkyInventorySummary.all();
      var zones = stmts.getSkyZones.all();
      var result = zones.map(function(z) {
        var inv = summary.find(function(s) { return s.sky_zone === z.zone_code; });
        return {
          zone_code: z.zone_code, zone_name: z.zone_name,
          item_count: inv ? inv.item_count : 0,
          total_qty: inv ? inv.total_qty : 0,
          zone_value: inv ? Math.round(inv.zone_value || 0) : 0,
          utilization_pct: z.current_utilization_pct,
        };
      });
      res.json(result);
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  // ═══════════════════════════════════════════════════════════
  // SKY ZONES
  // ═══════════════════════════════════════════════════════════

  router.get('/api/sky/zones', requireAuth, (req, res) => {
    try {
      res.json(stmts.getSkyZones.all());
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  router.patch('/api/sky/zones/:code', requireAuth, (req, res) => {
    try {
      var code = req.params.code;
      var zone = stmts.getSkyZoneByCode.get(code);
      if (!zone) return res.status(404).json({ error: 'Zone not found' });
      if (req.body.current_utilization_pct !== undefined) {
        stmts.updateSkyZoneUtilization.run(req.body.current_utilization_pct, code);
      }
      var b = req.body;
      var fields = ['zone_name', 'default_division', 'max_capacity_sqft', 'location_notes'];
      var sets = [];
      var vals = [];
      for (var f of fields) {
        if (b[f] !== undefined) { sets.push(f + ' = ?'); vals.push(b[f]); }
      }
      if (sets.length > 0) {
        vals.push(zone.id);
        db.prepare('UPDATE sky_zones SET ' + sets.join(', ') + ' WHERE id = ?').run.apply(null, vals);
      }
      res.json(stmts.getSkyZoneByCode.get(code));
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  // ═══════════════════════════════════════════════════════════
  // PM DELIVERY REQUESTS
  // ═══════════════════════════════════════════════════════════

  router.post('/api/sky/delivery-requests', requireAuth, (req, res) => {
    try {
      var b = req.body;
      if (!b.job_id) return res.status(400).json({ error: 'job_id required' });
      var job = stmts.getJobById.get(b.job_id);

      var result = stmts.insertDeliveryRequest.run({
        job_id: b.job_id,
        job_number: job ? job.job_number : null,
        requested_by: req.user.display_name,
        delivery_date: b.delivery_date || null,
        delivery_method: b.delivery_method || null,
        destination: b.destination || (job ? job.location : null),
        status: 'pending',
        notes: b.notes || null,
      });

      var drId = result.lastInsertRowid;
      if (b.items && b.items.length > 0) {
        for (var item of b.items) {
          stmts.insertDeliveryRequestItem.run({
            delivery_request_id: drId,
            sky_inventory_id: item.sky_inventory_id || null,
            description: item.description || '',
            qty: item.qty || 0,
            unit: item.unit || 'EA',
          });
        }
      }

      // Notify Sky
      stmts.insertNotification.run({
        user_id: 'erin', type: 'delivery_request',
        title: 'Delivery request — ' + (job ? job.name : 'Job'),
        message: req.user.display_name + ' requested delivery to ' + (b.destination || 'job site') + ' on ' + (b.delivery_date || 'TBD'),
        job_id: b.job_id, reference_id: drId, reference_type: 'delivery_request'
      });

      var dr = stmts.getDeliveryRequestById.get(drId);
      dr.items = stmts.getDeliveryRequestItems.all(drId);
      res.json(dr);
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  router.get('/api/sky/delivery-requests', requireAuth, (req, res) => {
    try {
      var requests = stmts.getAllPendingDeliveryRequests.all();
      for (var r of requests) {
        r.items = stmts.getDeliveryRequestItems.all(r.id);
      }
      res.json(requests);
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  router.get('/api/sky/delivery-requests/job/:jobId', requireAuth, (req, res) => {
    try {
      var requests = stmts.getDeliveryRequestsByJob.all(parseInt(req.params.jobId));
      for (var r of requests) {
        r.items = stmts.getDeliveryRequestItems.all(r.id);
      }
      res.json(requests);
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  // E6: Dispatch — Sean assigns driver / Moffett
  router.patch('/api/sky/delivery-requests/:id/dispatch', requireAuth, (req, res) => {
    try {
      var dr = stmts.getDeliveryRequestById.get(parseInt(req.params.id));
      if (!dr) return res.status(404).json({ error: 'Delivery request not found' });
      stmts.updateDeliveryRequestStatus.run({
        id: dr.id, status: 'dispatched',
        assigned_driver: req.body.assigned_driver || req.user.display_name,
        dispatched_at: new Date().toISOString(),
        delivered_at: null, delivered_by: null,
      });
      res.json(stmts.getDeliveryRequestById.get(dr.id));
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  // E6: Deliver — Material arrives at job site
  router.patch('/api/sky/delivery-requests/:id/deliver', requireAuth, (req, res) => {
    try {
      var dr = stmts.getDeliveryRequestById.get(parseInt(req.params.id));
      if (!dr) return res.status(404).json({ error: 'Delivery request not found' });

      stmts.updateDeliveryRequestStatus.run({
        id: dr.id, status: 'delivered',
        assigned_driver: dr.assigned_driver,
        dispatched_at: dr.dispatched_at,
        delivered_at: new Date().toISOString(),
        delivered_by: req.user.display_name,
      });

      // Deduct from Sky inventory
      var items = stmts.getDeliveryRequestItems.all(dr.id);
      for (var item of items) {
        if (item.sky_inventory_id) {
          try {
            stmts.updateSkyInventorySignout.run({ id: item.sky_inventory_id, qty: item.qty || 0 });
          } catch (e) { console.warn('[Sky Deliver] Inventory deduct failed:', e.message); }
        }
      }

      // Notify PM
      var job = stmts.getJobById.get(dr.job_id);
      if (job) {
        stmts.insertNotification.run({
          user_id: (job.pm || '').toLowerCase().split(' ')[0] || 'all',
          type: 'material_delivered',
          title: 'Material delivered to ' + job.name,
          message: 'Delivery completed to ' + (dr.destination || 'job site') + ' via ' + (dr.delivery_method || 'truck'),
          job_id: dr.job_id, reference_id: dr.id, reference_type: 'delivery_request'
        });
      }

      res.json(stmts.getDeliveryRequestById.get(dr.id));
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  // ═══════════════════════════════════════════════════════════
  // CROSS-JOB LOGISTICS VIEW (E4)
  // ═══════════════════════════════════════════════════════════

  router.get('/api/sky/cross-job', requireAuth, (req, res) => {
    try {
      var allPOs = db.prepare(`
        SELECT tpo.id, tpo.job_id, tpo.vendor_name, tpo.manufacturer, tpo.total, tpo.status,
               tpo.target_delivery_date, tpo.delivery_method, tpo.destination,
               j.name as job_name, j.job_number
        FROM temp_purchase_orders tpo
        JOIN jobs j ON tpo.job_id = j.id
        WHERE j.status IN ('active','pending') AND tpo.status NOT IN ('cancelled','closed')
        ORDER BY tpo.target_delivery_date ASC, j.name
      `).all();

      // Group by delivery week
      var byWeek = {};
      for (var po of allPOs) {
        var weekKey = 'no_date';
        if (po.target_delivery_date) {
          var d = new Date(po.target_delivery_date);
          var dayOfWeek = d.getDay();
          var monday = new Date(d);
          monday.setDate(d.getDate() - (dayOfWeek === 0 ? 6 : dayOfWeek - 1));
          weekKey = monday.toISOString().split('T')[0];
        }
        if (!byWeek[weekKey]) byWeek[weekKey] = [];
        byWeek[weekKey].push(po);
      }

      res.json({ by_week: byWeek, total_pos: allPOs.length });
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  // ═══════════════════════════════════════════════════════════
  // MANUFACTURERS ADMIN (Fix 1)
  // ═══════════════════════════════════════════════════════════

  router.get('/api/manufacturers', requireAuth, (req, res) => {
    try {
      res.json(stmts.getManufacturers.all());
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  router.get('/api/manufacturers/:id', requireAuth, (req, res) => {
    try {
      var mfr = stmts.getManufacturerById.get(parseInt(req.params.id));
      if (!mfr) return res.status(404).json({ error: 'Manufacturer not found' });
      res.json(mfr);
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  router.post('/api/manufacturers', requireAuth, (req, res) => {
    try {
      var b = req.body;
      if (!b.name) return res.status(400).json({ error: 'Manufacturer name required' });
      var result = stmts.insertManufacturer.run({
        name: b.name,
        contact_name: b.contact_name || null,
        contact_email: b.contact_email || null,
        contact_phone: b.contact_phone || null,
        lead_time_days: b.lead_time_days || 7,
        ships_to_sky: b.ships_to_sky != null ? (b.ships_to_sky ? 1 : 0) : 1,
        payment_terms: b.payment_terms || 'Net 30',
        notes: b.notes || null,
        active: 1,
      });
      res.json(stmts.getManufacturerById.get(result.lastInsertRowid));
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  router.patch('/api/manufacturers/:id', requireAuth, (req, res) => {
    try {
      var mfr = stmts.getManufacturerById.get(parseInt(req.params.id));
      if (!mfr) return res.status(404).json({ error: 'Manufacturer not found' });
      var b = req.body;
      stmts.updateManufacturer.run({
        id: mfr.id,
        name: b.name !== undefined ? b.name : mfr.name,
        contact_name: b.contact_name !== undefined ? b.contact_name : mfr.contact_name,
        contact_email: b.contact_email !== undefined ? b.contact_email : mfr.contact_email,
        contact_phone: b.contact_phone !== undefined ? b.contact_phone : mfr.contact_phone,
        lead_time_days: b.lead_time_days !== undefined ? b.lead_time_days : mfr.lead_time_days,
        ships_to_sky: b.ships_to_sky !== undefined ? (b.ships_to_sky ? 1 : 0) : mfr.ships_to_sky,
        payment_terms: b.payment_terms !== undefined ? b.payment_terms : mfr.payment_terms,
        notes: b.notes !== undefined ? b.notes : mfr.notes,
        active: b.active !== undefined ? (b.active ? 1 : 0) : mfr.active,
      });
      res.json(stmts.getManufacturerById.get(mfr.id));
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  router.delete('/api/manufacturers/:id', requireAuth, (req, res) => {
    try {
      stmts.deleteManufacturer.run(parseInt(req.params.id));
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  // ═══════════════════════════════════════════════════════════
  // E5: SKY CAPACITY INDICATOR (placeholder)
  // ═══════════════════════════════════════════════════════════

  router.get('/api/sky/capacity', requireAuth, (req, res) => {
    try {
      // Count active POs routing through Sky
      var activePOCount = db.prepare("SELECT COUNT(*) as c FROM temp_purchase_orders WHERE status IN ('approved','sent','ordered') AND (destination IS NULL OR destination != 'job_site')").get().c;

      // Sum material value at Sky
      var inventoryValue = 0;
      try {
        var inv = db.prepare("SELECT SUM(total_value * (qty_remaining / CASE WHEN qty_on_hand > 0 THEN qty_on_hand ELSE 1 END)) as v FROM sky_inventory WHERE qty_remaining > 0").get();
        inventoryValue = inv ? Math.round(inv.v || 0) : 0;
      } catch (e) { /* empty */ }

      var zones = stmts.getSkyZones.all();
      var totalCapacity = zones.reduce(function(s, z) { return s + (z.max_capacity_sqft || 0); }, 0);
      var avgUtilization = zones.length > 0 ? Math.round(zones.reduce(function(s, z) { return s + (z.current_utilization_pct || 0); }, 0) / zones.length) : 0;

      res.json({
        active_po_count: activePOCount,
        inventory_value: inventoryValue,
        total_capacity_sqft: totalCapacity,
        avg_utilization_pct: avgUtilization,
        zones: zones,
      });
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  // ═══════════════════════════════════════════════════════════
  // E3: BILLING-DRIVEN DELIVERY WINDOW
  // ═══════════════════════════════════════════════════════════

  router.get('/api/sky/billing-window/:jobId', requireAuth, (req, res) => {
    try {
      var jobId = parseInt(req.params.jobId);
      var pos = stmts.getTempPOsByJob.all(jobId);
      var manufacturers = stmts.getManufacturers.all();
      var mfrLookup = {};
      for (var m of manufacturers) mfrLookup[m.name] = m;

      var now = new Date();
      var billingCutoff = new Date(now.getFullYear(), now.getMonth(), 20);
      if (now > billingCutoff) {
        // Past cutoff, target next month
        billingCutoff = new Date(now.getFullYear(), now.getMonth() + 1, 20);
      }

      var results = pos.map(function(po) {
        var mfrName = po.manufacturer || po.vendor_name || '';
        var mfr = mfrLookup[mfrName];
        var leadTimeDays = mfr ? mfr.lead_time_days : 7;
        var orderByDate = new Date(billingCutoff);
        orderByDate.setDate(orderByDate.getDate() - leadTimeDays);

        var canMakeIt = now <= orderByDate;
        var targetMonth = billingCutoff.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });

        var message;
        if (po.status === 'received' || po.status === 'closed') {
          message = 'Already received';
        } else if (canMakeIt) {
          message = 'Order by ' + orderByDate.toLocaleDateString('en-US') + ' to make ' + targetMonth + ' billing';
        } else {
          var nextCutoff = new Date(billingCutoff);
          nextCutoff.setMonth(nextCutoff.getMonth() + 1);
          message = 'Too late for ' + targetMonth + ' — target ' + nextCutoff.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
        }

        return {
          po_id: po.id, vendor: po.vendor_name, manufacturer: po.manufacturer,
          status: po.status, total: po.total,
          lead_time_days: leadTimeDays,
          billing_cutoff: billingCutoff.toISOString().split('T')[0],
          order_by_date: orderByDate.toISOString().split('T')[0],
          can_make_billing: canMakeIt,
          message: message,
        };
      });

      res.json({ pos: results, billing_cutoff: billingCutoff.toISOString().split('T')[0] });
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  // ═══════════════════════════════════════════════════════════
  // ADMIN: RESET SKY TEST DATA — Wipe all Sky POs, inventory, delivery requests
  // ═══════════════════════════════════════════════════════════

  router.post('/api/sky/admin/reset', requireAuth, requireAdmin, (req, res) => {
    try {
      var counts = {};
      var wipe = db.transaction(function() {
        counts.sky_po_items = db.prepare('DELETE FROM sky_purchase_order_items').run().changes;
        counts.sky_pos = db.prepare('DELETE FROM sky_purchase_orders').run().changes;
        counts.sky_inventory = db.prepare('DELETE FROM sky_inventory').run().changes;
        counts.delivery_request_items = db.prepare('DELETE FROM delivery_request_items').run().changes;
        counts.delivery_requests = db.prepare('DELETE FROM delivery_requests').run().changes;
      });
      wipe();
      console.log('[Sky Admin] Reset all Sky data:', JSON.stringify(counts));
      res.json({ ok: true, deleted: counts });
    } catch (e) {
      console.error('[Sky Admin] Reset error:', e.message);
      res.status(500).json({ error: safeError(e) });
    }
  });

  return router;
};
