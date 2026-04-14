const express = require('express');
const router = express.Router();

module.exports = function ({ db, stmts, safeError, requireAuth, getPlexxis }) {

  // GET /api/jobs/:jobId/po-receipts — list all receipts for a job
  router.get('/api/jobs/:jobId/po-receipts', requireAuth, (req, res) => {
    try {
      const jobId = parseInt(req.params.jobId);
      const receipts = stmts.getPOReceiptsByJob.all(jobId);
      for (const r of receipts) {
        r.items = stmts.getPOReceiptItems.all(r.id);
      }
      res.json(receipts);
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  // POST /api/jobs/:jobId/po-receipts — create receipt
  router.post('/api/jobs/:jobId/po-receipts', requireAuth, (req, res) => {
    try {
      const jobId = parseInt(req.params.jobId);
      const { temp_po_id, received_date, storage_location, notes, items } = req.body;
      if (!temp_po_id) return res.status(400).json({ error: 'temp_po_id is required' });
      if (!items || items.length === 0) return res.status(400).json({ error: 'At least one item with received_qty is required' });

      const po = stmts.getTempPOById.get(temp_po_id);
      if (!po) return res.status(404).json({ error: 'PO not found' });
      if (po.job_id !== jobId) return res.status(400).json({ error: 'PO does not belong to this job' });

      const result = stmts.insertPOReceipt.run({
        temp_po_id: temp_po_id,
        plexxis_po_id: po.plexxis_po_id || null,
        received_date: received_date || new Date().toISOString().split('T')[0],
        received_by: req.user.display_name,
        storage_location: storage_location || null,
        notes: notes || null,
        status: 'received',
      });

      const receiptId = result.lastInsertRowid;

      for (const item of items) {
        if (!item.received_qty || item.received_qty <= 0) continue;
        stmts.insertPOReceiptItem.run({
          receipt_id: receiptId,
          temp_po_item_id: item.temp_po_item_id || null,
          plexxis_po_detail_id: item.plexxis_po_detail_id || null,
          description: item.description || '',
          ordered_qty: item.ordered_qty || null,
          received_qty: item.received_qty,
          unit: item.unit || null,
          notes: item.notes || null,
        });
      }

      const receipt = stmts.getPOReceiptById.get(receiptId);
      receipt.items = stmts.getPOReceiptItems.all(receiptId);
      res.json({ success: true, receipt });
    } catch (e) {
      console.error('[PO Receipts] Create error:', e.message);
      res.status(500).json({ error: safeError(e) });
    }
  });

  // POST /api/po-receipts/:id/push — push to Plexxis
  router.post('/api/po-receipts/:id/push', requireAuth, async (req, res) => {
    const p = getPlexxis();
    if (!p) return res.status(503).json({ error: 'Plexxis integration not configured' });

    try {
      const receipt = stmts.getPOReceiptById.get(parseInt(req.params.id));
      if (!receipt) return res.status(404).json({ error: 'Receipt not found' });
      if (receipt.pushed_to_plexxis) return res.status(400).json({ error: 'Already pushed to Plexxis' });
      if (!receipt.plexxis_po_id) return res.status(400).json({ error: 'PO has no Plexxis ID — push the PO first' });

      // 1. Create receipt header
      const createResp = await p.poReceiptCreate({ po_id: receipt.plexxis_po_id, date: receipt.received_date });
      if (!p.isUpsertSuccess(createResp)) {
        return res.status(500).json({ error: 'Plexxis receipt create failed: ' + p.extractUpsertError(createResp) });
      }
      const porctId = createResp.id || (createResp.data && createResp.data.id);

      // 2. Update received qty per item
      const items = stmts.getPOReceiptItems.all(receipt.id);
      for (const item of items) {
        if (item.plexxis_po_detail_id) {
          await p.poReceiptUpdateReceivedQty({
            porct_id: porctId,
            qty: item.received_qty,
            po_detail_id: item.plexxis_po_detail_id,
          });
        }
      }

      // 3. Lock the receipt
      await p.poReceiptChangeStatus({ porct_id: porctId, action: 'LOCK' });

      stmts.updatePOReceiptPlexxis.run(String(porctId), receipt.id);
      stmts.updatePOReceiptStatus.run('posted', 'posted', receipt.id);

      res.json({ success: true, plexxis_receipt_id: porctId });
    } catch (e) {
      console.error('[PO Receipts] Push error:', e.message);
      res.status(500).json({ error: safeError(e, 'Failed to push receipt to Plexxis') });
    }
  });

  // GET /api/jobs/:jobId/receiving-status — summary per PO line (Fix 4: proper status labels)
  router.get('/api/jobs/:jobId/receiving-status', requireAuth, (req, res) => {
    try {
      const jobId = parseInt(req.params.jobId);
      const pos = stmts.getTempPOsByJob.all(jobId);
      const summary = [];

      for (const po of pos) {
        const items = stmts.getTempPOItems.all(po.id);
        const received = stmts.getReceivedQtyByPOItem.all(po.id);
        const receivedMap = {};
        for (const r of received) {
          receivedMap[r.temp_po_item_id] = r.total_received;
        }

        for (const item of items) {
          const orderedQty = item.qty || 0;
          const receivedQty = receivedMap[item.id] || 0;
          // Fix 4: Correct status labels
          var status = 'NOT RECEIVED';
          var statusColor = 'red';
          if (receivedQty >= orderedQty && orderedQty > 0) {
            status = 'COMPLETE';
            statusColor = 'green';
          } else if (receivedQty > 0) {
            status = 'PARTIAL';
            statusColor = 'orange';
          }
          summary.push({
            po_id: po.id,
            vendor: po.vendor_name,
            item_id: item.id,
            description: item.description,
            ordered_qty: orderedQty,
            received_qty: receivedQty,
            remaining_qty: Math.max(0, orderedQty - receivedQty),
            unit: item.unit,
            fully_received: receivedQty >= orderedQty,
            status: status,
            status_color: statusColor,
          });
        }
      }

      res.json(summary);
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  // Fix 5: POST /api/jobs/:jobId/po-receipts/bulk-receive — Bulk receive all items on a PO
  router.post('/api/jobs/:jobId/po-receipts/bulk-receive', requireAuth, (req, res) => {
    try {
      var jobId = parseInt(req.params.jobId);
      var tempPoId = req.body.temp_po_id;
      if (!tempPoId) return res.status(400).json({ error: 'temp_po_id is required' });

      var po = stmts.getTempPOById.get(tempPoId);
      if (!po) return res.status(404).json({ error: 'PO not found' });
      if (po.job_id !== jobId) return res.status(400).json({ error: 'PO does not belong to this job' });

      var poItems = stmts.getTempPOItems.all(po.id);
      var existingReceived = stmts.getReceivedQtyByPOItem.all(po.id);
      var receivedMap = {};
      for (var r of existingReceived) receivedMap[r.temp_po_item_id] = r.total_received || 0;

      // Only create receipt items for items with remaining qty
      var receiptItems = [];
      for (var item of poItems) {
        var ordered = item.qty || 0;
        var alreadyReceived = receivedMap[item.id] || 0;
        var remaining = ordered - alreadyReceived;
        if (remaining > 0) {
          receiptItems.push({
            temp_po_item_id: item.id,
            description: item.description,
            ordered_qty: ordered,
            received_qty: remaining,
            unit: item.unit,
          });
        }
      }
      if (receiptItems.length === 0) return res.status(400).json({ error: 'All items already fully received' });

      var result = stmts.insertPOReceipt.run({
        temp_po_id: tempPoId,
        plexxis_po_id: po.plexxis_po_id || null,
        received_date: req.body.received_date || new Date().toISOString().split('T')[0],
        received_by: req.user.display_name,
        storage_location: req.body.storage_location || 'Sky Building Supply',
        notes: req.body.notes || 'Bulk receive — full truck arrival',
        status: 'received',
      });
      var receiptId = result.lastInsertRowid;
      for (var ri of receiptItems) {
        stmts.insertPOReceiptItem.run({
          receipt_id: receiptId,
          temp_po_item_id: ri.temp_po_item_id,
          plexxis_po_detail_id: null,
          description: ri.description,
          ordered_qty: ri.ordered_qty,
          received_qty: ri.received_qty,
          unit: ri.unit,
          notes: null,
        });
      }

      var receipt = stmts.getPOReceiptById.get(receiptId);
      receipt.items = stmts.getPOReceiptItems.all(receiptId);
      res.json({ success: true, receipt, items_received: receiptItems.length });
    } catch (e) {
      console.error('[PO Receipts] Bulk receive error:', e.message);
      res.status(500).json({ error: safeError(e) });
    }
  });

  return router;
};
