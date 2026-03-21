const express = require('express');
const router = express.Router();
const multer = require('multer');

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } });

module.exports = function ({ db, stmts, safeError, requireAuth, getPlexxis }) {

  // ═══════════════════════════════════════════════════════════
  // SUBMITTAL PACKAGE GENERATOR — AI-powered
  // ═══════════════════════════════════════════════════════════

  // GET /api/submittals/:jobId — list packages for a job
  router.get('/api/submittals/:jobId', requireAuth, (req, res) => {
    try {
      const packages = stmts.getSubmittalPackages.all(parseInt(req.params.jobId));
      res.json(packages);
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  // GET /api/submittals/package/:id — full package with generated content
  router.get('/api/submittals/package/:id', requireAuth, (req, res) => {
    try {
      const pkg = stmts.getSubmittalPackage.get(parseInt(req.params.id));
      if (!pkg) return res.status(404).json({ error: 'Package not found' });
      // Parse JSON fields for client
      try { pkg.source_docs = JSON.parse(pkg.source_docs); } catch { pkg.source_docs = []; }
      try { pkg.compliance_matrix = JSON.parse(pkg.compliance_matrix); } catch { pkg.compliance_matrix = null; }
      try { pkg.product_data = JSON.parse(pkg.product_data); } catch { pkg.product_data = null; }
      res.json(pkg);
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  // POST /api/submittals/:jobId/generate — upload docs & generate package
  router.post('/api/submittals/:jobId/generate', requireAuth, upload.array('files', 10), async (req, res) => {
    const jobId = parseInt(req.params.jobId);
    const job = stmts.getJobById.get(jobId);
    if (!job) return res.status(404).json({ error: 'Job not found' });

    if (!process.env.ANTHROPIC_API_KEY) {
      return res.status(503).json({ error: 'AI not configured — set ANTHROPIC_API_KEY' });
    }

    const { title, spec_section } = req.body;
    if (!title) return res.status(400).json({ error: 'title is required' });

    // Build source document list from uploaded files
    const sourceDocs = [];
    if (req.files && req.files.length > 0) {
      for (const file of req.files) {
        sourceDocs.push({
          name: file.originalname,
          mime_type: file.mimetype,
          size: file.size,
          data: file.buffer.toString('base64'),
        });
      }
    }

    if (sourceDocs.length === 0) {
      return res.status(400).json({ error: 'At least one file (spec section, material list, or proposal) is required' });
    }

    // Create the package record immediately as 'generating'
    const sourceDocsMetadata = sourceDocs.map(d => ({ name: d.name, mime_type: d.mime_type, size: d.size }));
    const pkgId = stmts.createSubmittalPackage.run({
      job_id: jobId,
      title,
      spec_section: spec_section || null,
      status: 'generating',
      source_docs: JSON.stringify(sourceDocsMetadata),
      generated_package: null,
      cover_sheet: null,
      compliance_matrix: null,
      product_data: null,
      ai_model: 'claude-sonnet-4-20250514',
      generated_by: req.user.display_name,
      generated_at: null,
    }).lastInsertRowid;

    // Respond immediately, generate in background
    res.json({ id: Number(pkgId), status: 'generating', message: 'Submittal package generation started' });

    // Background AI generation
    generatePackageAsync(pkgId, job, title, spec_section, sourceDocs).catch(err => {
      console.error('Submittal generation error:', err.message);
      db.prepare('UPDATE submittal_packages SET status = ?, generated_package = ?, updated_at = datetime(\'now\') WHERE id = ?')
        .run('error', JSON.stringify({ error: err.message }), pkgId);
    });
  });

  // PATCH /api/submittals/package/:id/status — update status
  router.patch('/api/submittals/package/:id/status', requireAuth, (req, res) => {
    try {
      const { status } = req.body;
      if (!['draft', 'review', 'approved', 'submitted', 'rejected'].includes(status)) {
        return res.status(400).json({ error: 'Invalid status' });
      }
      stmts.updateSubmittalPackageStatus.run(status, parseInt(req.params.id));
      res.json({ success: true });
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  // DELETE /api/submittals/package/:id
  router.delete('/api/submittals/package/:id', requireAuth, (req, res) => {
    try {
      stmts.deleteSubmittalPackage.run(parseInt(req.params.id));
      res.json({ success: true });
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  // ═══════════════════════════════════════════════════════════
  // SUBMITTAL LIBRARY — aggregated from Plexxis + server + uploads
  // ═══════════════════════════════════════════════════════════

  // GET /api/submittal-library — unified library from all sources
  router.get('/api/submittal-library', requireAuth, async (req, res) => {
    try {
      const library = [];

      // Source 1: Manually uploaded library docs
      const uploads = stmts.getLibraryDocs.all();
      for (const u of uploads) {
        library.push({
          id: 'upload-' + u.id,
          source: 'upload',
          name: u.name,
          division: u.division,
          doc_type: u.doc_type,
          file_name: u.file_name,
          description: u.description,
          uploaded_by: u.uploaded_by,
          date: u.created_at,
          job_number: null,
          job_name: null,
        });
      }

      // Source 2: AI-generated packages from this server
      const allPackages = db.prepare('SELECT sp.*, j.name as job_name, j.job_number, j.division FROM submittal_packages sp JOIN jobs j ON sp.job_id = j.id WHERE sp.status != \'error\' ORDER BY sp.created_at DESC').all();
      for (const p of allPackages) {
        library.push({
          id: 'pkg-' + p.id,
          source: 'generated',
          name: p.title,
          division: p.division,
          doc_type: 'generated_package',
          file_name: null,
          description: p.spec_section ? `Spec ${p.spec_section} — ${p.status}` : p.status,
          uploaded_by: p.generated_by,
          date: p.generated_at || p.created_at,
          job_number: p.job_number,
          job_name: p.job_name,
          status: p.status,
          has_cover_sheet: !!p.cover_sheet,
          has_compliance_matrix: !!p.compliance_matrix,
          has_product_data: !!p.product_data,
        });
      }

      // Source 3: Plexxis reference documents (all jobs)
      const plexxis = getPlexxis();
      if (plexxis) {
        try {
          const refDocs = await plexxis.getJobReferenceDocuments(null);
          for (const rd of refDocs) {
            library.push({
              id: 'plexxis-ref-' + rd.ref_doc_id,
              source: 'plexxis',
              name: rd.description || rd.document_type || 'Plexxis Document',
              division: null,
              doc_type: rd.document_type || 'reference',
              file_name: null,
              description: rd.document_type ? `Type: ${rd.document_type}` : null,
              uploaded_by: null,
              date: rd.reference_date || rd.create_date,
              job_number: rd.job_number,
              job_name: rd.job_name,
              ref_doc_id: rd.ref_doc_id,
              ref_doc_type_id: rd.ref_doc_type_id,
            });
          }
        } catch (e) {
          console.error('Plexxis library fetch error:', e.message);
        }
      }

      // Sort by date descending
      library.sort((a, b) => (b.date || '').localeCompare(a.date || ''));

      res.json(library);
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  // GET /api/submittal-library/stats — summary counts by source
  router.get('/api/submittal-library/stats', requireAuth, async (req, res) => {
    try {
      const uploadCount = stmts.getLibraryDocs.all().length;
      const pkgCount = db.prepare('SELECT COUNT(*) as cnt FROM submittal_packages WHERE status != \'error\'').get().cnt;
      let plexxisCount = 0;
      const plexxis = getPlexxis();
      if (plexxis) {
        try {
          const refDocs = await plexxis.getJobReferenceDocuments(null);
          plexxisCount = refDocs.length;
        } catch {}
      }
      res.json({ uploads: uploadCount, generated: pkgCount, plexxis: plexxisCount, total: uploadCount + pkgCount + plexxisCount });
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  // POST /api/submittal-library — manual upload to library
  router.post('/api/submittal-library', requireAuth, upload.single('file'), (req, res) => {
    try {
      const { name, division, doc_type, description } = req.body;
      if (!name) return res.status(400).json({ error: 'name is required' });
      if (!req.file) return res.status(400).json({ error: 'file is required' });

      const id = stmts.createLibraryDoc.run({
        name,
        division: division || null,
        doc_type: doc_type || 'template',
        file_name: req.file.originalname,
        file_data: req.file.buffer.toString('base64'),
        mime_type: req.file.mimetype,
        description: description || null,
        uploaded_by: req.user.display_name,
      }).lastInsertRowid;

      res.json({ id: Number(id), success: true });
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  // DELETE /api/submittal-library/:id — only for uploaded docs
  router.delete('/api/submittal-library/:id', requireAuth, (req, res) => {
    try {
      stmts.deleteLibraryDoc.run(parseInt(req.params.id));
      res.json({ success: true });
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  // ═══════════════════════════════════════════════════════════
  // AI GENERATION — Background processor
  // ═══════════════════════════════════════════════════════════

  async function generatePackageAsync(pkgId, job, title, specSection, sourceDocs) {
    const Anthropic = require('@anthropic-ai/sdk');
    const client = new Anthropic();

    // Build document content blocks for Claude
    const contentBlocks = [];

    // Add each uploaded document
    for (const doc of sourceDocs) {
      const supportedDocTypes = ['application/pdf', 'image/png', 'image/jpeg', 'image/gif', 'image/webp'];
      if (supportedDocTypes.includes(doc.mime_type)) {
        contentBlocks.push({
          type: 'document',
          source: { type: 'base64', media_type: doc.mime_type, data: doc.data },
        });
      }
      contentBlocks.push({
        type: 'text',
        text: `[Uploaded file: ${doc.name} (${doc.mime_type}, ${Math.round(doc.size / 1024)}KB)]`,
      });
    }

    // Check for library templates to reference
    const libraryDocs = stmts.getLibraryDocs.all();
    const libraryContext = libraryDocs.length > 0
      ? `\n\nREFERENCE LIBRARY: ${libraryDocs.length} past submittal packages are available. Their names: ${libraryDocs.map(d => d.name).join(', ')}. Match their professional format and style.`
      : '';

    // Main generation prompt
    contentBlocks.push({
      type: 'text',
      text: `You are a construction submittal package generator for James River Exteriors (JRE), a specialty subcontractor in masonry, stone, siding, EIFS/stucco, and joint sealants.

PROJECT CONTEXT:
- Job: ${job.name}
- Division: ${job.division}
- Location: ${job.location || 'Not specified'}
- PM: ${job.pm}
- Job Number: ${job.job_number || 'Not assigned'}
${specSection ? `- Spec Section: ${specSection}` : ''}
${libraryContext}

TASK: Generate a professional submittal package for "${title}" based on the uploaded documents. The package must include:

1. COVER_SHEET — Return as a JSON object with these fields:
   - project_name, project_location, submittal_title, spec_section, submittal_number, date,
   - contractor (always "James River Exteriors"), contractor_address, contractor_contact (PM name),
   - gc_name (extract from docs if available), architect (extract if available),
   - description (2-3 sentence summary of what's being submitted)

2. COMPLIANCE_MATRIX — Return as a JSON array of objects, each with:
   - spec_requirement (the spec clause or requirement text),
   - product_proposed (the specific product/material being proposed),
   - manufacturer (manufacturer name),
   - compliant ("yes", "no", or "partial"),
   - notes (any clarifications, substitutions, or exceptions)

3. PRODUCT_DATA — Return as a JSON array of objects, each with:
   - product_name, manufacturer, model_number (if found),
   - description (what it is and its application),
   - key_properties (array of strings: dimensions, strength, color, finish, etc.),
   - standards_compliance (array of ASTM/ANSI/ICC standards it meets),
   - installation_notes (brief installation requirements if found in docs)

4. NARRATIVE — A professional submittal narrative (2-4 paragraphs) summarizing:
   - What materials/products are being submitted
   - How they comply with the project specifications
   - Any exceptions, substitutions, or clarifications
   - Recommended testing or mock-up requirements if applicable

Return ONLY valid JSON in this exact format (no markdown, no preamble):
{
  "cover_sheet": { ... },
  "compliance_matrix": [ ... ],
  "product_data": [ ... ],
  "narrative": "..."
}`,
    });

    const response = await client.messages.create({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 8000,
      messages: [{ role: 'user', content: contentBlocks }],
    });

    const text = response.content.map(b => b.text || '').join('');
    const clean = text.replace(/```json|```/g, '').trim();
    const result = JSON.parse(clean);

    // Store the generated package
    db.prepare(`UPDATE submittal_packages SET
      status = 'draft',
      generated_package = ?,
      cover_sheet = ?,
      compliance_matrix = ?,
      product_data = ?,
      generated_at = datetime('now'),
      updated_at = datetime('now')
    WHERE id = ?`).run(
      result.narrative || '',
      JSON.stringify(result.cover_sheet || {}),
      JSON.stringify(result.compliance_matrix || []),
      JSON.stringify(result.product_data || []),
      pkgId,
    );
  }

  return router;
};
