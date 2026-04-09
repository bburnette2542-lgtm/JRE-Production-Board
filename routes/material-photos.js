const express = require('express');
const router = express.Router();

module.exports = function ({ db, stmts, safeError, requireAuth }) {

  // POST /api/jobs/:jobId/material-photos — upload photo (base64)
  router.post('/api/jobs/:jobId/material-photos', requireAuth, (req, res) => {
    try {
      const jobId = parseInt(req.params.jobId);
      const job = stmts.getJobById.get(jobId);
      if (!job) return res.status(404).json({ error: 'Job not found' });

      const { description, material_catalog_id, po_receipt_id, signout_id, file_data, file_name, mime_type, storage_location, notes } = req.body;
      if (!file_data) return res.status(400).json({ error: 'file_data (base64) is required' });

      const result = stmts.insertMaterialPhoto.run({
        job_id: jobId,
        description: description || null,
        material_catalog_id: material_catalog_id || null,
        po_receipt_id: po_receipt_id || null,
        signout_id: signout_id || null,
        file_data: file_data,
        file_name: file_name || ('photo_' + Date.now() + '.jpg'),
        mime_type: mime_type || 'image/jpeg',
        storage_location: storage_location || null,
        captured_by: req.user.display_name,
        notes: notes || null,
      });

      const photo = stmts.getMaterialPhotoById.get(result.lastInsertRowid);
      res.json({ success: true, photo: { ...photo, file_data: undefined } });
    } catch (e) {
      console.error('[Material Photos] Upload error:', e.message);
      res.status(500).json({ error: safeError(e) });
    }
  });

  // GET /api/jobs/:jobId/material-photos — list photos (without file_data)
  router.get('/api/jobs/:jobId/material-photos', requireAuth, (req, res) => {
    try {
      const jobId = parseInt(req.params.jobId);
      const photos = stmts.getMaterialPhotosByJob.all(jobId);
      res.json(photos);
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  // GET /api/material-photos/:id/image — serve image for viewing
  router.get('/api/material-photos/:id/image', requireAuth, (req, res) => {
    try {
      const photo = stmts.getMaterialPhotoById.get(parseInt(req.params.id));
      if (!photo || !photo.file_data) return res.status(404).json({ error: 'Photo not found' });

      const mime = photo.mime_type || 'image/jpeg';
      const buf = Buffer.from(photo.file_data, 'base64');
      res.set('Content-Type', mime);
      res.set('Content-Length', buf.length);
      res.send(buf);
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  // DELETE /api/material-photos/:id — remove photo
  router.delete('/api/material-photos/:id', requireAuth, (req, res) => {
    try {
      const id = parseInt(req.params.id);
      const photo = stmts.getMaterialPhotoById.get(id);
      if (!photo) return res.status(404).json({ error: 'Photo not found' });
      stmts.deleteMaterialPhoto.run(id);
      res.json({ success: true });
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  // GET /api/jobs/:jobId/photo-count — quick count for billing gate check
  router.get('/api/jobs/:jobId/photo-count', requireAuth, (req, res) => {
    try {
      const result = stmts.getMaterialPhotoCountByJob.get(parseInt(req.params.jobId));
      res.json({ count: result ? result.count : 0 });
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  return router;
};
