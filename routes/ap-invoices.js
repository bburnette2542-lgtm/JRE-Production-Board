// routes/ap-invoices.js — Build 5: Vendor Invoice Processing Flow
// Handles invoice upload, PO matching, and AP bill push to Plexxis

const express = require('express');

module.exports = function ({ db, stmts, safeError, requireAuth, getPlexxis }) {
  const router = express.Router();

  // Role gate: only admin/office can access invoice routes
  function requireOffice(req, res, next) {
    if (req.user.role !== 'admin' && req.user.role !== 'office') {
      return res.status(403).json({ error: 'Invoice management requires admin or office role' });
    }
    next();
  }

  // ── GET /api/invoices/:id/pdf — Serve invoice PDF inline ──
  router.get('/api/invoices/:id/pdf', requireAuth, (req, res) => {
    try {
      const inv = stmts.getVendorInvoiceById.get(parseInt(req.params.id));
      if (!inv || !inv.file_data) return res.status(404).json({ error: 'No PDF available' });
      const buffer = Buffer.from(inv.file_data, 'base64');
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="${inv.file_name || 'invoice.pdf'}"`);
      res.send(buffer);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── GET /api/invoices — List all invoices (filterable by ?status=) ──
  router.get('/api/invoices', requireAuth, requireOffice, (req, res) => {
    try {
      const { status } = req.query;
      const invoices = status && status !== 'all'
        ? stmts.getVendorInvoicesByStatus.all(status)
        : stmts.getAllVendorInvoices.all();
      res.json(invoices);
    } catch (err) {
      console.error('Invoice list error:', err.message);
      res.status(500).json({ error: safeError(err) });
    }
  });

  // ── GET /api/invoices/counts — Status counts for tab badge ──
  router.get('/api/invoices/counts', requireAuth, requireOffice, (req, res) => {
    try {
      const rows = stmts.getVendorInvoiceCounts.all();
      const counts = {};
      for (const r of rows) counts[r.status] = r.count;
      res.json(counts);
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  // ── GET /api/invoices/vendors — Plexxis vendor list for autocomplete ──
  router.get('/api/invoices/vendors', requireAuth, requireOffice, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.json([]);
    try {
      const vendors = await plexxis.getVendors();
      const list = vendors.map(v => ({ code: v.code, name: v.name }));
      res.json(list);
    } catch (err) {
      console.error('Vendor list error:', err.message);
      res.json([]);
    }
  });

  // ── GET /api/invoices/open-pos — Open POs for manual match ──
  router.get('/api/invoices/open-pos', requireAuth, requireOffice, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.json([]);
    try {
      const allPOs = await plexxis.getPOs();
      let pos = allPOs.filter(p => p.void_flag !== 'Y' && p.order_status !== 'VOID');
      if (req.query.vendor_code) {
        const vc = req.query.vendor_code.toUpperCase();
        pos = pos.filter(p => p.vendor_code && p.vendor_code.toUpperCase() === vc);
      }
      if (req.query.job_number) {
        pos = pos.filter(p => p.job_number === req.query.job_number);
      }
      const result = pos.map(p => ({
        po_id: p.po_id, po_reference: p.po_reference, vendor_code: p.vendor_code,
        vendor_name: p.vendor_name, job_number: p.job_number, job_name: p.job_name,
        sub_total: p.sub_total, order_status: p.order_status,
        invoice_status: p.invoice_status, lock_flag: p.lock_flag
      }));
      res.json(result);
    } catch (err) {
      console.error('Open POs error:', err.message);
      res.json([]);
    }
  });

  // ── GET /api/invoices/:id — Single invoice with match details ──
  router.get('/api/invoices/:id', requireAuth, requireOffice, (req, res) => {
    const invoice = stmts.getVendorInvoiceById.get(req.params.id);
    if (!invoice) return res.status(404).json({ error: 'Invoice not found' });
    res.json(invoice);
  });

  // ── Vendor name → code resolution (internal helper) ──
  async function resolveVendorCode(vendorName, plexxis) {
    if (!plexxis || !vendorName) return null;
    // Check local vendor_profiles first
    const local = db.prepare('SELECT plexxis_vendor_code FROM vendor_profiles WHERE LOWER(name) = LOWER(?) AND plexxis_vendor_code IS NOT NULL').get(vendorName);
    if (local) return local.plexxis_vendor_code;
    // Fall back to Plexxis vendor list (cached)
    try {
      const vendors = await plexxis.getVendors();
      const nameLower = vendorName.toLowerCase();
      // Exact match first
      const exact = vendors.find(v => v.name && v.name.toLowerCase() === nameLower);
      if (exact) return exact.code;
      // Substring match
      const partial = vendors.find(v => v.name && v.name.toLowerCase().includes(nameLower));
      if (partial) return partial.code;
      // Code match (user may have typed the code directly)
      const codeMatch = vendors.find(v => v.code && v.code.toLowerCase() === nameLower);
      if (codeMatch) return codeMatch.code;
    } catch (_) { /* non-fatal */ }
    return null;
  }

  // ── PO Matching Engine (internal helper) ──
  async function matchInvoiceToPOs(invoice, plexxis) {
    if (!plexxis) return [];
    const allPOs = await plexxis.getPOs();
    const openPOs = allPOs.filter(p => p.void_flag !== 'Y' && p.order_status !== 'VOID');
    const matches = [];

    for (const po of openPOs) {
      let confidence = 0;
      let reason = '';

      // Check vendor match
      const vendorMatch = invoice.vendor_code && po.vendor_code &&
        invoice.vendor_code.toUpperCase() === po.vendor_code.toUpperCase();
      if (!vendorMatch) continue; // skip POs from different vendors

      // Check PO reference match (if invoice has one)
      if (invoice.po_reference && po.po_reference &&
          po.po_reference.toUpperCase().includes(invoice.po_reference.toUpperCase())) {
        confidence = 95;
        reason = 'PO reference + vendor match';
      } else if (po.sub_total && invoice.amount) {
        // Amount matching
        const diff = Math.abs(invoice.amount - po.sub_total);
        const pct = po.sub_total > 0 ? (diff / po.sub_total) * 100 : 100;
        if (pct <= 2) { confidence = 90; reason = 'Vendor + amount within 2%'; }
        else if (pct <= 5) { confidence = 80; reason = 'Vendor + amount within 5%'; }
        else if (pct <= 10) { confidence = 60; reason = 'Vendor + amount within 10%'; }
        else { confidence = 40; reason = 'Vendor match only (amount differs ' + pct.toFixed(1) + '%)'; }
      } else {
        confidence = 40;
        reason = 'Vendor match only';
      }

      matches.push({
        po_id: po.po_id, po_reference: po.po_reference,
        vendor_code: po.vendor_code, vendor_name: po.vendor_name,
        job_number: po.job_number, job_name: po.job_name,
        po_amount: po.sub_total, invoice_amount: invoice.amount,
        delta: invoice.amount - (po.sub_total || 0),
        delta_pct: po.sub_total ? (((invoice.amount - po.sub_total) / po.sub_total) * 100).toFixed(1) : null,
        confidence, reason
      });
    }

    // Sort by confidence descending
    matches.sort((a, b) => b.confidence - a.confidence);
    return matches.slice(0, 10); // top 10 candidates
  }

  // ── POST /api/invoices — Create invoice (manual entry) ──
  router.post('/api/invoices', requireAuth, requireOffice, async (req, res) => {
    const { vendor_name, invoice_number, invoice_date, amount, due_date, memo, job_number, file_data, file_name, po_reference } = req.body;
    if (!vendor_name || !invoice_date || !amount) {
      return res.status(400).json({ error: 'vendor_name, invoice_date, and amount are required' });
    }

    const plexxis = getPlexxis();
    let vendor_code = null;
    try { vendor_code = await resolveVendorCode(vendor_name, plexxis); } catch (_) {}

    try {
      const result = stmts.insertVendorInvoice.run({
        vendor_name, vendor_code, invoice_number: invoice_number || null,
        invoice_date, amount, due_date: due_date || null, memo: memo || null,
        job_number: job_number || null, job_name: null, po_id: null, po_reference: po_reference || null,
        status: 'pending', match_confidence: null, match_details: null,
        file_name: file_name || null, file_data: file_data || null,
        notes: null, created_by: req.user.id,
        source: 'manual', email_id: null
      });
      const invoice = stmts.getVendorInvoiceById.get(result.lastInsertRowid);

      // Auto-match if vendor code resolved
      let matches = [];
      if (vendor_code && plexxis) {
        try {
          matches = await matchInvoiceToPOs(invoice, plexxis);
          if (matches.length > 0 && matches[0].confidence >= 60) {
            const best = matches[0];
            stmts.updateVendorInvoiceMatch.run({
              id: invoice.id, vendor_code,
              po_id: best.po_id, po_reference: best.po_reference,
              job_number: best.job_number, job_name: best.job_name,
              match_confidence: best.confidence,
              match_details: JSON.stringify(matches)
            });
          } else if (matches.length > 0) {
            // Store matches but keep pending (low confidence)
            db.prepare("UPDATE vendor_invoices SET vendor_code=?, match_details=?, updated_at=datetime('now') WHERE id=?")
              .run(vendor_code, JSON.stringify(matches), invoice.id);
          } else if (vendor_code) {
            db.prepare("UPDATE vendor_invoices SET vendor_code=?, updated_at=datetime('now') WHERE id=?")
              .run(vendor_code, invoice.id);
          }
        } catch (matchErr) {
          console.warn('Auto-match failed:', matchErr.message);
        }
      }

      const updated = stmts.getVendorInvoiceById.get(invoice.id);
      res.json({ invoice: updated, matches });
    } catch (err) {
      console.error('Invoice create error:', err.message);
      res.status(500).json({ error: safeError(err) });
    }
  });

  // ── POST /api/invoices/:id/match — Run/re-run PO matching ──
  router.post('/api/invoices/:id/match', requireAuth, requireOffice, async (req, res) => {
    const invoice = stmts.getVendorInvoiceById.get(req.params.id);
    if (!invoice) return res.status(404).json({ error: 'Invoice not found' });

    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not available' });

    try {
      // Resolve vendor code if not yet set
      if (!invoice.vendor_code) {
        const code = await resolveVendorCode(invoice.vendor_name, plexxis);
        if (code) {
          db.prepare("UPDATE vendor_invoices SET vendor_code=?, updated_at=datetime('now') WHERE id=?").run(code, invoice.id);
          invoice.vendor_code = code;
        }
      }

      if (!invoice.vendor_code) {
        return res.json({ invoice, matches: [], message: 'Could not resolve vendor code — try entering the Plexxis vendor code directly' });
      }

      const matches = await matchInvoiceToPOs(invoice, plexxis);
      if (matches.length > 0 && matches[0].confidence >= 60) {
        const best = matches[0];
        stmts.updateVendorInvoiceMatch.run({
          id: invoice.id, vendor_code: invoice.vendor_code,
          po_id: best.po_id, po_reference: best.po_reference,
          job_number: best.job_number, job_name: best.job_name,
          match_confidence: best.confidence,
          match_details: JSON.stringify(matches)
        });
      } else {
        db.prepare("UPDATE vendor_invoices SET match_details=?, updated_at=datetime('now') WHERE id=?")
          .run(JSON.stringify(matches), invoice.id);
      }

      res.json({ invoice: stmts.getVendorInvoiceById.get(invoice.id), matches });
    } catch (err) {
      console.error('Match error:', err.message);
      res.status(500).json({ error: safeError(err) });
    }
  });

  // ── POST /api/invoices/:id/approve — Approve and push AP bill to Plexxis ──
  router.post('/api/invoices/:id/approve', requireAuth, requireOffice, async (req, res) => {
    const invoice = stmts.getVendorInvoiceById.get(req.params.id);
    if (!invoice) return res.status(404).json({ error: 'Invoice not found' });
    if (invoice.status === 'pushed') return res.status(400).json({ error: 'Invoice already pushed to Plexxis' });

    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not available' });

    if (!invoice.vendor_code) {
      return res.status(400).json({ error: 'Cannot approve — vendor code not resolved. Run match first or set vendor code manually.' });
    }

    // Allow manual PO selection override
    const { po_id, po_reference, job_number, job_name } = req.body;
    if (po_id) {
      stmts.updateVendorInvoiceMatch.run({
        id: invoice.id, vendor_code: invoice.vendor_code,
        po_id, po_reference: po_reference || invoice.po_reference,
        job_number: job_number || invoice.job_number,
        job_name: job_name || invoice.job_name,
        match_confidence: 100, match_details: invoice.match_details
      });
    }

    // Mark as approved
    stmts.updateVendorInvoiceApproved.run({ id: invoice.id, approved_by: req.user.id });

    // Resolve Plexxis job_id for AP bill detail linkage
    const effectiveJobNum = (job_number || invoice.job_number || '').replace(/\s+.*/, '').trim();
    let plexxisJobId = null;
    if (effectiveJobNum) {
      try {
        const pJob = await plexxis.getJobByNumber(effectiveJobNum);
        plexxisJobId = pJob ? (pJob.job_id || pJob.id) : null;
      } catch (_) {}
    }

    try {
      // Step 1: Create AP bill header
      const billResp = await plexxis.apBillUpsert({
        vendor: invoice.vendor_code,
        vendor_ref: (invoice.invoice_number || 'INV-' + invoice.id).substring(0, 30),
        invoice_date: invoice.invoice_date,
        due_date: invoice.due_date || undefined,
        memo: invoice.memo ? invoice.memo.substring(0, 100) : undefined,
        type: 'BILL'
      });

      // CRITICAL: success is a STRING — check === "true"
      if (billResp.success !== "true") {
        const errMsg = billResp.error || 'AP bill creation failed';
        stmts.updateVendorInvoiceStatus.run({ id: invoice.id, status: 'approved', notes: 'Plexxis error: ' + errMsg });
        return res.json({ success: false, error: errMsg, invoice: stmts.getVendorInvoiceById.get(invoice.id) });
      }

      const ap_bill_id = billResp.ap_bill_id;

      // Step 2: Create AP bill detail line
      let ap_bill_detail_id = null;
      try {
        const effectivePoId = po_id || invoice.po_id || undefined;
        const detailResp = await plexxis.apBillDetailsUpsert({
          ap_bill_id: ap_bill_id,
          tab: 'EXP',
          amount: invoice.amount,
          po_id: effectivePoId,
          job_id: plexxisJobId || undefined
        });

        if (detailResp.success === "true") {
          ap_bill_detail_id = detailResp.ap_bill_detail_id || null;
        } else {
          console.warn('AP bill detail failed:', detailResp.error);
          stmts.updateVendorInvoiceStatus.run({
            id: invoice.id, status: 'approved',
            notes: 'AP bill created (id=' + ap_bill_id + ') but detail line failed: ' + (detailResp.error || 'unknown')
          });
        }
      } catch (detailErr) {
        console.warn('AP bill detail error:', detailErr.message);
      }

      // Step 3: Mark as pushed
      stmts.updateVendorInvoicePushed.run({
        id: invoice.id, ap_bill_id,
        ap_bill_detail_id: ap_bill_detail_id || null
      });

      const final = stmts.getVendorInvoiceById.get(invoice.id);
      res.json({ success: true, ap_bill_id, ap_bill_detail_id, invoice: final });
    } catch (err) {
      console.error('AP bill push error:', err.message);
      stmts.updateVendorInvoiceStatus.run({ id: invoice.id, status: 'approved', notes: 'Push error: ' + err.message });
      res.status(500).json({ error: 'Failed to push AP bill: ' + err.message });
    }
  });

  // ── POST /api/invoices/:id/create-po-and-approve — Create PO in Plexxis, then push AP bill ──
  router.post('/api/invoices/:id/create-po-and-approve', requireAuth, requireOffice, async (req, res) => {
    const invoice = stmts.getVendorInvoiceById.get(req.params.id);
    if (!invoice) return res.status(404).json({ error: 'Invoice not found' });
    if (invoice.status === 'pushed') return res.status(400).json({ error: 'Invoice already pushed' });

    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not available' });

    if (!invoice.vendor_code) {
      return res.status(400).json({ error: 'Cannot create PO — vendor code not resolved' });
    }

    // Extract job number (strip name portion if present: "626-030 Mount Hermon 8-1" → "626-030")
    const jobNum = (req.body.job_number || invoice.job_number || '').replace(/\s+.*/, '').trim();
    if (!jobNum) {
      return res.status(400).json({ error: 'Cannot create PO — no job number on invoice' });
    }

    try {
      // Step 1: Resolve Plexxis job_id from job number
      let plexxisJobId = null;
      try {
        const pJob = await plexxis.getJobByNumber(jobNum);
        plexxisJobId = pJob ? (pJob.job_id || pJob.id) : null;
      } catch (_) {}

      if (!plexxisJobId) {
        return res.status(400).json({ error: 'Job ' + jobNum + ' not found in Plexxis. Create the job first.' });
      }

      // Step 2: Create PO header
      console.log('[AP-INVOICE] Creating PO for invoice', invoice.id, '| vendor:', invoice.vendor_code, '| job:', jobNum, '(Plexxis ID:', plexxisJobId + ')');
      const poResp = await plexxis.poUpsert({
        job_id: plexxisJobId,
        po_type: 'PO',
        vendor_code: invoice.vendor_code,
        po_date: invoice.invoice_date || new Date().toISOString().split('T')[0],
      });

      if (poResp.success !== "true" && !poResp.po_id && !poResp.id) {
        return res.status(500).json({ error: 'PO creation failed: ' + (poResp.error || JSON.stringify(poResp)) });
      }

      const plexxisPoId = poResp.po_id || poResp.id;
      const poReference = poResp.po_reference || ('PO-' + plexxisPoId);
      console.log('[AP-INVOICE] Created PO', poReference, '(id:', plexxisPoId + ') for invoice', invoice.id);

      // Step 3: Add single line item for the invoice amount
      // po_details_upsert requires numeric item_id and dimension_id (integers, not strings)
      const detailCostCode = invoice.cost_code || '04.20.02';
      try {
        const allItems = await plexxis.getInventoryItems();
        const activeItems = (allItems || []).filter(i => i.is_active === 1 || i.is_active === '1' || i.is_active === true);

        // Match by default_cost_code first, then by code string, MISC. EXPENSE as fallback
        let match = activeItems.find(i => i.default_cost_code === detailCostCode && !i.code.toUpperCase().startsWith('MISC'));
        if (!match) match = activeItems.find(i => i.code && i.code.includes(detailCostCode) && !i.code.toUpperCase().startsWith('MISC'));
        if (!match) match = activeItems.find(i => i.default_cost_code === detailCostCode);
        if (!match) match = activeItems.find(i => i.code && i.code.toUpperCase().includes('MISC') && i.code.includes(detailCostCode));

        if (!match) {
          console.warn('[AP-INVOICE] No item found for cost code', detailCostCode, '— skipping PO detail');
        } else {
          const numericItemId = match.item_id;
          const mainUom = (match.main_uom || 'EA').toUpperCase();
          console.log('[AP-INVOICE] Matched item:', match.code, '(item_id:', numericItemId, ', main_uom:', mainUom + ') for cost code', detailCostCode);

          // Look up dimension_id — filter all dimensions for this item_id
          let numericDimId = null;
          try {
            const allDims = await plexxis.getItemDimensions();
            const itemDims = allDims.filter(d => d.item_id === numericItemId);
            console.log('[AP-INVOICE] Found', itemDims.length, 'dimensions for item_id', numericItemId);
            if (itemDims.length > 0) {
              // Prefer EA dimension, fall back to first available
              const eaDim = itemDims.find(d => (d.code || '').toUpperCase() === mainUom);
              numericDimId = eaDim ? eaDim.dimension_id : itemDims[0].dimension_id;
              console.log('[AP-INVOICE] Using dimension_id:', numericDimId, '(code:', (eaDim || itemDims[0]).code + ')');
            }
          } catch (dimErr) {
            console.error('[AP-INVOICE] Dimension lookup failed:', dimErr.message);
          }

          if (!numericDimId) {
            console.warn('[AP-INVOICE] Could not resolve dimension_id — skipping PO detail');
          } else {
            const poDetailPayload = {
              po_id: plexxisPoId,
              item_id: numericItemId,
              dimension_id: numericDimId,
              qty: 1,
              unit_cost: Number(invoice.amount) || 0,
              unit_cost_uom: mainUom,
              cost_code: detailCostCode
            };
            console.log('[AP-INVOICE] PO detail payload:', JSON.stringify(poDetailPayload));
            const poDetailResp = await plexxis.poDetailsUpsert(poDetailPayload);
            if (poDetailResp.success !== "true") {
              console.warn('[AP-INVOICE] PO detail response:', JSON.stringify(poDetailResp));
            } else {
              console.log('[AP-INVOICE] PO detail created successfully, po_detail_id:', poDetailResp.po_detail_id);
            }
          }
        }
      } catch (detailErr) {
        console.error('[AP-INVOICE] PO detail push failed:', detailErr.message);
      }

      // Step 4: Update invoice with PO info
      stmts.updateVendorInvoiceMatch.run({
        id: invoice.id, vendor_code: invoice.vendor_code,
        po_id: plexxisPoId, po_reference: poReference,
        job_number: jobNum, job_name: invoice.job_name || null,
        match_confidence: 100,
        match_details: JSON.stringify([{ po_id: plexxisPoId, po_reference: poReference, job_number: jobNum, confidence: 100, reason: 'PO created from invoice' }])
      });

      // Step 5: Mark as approved
      stmts.updateVendorInvoiceApproved.run({ id: invoice.id, approved_by: req.user.id });

      // Step 6: Create AP bill
      const billResp = await plexxis.apBillUpsert({
        vendor: invoice.vendor_code,
        vendor_ref: (invoice.invoice_number || 'INV-' + invoice.id).substring(0, 30),
        invoice_date: invoice.invoice_date,
        due_date: invoice.due_date || undefined,
        memo: invoice.memo ? invoice.memo.substring(0, 100) : undefined,
        type: 'BILL'
      });

      if (billResp.success !== "true") {
        stmts.updateVendorInvoiceStatus.run({ id: invoice.id, status: 'approved', notes: 'PO created (' + poReference + ') but AP bill failed: ' + (billResp.error || 'unknown') });
        return res.json({ success: false, po_created: true, po_reference: poReference, error: 'AP bill failed: ' + (billResp.error || 'unknown') });
      }

      const ap_bill_id = billResp.ap_bill_id;

      // Step 7: AP bill detail line
      let ap_bill_detail_id = null;
      try {
        const detailResp = await plexxis.apBillDetailsUpsert({
          ap_bill_id, tab: 'EXP', amount: invoice.amount,
          po_id: plexxisPoId, job_id: plexxisJobId
        });
        if (detailResp.success === "true") ap_bill_detail_id = detailResp.ap_bill_detail_id || null;
      } catch (_) {}

      // Step 8: Mark as pushed
      stmts.updateVendorInvoicePushed.run({ id: invoice.id, ap_bill_id, ap_bill_detail_id: ap_bill_detail_id || null });

      const final = stmts.getVendorInvoiceById.get(invoice.id);
      console.log('[AP-INVOICE] Invoice', invoice.id, 'fully pushed: PO', poReference, '+ AP Bill', ap_bill_id);
      res.json({ success: true, po_created: true, po_reference: poReference, po_id: plexxisPoId, ap_bill_id, ap_bill_detail_id, invoice: final });
    } catch (err) {
      console.error('[AP-INVOICE] Create PO & approve error:', err.message);
      stmts.updateVendorInvoiceStatus.run({ id: invoice.id, status: 'pending', notes: 'Create PO error: ' + err.message });
      res.status(500).json({ error: err.message });
    }
  });

  // ── POST /api/invoices/:id/reverse — Reverse a pushed invoice back to pending ──
  router.post('/api/invoices/:id/reverse', requireAuth, requireOffice, (req, res) => {
    const invoice = stmts.getVendorInvoiceById.get(req.params.id);
    if (!invoice) return res.status(404).json({ error: 'Invoice not found' });
    if (invoice.status !== 'pushed') return res.status(400).json({ error: 'Only pushed invoices can be reversed' });

    const reverseNote = 'Reversed from pushed (was AP Bill: ' + (invoice.ap_bill_id || 'N/A') +
      ', PO: ' + (invoice.po_reference || 'N/A') + ') at ' + new Date().toISOString() +
      '. Void the AP bill and PO manually in Plexxis.';

    db.prepare(`UPDATE vendor_invoices SET
      status='pending', ap_bill_id=NULL, ap_bill_detail_id=NULL,
      approved_by=NULL, approved_at=NULL,
      notes=?, updated_at=datetime('now') WHERE id=?`
    ).run(reverseNote, invoice.id);

    console.log('[AP-INVOICE] Reversed invoice', invoice.id, '— was AP Bill:', invoice.ap_bill_id, 'PO:', invoice.po_reference);
    res.json({ success: true, invoice: stmts.getVendorInvoiceById.get(invoice.id), note: 'Invoice reset to pending. Void AP Bill ' + invoice.ap_bill_id + ' and PO in Plexxis manually.' });
  });

  // ── POST /api/invoices/:id/assign — Office assigns invoice to a job (goes to PM queue) ──
  router.post('/api/invoices/:id/assign', requireAuth, requireOffice, (req, res) => {
    const invoice = stmts.getVendorInvoiceById.get(req.params.id);
    if (!invoice) return res.status(404).json({ error: 'Invoice not found' });
    const { job_number } = req.body;
    if (!job_number) return res.status(400).json({ error: 'Job number required' });
    stmts.assignVendorInvoice.run({ id: invoice.id, job_number: job_number.trim(), assigned_by: req.user.id });
    console.log('[AP-INVOICE] Invoice', invoice.id, 'assigned to job', job_number, 'by user', req.user.id);
    res.json(stmts.getVendorInvoiceById.get(invoice.id));
  });

  // ── GET /api/jobs/:jobNumber/invoices — Get invoices assigned to a job (PM view) ──
  router.get('/api/jobs/:jobNumber/invoices', requireAuth, (req, res) => {
    try {
      const invoices = stmts.getVendorInvoicesByJob.all(req.params.jobNumber);
      res.json(invoices);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── POST /api/invoices/:id/pm-approve — PM approves and pushes to Plexxis ──
  router.post('/api/invoices/:id/pm-approve', requireAuth, async (req, res) => {
    const invoice = stmts.getVendorInvoiceById.get(req.params.id);
    if (!invoice) return res.status(404).json({ error: 'Invoice not found' });
    if (invoice.status === 'pushed') return res.status(400).json({ error: 'Already pushed' });
    if (invoice.status !== 'assigned') return res.status(400).json({ error: 'Invoice must be assigned before PM can approve' });

    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not available' });
    if (!invoice.vendor_code) return res.status(400).json({ error: 'Vendor code not resolved' });

    const jobNum = (req.body.job_number || invoice.assigned_to_job || invoice.job_number || '').replace(/\s+.*/, '').trim();
    if (!jobNum) return res.status(400).json({ error: 'No job number' });

    // Allow PM to update cost_code before push
    if (req.body.cost_code) {
      db.prepare("UPDATE vendor_invoices SET cost_code=?, updated_at=datetime('now') WHERE id=?").run(req.body.cost_code, invoice.id);
    }

    try {
      // Resolve Plexxis job_id
      let plexxisJobId = null;
      try {
        const pJob = await plexxis.getJobByNumber(jobNum);
        plexxisJobId = pJob ? (pJob.job_id || pJob.id) : null;
      } catch (_) {}
      if (!plexxisJobId) return res.status(400).json({ error: 'Job ' + jobNum + ' not found in Plexxis' });

      // Create PO
      console.log('[AP-INVOICE] PM approve: Creating PO for invoice', invoice.id, '| vendor:', invoice.vendor_code, '| job:', jobNum);
      const poResp = await plexxis.poUpsert({
        job_id: plexxisJobId, po_type: 'PO', vendor_code: invoice.vendor_code,
        po_date: invoice.invoice_date || new Date().toISOString().split('T')[0],
      });
      if (poResp.success !== "true" && !poResp.po_id && !poResp.id) {
        return res.status(500).json({ error: 'PO creation failed: ' + (poResp.error || JSON.stringify(poResp)) });
      }
      const plexxisPoId = poResp.po_id || poResp.id;
      const poReference = poResp.po_reference || ('PO-' + plexxisPoId);

      // PO detail line — resolve numeric item_id and dimension_id from Plexxis catalog
      const costCode = req.body.cost_code || invoice.cost_code || '04.20.02';
      try {
        const allItems = await plexxis.getInventoryItems();
        const activeItems = (allItems || []).filter(i => i.is_active === 1 || i.is_active === '1' || i.is_active === true);

        // Match by default_cost_code first, then by code string, MISC. EXPENSE as fallback
        let match = activeItems.find(i => i.default_cost_code === costCode && !i.code.toUpperCase().startsWith('MISC'));
        if (!match) match = activeItems.find(i => i.code && i.code.includes(costCode) && !i.code.toUpperCase().startsWith('MISC'));
        if (!match) match = activeItems.find(i => i.default_cost_code === costCode);
        if (!match) match = activeItems.find(i => i.code && i.code.toUpperCase().includes('MISC') && i.code.includes(costCode));

        if (!match) {
          console.warn('[AP-INVOICE] PM no item found for cost code', costCode, '— skipping PO detail');
        } else {
          const numericItemId = match.item_id;
          const mainUom = (match.main_uom || 'EA').toUpperCase();
          console.log('[AP-INVOICE] PM matched item:', match.code, '(item_id:', numericItemId, ', main_uom:', mainUom + ') for cost code', costCode);

          // Look up dimension_id — filter all dimensions for this item_id
          let numericDimId = null;
          try {
            const allDims = await plexxis.getItemDimensions();
            const itemDims = allDims.filter(d => d.item_id === numericItemId);
            console.log('[AP-INVOICE] PM found', itemDims.length, 'dimensions for item_id', numericItemId);
            if (itemDims.length > 0) {
              const eaDim = itemDims.find(d => (d.code || '').toUpperCase() === mainUom);
              numericDimId = eaDim ? eaDim.dimension_id : itemDims[0].dimension_id;
              console.log('[AP-INVOICE] PM using dimension_id:', numericDimId, '(code:', (eaDim || itemDims[0]).code + ')');
            }
          } catch (dimErr) {
            console.error('[AP-INVOICE] PM dimension lookup failed:', dimErr.message);
          }

          if (!numericDimId) {
            console.warn('[AP-INVOICE] PM could not resolve dimension_id — skipping PO detail');
          } else {
            const poDetailPayload = {
              po_id: plexxisPoId,
              item_id: numericItemId,
              dimension_id: numericDimId,
              qty: 1,
              unit_cost: Number(invoice.amount) || 0,
              unit_cost_uom: mainUom,
              cost_code: costCode
            };
            console.log('[AP-INVOICE] PM PO detail payload:', JSON.stringify(poDetailPayload));
            const poDetailResp = await plexxis.poDetailsUpsert(poDetailPayload);
            if (poDetailResp.success !== "true") {
              console.warn('[AP-INVOICE] PM PO detail response:', JSON.stringify(poDetailResp));
            } else {
              console.log('[AP-INVOICE] PM PO detail created successfully, po_detail_id:', poDetailResp.po_detail_id);
            }
          }
        }
      } catch (detailErr) {
        console.error('[AP-INVOICE] PM PO detail push failed:', detailErr.message);
      }

      // Update invoice with PO info
      stmts.updateVendorInvoiceMatch.run({
        id: invoice.id, vendor_code: invoice.vendor_code,
        po_id: plexxisPoId, po_reference: poReference,
        job_number: jobNum, job_name: invoice.job_name || null,
        match_confidence: 100,
        match_details: JSON.stringify([{ po_id: plexxisPoId, po_reference: poReference, job_number: jobNum, confidence: 100, reason: 'PM approved' }])
      });

      // Mark approved
      stmts.updateVendorInvoiceApproved.run({ id: invoice.id, approved_by: req.user.id });

      // Create AP bill
      const billResp = await plexxis.apBillUpsert({
        vendor: invoice.vendor_code,
        vendor_ref: (invoice.invoice_number || 'INV-' + invoice.id).substring(0, 30),
        invoice_date: invoice.invoice_date,
        due_date: invoice.due_date || undefined,
        memo: invoice.memo ? invoice.memo.substring(0, 100) : undefined,
        type: 'BILL'
      });
      if (billResp.success !== "true") {
        stmts.updateVendorInvoiceStatus.run({ id: invoice.id, status: 'assigned', notes: 'AP bill failed: ' + (billResp.error || 'unknown') });
        return res.json({ success: false, po_reference: poReference, error: 'AP bill failed' });
      }
      const ap_bill_id = billResp.ap_bill_id;

      // AP bill detail
      let ap_bill_detail_id = null;
      try {
        const detailResp = await plexxis.apBillDetailsUpsert({
          ap_bill_id, tab: 'EXP', amount: invoice.amount,
          po_id: plexxisPoId, job_id: plexxisJobId
        });
        if (detailResp.success === "true") ap_bill_detail_id = detailResp.ap_bill_detail_id || null;
      } catch (_) {}

      // Mark pushed
      stmts.updateVendorInvoicePushed.run({ id: invoice.id, ap_bill_id, ap_bill_detail_id: ap_bill_detail_id || null });

      const final = stmts.getVendorInvoiceById.get(invoice.id);
      console.log('[AP-INVOICE] PM approved invoice', invoice.id, '→ PO', poReference, '+ AP Bill', ap_bill_id);
      res.json({ success: true, po_reference: poReference, po_id: plexxisPoId, ap_bill_id, ap_bill_detail_id, invoice: final });
    } catch (err) {
      console.error('[AP-INVOICE] PM approve error:', err.message);
      stmts.updateVendorInvoiceStatus.run({ id: invoice.id, status: 'assigned', notes: 'PM approve error: ' + err.message });
      res.status(500).json({ error: err.message });
    }
  });

  // ── POST /api/invoices/:id/update-job — Manually set job number ──
  router.post('/api/invoices/:id/update-job', requireAuth, requireOffice, (req, res) => {
    const invoice = stmts.getVendorInvoiceById.get(req.params.id);
    if (!invoice) return res.status(404).json({ error: 'Invoice not found' });
    if (invoice.status === 'pushed') return res.status(400).json({ error: 'Cannot edit pushed invoice' });
    const { job_number } = req.body;
    if (!job_number) return res.status(400).json({ error: 'Job number required' });
    db.prepare("UPDATE vendor_invoices SET job_number=?, updated_at=datetime('now') WHERE id=?").run(job_number.trim(), invoice.id);
    res.json(stmts.getVendorInvoiceById.get(invoice.id));
  });

  // ── POST /api/invoices/:id/reject — Reject invoice ──
  router.post('/api/invoices/:id/reject', requireAuth, requireOffice, (req, res) => {
    const invoice = stmts.getVendorInvoiceById.get(req.params.id);
    if (!invoice) return res.status(404).json({ error: 'Invoice not found' });
    const { notes } = req.body;
    stmts.updateVendorInvoiceStatus.run({ id: invoice.id, status: 'rejected', notes: notes || invoice.notes });
    res.json(stmts.getVendorInvoiceById.get(invoice.id));
  });

  // ── POST /api/invoices/:id/flag — Flag for review ──
  router.post('/api/invoices/:id/flag', requireAuth, requireOffice, (req, res) => {
    const invoice = stmts.getVendorInvoiceById.get(req.params.id);
    if (!invoice) return res.status(404).json({ error: 'Invoice not found' });
    const { notes } = req.body;
    stmts.updateVendorInvoiceStatus.run({ id: invoice.id, status: 'flagged', notes: notes || invoice.notes });
    res.json(stmts.getVendorInvoiceById.get(invoice.id));
  });

  // ── POST /api/invoices/:id/hold — PM puts invoice on hold ──
  router.post('/api/invoices/:id/hold', requireAuth, (req, res) => {
    const invoice = stmts.getVendorInvoiceById.get(parseInt(req.params.id));
    if (!invoice) return res.status(404).json({ error: 'Invoice not found' });
    const { notes } = req.body;
    stmts.updateVendorInvoiceStatus.run({ id: invoice.id, status: 'on_hold', notes: notes || 'Placed on hold by ' + req.user.display_name });
    res.json(stmts.getVendorInvoiceById.get(invoice.id));
  });

  // ── DELETE /api/invoices/:id — Delete invoice (admin/office only) ──
  router.delete('/api/invoices/:id', requireAuth, requireOffice, (req, res) => {
    const invoice = stmts.getVendorInvoiceById.get(req.params.id);
    if (!invoice) return res.status(404).json({ error: 'Invoice not found' });
    if (invoice.status === 'pushed') return res.status(400).json({ error: 'Cannot delete invoice already pushed to Plexxis' });
    db.prepare('DELETE FROM vendor_invoices WHERE id = ?').run(invoice.id);
    res.json({ success: true, deleted_id: invoice.id });
  });

  return router;
};
