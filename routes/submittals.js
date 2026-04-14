const express = require('express');
const router = express.Router();
const multer = require('multer');
const catalog = require('../submittal-catalog');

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

  // GET /api/submittals/package/:id/pdf — generate & download PDF
  // Supports ?token= query param for direct download links (no Bearer header)
  router.get('/api/submittals/package/:id/pdf', (req, res, next) => {
    if (req.headers.authorization) return requireAuth(req, res, next);
    const token = req.query.token;
    if (!token) return res.status(401).json({ error: 'No token provided' });
    try {
      const jwt = require('jsonwebtoken');
      const { JWT_KEY } = require('../auth');
      req.user = jwt.verify(token, JWT_KEY);
      next();
    } catch { return res.status(401).json({ error: 'Invalid token' }); }
  }, (req, res) => {
    try {
      const pkg = stmts.getSubmittalPackage.get(parseInt(req.params.id));
      if (!pkg) return res.status(404).json({ error: 'Package not found' });
      if (pkg.status === 'generating') return res.status(409).json({ error: 'Package is still generating' });

      let coverSheet = pkg.cover_sheet;
      let matrix = pkg.compliance_matrix;
      let products = pkg.product_data;
      try { coverSheet = JSON.parse(coverSheet); } catch { coverSheet = {}; }
      try { matrix = JSON.parse(matrix); } catch { matrix = []; }
      try { products = JSON.parse(products); } catch { products = []; }

      const job = stmts.getJobById.get(pkg.job_id);

      const PDFDocument = require('pdfkit');
      const doc = new PDFDocument({ size: 'LETTER', margins: { top: 60, bottom: 60, left: 60, right: 60 } });

      const filename = `${(pkg.title || 'Submittal').replace(/[^a-zA-Z0-9 ]/g, '').replace(/\s+/g, '_')}_Package.pdf`;
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      doc.pipe(res);

      const PAGE_W = 612 - 120; // letter width minus margins
      const BRAND_BLUE = '#1e3a8a';
      const BRAND_DARK = '#0f172a';
      const GRAY = '#64748b';
      const LIGHT_GRAY = '#e2e8f0';
      const BLACK = '#1e293b';

      // ── COVER PAGE ──
      doc.rect(0, 0, 612, 792).fill('#f8fafc');

      // Top accent bar
      const grad = doc.linearGradient(0, 0, 612, 0);
      grad.stop(0, BRAND_BLUE).stop(1, '#7c3aed');
      doc.rect(0, 0, 612, 8).fill(grad);

      // Company header
      doc.fontSize(28).font('Helvetica-Bold').fillColor(BRAND_DARK)
        .text('JAMES RIVER EXTERIORS', 60, 80, { width: PAGE_W, align: 'center' });
      doc.fontSize(10).font('Helvetica').fillColor(GRAY)
        .text('Specialty Exterior Contractor', 60, 115, { width: PAGE_W, align: 'center' });

      // Divider
      doc.moveTo(60, 145).lineTo(552, 145).strokeColor(LIGHT_GRAY).lineWidth(1).stroke();

      // SUBMITTAL PACKAGE title
      doc.fontSize(12).font('Helvetica-Bold').fillColor(BRAND_BLUE)
        .text('SUBMITTAL PACKAGE', 60, 165, { width: PAGE_W, align: 'center', characterSpacing: 3 });

      // Package title
      doc.fontSize(20).font('Helvetica-Bold').fillColor(BRAND_DARK)
        .text(pkg.title || 'Untitled', 60, 200, { width: PAGE_W, align: 'center' });

      if (pkg.spec_section) {
        doc.fontSize(12).font('Helvetica').fillColor(GRAY)
          .text(`Specification Section: ${pkg.spec_section}`, 60, 230, { width: PAGE_W, align: 'center' });
      }

      // Cover sheet info grid
      const csY = 280;
      const csFields = [
        ['Project', coverSheet.project_name],
        ['Location', coverSheet.project_location],
        ['General Contractor', coverSheet.gc_name],
        ['Architect', coverSheet.architect],
        ['Contractor', 'James River Exteriors'],
        ['Project Manager', coverSheet.contractor_contact || (job && job.pm) || ''],
        ['Submittal No.', coverSheet.submittal_number],
        ['Date', coverSheet.date || new Date().toLocaleDateString()],
        ['Division', job ? job.division : ''],
        ['Job Number', coverSheet.job_number || (job ? job.job_number : '') || ''],
      ].filter(([, v]) => v);

      // Draw info box
      const boxH = Math.ceil(csFields.length / 2) * 28 + 24;
      doc.roundedRect(60, csY - 12, PAGE_W, boxH, 4).fillAndStroke('#f1f5f9', LIGHT_GRAY);

      csFields.forEach(([label, value], i) => {
        const col = i % 2;
        const row = Math.floor(i / 2);
        const x = 76 + col * (PAGE_W / 2);
        const y = csY + row * 28;
        doc.fontSize(8).font('Helvetica-Bold').fillColor(GRAY).text(label.toUpperCase(), x, y);
        doc.fontSize(11).font('Helvetica').fillColor(BLACK).text(value || '—', x, y + 11, { width: PAGE_W / 2 - 32 });
      });

      // Description
      if (coverSheet.description) {
        const descY = csY + boxH + 16;
        doc.fontSize(8).font('Helvetica-Bold').fillColor(GRAY).text('DESCRIPTION', 60, descY);
        doc.fontSize(11).font('Helvetica').fillColor(BLACK).text(coverSheet.description, 60, descY + 14, { width: PAGE_W, lineGap: 3 });
      }

      // Footer on cover
      doc.fontSize(8).font('Helvetica').fillColor(GRAY)
        .text(`Generated ${new Date().toLocaleDateString()} by ${pkg.generated_by || 'JRE Portal'}`, 60, 720, { width: PAGE_W, align: 'center' });
      doc.fontSize(7).fillColor(LIGHT_GRAY)
        .text('Confidential — James River Exteriors', 60, 735, { width: PAGE_W, align: 'center' });

      // ── COMPLIANCE MATRIX ──
      if (matrix && matrix.length > 0) {
        doc.addPage();

        // Header bar
        doc.rect(0, 0, 612, 8).fill(BRAND_BLUE);
        doc.fontSize(16).font('Helvetica-Bold').fillColor(BRAND_DARK)
          .text('Compliance Matrix', 60, 40);
        doc.fontSize(9).font('Helvetica').fillColor(GRAY)
          .text(pkg.title, 60, 60);
        doc.moveTo(60, 78).lineTo(552, 78).strokeColor(LIGHT_GRAY).lineWidth(1).stroke();

        // Table header
        const cols = [
          { label: 'SPEC REQUIREMENT', width: 150 },
          { label: 'PRODUCT PROPOSED', width: 120 },
          { label: 'MANUFACTURER', width: 90 },
          { label: 'STATUS', width: 50 },
          { label: 'NOTES', width: 82 },
        ];
        let ty = 92;
        let cx = 60;
        doc.rect(60, ty, PAGE_W, 18).fill('#f1f5f9');
        cols.forEach(col => {
          doc.fontSize(7).font('Helvetica-Bold').fillColor(GRAY).text(col.label, cx + 4, ty + 5, { width: col.width - 8 });
          cx += col.width;
        });
        ty += 18;

        matrix.forEach((row, idx) => {
          // Check if we need a new page
          if (ty > 700) {
            doc.addPage();
            doc.rect(0, 0, 612, 8).fill(BRAND_BLUE);
            ty = 40;
            // Re-draw header
            cx = 60;
            doc.rect(60, ty, PAGE_W, 18).fill('#f1f5f9');
            cols.forEach(col => {
              doc.fontSize(7).font('Helvetica-Bold').fillColor(GRAY).text(col.label, cx + 4, ty + 5, { width: col.width - 8 });
              cx += col.width;
            });
            ty += 18;
          }

          // Measure row height based on longest text
          const reqHeight = doc.heightOfString(row.spec_requirement || '', { width: 142, fontSize: 8 });
          const rowH = Math.max(reqHeight + 8, 24);

          if (idx % 2 === 0) doc.rect(60, ty, PAGE_W, rowH).fill('#fafbfc');

          cx = 60;
          doc.fontSize(8).font('Helvetica').fillColor(BLACK)
            .text(row.spec_requirement || '', cx + 4, ty + 4, { width: cols[0].width - 8 });
          cx += cols[0].width;
          doc.fontSize(8).font('Helvetica-Bold').fillColor(BLACK)
            .text(row.product_proposed || '', cx + 4, ty + 4, { width: cols[1].width - 8 });
          cx += cols[1].width;
          doc.fontSize(8).font('Helvetica').fillColor(GRAY)
            .text(row.manufacturer || '', cx + 4, ty + 4, { width: cols[2].width - 8 });
          cx += cols[2].width;

          // Compliance badge
          const compColor = row.compliant === 'yes' ? '#16a34a' : row.compliant === 'partial' ? '#d97706' : '#dc2626';
          const compLabel = (row.compliant || '?').toUpperCase();
          doc.fontSize(7).font('Helvetica-Bold').fillColor(compColor)
            .text(compLabel, cx + 4, ty + 4, { width: cols[3].width - 8 });
          cx += cols[3].width;

          doc.fontSize(7).font('Helvetica').fillColor(GRAY)
            .text(row.notes || '—', cx + 4, ty + 4, { width: cols[4].width - 8 });

          ty += rowH;
          doc.moveTo(60, ty).lineTo(552, ty).strokeColor(LIGHT_GRAY).lineWidth(0.5).stroke();
        });
      }

      // ── PRODUCT DATA ──
      if (products && products.length > 0) {
        doc.addPage();
        doc.rect(0, 0, 612, 8).fill(BRAND_BLUE);
        doc.fontSize(16).font('Helvetica-Bold').fillColor(BRAND_DARK)
          .text('Product Data', 60, 40);
        doc.moveTo(60, 62).lineTo(552, 62).strokeColor(LIGHT_GRAY).lineWidth(1).stroke();

        let py = 76;
        products.forEach((p, idx) => {
          if (py > 660) {
            doc.addPage();
            doc.rect(0, 0, 612, 8).fill(BRAND_BLUE);
            py = 40;
          }

          // Product card
          doc.roundedRect(60, py, PAGE_W, 0.1, 0).stroke('#ffffff'); // invisible, just for positioning
          doc.fontSize(13).font('Helvetica-Bold').fillColor(BRAND_DARK)
            .text(p.product_name || 'Product', 60, py);
          doc.fontSize(9).font('Helvetica').fillColor(GRAY)
            .text(`${p.manufacturer || ''}${p.model_number ? '  |  Model: ' + p.model_number : ''}`, 60, py + 17);
          py += 34;

          if (p.description) {
            doc.fontSize(9).font('Helvetica').fillColor(BLACK)
              .text(p.description, 60, py, { width: PAGE_W, lineGap: 2 });
            py += doc.heightOfString(p.description, { width: PAGE_W, fontSize: 9 }) + 8;
          }

          if (p.key_properties && p.key_properties.length > 0) {
            doc.fontSize(7).font('Helvetica-Bold').fillColor(GRAY).text('KEY PROPERTIES', 60, py);
            py += 12;
            doc.fontSize(8).font('Helvetica').fillColor(BLACK)
              .text(p.key_properties.join('  •  '), 72, py, { width: PAGE_W - 12, lineGap: 2 });
            py += doc.heightOfString(p.key_properties.join('  •  '), { width: PAGE_W - 12, fontSize: 8 }) + 8;
          }

          if (p.standards_compliance && p.standards_compliance.length > 0) {
            doc.fontSize(7).font('Helvetica-Bold').fillColor(GRAY).text('STANDARDS COMPLIANCE', 60, py);
            py += 12;
            doc.fontSize(8).font('Helvetica').fillColor(BRAND_BLUE)
              .text(p.standards_compliance.join('  |  '), 72, py, { width: PAGE_W - 12 });
            py += 14;
          }

          if (p.installation_notes) {
            doc.fontSize(7).font('Helvetica-Bold').fillColor(GRAY).text('INSTALLATION NOTES', 60, py);
            py += 12;
            doc.fontSize(8).font('Helvetica').fillColor(BLACK)
              .text(p.installation_notes, 72, py, { width: PAGE_W - 12, lineGap: 2 });
            py += doc.heightOfString(p.installation_notes, { width: PAGE_W - 12, fontSize: 8 }) + 8;
          }

          // Divider between products
          if (idx < products.length - 1) {
            py += 4;
            doc.moveTo(60, py).lineTo(552, py).strokeColor(LIGHT_GRAY).lineWidth(0.5).stroke();
            py += 12;
          }
        });
      }

      // ── NARRATIVE ──
      if (pkg.generated_package) {
        doc.addPage();
        doc.rect(0, 0, 612, 8).fill(BRAND_BLUE);
        doc.fontSize(16).font('Helvetica-Bold').fillColor(BRAND_DARK)
          .text('Submittal Narrative', 60, 40);
        doc.moveTo(60, 62).lineTo(552, 62).strokeColor(LIGHT_GRAY).lineWidth(1).stroke();

        doc.fontSize(10).font('Helvetica').fillColor(BLACK)
          .text(pkg.generated_package, 60, 80, { width: PAGE_W, lineGap: 4, paragraphGap: 8 });
      }

      // Page numbers on all pages
      const pages = doc.bufferedPageRange();
      for (let i = pages.start; i < pages.start + pages.count; i++) {
        doc.switchToPage(i);
        doc.fontSize(7).font('Helvetica').fillColor(GRAY)
          .text(`Page ${i + 1} of ${pages.count}`, 60, 752, { width: PAGE_W, align: 'right' });
        if (i > 0) {
          doc.fontSize(7).fillColor(LIGHT_GRAY)
            .text('James River Exteriors — Submittal Package', 60, 752, { width: PAGE_W, align: 'left' });
        }
      }

      doc.end();
    } catch (e) {
      console.error('PDF generation error:', e);
      if (!res.headersSent) res.status(500).json({ error: safeError(e) });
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

  // POST /api/submittals/package/:id/send — Email submittal PDF to GC and update status
  router.post('/api/submittals/package/:id/send', requireAuth, async (req, res) => {
    try {
      const pkgId = parseInt(req.params.id);
      const pkg = stmts.getSubmittalPackageById.get(pkgId);
      if (!pkg) return res.status(404).json({ error: 'Package not found' });

      const { to_email, cc_email, message } = req.body;
      if (!to_email) return res.status(400).json({ error: 'Recipient email (to_email) required' });

      const job = stmts.getJobById.get(pkg.job_id);
      const subject = 'Submittal ' + (pkg.submittal_number || '#' + pkg.id) + ' — ' + (pkg.title || '') + ' — ' + (job ? job.name : '');

      // Generate PDF in memory
      const PDFDocument = require('pdfkit');
      const doc = new PDFDocument({ margin: 50 });
      const chunks = [];
      doc.on('data', c => chunks.push(c));
      const pdfReady = new Promise(resolve => doc.on('end', resolve));

      doc.font('Helvetica-Bold').fontSize(16).text('Submittal Package', { align: 'center' });
      doc.moveDown(0.5);
      doc.fontSize(12).text(pkg.title || '', { align: 'center' });
      doc.moveDown(1);
      doc.font('Helvetica').fontSize(10);
      if (pkg.submittal_number) doc.text('Submittal #: ' + pkg.submittal_number);
      if (pkg.spec_section) doc.text('Spec Section: ' + pkg.spec_section);
      if (job) doc.text('Project: ' + job.name);
      doc.text('Date: ' + new Date().toISOString().split('T')[0]);
      doc.text('Prepared by: James River Exteriors');
      doc.moveDown(1);

      // Cover sheet
      let coverSheet = pkg.cover_sheet;
      if (typeof coverSheet === 'string') try { coverSheet = JSON.parse(coverSheet); } catch(e) { coverSheet = {}; }
      if (coverSheet && coverSheet.description) {
        doc.font('Helvetica-Bold').text('Description:');
        doc.font('Helvetica').text(coverSheet.description);
        doc.moveDown(1);
      }

      // Product data
      let products = pkg.product_data;
      if (typeof products === 'string') try { products = JSON.parse(products); } catch(e) { products = []; }
      if (products && products.length > 0) {
        doc.font('Helvetica-Bold').text('Products:');
        products.forEach(p => {
          doc.font('Helvetica').text('- ' + (p.product_name || p.name || 'Item') + (p.manufacturer ? ' (' + p.manufacturer + ')' : ''));
        });
      }

      doc.end();
      await pdfReady;
      const pdfBuffer = Buffer.concat(chunks);

      // Try to send email
      try {
        const nodemailer = require('nodemailer');
        const transporter = nodemailer.createTransport({
          host: process.env.SMTP_HOST || 'smtp.office365.com',
          port: parseInt(process.env.SMTP_PORT || '587'),
          secure: false,
          auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
        });

        await transporter.sendMail({
          from: process.env.SMTP_FROM || process.env.SMTP_USER || 'portal@jreexteriors.com',
          to: to_email,
          cc: cc_email || undefined,
          subject,
          text: message || 'Please find attached submittal package ' + (pkg.submittal_number || '#' + pkg.id) + ' for ' + (job ? job.name : 'this project') + '.\n\nPrepared by James River Exteriors.',
          attachments: [{
            filename: 'Submittal_' + (pkg.submittal_number || pkg.id) + '.pdf',
            content: pdfBuffer,
            contentType: 'application/pdf',
          }],
        });

        // Update status to submitted with sent date
        stmts.updateSubmittalPackageStatus.run('submitted', pkgId);
        db.prepare("UPDATE submittal_packages SET submitted_at=datetime('now'), submitted_to=? WHERE id=?").run(to_email, pkgId);

        res.json({ success: true, message: 'Submittal emailed to ' + to_email });
      } catch (emailErr) {
        // Email not configured — still update status
        stmts.updateSubmittalPackageStatus.run('submitted', pkgId);
        db.prepare("UPDATE submittal_packages SET submitted_at=datetime('now'), submitted_to=? WHERE id=?").run(to_email, pkgId);
        res.json({ success: true, email_error: 'SMTP not configured — status updated but email not sent. PDF available for manual download.', pdf_base64: pdfBuffer.toString('base64') });
      }
    } catch (e) {
      console.error('[Submittals] Send error:', e.message);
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
  // SUBMITTAL CATALOG — Product recommendations & smart generate
  // ═══════════════════════════════════════════════════════════

  // GET /api/submittal-catalog — full catalog, optionally filtered by division
  router.get('/api/submittal-catalog', requireAuth, (req, res) => {
    try {
      const { division } = req.query;
      const products = division ? catalog.getCatalogForDivision(division) : catalog.BASE_GUIDELINES;
      // Group by category
      const grouped = {};
      for (const p of products) {
        const cat = p.category || 'Other';
        if (!grouped[cat]) grouped[cat] = [];
        grouped[cat].push(p);
      }
      res.json({ products, grouped, count: products.length });
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  // GET /api/submittal-catalog/:jobId/recommend — smart product recommendations for a job
  router.get('/api/submittal-catalog/:jobId/recommend', requireAuth, (req, res) => {
    try {
      const jobId = parseInt(req.params.jobId);
      const job = stmts.getJobById.get(jobId);
      if (!job) return res.status(404).json({ error: 'Job not found' });

      // Gather all context
      const worksheetItems = stmts.getWorksheetItems.all(jobId);

      // Get scope notes from genesis intake
      let scopeNotes = '';
      try {
        const intake = db.prepare('SELECT scope_notes, gc_name FROM genesis_intake WHERE job_id = ? ORDER BY id DESC LIMIT 1').get(jobId);
        if (intake) scopeNotes = intake.scope_notes || '';
      } catch {}

      // Get spec text from query or job docs
      const specText = req.query.spec_text || '';

      const recommendation = catalog.buildRecommendation({
        division: job.division,
        scopeNotes,
        specText,
        worksheetItems,
      });

      res.json({
        job_id: jobId,
        division: job.division,
        job_name: job.name,
        ...recommendation,
        worksheet_material_count: worksheetItems.filter(w => w.expense_type === 'Material' || w.tab === 'MAT').length,
        has_genesis_data: !!scopeNotes,
      });
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  // POST /api/submittals/:jobId/smart-generate — generate from catalog + worksheet + uploaded docs
  // This is the upgraded generate that uses real product data instead of AI guessing
  router.post('/api/submittals/:jobId/smart-generate', requireAuth, upload.array('files', 10), async (req, res) => {
    const jobId = parseInt(req.params.jobId);
    const job = stmts.getJobById.get(jobId);
    if (!job) return res.status(404).json({ error: 'Job not found' });

    if (!process.env.ANTHROPIC_API_KEY) {
      return res.status(503).json({ error: 'AI not configured — set ANTHROPIC_API_KEY' });
    }

    const { title, spec_section, selected_products } = req.body;
    if (!title) return res.status(400).json({ error: 'title is required' });

    // Build source docs from uploaded files (optional for smart generate)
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

    // Parse selected products (PM picks from catalog)
    let selectedProducts = [];
    try {
      selectedProducts = selected_products ? JSON.parse(selected_products) : [];
    } catch {}

    // Get worksheet items for this job
    const worksheetItems = stmts.getWorksheetItems.all(jobId);

    // Get genesis data
    let genesisData = null;
    try {
      genesisData = db.prepare('SELECT * FROM genesis_intake WHERE job_id = ? ORDER BY id DESC LIMIT 1').get(jobId);
    } catch {}

    // If no products selected, auto-recommend
    let catalogProducts;
    if (selectedProducts.length > 0) {
      // Use PM's selections from catalog
      catalogProducts = selectedProducts.map(name =>
        catalog.BASE_GUIDELINES.find(g => g.product === name)
      ).filter(Boolean);
    } else {
      // Auto-recommend based on division + worksheet + scope
      const rec = catalog.buildRecommendation({
        division: job.division,
        scopeNotes: genesisData ? genesisData.scope_notes : '',
        specText: spec_section || '',
        worksheetItems,
      });
      catalogProducts = rec.recommended;
    }

    // Create package record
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

    res.json({ id: Number(pkgId), status: 'generating', message: 'Smart submittal generation started', products_used: catalogProducts.length });

    // Background generation with catalog + worksheet context
    smartGenerateAsync(pkgId, job, title, spec_section, sourceDocs, catalogProducts, worksheetItems, genesisData).catch(err => {
      console.error('Smart submittal generation error:', err.message);
      db.prepare('UPDATE submittal_packages SET status = ?, generated_package = ?, updated_at = datetime(\'now\') WHERE id = ?')
        .run('error', JSON.stringify({ error: err.message }), pkgId);
    });
  });

  // POST /api/submittals/:jobId/generate-from-notes — Generate submittal from PM material notes
  router.post('/api/submittals/:jobId/generate-from-notes', requireAuth, async (req, res) => {
    const jobId = parseInt(req.params.jobId);
    const job = stmts.getJobById.get(jobId);
    if (!job) return res.status(404).json({ error: 'Job not found' });

    if (!process.env.ANTHROPIC_API_KEY) {
      return res.status(503).json({ error: 'AI not configured — set ANTHROPIC_API_KEY' });
    }

    const { title, spec_section } = req.body;
    if (!title) return res.status(400).json({ error: 'title is required' });

    // Get product specs with PM notes
    const specs = stmts.getProductSpecs.all(jobId).filter(s => s.pm_notes || s.brand);
    if (specs.length === 0) return res.status(400).json({ error: 'No material specs with PM notes found. Add notes to material lines first.' });

    // Get worksheet items for qty/cost context
    const worksheetItems = stmts.getWorksheetItems.all(jobId);
    const wsLookup = {};
    for (const w of worksheetItems) { wsLookup[w.id] = w; }

    // Build PM notes context for AI
    let pmNotesContext = '\n\nPM MATERIAL SPECIFICATIONS (Primary source — use these exact products):';
    specs.forEach((spec, i) => {
      const ws = spec.worksheet_item_id ? wsLookup[spec.worksheet_item_id] : null;
      pmNotesContext += `\nLine ${i + 1}: ${spec.generic_description}`;
      if (spec.pm_notes) pmNotesContext += `\n  PM Notes: "${spec.pm_notes}"`;
      if (spec.brand) pmNotesContext += `\n  Brand: ${spec.brand}`;
      if (spec.product_name) pmNotesContext += `\n  Product: ${spec.product_name}`;
      if (spec.vendor) pmNotesContext += `\n  Vendor: ${spec.vendor}`;
      if (ws) {
        if (ws.qty) pmNotesContext += `\n  Qty: ${Number(ws.qty).toLocaleString()} ${ws.unit || ''}`;
        if (ws.unit_cost) pmNotesContext += ` | Unit Cost: $${Number(ws.unit_cost).toFixed(2)}`;
      }
    });

    // Get genesis data
    let genesisData = null;
    try {
      genesisData = db.prepare('SELECT * FROM genesis_intake WHERE job_id = ? ORDER BY id DESC LIMIT 1').get(jobId);
    } catch {}

    // Use catalog as fallback context
    const catalogProducts = catalog.buildRecommendation({
      division: job.division,
      scopeNotes: genesisData ? genesisData.scope_notes : '',
      specText: spec_section || '',
      worksheetItems,
    }).recommended;

    // Create package record
    const pkgId = stmts.createSubmittalPackage.run({
      job_id: jobId,
      title,
      spec_section: spec_section || null,
      status: 'generating',
      source_docs: JSON.stringify([{ name: 'PM Material Notes', type: 'pm_notes', lines: specs.length }]),
      generated_package: null,
      cover_sheet: null,
      compliance_matrix: null,
      product_data: null,
      ai_model: 'claude-sonnet-4-20250514',
      generated_by: req.user.display_name,
      generated_at: null,
    }).lastInsertRowid;

    res.json({ id: Number(pkgId), status: 'generating', message: 'Submittal generation from PM notes started', lines_with_notes: specs.length });

    // Background generation with PM notes as primary context
    smartGenerateAsync(pkgId, job, title, spec_section, [], catalogProducts, worksheetItems, genesisData, pmNotesContext).catch(err => {
      console.error('PM notes submittal generation error:', err.message);
      db.prepare('UPDATE submittal_packages SET status = ?, generated_package = ?, updated_at = datetime(\'now\') WHERE id = ?')
        .run('error', JSON.stringify({ error: err.message }), pkgId);
    });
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

  // ═══════════════════════════════════════════════════════════
  // SMART GENERATION — Uses catalog + worksheet + genesis data
  // ═══════════════════════════════════════════════════════════

  async function smartGenerateAsync(pkgId, job, title, specSection, sourceDocs, catalogProducts, worksheetItems, genesisData, pmNotesContext) {
    const Anthropic = require('@anthropic-ai/sdk');
    const client = new Anthropic();

    const contentBlocks = [];

    // Add uploaded documents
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

    // Build the catalog context
    const catalogContext = catalog.formatCatalogForPrompt(catalogProducts);
    const worksheetContext = catalog.formatWorksheetForPrompt(worksheetItems);

    // Genesis context
    let genesisContext = '';
    if (genesisData) {
      genesisContext = '\n\nCONTRACT DATA (from Genesis intake):';
      if (genesisData.gc_name) genesisContext += `\n- General Contractor: ${genesisData.gc_name}`;
      if (genesisData.gc_contact_name) genesisContext += `\n- GC Contact: ${genesisData.gc_contact_name}`;
      if (genesisData.scope_notes) genesisContext += `\n- Scope: ${genesisData.scope_notes}`;
      if (genesisData.contract_value) genesisContext += `\n- Contract Value: $${Number(genesisData.contract_value).toLocaleString()}`;
      if (genesisData.location) genesisContext += `\n- Location: ${genesisData.location}`;
    }

    // Reference library for style
    const libraryDocs = stmts.getLibraryDocs.all();
    const libraryContext = libraryDocs.length > 0
      ? `\n\nREFERENCE LIBRARY: ${libraryDocs.length} past submittal packages available. Match their professional format.`
      : '';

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
${genesisContext}
${catalogContext}
${worksheetContext}
${pmNotesContext || ''}
${libraryContext}

TASK: Generate a professional submittal package for "${title}".

${pmNotesContext ? 'CRITICAL: The PM MATERIAL SPECIFICATIONS above are the PRIMARY source for product selection. Use the exact products, brands, and specifications the PM wrote in their notes. The JRE Product Catalog is a secondary reference. Do NOT substitute generic products or override PM selections.' : 'CRITICAL: You MUST use the products from the JRE PRODUCT CATALOG above as the primary materials. These are the actual products JRE installs. Do NOT substitute generic products or guess manufacturers.'} If the job material list includes specific quantities, reference those quantities.

The package must include:

1. COVER_SHEET — JSON object:
   - project_name, project_location, submittal_title, spec_section, submittal_number, date,
   - contractor (always "James River Exteriors"), contractor_address, contractor_contact (PM name),
   - gc_name, architect, description (2-3 sentence summary), job_number

2. COMPLIANCE_MATRIX — JSON array of objects:
   - spec_requirement, product_proposed (use EXACT product names from catalog),
   - manufacturer (use EXACT manufacturer from catalog), compliant ("yes"/"partial"/"no"), notes

3. PRODUCT_DATA — JSON array of objects:
   - product_name (from catalog), manufacturer (from catalog), model_number,
   - description, key_properties (array), standards_compliance (use standards from catalog), installation_notes

4. NARRATIVE — Professional submittal narrative (2-4 paragraphs) referencing the specific products from the catalog.

Return ONLY valid JSON:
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

  // ═══════════════════════════════════════════════════════════
  // PACKAGE BUILDER — Create submittal with doc slots, attach docs
  // ═══════════════════════════════════════════════════════════

  const DOC_TYPES = ['cover_sheet', 'product_data', 'color_chart', 'install_guide', 'warranty'];

  // POST /api/submittals/:jobId/create-package — Create a new submittal package with doc slots
  router.post('/api/submittals/:jobId/create-package', requireAuth, (req, res) => {
    try {
      const jobId = parseInt(req.params.jobId);
      const job = stmts.getJobById.get(jobId);
      if (!job) return res.status(404).json({ error: 'Job not found' });

      const { title, manufacturer, product_line, spec_section } = req.body;
      if (!title) return res.status(400).json({ error: 'title required' });

      // Create the package
      const pkgId = stmts.createSubmittalPackage.run({
        job_id: jobId, title,
        spec_section: spec_section || null,
        status: 'building',
        source_docs: null, generated_package: null,
        cover_sheet: null, compliance_matrix: null, product_data: null,
        ai_model: null, generated_by: req.user.display_name,
        generated_at: null,
      }).lastInsertRowid;

      // Create doc slots for each required doc type
      for (const docType of DOC_TYPES) {
        // Try to auto-find in library
        let libraryDoc = null;
        if (manufacturer && docType !== 'cover_sheet') {
          const q = `%${manufacturer}%`;
          const matches = stmts.searchSubmittalDocs.all({ q, doc_type: docType });
          if (product_line) {
            libraryDoc = matches.find(m => m.product_line && m.product_line.toLowerCase().includes(product_line.toLowerCase()));
          }
          if (!libraryDoc && matches.length > 0) libraryDoc = matches[0];
        }

        stmts.insertPackageDoc.run({
          package_id: Number(pkgId),
          doc_type: docType,
          doc_source: libraryDoc ? 'library' : 'missing',
          library_doc_id: libraryDoc ? libraryDoc.id : null,
          file_name: libraryDoc ? libraryDoc.file_name : null,
          file_data: null,
          mime_type: libraryDoc ? libraryDoc.mime_type : 'application/pdf',
          status: libraryDoc ? 'attached' : 'missing',
          notes: null,
          attached_by: libraryDoc ? 'Auto-matched from library' : null,
          attached_at: libraryDoc ? new Date().toISOString() : null,
        });
      }

      const pkg = stmts.getSubmittalPackage.get(Number(pkgId));
      const docs = stmts.getPackageDocs.all(Number(pkgId));
      res.json({ package: pkg, docs });
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  // GET /api/submittals/:jobId/package/:pkgId/docs — Get package with doc slots
  router.get('/api/submittals/:jobId/package/:pkgId/docs', requireAuth, (req, res) => {
    try {
      const pkg = stmts.getSubmittalPackage.get(parseInt(req.params.pkgId));
      if (!pkg) return res.status(404).json({ error: 'Package not found' });
      const docs = stmts.getPackageDocs.all(pkg.id);
      res.json({ package: pkg, docs });
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  // POST /api/submittals/:jobId/package/:pkgId/docs/:docId/upload — Upload a doc to a slot
  // If the slot is a "missing" placeholder, fills it. Otherwise adds a new doc alongside existing ones.
  router.post('/api/submittals/:jobId/package/:pkgId/docs/:docId/upload', requireAuth, upload.single('file'), (req, res) => {
    try {
      const docId = parseInt(req.params.docId);
      const pkgId = parseInt(req.params.pkgId);
      const doc = stmts.getPackageDoc.get(docId);
      if (!doc) return res.status(404).json({ error: 'Doc slot not found' });
      if (!req.file) return res.status(400).json({ error: 'No file uploaded' });

      const fileData = req.file.buffer.toString('base64');

      // Save to library for reuse
      const libResult = stmts.insertSubmittalDoc.run({
        manufacturer: req.body.manufacturer || 'Unknown',
        product_line: req.body.product_line || null,
        doc_type: doc.doc_type,
        doc_name: req.file.originalname,
        file_name: req.file.originalname,
        file_data: fileData,
        mime_type: req.file.mimetype,
        file_size: req.file.size,
        tags: null,
        uploaded_by: req.user.display_name,
      });
      const libDocId = libResult.lastInsertRowid;

      if (doc.status === 'missing') {
        // Fill the placeholder slot
        stmts.updatePackageDocAttach.run({
          id: docId, doc_source: 'upload', library_doc_id: Number(libDocId),
          file_name: req.file.originalname, file_data: fileData,
          mime_type: req.file.mimetype, status: 'attached',
          attached_by: req.user.display_name, attached_at: new Date().toISOString(),
        });
      } else {
        // Slot already has a doc — add a NEW row for the same doc_type
        stmts.insertPackageDoc.run({
          package_id: pkgId, doc_type: doc.doc_type, doc_source: 'upload',
          library_doc_id: Number(libDocId), file_name: req.file.originalname,
          file_data: fileData, mime_type: req.file.mimetype, status: 'attached',
          notes: null, attached_by: req.user.display_name, attached_at: new Date().toISOString(),
        });
      }

      const docs = stmts.getPackageDocs.all(pkgId);
      res.json({ docs });
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  // POST /api/submittals/:jobId/package/:pkgId/docs/:docId/attach-from-library — Attach from library
  router.post('/api/submittals/:jobId/package/:pkgId/docs/:docId/attach-from-library', requireAuth, (req, res) => {
    try {
      const docId = parseInt(req.params.docId);
      const { library_doc_id } = req.body;
      if (!library_doc_id) return res.status(400).json({ error: 'library_doc_id required' });

      const libDoc = stmts.getSubmittalDocMeta.get(library_doc_id);
      if (!libDoc) return res.status(404).json({ error: 'Library document not found' });

      stmts.updatePackageDocAttach.run({
        id: docId,
        doc_source: 'library',
        library_doc_id: libDoc.id,
        file_name: libDoc.file_name,
        file_data: null, // reference library, don't duplicate
        mime_type: libDoc.mime_type,
        status: 'attached',
        attached_by: req.user.display_name,
        attached_at: new Date().toISOString(),
      });

      res.json(stmts.getPackageDoc.get(docId));
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  // POST /api/submittals/:jobId/package/:pkgId/docs/:docId/remove — Remove attachment
  // If this is the last doc for its type, recreate a "missing" placeholder
  router.post('/api/submittals/:jobId/package/:pkgId/docs/:docId/remove', requireAuth, (req, res) => {
    try {
      const docId = parseInt(req.params.docId);
      const pkgId = parseInt(req.params.pkgId);
      const doc = stmts.getPackageDoc.get(docId);
      if (!doc) return res.status(404).json({ error: 'Not found' });

      const allForType = stmts.getPackageDocs.all(pkgId).filter(d => d.doc_type === doc.doc_type);

      if (allForType.length <= 1) {
        // Last doc for this type — reset to missing placeholder
        stmts.updatePackageDocAttach.run({
          id: docId, doc_source: 'missing', library_doc_id: null,
          file_name: null, file_data: null, mime_type: 'application/pdf',
          status: 'missing', attached_by: null, attached_at: null,
        });
      } else {
        // Multiple docs for this type — just delete this row
        stmts.deletePackageDoc.run(docId);
      }

      const docs = stmts.getPackageDocs.all(pkgId);
      res.json({ docs });
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  // GET /api/submittals/:jobId/package/:pkgId/export — Export combined PDF
  router.get('/api/submittals/:jobId/package/:pkgId/export', requireAuth, async (req, res) => {
    try {
      const { PDFDocument } = require('pdf-lib');
      const pkg = stmts.getSubmittalPackage.get(parseInt(req.params.pkgId));
      if (!pkg) return res.status(404).json({ error: 'Package not found' });

      const docs = stmts.getPackageDocs.all(pkg.id);
      const attachedDocs = docs.filter(d => d.status === 'attached');
      if (attachedDocs.length === 0) return res.status(400).json({ error: 'No documents attached to export' });

      const mergedPdf = await PDFDocument.create();

      for (const doc of attachedDocs) {
        let pdfBytes = null;
        if (doc.file_data) {
          pdfBytes = Buffer.from(doc.file_data, 'base64');
        } else if (doc.library_doc_id) {
          const libDoc = stmts.getSubmittalDoc.get(doc.library_doc_id);
          if (libDoc && libDoc.file_data) pdfBytes = Buffer.from(libDoc.file_data, 'base64');
        }
        if (pdfBytes && (doc.mime_type === 'application/pdf' || doc.file_name?.endsWith('.pdf'))) {
          try {
            const srcPdf = await PDFDocument.load(pdfBytes);
            const pages = await mergedPdf.copyPages(srcPdf, srcPdf.getPageIndices());
            for (const page of pages) mergedPdf.addPage(page);
          } catch (e) {
            console.warn(`[Export] Could not merge ${doc.file_name}:`, e.message);
          }
        }
      }

      const pdfBytes = await mergedPdf.save();
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${pkg.title.replace(/[^a-zA-Z0-9 ]/g, '')}.pdf"`);
      res.send(Buffer.from(pdfBytes));
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  return router;
};
