const express = require('express');
const router = express.Router();
const multer = require('multer');
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } });

module.exports = function ({ db, stmts, safeError, requireAuth, requireAdmin, webhookLimiter }) {

  // ── AI PARSING ──
  async function parseEmailAsync(emailId) {
    const email = stmts.getInboxEmailById.get(emailId);
    if (!email) return;

    const allJobs = stmts.getAllJobsFlat.all();
    const jobList = allJobs.map(j =>
      `ID:${j.id} | "${j.name}" | ${j.division} | ${j.location} | PM:${j.pm} | Status:${j.status} | Start:${j.start_date} | End:${j.end_date} | Progress:${j.progress}% | Milestone:${j.next_milestone || 'none'}${j.job_number ? ' | Job#:'+j.job_number : ''}`
    ).join('\n');

    const Anthropic = require('@anthropic-ai/sdk');
    const client = new Anthropic();

    const response = await client.messages.create({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 2000,
      system: `You are a construction project update parser for James River Exteriors (JRE).
JRE is a subcontractor specializing in exterior building envelope work: masonry, EIFS/stucco, siding, joint sealants, stone, waterproofing, and repairs.

You receive GC meeting minutes or schedule updates. Your job is to identify updates relevant to JRE's active jobs and suggest specific field changes.

Available fields to update: status, progress, start_date, end_date, next_milestone, notes, crew, site_super

Respond ONLY with a JSON array of suggestions. Each suggestion:
{
  "job_id": number,
  "job_name": "string",
  "field_name": "string",
  "suggested_value": "string",
  "reason": "Brief explanation of why this update is relevant"
}

If no relevant updates found, return an empty array: []

Rules:
- Only suggest changes that are clearly supported by the email content
- Match jobs by name, location, or project context
- Date format: YYYY-MM-DD
- Be conservative — don't guess. If uncertain, skip it.
- Focus on schedule changes, milestone updates, and status changes that affect JRE's work`,
      messages: [{
        role: 'user',
        content: `Here are JRE's current jobs:\n\n${jobList}\n\n---\n\nEmail from: ${email.sender}\nSubject: ${email.subject}\n\n${email.body_text}`
      }]
    });

    const text = response.content.map(b => b.text || '').join('');

    try {
      const jsonMatch = text.match(/\[[\s\S]*\]/);
      if (!jsonMatch) {
        stmts.updateInboxStatus.run('parsed_empty', emailId);
        return;
      }
      const suggestions = JSON.parse(jsonMatch[0]);
      if (!suggestions.length) {
        stmts.updateInboxStatus.run('parsed_empty', emailId);
        return;
      }
      db.transaction(() => {
        for (const s of suggestions) {
          const job = stmts.getJobById.get(s.job_id);
          stmts.createSuggestion.run({
            email_id: emailId, job_id: s.job_id,
            job_name: s.job_name || (job ? job.name : 'Unknown'),
            field_name: s.field_name, current_value: job ? String(job[s.field_name] || '') : '',
            suggested_value: String(s.suggested_value), reason: s.reason || '', status: 'pending',
          });
        }
      })();
      stmts.updateInboxStatus.run('parsed', emailId);
    } catch (parseErr) {
      console.error('JSON parse error:', parseErr, text);
      stmts.updateInboxStatus.run('parse_error', emailId);
    }
  }

  router.post('/api/inbox/webhook', webhookLimiter, upload.any(), async (req, res) => {
    const webhookSecret = process.env.INBOX_WEBHOOK_SECRET;
    if (webhookSecret && req.query.secret !== webhookSecret && req.headers['x-webhook-secret'] !== webhookSecret) {
      return res.status(403).json({ error: 'Invalid webhook secret' });
    }
    try {
      const sender = req.body.sender || req.body.from || '';
      const subject = req.body.subject || '(No subject)';
      let bodyText = req.body['body-plain'] || req.body['stripped-text'] || req.body.text || '';

      if (req.files && req.files.length > 0) {
        const pdfParse = require('pdf-parse');
        for (const file of req.files) {
          if (file.mimetype === 'application/pdf' || (file.originalname && file.originalname.toLowerCase().endsWith('.pdf'))) {
            try {
              const pdfData = await pdfParse(file.buffer);
              if (pdfData.text) {
                bodyText += '\n\n--- ATTACHMENT: ' + (file.originalname || 'document.pdf') + ' ---\n' + pdfData.text;
              }
            } catch (pdfErr) {
              console.error('PDF parse error for', file.originalname, pdfErr.message);
            }
          }
        }
      }

      const result = stmts.createInboxEmail.run({
        sender, subject, body_text: bodyText,
        raw_from: req.body.from || sender, status: 'received'
      });

      if (process.env.ANTHROPIC_API_KEY) {
        parseEmailAsync(result.lastInsertRowid).catch(err => console.error('Parse error:', err));
      }

      res.json({ success: true, id: result.lastInsertRowid });
    } catch (err) {
      console.error('Webhook error:', err);
      res.status(500).json({ error: 'Failed to process email' });
    }
  });

  router.post('/api/inbox/manual', requireAuth, async (req, res) => {
    const { sender, subject, body_text } = req.body;
    if (!body_text) return res.status(400).json({ error: 'Email text is required' });
    try {
      const result = stmts.createInboxEmail.run({
        sender: sender || req.user.display_name, subject: subject || 'Manual submission',
        body_text, raw_from: sender || req.user.display_name, status: 'received'
      });
      if (process.env.ANTHROPIC_API_KEY) {
        await parseEmailAsync(result.lastInsertRowid);
      }
      const email = stmts.getInboxEmailById.get(result.lastInsertRowid);
      const suggestions = stmts.getSuggestionsByEmail.all(result.lastInsertRowid);
      res.json({ email, suggestions });
    } catch (err) {
      console.error('Manual submit error:', err);
      res.status(500).json({ error: 'Failed to process' });
    }
  });

  router.post('/api/inbox/:id/parse', requireAuth, async (req, res) => {
    if (!process.env.ANTHROPIC_API_KEY) return res.status(400).json({ error: 'ANTHROPIC_API_KEY not configured' });
    try {
      await parseEmailAsync(req.params.id);
      const suggestions = stmts.getSuggestionsByEmail.all(req.params.id);
      res.json({ suggestions });
    } catch (err) {
      console.error('Parse error:', err);
      res.status(500).json({ error: 'Failed to parse' });
    }
  });

  router.get('/api/inbox', requireAuth, (req, res) => res.json(stmts.getInboxEmails.all()));

  router.get('/api/inbox/suggestions', requireAuth, (req, res) => {
    const pending = req.query.status === 'pending';
    res.json(pending ? stmts.getPendingSuggestions.all() : stmts.getAllSuggestions.all());
  });

  router.post('/api/inbox/suggestions/:id/approve', requireAuth, (req, res) => {
    const suggestion = db.prepare('SELECT * FROM inbox_suggestions WHERE id = ?').get(req.params.id);
    if (!suggestion) return res.status(404).json({ error: 'Not found' });
    const job = stmts.getJobById.get(suggestion.job_id);
    if (!job) return res.status(404).json({ error: 'Job not found' });

    if (req.user.role !== 'admin' && job.pm !== req.user.display_name) {
      return res.status(403).json({ error: 'Not authorized for this job' });
    }

    try {
      const updateData = {
        id: job.id, name: job.name, location: job.location, division: job.division,
        crew: job.crew, labor_type: job.labor_type, pm: job.pm, site_super: job.site_super,
        status: job.status, start_date: job.start_date, end_date: job.end_date,
        progress: job.progress, notes: job.notes, next_milestone: job.next_milestone,
        job_number: job.job_number,
        material_status: job.material_status || 'not_started', material_path: job.material_path || null,
        job_track: job.job_track || 'A',
      };

      if (suggestion.field_name === 'progress') {
        updateData.progress = parseInt(suggestion.suggested_value) || job.progress;
      } else if (suggestion.field_name in updateData) {
        updateData[suggestion.field_name] = suggestion.suggested_value;
      }

      db.transaction(() => {
        stmts.logChange.run(job.id, req.user.id, suggestion.field_name, suggestion.current_value, suggestion.suggested_value);
        stmts.updateJob.run(updateData);
        stmts.updateSuggestionStatus.run('approved', req.user.id, suggestion.id);
      })();
      res.json({ success: true });
    } catch (err) {
      console.error('Approve error:', err);
      res.status(500).json({ error: 'Failed to apply update: ' + (err.message || 'unknown error') });
    }
  });

  router.post('/api/inbox/suggestions/:id/reject', requireAuth, (req, res) => {
    stmts.updateSuggestionStatus.run('rejected', req.user.id, req.params.id);
    res.json({ success: true });
  });

  router.delete('/api/inbox/:id', requireAuth, requireAdmin, (req, res) => {
    stmts.deleteInboxEmail.run(req.params.id);
    res.json({ success: true });
  });

  return router;
};
