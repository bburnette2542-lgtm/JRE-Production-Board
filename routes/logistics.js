const express = require('express');
const router = express.Router();

module.exports = function ({ db, stmts, safeError, requireAuth }) {

  // ═══════════════════════════════════════════════════════════
  // DELIVERIES — One-time and recurring weekly delivery scheduling
  // ═══════════════════════════════════════════════════════════

  router.get('/api/deliveries/:jobId', requireAuth, (req, res) => {
    try {
      res.json(stmts.getDeliveries.all(parseInt(req.params.jobId)));
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  router.get('/api/deliveries-upcoming', requireAuth, (req, res) => {
    try {
      res.json(stmts.getUpcomingDeliveries.all());
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  router.post('/api/deliveries/:jobId', requireAuth, (req, res) => {
    try {
      const jobId = parseInt(req.params.jobId);
      const { delivery_type, description, vendor, po_reference, material_items, delivery_date, delivery_time, recurrence_day, recurrence_end_date, laydown_zone, notes } = req.body;
      if (!description) return res.status(400).json({ error: 'Description required' });

      const result = stmts.insertDelivery.run({
        job_id: jobId, delivery_type: delivery_type || 'one_time', description,
        vendor: vendor || null, po_reference: po_reference || null,
        material_items: material_items ? JSON.stringify(material_items) : null,
        delivery_date: delivery_date || null, delivery_time: delivery_time || null,
        recurrence_day: recurrence_day || null, recurrence_end_date: recurrence_end_date || null,
        laydown_zone: laydown_zone || null, status: 'scheduled',
        notes: notes || null, created_by: req.user.display_name,
      });
      res.json(stmts.getDelivery.get(result.lastInsertRowid));
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  router.patch('/api/deliveries/:jobId/:id', requireAuth, (req, res) => {
    try {
      const d = stmts.getDelivery.get(parseInt(req.params.id));
      if (!d) return res.status(404).json({ error: 'Not found' });
      const b = req.body;
      stmts.updateDelivery.run({
        id: d.id,
        delivery_type: b.delivery_type || d.delivery_type,
        description: b.description !== undefined ? b.description : d.description,
        vendor: b.vendor !== undefined ? b.vendor : d.vendor,
        po_reference: b.po_reference !== undefined ? b.po_reference : d.po_reference,
        material_items: b.material_items ? JSON.stringify(b.material_items) : d.material_items,
        delivery_date: b.delivery_date !== undefined ? b.delivery_date : d.delivery_date,
        delivery_time: b.delivery_time !== undefined ? b.delivery_time : d.delivery_time,
        recurrence_day: b.recurrence_day !== undefined ? b.recurrence_day : d.recurrence_day,
        recurrence_end_date: b.recurrence_end_date !== undefined ? b.recurrence_end_date : d.recurrence_end_date,
        laydown_zone: b.laydown_zone !== undefined ? b.laydown_zone : d.laydown_zone,
        status: b.status || d.status, notes: b.notes !== undefined ? b.notes : d.notes,
      });
      res.json(stmts.getDelivery.get(d.id));
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  router.patch('/api/deliveries/:jobId/:id/status', requireAuth, (req, res) => {
    try {
      const d = stmts.getDelivery.get(parseInt(req.params.id));
      if (!d) return res.status(404).json({ error: 'Not found' });
      stmts.updateDeliveryStatus.run({
        id: d.id, status: req.body.status || d.status,
        received_by: req.body.status === 'delivered' ? req.user.display_name : d.received_by,
        received_at: req.body.status === 'delivered' ? new Date().toISOString() : d.received_at,
      });
      res.json(stmts.getDelivery.get(d.id));
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  router.delete('/api/deliveries/:jobId/:id', requireAuth, (req, res) => {
    try {
      stmts.deleteDelivery.run(parseInt(req.params.id));
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  // ═══════════════════════════════════════════════════════════
  // SCAFFOLDING — Request and tracking
  // ═══════════════════════════════════════════════════════════

  router.get('/api/scaffolding/:jobId', requireAuth, (req, res) => {
    try {
      res.json(stmts.getScaffoldRequests.all(parseInt(req.params.jobId)));
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  router.get('/api/scaffolding-active', requireAuth, (req, res) => {
    try {
      res.json(stmts.getActiveScaffolding.all());
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  router.post('/api/scaffolding/:jobId', requireAuth, (req, res) => {
    try {
      const b = req.body;
      if (!b.location_description) return res.status(400).json({ error: 'Location description required' });
      const result = stmts.insertScaffoldRequest.run({
        job_id: parseInt(req.params.jobId),
        request_type: b.request_type || 'install',
        location_description: b.location_description,
        height: b.height || null, length: b.length || null,
        access_type: b.access_type || null,
        needed_by: b.needed_by || null, duration_weeks: b.duration_weeks || null,
        status: 'requested', vendor: b.vendor || null,
        daily_rate: b.daily_rate || null, weekly_rate: b.weekly_rate || null,
        install_cost: b.install_cost || null, dismantle_cost: b.dismantle_cost || null,
        notes: b.notes || null, requested_by: req.user.display_name,
      });
      res.json(stmts.getScaffoldRequest.get(result.lastInsertRowid));
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  router.patch('/api/scaffolding/:jobId/:id', requireAuth, (req, res) => {
    try {
      const s = stmts.getScaffoldRequest.get(parseInt(req.params.id));
      if (!s) return res.status(404).json({ error: 'Not found' });
      const b = req.body;
      stmts.updateScaffoldRequest.run({
        id: s.id,
        request_type: b.request_type || s.request_type,
        location_description: b.location_description || s.location_description,
        height: b.height !== undefined ? b.height : s.height,
        length: b.length !== undefined ? b.length : s.length,
        access_type: b.access_type !== undefined ? b.access_type : s.access_type,
        needed_by: b.needed_by !== undefined ? b.needed_by : s.needed_by,
        duration_weeks: b.duration_weeks !== undefined ? b.duration_weeks : s.duration_weeks,
        status: b.status || s.status, vendor: b.vendor !== undefined ? b.vendor : s.vendor,
        daily_rate: b.daily_rate !== undefined ? b.daily_rate : s.daily_rate,
        weekly_rate: b.weekly_rate !== undefined ? b.weekly_rate : s.weekly_rate,
        install_cost: b.install_cost !== undefined ? b.install_cost : s.install_cost,
        dismantle_cost: b.dismantle_cost !== undefined ? b.dismantle_cost : s.dismantle_cost,
        on_site_date: b.on_site_date !== undefined ? b.on_site_date : s.on_site_date,
        off_site_date: b.off_site_date !== undefined ? b.off_site_date : s.off_site_date,
        notes: b.notes !== undefined ? b.notes : s.notes,
        approved_by: b.status === 'approved' ? req.user.display_name : (b.approved_by || s.approved_by),
        approved_at: b.status === 'approved' ? new Date().toISOString() : (b.approved_at || s.approved_at),
      });
      res.json(stmts.getScaffoldRequest.get(s.id));
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  router.delete('/api/scaffolding/:jobId/:id', requireAuth, (req, res) => {
    try {
      stmts.deleteScaffoldRequest.run(parseInt(req.params.id));
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  // ═══════════════════════════════════════════════════════════
  // EQUIPMENT — Request, tracking, and management
  // ═══════════════════════════════════════════════════════════

  router.get('/api/equipment/:jobId', requireAuth, (req, res) => {
    try {
      res.json(stmts.getEquipmentItems.all(parseInt(req.params.jobId)));
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  router.get('/api/equipment-active', requireAuth, (req, res) => {
    try {
      res.json(stmts.getActiveEquipment.all());
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  router.post('/api/equipment/:jobId', requireAuth, (req, res) => {
    try {
      const b = req.body;
      if (!b.description || !b.equipment_type) return res.status(400).json({ error: 'Equipment type and description required' });
      const result = stmts.insertEquipmentItem.run({
        job_id: parseInt(req.params.jobId),
        request_type: b.request_type || 'rental',
        equipment_type: b.equipment_type, description: b.description,
        make_model: b.make_model || null, vendor: b.vendor || null,
        needed_by: b.needed_by || null, return_by: b.return_by || null,
        daily_rate: b.daily_rate || null, weekly_rate: b.weekly_rate || null,
        monthly_rate: b.monthly_rate || null, purchase_cost: b.purchase_cost || null,
        status: 'requested', po_reference: b.po_reference || null,
        cost_code: b.cost_code || null, notes: b.notes || null,
        requested_by: req.user.display_name,
      });
      res.json(stmts.getEquipmentItem.get(result.lastInsertRowid));
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  router.patch('/api/equipment/:jobId/:id', requireAuth, (req, res) => {
    try {
      const e = stmts.getEquipmentItem.get(parseInt(req.params.id));
      if (!e) return res.status(404).json({ error: 'Not found' });
      const b = req.body;
      stmts.updateEquipmentItem.run({
        id: e.id,
        request_type: b.request_type || e.request_type,
        equipment_type: b.equipment_type || e.equipment_type,
        description: b.description || e.description,
        make_model: b.make_model !== undefined ? b.make_model : e.make_model,
        vendor: b.vendor !== undefined ? b.vendor : e.vendor,
        needed_by: b.needed_by !== undefined ? b.needed_by : e.needed_by,
        return_by: b.return_by !== undefined ? b.return_by : e.return_by,
        daily_rate: b.daily_rate !== undefined ? b.daily_rate : e.daily_rate,
        weekly_rate: b.weekly_rate !== undefined ? b.weekly_rate : e.weekly_rate,
        monthly_rate: b.monthly_rate !== undefined ? b.monthly_rate : e.monthly_rate,
        purchase_cost: b.purchase_cost !== undefined ? b.purchase_cost : e.purchase_cost,
        status: b.status || e.status,
        on_site_date: b.on_site_date !== undefined ? b.on_site_date : e.on_site_date,
        off_site_date: b.off_site_date !== undefined ? b.off_site_date : e.off_site_date,
        po_reference: b.po_reference !== undefined ? b.po_reference : e.po_reference,
        cost_code: b.cost_code !== undefined ? b.cost_code : e.cost_code,
        notes: b.notes !== undefined ? b.notes : e.notes,
        approved_by: b.status === 'approved' ? req.user.display_name : (b.approved_by || e.approved_by),
        approved_at: b.status === 'approved' ? new Date().toISOString() : (b.approved_at || e.approved_at),
      });
      res.json(stmts.getEquipmentItem.get(e.id));
    } catch (e2) { res.status(500).json({ error: safeError(e2) }); }
  });

  router.delete('/api/equipment/:jobId/:id', requireAuth, (req, res) => {
    try {
      stmts.deleteEquipmentItem.run(parseInt(req.params.id));
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  // ═══════════════════════════════════════════════════════════
  // LAYDOWN ZONES — Material storage positions for visual map
  // ═══════════════════════════════════════════════════════════

  router.get('/api/laydown/:jobId', requireAuth, (req, res) => {
    try {
      res.json(stmts.getLaydownZones.all(parseInt(req.params.jobId)));
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  router.post('/api/laydown/:jobId', requireAuth, (req, res) => {
    try {
      const b = req.body;
      if (!b.zone_name) return res.status(400).json({ error: 'Zone name required' });
      const result = stmts.insertLaydownZone.run({
        job_id: parseInt(req.params.jobId),
        zone_name: b.zone_name, zone_type: b.zone_type || 'outdoor',
        x_position: b.x_position || 0, y_position: b.y_position || 0,
        width: b.width || 15, height: b.height || 15,
        color: b.color || '#00d4ff',
        capacity_description: b.capacity_description || null,
        current_contents: b.current_contents ? JSON.stringify(b.current_contents) : null,
        notes: b.notes || null,
      });
      res.json(stmts.getLaydownZone.get(result.lastInsertRowid));
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  router.patch('/api/laydown/:jobId/:id', requireAuth, (req, res) => {
    try {
      const z = stmts.getLaydownZone.get(parseInt(req.params.id));
      if (!z) return res.status(404).json({ error: 'Not found' });
      const b = req.body;
      stmts.updateLaydownZone.run({
        id: z.id,
        zone_name: b.zone_name || z.zone_name, zone_type: b.zone_type || z.zone_type,
        x_position: b.x_position !== undefined ? b.x_position : z.x_position,
        y_position: b.y_position !== undefined ? b.y_position : z.y_position,
        width: b.width !== undefined ? b.width : z.width,
        height: b.height !== undefined ? b.height : z.height,
        color: b.color || z.color,
        capacity_description: b.capacity_description !== undefined ? b.capacity_description : z.capacity_description,
        current_contents: b.current_contents ? JSON.stringify(b.current_contents) : z.current_contents,
        notes: b.notes !== undefined ? b.notes : z.notes,
      });
      res.json(stmts.getLaydownZone.get(z.id));
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  router.delete('/api/laydown/:jobId/:id', requireAuth, (req, res) => {
    try {
      stmts.deleteLaydownZone.run(parseInt(req.params.id));
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  // ═══════════════════════════════════════════════════════════
  // LOGISTICS COMMAND CENTER — Aggregated KPIs
  // ═══════════════════════════════════════════════════════════

  router.get('/api/logistics/command-summary', requireAuth, (req, res) => {
    try {
      // Sky queue needs_order
      const skyJobs = db.prepare(`SELECT material_status, CAST((julianday(start_date)-julianday('now')) AS INTEGER) as days_to_start FROM jobs WHERE material_status IN ('approved','queued','released','ordered','received') AND status IN ('active','pending') AND parent_id IS NULL`).all();
      const needs_order = skyJobs.filter(j => ['approved','queued'].includes(j.material_status)).length;
      const urgent_count = skyJobs.filter(j => j.days_to_start !== null && j.days_to_start >= 0 && j.days_to_start < 12 && ['approved','queued'].includes(j.material_status)).length;

      // Active equipment & scaffolding
      const active_equipment = db.prepare(`SELECT COUNT(*) as c FROM equipment_items WHERE status IN ('on_site','on_order','approved')`).get().c;
      const active_scaffolding = db.prepare(`SELECT COUNT(*) as c FROM scaffolding_requests WHERE status IN ('on_site','approved','scheduled')`).get().c;

      // Upcoming deliveries (next 7 days)
      const upcoming_deliveries = db.prepare(`SELECT COUNT(*) as c FROM deliveries WHERE status='scheduled' AND delivery_date BETWEEN date('now') AND date('now','+7 days')`).get().c;

      // Warehouse utilization
      const storage = db.prepare(`SELECT current_utilization FROM storage_locations`).all();
      const warehouse_utilization = storage.length > 0 ? storage.reduce((s, l) => s + (l.current_utilization || 0), 0) / storage.length : 0;

      // Fishbowl sync
      const lastSync = db.prepare(`SELECT MAX(completed_at) as last FROM fb_sync_log WHERE status='completed'`).get();
      const sync_status = lastSync && lastSync.last ? 'connected' : 'awaiting_first_sync';

      // Urgent jobs
      const urgentJobs = db.prepare(`SELECT name, material_status, CAST((julianday(start_date)-julianday('now')) AS INTEGER) as days_to_start FROM jobs WHERE material_status IN ('approved','queued') AND status IN ('active','pending') AND parent_id IS NULL AND CAST((julianday(start_date)-julianday('now')) AS INTEGER) BETWEEN 0 AND 11 ORDER BY start_date`).all();
      const urgent_jobs = urgentJobs.map(j => ({
        name: j.name,
        reason: j.days_to_start <= 0 ? 'Starting today — needs material ordered NOW' : j.days_to_start <= 3 ? j.days_to_start + ' days to start — order immediately' : j.days_to_start + ' days to start — ' + j.material_status
      }));

      res.json({ needs_order, active_equipment, active_scaffolding, upcoming_deliveries, warehouse_utilization, sync_status, urgent_jobs, urgent_count });
    } catch (e) {
      console.error('[Logistics] command-summary error:', e.message);
      res.status(500).json({ error: safeError(e, 'Failed to load command summary') });
    }
  });

  // ═══════════════════════════════════════════════════════════
  // COMPANY-WIDE DELIVERIES
  // ═══════════════════════════════════════════════════════════

  router.get('/api/deliveries-all', requireAuth, (req, res) => {
    try {
      const { start, end } = req.query;
      const deliveries = db.prepare(`
        SELECT d.*, j.name as job_name, j.job_number
        FROM deliveries d
        LEFT JOIN jobs j ON d.job_id = j.id
        WHERE d.delivery_date BETWEEN ? AND ?
        ORDER BY d.delivery_date, d.delivery_time
      `).all(start || '2020-01-01', end || '2099-12-31');
      res.json(deliveries);
    } catch (e) {
      res.status(500).json({ error: safeError(e, 'Failed to load deliveries') });
    }
  });

  // ═══════════════════════════════════════════════════════════
  // FLEET VEHICLES
  // ═══════════════════════════════════════════════════════════

  router.get('/api/fleet', requireAuth, (req, res) => {
    try {
      res.json(db.prepare('SELECT fv.*, j.name as current_job_name FROM fleet_vehicles fv LEFT JOIN jobs j ON fv.current_job_id = j.id ORDER BY fv.name').all());
    } catch (e) { res.status(500).json({ error: safeError(e, 'Failed to load fleet') }); }
  });

  router.post('/api/fleet', requireAuth, (req, res) => {
    try {
      const { name, vehicle_type, make_model, year, vin, license_plate, capacity, status, current_driver, current_job_id, mileage, next_service_date, next_service_type, insurance_expiry, notes } = req.body;
      if (!name || !vehicle_type) return res.status(400).json({ error: 'Name and vehicle_type required' });
      const result = db.prepare(`INSERT INTO fleet_vehicles (name, vehicle_type, make_model, year, vin, license_plate, capacity, status, current_driver, current_job_id, mileage, next_service_date, next_service_type, insurance_expiry, notes) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(name, vehicle_type, make_model||null, year||null, vin||null, license_plate||null, capacity||null, status||'available', current_driver||null, current_job_id||null, mileage||null, next_service_date||null, next_service_type||null, insurance_expiry||null, notes||null);
      res.json({ id: result.lastInsertRowid, name });
    } catch (e) { res.status(500).json({ error: safeError(e, 'Failed to create vehicle') }); }
  });

  router.patch('/api/fleet/:id', requireAuth, (req, res) => {
    try {
      const fields = req.body;
      const sets = Object.keys(fields).map(k => `${k}=?`).join(',');
      const vals = Object.values(fields);
      db.prepare(`UPDATE fleet_vehicles SET ${sets}, updated_at=datetime('now') WHERE id=?`).run(...vals, req.params.id);
      res.json({ updated: true });
    } catch (e) { res.status(500).json({ error: safeError(e, 'Failed to update vehicle') }); }
  });

  router.delete('/api/fleet/:id', requireAuth, (req, res) => {
    try {
      db.prepare('DELETE FROM fleet_vehicles WHERE id=?').run(req.params.id);
      res.json({ deleted: true });
    } catch (e) { res.status(500).json({ error: safeError(e, 'Failed to delete vehicle') }); }
  });

  // ═══════════════════════════════════════════════════════════
  // VENDOR PROFILES
  // ═══════════════════════════════════════════════════════════

  router.get('/api/vendors', requireAuth, (req, res) => {
    try {
      res.json(db.prepare('SELECT * FROM vendor_profiles ORDER BY preferred DESC, rating DESC, name').all());
    } catch (e) { res.status(500).json({ error: safeError(e, 'Failed to load vendors') }); }
  });

  router.post('/api/vendors', requireAuth, (req, res) => {
    try {
      const { name, contact_name, email, phone, address, vendor_type, min_order_amount, min_order_qty, lead_time_days, payment_terms, rating, preferred, categories, notes } = req.body;
      if (!name) return res.status(400).json({ error: 'Vendor name required' });
      const result = db.prepare(`INSERT OR REPLACE INTO vendor_profiles (name, contact_name, email, phone, address, vendor_type, min_order_amount, min_order_qty, lead_time_days, payment_terms, rating, preferred, categories, notes) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(name, contact_name||null, email||null, phone||null, address||null, vendor_type||null, min_order_amount||null, min_order_qty||null, lead_time_days||null, payment_terms||null, rating||3, preferred||0, categories?JSON.stringify(categories):null, notes||null);
      res.json({ id: result.lastInsertRowid, name });
    } catch (e) { res.status(500).json({ error: safeError(e, 'Failed to save vendor') }); }
  });

  router.delete('/api/vendors/:id', requireAuth, (req, res) => {
    try {
      db.prepare('DELETE FROM vendor_profiles WHERE id=?').run(req.params.id);
      res.json({ deleted: true });
    } catch (e) { res.status(500).json({ error: safeError(e, 'Failed to delete vendor') }); }
  });

  // Aggregate vendor names from across the system for seeding
  router.get('/api/vendors/aggregate', requireAuth, (req, res) => {
    try {
      const sources = new Set();
      db.prepare("SELECT DISTINCT vendor FROM fb_parts WHERE vendor IS NOT NULL AND vendor != ''").all().forEach(r => sources.add(r.vendor));
      db.prepare("SELECT DISTINCT vendor FROM product_specs WHERE vendor IS NOT NULL AND vendor != ''").all().forEach(r => sources.add(r.vendor));
      db.prepare("SELECT DISTINCT vendor_name FROM temp_purchase_orders WHERE vendor_name IS NOT NULL AND vendor_name != ''").all().forEach(r => sources.add(r.vendor_name));
      db.prepare("SELECT DISTINCT vendor FROM equipment_items WHERE vendor IS NOT NULL AND vendor != ''").all().forEach(r => sources.add(r.vendor));
      db.prepare("SELECT DISTINCT vendor FROM scaffolding_requests WHERE vendor IS NOT NULL AND vendor != ''").all().forEach(r => sources.add(r.vendor));
      const existing = new Set(db.prepare("SELECT name FROM vendor_profiles").all().map(r => r.name));
      const newVendors = [...sources].filter(v => !existing.has(v)).sort();
      res.json({ known: [...sources].sort(), new_vendors: newVendors, existing_count: existing.size });
    } catch (e) { res.status(500).json({ error: safeError(e, 'Failed to aggregate vendors') }); }
  });

  return router;
};
