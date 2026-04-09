const express = require('express');
const router = express.Router();

module.exports = function ({ db, stmts, safeError, requireAuth, getPlexxis }) {

  // GET /api/jobs/:jobId/signouts — list signouts for a job
  router.get('/api/jobs/:jobId/signouts', requireAuth, (req, res) => {
    try {
      const jobId = parseInt(req.params.jobId);
      const signouts = stmts.getSignoutsByJob.all(jobId);
      for (const s of signouts) {
        s.items = stmts.getSignoutItems.all(s.id);
      }
      res.json(signouts);
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  // POST /api/jobs/:jobId/signouts — create signout
  router.post('/api/jobs/:jobId/signouts', requireAuth, (req, res) => {
    try {
      const jobId = parseInt(req.params.jobId);
      const job = stmts.getJobById.get(jobId);
      if (!job) return res.status(404).json({ error: 'Job not found' });

      const { signout_date, storage_location, destination, delivery_method, notes, items } = req.body;
      if (!items || items.length === 0) return res.status(400).json({ error: 'At least one item is required' });

      const result = stmts.insertSignout.run({
        job_id: jobId,
        signout_date: signout_date || new Date().toISOString().split('T')[0],
        signed_out_by: req.user.display_name,
        storage_location: storage_location || 'Sky Building Supply',
        destination: destination || job.location || '',
        delivery_method: delivery_method || null,
        notes: notes || null,
        status: 'draft',
      });

      const signoutId = result.lastInsertRowid;

      for (const item of items) {
        if (!item.qty || item.qty <= 0) continue;
        stmts.insertSignoutItem.run({
          signout_id: signoutId,
          material_catalog_id: item.material_catalog_id || null,
          description: item.description || '',
          qty: item.qty,
          unit: item.unit || 'EA',
          cost_code: item.cost_code || null,
          plexxis_item_code: item.plexxis_item_code || null,
          notes: item.notes || null,
        });
      }

      const signout = stmts.getSignoutById.get(signoutId);
      signout.items = stmts.getSignoutItems.all(signoutId);
      stmts.updateSignoutStatus.run('signed_out', signoutId);
      signout.status = 'signed_out';
      res.json({ success: true, signout });
    } catch (e) {
      console.error('[Material Signouts] Create error:', e.message);
      res.status(500).json({ error: safeError(e) });
    }
  });

  // POST /api/signouts/:id/push — push to Plexxis
  router.post('/api/signouts/:id/push', requireAuth, async (req, res) => {
    const p = getPlexxis();
    if (!p) return res.status(503).json({ error: 'Plexxis integration not configured' });

    try {
      const signout = stmts.getSignoutById.get(parseInt(req.params.id));
      if (!signout) return res.status(404).json({ error: 'Signout not found' });
      if (signout.pushed_to_plexxis) return res.status(400).json({ error: 'Already pushed to Plexxis' });

      const job = stmts.getJobById.get(signout.job_id);

      // 1. Create signout header
      const createResp = await p.invSignoutUpsert({
        signout_type: 'SIGNOUT',
        warehouse_id: 1, // Sky Building Supply default
        job_id: job.job_number,
        signout_date: signout.signout_date,
        notes: signout.notes || ('Signout to ' + signout.destination),
      });
      if (!p.isUpsertSuccess(createResp)) {
        return res.status(500).json({ error: 'Plexxis signout create failed: ' + p.extractUpsertError(createResp) });
      }
      const invSignoutId = createResp.id || (createResp.data && createResp.data.id);

      // 2. Add detail lines
      const items = stmts.getSignoutItems.all(signout.id);
      for (const item of items) {
        if (item.plexxis_item_code) {
          await p.invSignoutDetailsUpsert({
            inv_signout_id: invSignoutId,
            item_id: item.plexxis_item_code,
            dimension_id: 1,
            qty: item.qty,
            cost_code: item.cost_code || undefined,
          });
        }
      }

      // 3. Lock the signout
      await p.invSignoutChangeStatus({ inv_signout_id: invSignoutId, action: 'LOCK' });

      stmts.updateSignoutPlexxis.run(String(invSignoutId), signout.id);
      stmts.updateSignoutStatus.run('posted', signout.id);

      res.json({ success: true, plexxis_signout_id: invSignoutId });
    } catch (e) {
      console.error('[Material Signouts] Push error:', e.message);
      res.status(500).json({ error: safeError(e, 'Failed to push signout to Plexxis') });
    }
  });

  // POST /api/signouts/:id/upload-photo — attach delivery photo
  router.post('/api/signouts/:id/upload-photo', requireAuth, async (req, res) => {
    const p = getPlexxis();
    try {
      const signout = stmts.getSignoutById.get(parseInt(req.params.id));
      if (!signout) return res.status(404).json({ error: 'Signout not found' });

      const { file_data, file_name, description } = req.body;
      if (!file_data) return res.status(400).json({ error: 'file_data (base64) is required' });

      // Save locally as material photo
      stmts.insertMaterialPhoto.run({
        job_id: signout.job_id,
        description: description || ('Delivery photo - signout #' + signout.id),
        material_catalog_id: null,
        po_receipt_id: null,
        signout_id: signout.id,
        file_data: file_data,
        file_name: file_name || ('delivery_' + Date.now() + '.jpg'),
        mime_type: 'image/jpeg',
        storage_location: signout.destination,
        captured_by: req.user.display_name,
        notes: null,
      });

      // Push to Plexxis if signout was already pushed
      if (p && signout.plexxis_signout_id) {
        try {
          await p.invSignoutDocumentUpload({
            inv_signout_id: signout.plexxis_signout_id,
            file_data: file_data,
            reference_date: signout.signout_date,
            file_name: file_name || 'delivery_photo.jpg',
            description: description || 'Delivery photo',
          });
        } catch (pe) {
          console.warn('[Signout Photo] Plexxis upload failed:', pe.message);
        }
      }

      res.json({ success: true });
    } catch (e) {
      console.error('[Signout Photo] Error:', e.message);
      res.status(500).json({ error: safeError(e) });
    }
  });

  return router;
};
