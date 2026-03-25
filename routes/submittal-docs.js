const express = require('express');
const router = express.Router();
const multer = require('multer');
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } });

module.exports = function ({ db, stmts, safeError, requireAuth }) {

  // ═══════════════════════════════════════════════════════════
  // SUBMITTAL DOCUMENT LIBRARY — Reusable manufacturer PDFs
  // ═══════════════════════════════════════════════════════════

  // GET /api/submittal-docs — Search library
  router.get('/api/submittal-docs', requireAuth, (req, res) => {
    try {
      const { q, type } = req.query;
      if (q) {
        const docs = stmts.searchSubmittalDocs.all({ q: `%${q}%`, doc_type: type || null });
        res.json(docs);
      } else {
        res.json(stmts.getAllSubmittalDocs.all());
      }
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  // GET /api/submittal-docs/:id — Get doc with file data (for download)
  router.get('/api/submittal-docs/:id', requireAuth, (req, res) => {
    try {
      const doc = stmts.getSubmittalDoc.get(parseInt(req.params.id));
      if (!doc) return res.status(404).json({ error: 'Not found' });
      res.json(doc);
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  // GET /api/submittal-docs/:id/download — Download as file
  router.get('/api/submittal-docs/:id/download', requireAuth, (req, res) => {
    try {
      const doc = stmts.getSubmittalDoc.get(parseInt(req.params.id));
      if (!doc || !doc.file_data) return res.status(404).json({ error: 'Not found' });
      const buffer = Buffer.from(doc.file_data, 'base64');
      res.setHeader('Content-Type', doc.mime_type || 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="${doc.file_name}"`);
      res.send(buffer);
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  // POST /api/submittal-docs — Upload new doc to library
  router.post('/api/submittal-docs', requireAuth, upload.single('file'), (req, res) => {
    try {
      const { manufacturer, product_line, doc_type, doc_name, tags } = req.body;
      if (!manufacturer || !doc_type || !req.file) return res.status(400).json({ error: 'manufacturer, doc_type, and file required' });

      const result = stmts.insertSubmittalDoc.run({
        manufacturer,
        product_line: product_line || null,
        doc_type,
        doc_name: doc_name || req.file.originalname,
        file_name: req.file.originalname,
        file_data: req.file.buffer.toString('base64'),
        mime_type: req.file.mimetype,
        file_size: req.file.size,
        tags: tags || null,
        uploaded_by: req.user.display_name,
      });

      res.json(stmts.getSubmittalDocMeta.get(result.lastInsertRowid));
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  // DELETE /api/submittal-docs/:id
  router.delete('/api/submittal-docs/:id', requireAuth, (req, res) => {
    try {
      stmts.deleteSubmittalDoc.run(parseInt(req.params.id));
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  return router;
};
