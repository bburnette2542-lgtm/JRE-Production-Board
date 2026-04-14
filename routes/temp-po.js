const express = require('express');
const router = express.Router();

module.exports = function ({ db, stmts, safeError, requireAuth, getPlexxis }) {

  // ── Notify Erin (Sky) when a PO is approved — DB notification + email ──
  // Built as standalone function so Phase E can swap email → queue entry
  function notifySkyPOApproved(po, jobId) {
    try {
      const job = stmts.getJobById.get(jobId);
      const poItems = stmts.getTempPOItems.all(po.id);
      const itemCount = poItems.length;
      const totalAmt = poItems.reduce(function(s, i) { return s + ((i.qty || 0) * (i.unit_cost || 0)); }, 0);
      const vendorLabel = po.vendor_name || 'Unknown';
      const mfr = po.manufacturer || '';
      const poRef = 'PO-' + (job ? job.job_number + '-' : '') + String(po.id).padStart(3, '0');
      const subject = 'PO Approved \u2014 ' + (job ? job.name : 'Job') + ' \u2014 ' + poRef;
      const linesSummary = poItems.map(function(i) {
        return '  - ' + (i.description || 'Item') + ': ' + (i.qty || 0) + ' ' + (i.unit || 'EA') + ' @ $' + Number(i.unit_cost || 0).toFixed(2) + ' = $' + Math.round((i.qty || 0) * (i.unit_cost || 0)).toLocaleString();
      }).join('\n');
      const body = 'PO Approved and ready for Sky processing.\n\n' +
        'Job: ' + (job ? job.name + ' (' + (job.job_number || '') + ')' : 'Unknown') + '\n' +
        'PO Reference: ' + poRef + '\n' +
        'Vendor: ' + vendorLabel + (mfr ? '\nManufacturer: ' + mfr : '') + '\n' +
        'Items: ' + itemCount + ' | Total: $' + Math.round(totalAmt).toLocaleString() + '\n\n' +
        'Line Items:\n' + linesSummary + '\n\n' +
        'PM: ' + (job ? job.pm || '' : '') + '\n' +
        (po.specs_notes ? 'Notes: ' + po.specs_notes + '\n' : '');

      // DB notification
      stmts.insertNotification.run({
        user_id: 'erin', type: 'po_approved', title: subject,
        message: body, job_id: jobId, reference_id: po.id, reference_type: 'po'
      });

      // Email — fire and forget, don't block PO approval
      (async function() {
        try {
          const erinPhone = stmts.getTeamPhoneByUsername ? stmts.getTeamPhoneByUsername.get('erin') : null;
          const toEmail = (erinPhone && erinPhone.email) || process.env.SKY_NOTIFY_EMAIL || 'erin@skybuildingsupply.com';
          const nodemailer = require('nodemailer');
          const transporter = nodemailer.createTransport({
            host: process.env.SMTP_HOST || 'smtp.office365.com',
            port: parseInt(process.env.SMTP_PORT || '587'),
            secure: false,
            auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
          });
          await transporter.sendMail({
            from: process.env.SMTP_FROM || process.env.SMTP_USER || 'portal@jreexteriors.com',
            to: toEmail, subject: subject, text: body,
          });
          console.log('[Sky Notify] Email sent to', toEmail, 'for', poRef);
        } catch (emailErr) {
          console.warn('[Sky Notify] Email failed (non-blocking):', emailErr.message);
        }
      })();
    } catch (err) {
      console.warn('[Sky Notify] Notification failed:', err.message);
    }
  }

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

  // GET /api/temp-po/stale — All open POs on completed/closed jobs (must be before :jobId)
  router.get('/api/temp-po/stale', requireAuth, (req, res) => {
    try {
      const stale = stmts.getStalePOs.all();
      const totalValue = stale.reduce(function(s, p) { return s + (p.total || 0); }, 0);
      res.json({ pos: stale, count: stale.length, total_value: totalValue });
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

  // POST /api/temp-po/:jobId/generate-from-specs — Auto-generate POs grouped by manufacturer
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

      // Try to use job's manufacturer system for grouping, fall back to vendor
      var jobSystems = [];
      try { jobSystems = stmts.getJobSystems ? stmts.getJobSystems.all(jobId) : []; } catch (e) { /* ignore */ }
      var mfrLookup = {};
      for (var js of jobSystems) {
        if (js.manufacturer) mfrLookup[js.division] = js.manufacturer;
      }

      // Also look up default_manufacturer from material_catalog for each spec
      var catalogLookup = {};
      try {
        var allCatalog = stmts.getMaterialCatalog.all();
        for (var cat of allCatalog) {
          if (cat.canonical_name) catalogLookup[cat.canonical_name.toLowerCase()] = cat;
        }
      } catch (e) { /* ignore */ }

      // Group specs by manufacturer (preferred) or vendor (fallback)
      const groups = {};
      for (const spec of specs) {
        var ws = spec.worksheet_item_id ? wsLookup[spec.worksheet_item_id] : null;
        var catEntry = ws ? catalogLookup[(ws.description || '').toLowerCase()] : null;
        // Priority: spec.brand > job manufacturer system > catalog default_manufacturer > spec.vendor > 'General'
        var groupKey = spec.brand || (ws && mfrLookup[ws.division || '']) || (catEntry && catEntry.default_manufacturer) || spec.vendor || 'General';
        if (!groups[groupKey]) groups[groupKey] = [];
        groups[groupKey].push(spec);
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
      const validStatuses = ['shell', 'draft', 'pending_submittal', 'submitted', 'approved', 'sent', 'acknowledged', 'shipped', 'received', 'ordered', 'closed'];
      if (!validStatuses.includes(status)) return res.status(400).json({ error: 'Invalid status' });

      // Find the PO — by po_id if provided, otherwise first PO for job
      let po;
      if (po_id) {
        po = stmts.getTempPOById.get(po_id);
      } else {
        po = stmts.getTempPO.get(jobId);
      }
      if (!po) return res.status(404).json({ error: 'No temp PO found' });

      // Record sent_at timestamp
      if (status === 'sent') {
        db.prepare("UPDATE temp_purchase_orders SET sent_at=datetime('now') WHERE id=?").run(po.id);
      }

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

              if (!plexxis.isUpsertSuccess(poResp)) {
                console.error('[TempPO] Plexxis PO push FAILED:', plexxis.extractUpsertError(poResp));
                // Don't mark as pushed — leave in board-only state
              } else {
                var plexxisPoId = poResp.po_id || (poResp.results && poResp.results[0] ? poResp.results[0].po_id : null) || poResp.id;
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
            }
          } catch (err) {
            console.error('Plexxis PO push failed:', err.message);
          }
        }

        // Fix 9: Notify Sky (Erin) on ALL approved POs — most material routes through Sky
        // Notify unless destination explicitly says "job_site" with vendor_delivery method (direct ship)
        var isDirect = (po.delivery_method === 'vendor_delivery' && po.destination === 'job_site');
        if (!isDirect) {
          notifySkyPOApproved(po, jobId);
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
  // PO PDF GENERATION + EMAIL
  // ═══════════════════════════════════════════════════════════

  // GET /api/temp-po/:jobId/:poId/pdf — Generate PO PDF
  router.get('/api/temp-po/:jobId/:poId/pdf', requireAuth, (req, res) => {
    try {
      const PDFDocument = require('pdfkit');
      const po = stmts.getTempPOById.get(parseInt(req.params.poId));
      if (!po) return res.status(404).json({ error: 'PO not found' });

      const job = stmts.getJobById.get(parseInt(req.params.jobId));
      const items = stmts.getTempPOItems.all(po.id);

      const doc = new PDFDocument({ size: 'LETTER', margin: 50 });
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', 'inline; filename="PO-' + (job ? job.job_number : 'DRAFT') + '-' + po.id + '.pdf"');
      doc.pipe(res);

      // ── HEADER ──
      doc.fontSize(16).font('Helvetica-Bold').text('JAMES RIVER EXTERIORS', 50, 50);
      doc.fontSize(9).font('Helvetica').text('Specialty Exterior Contractor', 50, 68);
      doc.fontSize(13).font('Helvetica-Bold').text('PURCHASE ORDER', 50, 85);
      doc.moveTo(50, 102).lineTo(562, 102).strokeColor('#003366').lineWidth(1.5).stroke();

      // ── TWO-COLUMN INFO ──
      var ly = 112;
      var rx = 330;

      // Left column: PO info + Job info
      doc.fontSize(9).font('Helvetica-Bold').fillColor('#003366');
      doc.text('PO Number:', 50, ly);
      doc.font('Helvetica').fillColor('#000000');
      var poNum = 'PO-' + (job ? job.job_number : 'DRAFT') + '-' + String(po.id).padStart(3, '0');
      doc.text(poNum, 120, ly);
      ly += 14;
      doc.font('Helvetica-Bold').fillColor('#003366').text('Date:', 50, ly);
      doc.font('Helvetica').fillColor('#000000').text(new Date().toLocaleDateString('en-US'), 120, ly);
      ly += 14;
      doc.font('Helvetica-Bold').fillColor('#003366').text('Status:', 50, ly);
      doc.font('Helvetica').fillColor('#000000').text((po.status || 'draft').toUpperCase(), 120, ly);
      ly += 20;
      doc.font('Helvetica-Bold').fillColor('#003366').text('JOB:', 50, ly);
      ly += 14;
      doc.font('Helvetica').fillColor('#000000');
      doc.text(job ? job.name : 'N/A', 50, ly); ly += 12;
      doc.text('Job #: ' + (job ? job.job_number : 'N/A'), 50, ly); ly += 12;
      doc.text('PM: ' + (job ? job.pm : 'N/A'), 50, ly); ly += 12;
      doc.text('Location: ' + (job ? job.location || '' : ''), 50, ly);

      // Right column: Vendor + Ship-to + Manufacturer
      var ry = 112;
      doc.font('Helvetica-Bold').fillColor('#003366').text('VENDOR:', rx, ry); ry += 14;
      doc.font('Helvetica').fillColor('#000000');
      doc.text(po.vendor_name || 'To Be Determined', rx, ry); ry += 12;
      if (po.ship_to) { doc.text(po.ship_to_address || '', rx, ry); ry += 12; }
      ry += 8;
      if (po.manufacturer) {
        doc.font('Helvetica-Bold').fillColor('#003366').text('MANUFACTURER:', rx, ry); ry += 14;
        doc.font('Helvetica').fillColor('#000000').text(po.manufacturer, rx, ry); ry += 12;
      }
      if (po.ship_to && po.ship_to !== po.vendor_name) {
        ry += 4;
        doc.font('Helvetica-Bold').fillColor('#003366').text('SHIP TO:', rx, ry); ry += 14;
        doc.font('Helvetica').fillColor('#000000').text(po.ship_to, rx, ry); ry += 12;
        if (po.ship_to_address) doc.text(po.ship_to_address, rx, ry);
      }

      // ── LINE ITEMS TABLE ──
      var tableTop = Math.max(ly, ry) + 20;
      doc.moveTo(50, tableTop).lineTo(562, tableTop).strokeColor('#003366').lineWidth(0.5).stroke();
      tableTop += 4;
      doc.font('Helvetica-Bold').fontSize(8).fillColor('#003366');
      doc.text('#', 50, tableTop, { width: 20 });
      doc.text('DESCRIPTION', 72, tableTop, { width: 210 });
      doc.text('QTY', 285, tableTop, { width: 45, align: 'right' });
      doc.text('UNIT', 335, tableTop, { width: 35 });
      doc.text('UNIT COST', 375, tableTop, { width: 75, align: 'right' });
      doc.text('EXTENDED', 455, tableTop, { width: 80, align: 'right' });
      doc.moveTo(50, tableTop + 12).lineTo(562, tableTop + 12).strokeColor('#333').lineWidth(0.5).stroke();

      var y = tableTop + 18;
      doc.fillColor('#000000');

      items.forEach(function(item, i) {
        if (y > 700) { doc.addPage(); y = 50; }
        doc.font('Helvetica').fontSize(9);
        doc.text(String(i + 1), 50, y, { width: 20 });
        doc.text(item.description || '', 72, y, { width: 210 });
        doc.text(item.qty != null ? String(item.qty) : '', 285, y, { width: 45, align: 'right' });
        doc.text(item.unit || '', 335, y, { width: 35 });
        doc.text(item.unit_cost != null ? '$' + Number(item.unit_cost).toFixed(2) : '', 375, y, { width: 75, align: 'right' });
        doc.text('$' + Number((item.qty || 0) * (item.unit_cost || 0)).toLocaleString(), 455, y, { width: 80, align: 'right' });

        // Specs/Notes below description in italic gray
        if (item.specs_notes || item.pm_notes) {
          y += 13;
          doc.fontSize(8).font('Helvetica-Oblique').fillColor('#666666');
          doc.text(item.specs_notes || item.pm_notes, 82, y, { width: 450 });
          doc.fillColor('#000000').font('Helvetica').fontSize(9);
        }
        y += 16;
      });

      // ── TOTAL ──
      doc.moveTo(375, y).lineTo(540, y).strokeColor('#003366').lineWidth(0.5).stroke();
      y += 6;
      doc.font('Helvetica-Bold').fontSize(11).fillColor('#003366');
      doc.text('TOTAL:', 375, y, { width: 75, align: 'right' });
      doc.fillColor('#000000');
      doc.text('$' + Number(po.total || 0).toLocaleString(), 455, y, { width: 80, align: 'right' });

      // ── FOOTER ──
      y += 35;
      if (y > 700) { doc.addPage(); y = 50; }
      doc.font('Helvetica').fontSize(8).fillColor('#999999');
      doc.text('This purchase order is subject to the terms and conditions of the project contract.', 50, y);
      doc.text('Generated by JRE Production Portal on ' + new Date().toLocaleDateString('en-US'), 50, y + 12);

      doc.end();
    } catch (e) {
      if (!res.headersSent) res.status(500).json({ error: safeError(e) });
    }
  });

  // POST /api/temp-po/:jobId/:poId/email — Email PO PDF to vendor
  router.post('/api/temp-po/:jobId/:poId/email', requireAuth, async (req, res) => {
    try {
      const { to, cc, subject, message } = req.body;
      if (!to) return res.status(400).json({ error: 'Recipient email (to) required' });

      const po = stmts.getTempPOById.get(parseInt(req.params.poId));
      if (!po) return res.status(404).json({ error: 'PO not found' });
      const job = stmts.getJobById.get(parseInt(req.params.jobId));

      // Generate PDF to buffer
      const PDFDocument = require('pdfkit');
      const chunks = [];
      const doc = new PDFDocument({ size: 'LETTER', margin: 50 });
      doc.on('data', c => chunks.push(c));

      const pdfReady = new Promise(resolve => doc.on('end', resolve));

      // Same PDF content as the /pdf endpoint (simplified for email)
      const poNum = `PO-${job?.job_number || 'DRAFT'}-${String(po.id).padStart(3, '0')}`;
      doc.fontSize(18).font('Helvetica-Bold').text('JAMES RIVER EXTERIORS', { align: 'center' });
      doc.fontSize(10).font('Helvetica').text('Specialty Exterior Contractor', { align: 'center' });
      doc.moveDown(0.5);
      doc.fontSize(14).font('Helvetica-Bold').text('PURCHASE ORDER', { align: 'center' });
      doc.moveDown(1);
      doc.fontSize(10).font('Helvetica');
      doc.text(`PO Number: ${poNum}`);
      doc.text(`Date: ${new Date().toLocaleDateString('en-US')}`);
      doc.text(`Job: ${job?.name || 'N/A'} (${job?.job_number || 'N/A'})`);
      doc.text(`Vendor: ${po.vendor_name || 'N/A'}`);
      doc.text(`PM: ${job?.pm || 'N/A'}`);
      doc.moveDown(1);

      const items = stmts.getTempPOItems.all(po.id);
      items.forEach((item, i) => {
        doc.text(`${i + 1}. ${item.description} — ${item.qty || 0} ${item.unit || ''} @ $${Number(item.unit_cost || 0).toFixed(2)} = $${Number((item.qty || 0) * (item.unit_cost || 0)).toLocaleString()}`);
        if (item.pm_notes) doc.fontSize(9).text(`   Notes: ${item.pm_notes}`).fontSize(10);
      });
      doc.moveDown(1);
      doc.font('Helvetica-Bold').text(`TOTAL: $${Number(po.total || 0).toLocaleString()}`);
      doc.end();
      await pdfReady;

      const pdfBuffer = Buffer.concat(chunks);

      // Try to send via nodemailer or M365
      try {
        const nodemailer = require('nodemailer');
        const transporter = nodemailer.createTransport({
          host: process.env.SMTP_HOST || 'smtp.office365.com',
          port: parseInt(process.env.SMTP_PORT || '587'),
          secure: false,
          auth: {
            user: process.env.SMTP_USER,
            pass: process.env.SMTP_PASS,
          },
        });

        await transporter.sendMail({
          from: process.env.SMTP_FROM || process.env.SMTP_USER || 'portal@jreexteriors.com',
          to,
          cc: cc || undefined,
          subject: subject || `Purchase Order ${poNum} — ${job?.name || ''}`,
          text: message || `Please find attached Purchase Order ${poNum} for ${job?.name || 'this project'}.`,
          attachments: [{
            filename: `${poNum}.pdf`,
            content: pdfBuffer,
            contentType: 'application/pdf',
          }],
        });

        res.json({ ok: true, message: `PO emailed to ${to}` });
      } catch (emailErr) {
        // Email not configured — return PDF as base64 for client-side download
        res.json({ ok: false, error: 'Email not configured (set SMTP_HOST/SMTP_USER/SMTP_PASS). PDF generated.', pdf_base64: pdfBuffer.toString('base64'), filename: `${poNum}.pdf` });
      }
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

  // ═══════════════════════════════════════════════════════════
  // PO ITEM EDITING (ADJUST) — only draft/pending_submittal
  // ═══════════════════════════════════════════════════════════

  // PATCH /api/temp-po/:jobId/:poId — Update PO header (vendor_name + delivery fields E1)
  router.patch('/api/temp-po/:jobId/:poId', requireAuth, (req, res) => {
    try {
      const po = stmts.getTempPOById.get(parseInt(req.params.poId));
      if (!po) return res.status(404).json({ error: 'PO not found' });
      if (!['shell', 'draft', 'pending_submittal', 'submitted', 'approved'].includes(po.status)) {
        return res.status(400).json({ error: 'Cannot edit PO in ' + po.status + ' status' });
      }
      const b = req.body;
      if (b.vendor_name !== undefined) stmts.updateTempPOVendor.run(b.vendor_name, po.id);

      // E1: Delivery scheduling fields
      var deliveryFields = ['target_delivery_date', 'delivery_method', 'destination', 'destination_other', 'manufacturer', 'ship_to', 'ship_to_address', 'specs_notes'];
      var sets = [];
      var vals = [];
      for (var f of deliveryFields) {
        if (b[f] !== undefined) {
          sets.push(f + ' = ?');
          vals.push(b[f]);
        }
      }
      if (sets.length > 0) {
        vals.push(po.id);
        db.prepare("UPDATE temp_purchase_orders SET " + sets.join(', ') + ", updated_at = datetime('now') WHERE id = ?").run.apply(null, vals);
      }

      const updated = stmts.getTempPOById.get(po.id);
      updated.items = stmts.getTempPOItems.all(updated.id);
      res.json(updated);
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  // PATCH /api/temp-po/:jobId/:poId/items/:itemId — Edit a PO item
  router.patch('/api/temp-po/:jobId/:poId/items/:itemId', requireAuth, (req, res) => {
    try {
      const poId = parseInt(req.params.poId);
      const itemId = parseInt(req.params.itemId);
      const po = stmts.getTempPOById.get(poId);
      if (!po) return res.status(404).json({ error: 'PO not found' });
      if (!['shell', 'draft', 'pending_submittal'].includes(po.status)) {
        return res.status(400).json({ error: 'Cannot edit PO in ' + po.status + ' status' });
      }
      // Get existing item to merge with updates
      const existing = stmts.getTempPOItems.all(poId).find(function(i) { return i.id === itemId; });
      if (!existing) return res.status(404).json({ error: 'Item not found' });
      const b = req.body;
      const qty = b.qty !== undefined ? Number(b.qty) : existing.qty;
      const unitCost = b.unit_cost !== undefined ? Number(b.unit_cost) : existing.unit_cost;
      stmts.updateTempPOItem.run({
        id: itemId,
        temp_po_id: poId,
        description: b.description !== undefined ? b.description : existing.description,
        qty: qty,
        unit: b.unit !== undefined ? b.unit : existing.unit,
        unit_cost: unitCost,
        extended_cost: (qty || 0) * (unitCost || 0),
        vendor: b.vendor !== undefined ? b.vendor : existing.vendor,
        pm_notes: b.pm_notes !== undefined ? b.pm_notes : existing.pm_notes,
      });
      // Update specs_notes separately (column may not be in prepared statement)
      if (b.specs_notes !== undefined) {
        db.prepare('UPDATE temp_po_items SET specs_notes=? WHERE id=?').run(b.specs_notes, itemId);
      }
      // Recalculate PO total
      const allItems = stmts.getTempPOItems.all(poId);
      const newTotal = allItems.reduce(function(sum, it) { return sum + ((it.qty || 0) * (it.unit_cost || 0)); }, 0);
      stmts.updateTempPOTotal.run(newTotal, poId);
      const updated = stmts.getTempPOById.get(poId);
      updated.items = allItems;
      res.json(updated);
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  // POST /api/temp-po/:jobId/:poId/items — Add new item to existing PO
  router.post('/api/temp-po/:jobId/:poId/items', requireAuth, (req, res) => {
    try {
      const poId = parseInt(req.params.poId);
      const po = stmts.getTempPOById.get(poId);
      if (!po) return res.status(404).json({ error: 'PO not found' });
      if (!['shell', 'draft', 'pending_submittal'].includes(po.status)) {
        return res.status(400).json({ error: 'Cannot edit PO in ' + po.status + ' status' });
      }
      const item = req.body;
      const qty = Number(item.qty) || 0;
      const unitCost = Number(item.unit_cost) || 0;
      stmts.insertTempPOItem.run({
        temp_po_id: poId,
        worksheet_item_id: item.worksheet_item_id || null,
        description: item.description || '',
        resolved_product: item.resolved_product || null,
        resolved_manufacturer: item.resolved_manufacturer || null,
        qty: qty,
        unit: item.unit || null,
        unit_cost: unitCost,
        extended_cost: qty * unitCost,
        cost_code: item.cost_code || null,
        product_spec_id: item.product_spec_id || null,
        pm_notes: item.pm_notes || null,
        vendor: item.vendor || null,
      });
      // Recalculate PO total
      const allItems = stmts.getTempPOItems.all(poId);
      const newTotal = allItems.reduce(function(sum, it) { return sum + ((it.qty || 0) * (it.unit_cost || 0)); }, 0);
      stmts.updateTempPOTotal.run(newTotal, poId);
      const updated = stmts.getTempPOById.get(poId);
      updated.items = allItems;
      res.json(updated);
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  // DELETE /api/temp-po/:jobId/:poId/items/:itemId — Remove item from PO
  router.delete('/api/temp-po/:jobId/:poId/items/:itemId', requireAuth, (req, res) => {
    try {
      const poId = parseInt(req.params.poId);
      const itemId = parseInt(req.params.itemId);
      const po = stmts.getTempPOById.get(poId);
      if (!po) return res.status(404).json({ error: 'PO not found' });
      if (!['shell', 'draft', 'pending_submittal'].includes(po.status)) {
        return res.status(400).json({ error: 'Cannot edit PO in ' + po.status + ' status' });
      }
      stmts.deleteTempPOItem.run(itemId, poId);
      // Recalculate PO total
      const allItems = stmts.getTempPOItems.all(poId);
      const newTotal = allItems.reduce(function(sum, it) { return sum + ((it.qty || 0) * (it.unit_cost || 0)); }, 0);
      stmts.updateTempPOTotal.run(newTotal, poId);
      const updated = stmts.getTempPOById.get(poId);
      updated.items = allItems;
      res.json(updated);
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  // PATCH /api/temp-po/:jobId/:poId/close — Close a stale PO
  router.patch('/api/temp-po/:jobId/:poId/close', requireAuth, async (req, res) => {
    try {
      const po = stmts.getTempPOById.get(parseInt(req.params.poId));
      if (!po) return res.status(404).json({ error: 'PO not found' });
      if (po.status === 'closed') return res.json({ message: 'Already closed', po: po });

      // If pushed to Plexxis, lock then close in Plexxis
      if (po.pushed_to_plexxis && po.plexxis_po_id) {
        const plexxis = getPlexxis();
        if (plexxis) {
          try {
            const lockResp = await plexxis.poChangeStatus({ po_id: po.plexxis_po_id, action: 'LOCK' });
            if (!plexxis.isUpsertSuccess(lockResp)) {
              console.warn('[StalePO] Lock may have failed:', JSON.stringify(lockResp));
            }
            const closeResp = await plexxis.poChangeStatus({ po_id: po.plexxis_po_id, action: 'CLOSE' });
            if (!plexxis.isUpsertSuccess(closeResp)) {
              console.warn('[StalePO] Close may have failed:', JSON.stringify(closeResp));
            }
          } catch (err) {
            console.error('[StalePO] Plexxis close failed (non-fatal):', err.message);
          }
        }
      }

      stmts.closeTempPO.run(po.id);
      const updated = stmts.getTempPOById.get(po.id);
      res.json({ message: 'PO closed', po: updated });
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  // DELETE /api/temp-po/:jobId/:poId — Delete an entire draft PO
  router.delete('/api/temp-po/:jobId/:poId', requireAuth, (req, res) => {
    try {
      const po = stmts.getTempPOById.get(parseInt(req.params.poId));
      if (!po) return res.status(404).json({ error: 'PO not found' });
      if (!['draft', 'pending_submittal'].includes(po.status)) {
        return res.status(400).json({ error: 'Cannot delete PO in ' + po.status + ' status' });
      }
      stmts.deleteTempPOItems.run(po.id);
      stmts.deleteTempPO.run(po.id);
      res.json({ message: 'PO deleted' });
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  router.get('/api/worksheet/:jobId/items', requireAuth, (req, res) => {
    try {
      const items = stmts.getWorksheetItems.all(parseInt(req.params.jobId));
      // Enrich with default_vendor from material_catalog by plexxis_item_code
      for (const item of items) {
        if (item.plexxis_item_code) {
          const cat = stmts.getMaterialCatalogByCode.get(item.plexxis_item_code);
          if (cat && cat.default_vendor) {
            item._defaultVendor = cat.default_vendor;
          }
        }
      }
      res.json(items);
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  // GET /api/jobs/:jobId/catalog-budget-context — catalog items with budget/ordered/remaining for PO dropdown
  router.get('/api/jobs/:jobId/catalog-budget-context', requireAuth, (req, res) => {
    try {
      const jobId = parseInt(req.params.jobId);
      const catalog = stmts.getMaterialCatalog.all();
      const wsItems = stmts.getWorksheetItems.all(jobId).filter(w => w.expense_type === 'M' || w.expense_type === 'Material');
      const pos = stmts.getTempPOsByJob.all(jobId);

      // Build budget map: catalog_id or plexxis_item_code → qty
      const budgetByCode = {};
      for (const w of wsItems) {
        const key = w.plexxis_item_code || w.description;
        budgetByCode[key] = (budgetByCode[key] || 0) + (w.qty || 0);
      }

      // Build ordered map: description → qty (from PO items)
      const orderedByDesc = {};
      for (const po of pos) {
        const items = stmts.getTempPOItems.all(po.id);
        for (const item of items) {
          const key = item.description || '';
          orderedByDesc[key] = (orderedByDesc[key] || 0) + (item.qty || 0);
        }
      }

      const result = catalog.map(c => {
        const budgetQty = budgetByCode[c.plexxis_item_code] || budgetByCode[c.canonical_name] || 0;
        const orderedQty = orderedByDesc[c.canonical_name] || 0;
        return {
          id: c.id,
          canonical_name: c.canonical_name,
          division: c.division,
          category: c.category,
          uom: c.uom,
          cost_code: c.cost_code,
          default_unit_cost: c.default_unit_cost,
          default_vendor: c.default_vendor,
          default_manufacturer: c.default_manufacturer,
          budget_qty: budgetQty,
          ordered_qty: orderedQty,
          remaining_qty: Math.max(0, budgetQty - orderedQty),
        };
      });

      res.json(result);
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  // ═══════════════════════════════════════════════════════════
  // PO SHELL AUTO-GENERATION — Billing-Driven Procurement
  // Groups by VENDOR (who JRE pays). Manufacturer is informational.
  // ═══════════════════════════════════════════════════════════

  // POST /api/temp-po/:jobId/generate-shells — auto-generate PO shells by vendor
  router.post('/api/temp-po/:jobId/generate-shells', requireAuth, (req, res) => {
    const jobId = parseInt(req.params.jobId);
    try {
      const job = stmts.getJobById.get(jobId);
      if (!job) return res.status(404).json({ error: 'Job not found' });

      const wsItems = stmts.getWorksheetItems.all(jobId).filter(w => w.expense_type === 'M' || w.expense_type === 'Material');
      if (wsItems.length === 0) return res.json({ ok: true, shells: 0, message: 'No material items in budget' });

      const vendorOverrides = req.body.vendor_overrides || {};

      // Get job's selected manufacturer systems per division
      const jobSystems = {};
      try { stmts.getJobSystems.all(jobId).forEach(s => { jobSystems[s.division] = s; }); } catch(e) {}

      // Group by VENDOR (who JRE sends the PO to and pays)
      const vendorGroups = {};
      for (const ws of wsItems) {
        // Determine vendor: PM override > catalog default_vendor > 'Unassigned'
        let vendor = vendorOverrides[ws.id] || null;
        let manufacturer = null;
        let cat = null;

        if (ws.plexxis_item_code) {
          cat = stmts.getMaterialCatalogByCode.get(ws.plexxis_item_code);
          if (cat) {
            if (!vendor) vendor = cat.default_vendor;
            // Determine manufacturer (informational — who makes the product)
            const jSys = jobSystems[cat.division];
            if (jSys) manufacturer = jSys.manufacturer;
            if (!manufacturer) manufacturer = cat.default_manufacturer;
          }
        }
        vendor = vendor || 'Unassigned — Set Vendor';

        if (!vendorGroups[vendor]) vendorGroups[vendor] = { items: [], manufacturer: manufacturer };
        // If multiple manufacturers go to same vendor, note the first one
        if (manufacturer && !vendorGroups[vendor].manufacturer) vendorGroups[vendor].manufacturer = manufacturer;

        // Resolve description to manufacturer product name
        let desc = ws.description;
        if (cat) {
          const jSys = jobSystems[cat.division];
          if (jSys) {
            const sysItem = db.prepare('SELECT manufacturer_product_name FROM manufacturer_system_items WHERE system_id=? AND catalog_id=?').get(jSys.system_id, cat.id);
            if (sysItem && sysItem.manufacturer_product_name) desc = sysItem.manufacturer_product_name;
            else if (cat.submittal_name) desc = cat.submittal_name;
          }
        }

        // Auto-fill unit cost from vendor pricing history
        let unitCost = ws.unit_cost || null;
        if (!unitCost && ws.plexxis_item_code && vendor) {
          try {
            const price = stmts.getLatestPrice.get(vendor, ws.plexxis_item_code);
            if (price) unitCost = price.unit_cost;
          } catch(e) {}
        }

        vendorGroups[vendor].items.push({
          ws_id: ws.id, description: desc, qty: ws.qty, unit: ws.unit,
          unit_cost: unitCost, extended_cost: unitCost && ws.qty ? ws.qty * unitCost : null,
          cost_code: ws.cost_code, plexxis_item_code: ws.plexxis_item_code,
          manufacturer: manufacturer,
        });
      }

      // Dry run
      if (req.body.dry_run) {
        const preview = Object.entries(vendorGroups).map(function(e) {
          const isSky = e[0] === 'Sky Building Supply';
          return { vendor: e[0], manufacturer: e[1].manufacturer, items: e[1].items.length, is_sky: isSky };
        });
        return res.json({ ok: true, dry_run: true, vendor_count: preview.length, total_items: wsItems.length, vendors: preview });
      }

      // Create PO shells grouped by vendor
      const shells = [];
      for (const [vendor, group] of Object.entries(vendorGroups)) {
        const isSky = vendor === 'Sky Building Supply';
        const total = group.items.reduce(function(s, i) { return s + (i.extended_cost || 0); }, 0);

        const poResult = stmts.insertTempPO.run({
          job_id: jobId, vendor_name: vendor, scope_group: null,
          status: 'shell', total: total,
          confirm_deadline: null, created_by: req.user ? req.user.display_name || req.user.username : 'admin',
        });
        const poId = poResult.lastInsertRowid;

        // Set procurement fields — vendor is who gets the PO, manufacturer is informational
        db.prepare("UPDATE temp_purchase_orders SET manufacturer=?, ship_to=?, ship_to_address=?, is_sky_routed=? WHERE id=?").run(
          group.manufacturer || null,
          isSky ? 'Sky Building Supply' : vendor,
          isSky ? '7811 Iron Bridge Road, Richmond, VA 23235' : '',
          isSky ? 1 : 0,
          poId
        );

        for (const item of group.items) {
          stmts.insertTempPOItem.run({
            temp_po_id: poId, worksheet_item_id: item.ws_id, product_spec_id: null,
            description: item.description, resolved_product: null, resolved_manufacturer: item.manufacturer || group.manufacturer,
            qty: item.qty, unit: item.unit, unit_cost: item.unit_cost,
            extended_cost: item.extended_cost, cost_code: item.cost_code,
            pm_notes: null, vendor: vendor,
          });
        }

        shells.push({ id: poId, vendor: vendor, manufacturer: group.manufacturer, item_count: group.items.length, total: total, is_sky: isSky });
      }

      res.json({ ok: true, shells: shells.length, total_items: wsItems.length, pos: shells });
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  // ═══════════════════════════════════════════════════════════
  // VENDOR PRICING CAPTURE — Pipeline Spec D3
  // Auto-captures pricing when PO is approved
  // ═══════════════════════════════════════════════════════════

  // POST /api/temp-po/:jobId/:poId/capture-pricing — write PO prices to history
  router.post('/api/temp-po/:jobId/:poId/capture-pricing', requireAuth, (req, res) => {
    const jobId = parseInt(req.params.jobId);
    const poId = parseInt(req.params.poId);
    try {
      const job = stmts.getJobById.get(jobId);
      const po = stmts.getTempPO.get(poId);
      if (!po) return res.status(404).json({ error: 'PO not found' });

      const items = stmts.getTempPOItems.all(poId);
      let captured = 0;

      for (const item of items) {
        if (!item.unit_cost || !item.description) continue;
        stmts.insertVendorPrice.run({
          vendor_code: null,
          vendor_name: po.vendor_name || 'Unknown',
          plexxis_item_code: item.cost_code || null,
          description: item.description,
          unit_cost: item.unit_cost,
          uom: item.unit || null,
          source: 'temp_po',
          source_date: new Date().toISOString().split('T')[0],
          job_number: job ? job.job_number : null,
        });
        captured++;
      }

      res.json({ ok: true, captured, total: items.length });
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  return router;
};
