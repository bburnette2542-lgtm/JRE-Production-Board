require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const XLSX = require('xlsx');
const { db, stmts } = require('./db');
const { hashPassword, verifyPassword, generateToken, requireAuth, requireAdmin } = require('./auth');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json({ limit: '20mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// ── RATE LIMITING ──
function rateLimit({ windowMs = 15 * 60 * 1000, max = 100, message = 'Too many requests' } = {}) {
  const hits = new Map();
  // Clean up expired entries every 5 minutes
  setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of hits) {
      if (now - entry.start > windowMs) hits.delete(key);
    }
  }, 5 * 60 * 1000).unref();

  return (req, res, next) => {
    const key = req.ip || req.connection.remoteAddress;
    const now = Date.now();
    const entry = hits.get(key);
    if (!entry || now - entry.start > windowMs) {
      hits.set(key, { start: now, count: 1 });
      return next();
    }
    entry.count++;
    if (entry.count > max) {
      return res.status(429).json({ error: message });
    }
    next();
  };
}

// ── ERROR SANITIZATION ──
const IS_PROD = process.env.NODE_ENV === 'production';
function safeError(err, fallback = 'Internal server error') {
  if (IS_PROD) return fallback;
  return err.message || fallback;
}

const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 20, message: 'Too many login attempts. Try again in 15 minutes.' });
const webhookLimiter = rateLimit({ windowMs: 60 * 1000, max: 30, message: 'Too many webhook requests.' });

// ── AUTH ──
app.post('/api/login', loginLimiter, (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) return res.status(400).json({ error: 'Username and password required' });
  const user = stmts.getUserByUsername.get(username.toLowerCase());
  if (!user || !verifyPassword(password, user.password_hash)) return res.status(401).json({ error: 'Invalid credentials' });
  const token = generateToken(user);
  res.json({ token, user: { id: user.id, username: user.username, display_name: user.display_name, role: user.role } });
});

app.get('/api/me', requireAuth, (req, res) => {
  const user = stmts.getUserById.get(req.user.id);
  if (!user) return res.status(404).json({ error: 'User not found' });
  res.json(user);
});

// ── USERS ──
app.get('/api/users', requireAuth, (req, res) => res.json(stmts.getAllUsers.all()));

app.post('/api/users', requireAuth, requireAdmin, (req, res) => {
  const { username, password, display_name, role } = req.body;
  if (!username || !password || !display_name) return res.status(400).json({ error: 'Username, password, and display name required' });
  try {
    const hash = hashPassword(password);
    const result = stmts.createUser.run(username.toLowerCase(), hash, display_name, role || 'pm');
    res.json({ id: result.lastInsertRowid, username, display_name, role: role || 'pm' });
  } catch (err) {
    if (err.message.includes('UNIQUE')) return res.status(409).json({ error: 'Username already exists' });
    res.status(500).json({ error: 'Failed to create user' });
  }
});

app.put('/api/users/:id', requireAuth, requireAdmin, (req, res) => {
  const userId = parseInt(req.params.id);
  if (isNaN(userId)) return res.status(400).json({ error: 'Invalid user id' });
  const existing = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  if (!existing) return res.status(404).json({ error: 'User not found' });
  const { role, password, display_name } = req.body;
  try {
    if (display_name) db.prepare('UPDATE users SET display_name = ? WHERE id = ?').run(display_name, userId);
    if (role) db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, userId);
    if (password) db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(password), userId);
    res.json(stmts.getUserById.get(userId));
  } catch (e) {
    res.status(500).json({ error: safeError(e) });
  }
});

app.delete('/api/users/:id', requireAuth, requireAdmin, (req, res) => {
  const userId = parseInt(req.params.id);
  if (userId === req.user.id) return res.status(400).json({ error: 'Cannot delete your own account' });
  try {
    db.prepare('DELETE FROM users WHERE id = ?').run(userId);
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: safeError(e) });
  }
});

// ── JOBS ──
app.get('/api/jobs', requireAuth, (req, res) => {
  const jobs = stmts.getAllJobs.all();
  const result = jobs.map(j => {
    if (j.division === 'Package Project') {
      const scopes = stmts.getJobScopes.all(j.id);
      return { ...j, scopes };
    }
    return { ...j, scopes: [] };
  });
  res.json(result);
});

app.get('/api/jobs/flat', requireAuth, (req, res) => {
  res.json(stmts.getAllJobsFlat.all());
});

app.get('/api/jobs/:id', requireAuth, (req, res) => {
  const job = stmts.getJobById.get(req.params.id);
  if (!job) return res.status(404).json({ error: 'Job not found' });
  if (job.division === 'Package Project') {
    job.scopes = stmts.getJobScopes.all(job.id);
  }
  res.json(job);
});

app.post('/api/jobs', requireAuth, (req, res) => {
  const { name, location, division, crew, labor_type, pm, site_super, status, start_date, end_date, progress, notes, next_milestone, parent_id, job_number, material_status, material_path, job_track } = req.body;
  if (!name || !division || !pm || !start_date || !end_date) return res.status(400).json({ error: 'Name, division, PM, start and end date required' });
  try {
    const result = stmts.createJob.run({
      name, location: location||null, division, crew: crew||null, labor_type: labor_type||null,
      pm, site_super: site_super||null, status: status||'pending', start_date, end_date,
      progress: progress||0, notes: notes||null, next_milestone: next_milestone||null,
      parent_id: parent_id||null, created_by: req.user.id, job_number: job_number||null,
      material_status: material_status||'not_started', material_path: material_path||null,
      job_track: job_track||'A',
    });
    const job = stmts.getJobById.get(result.lastInsertRowid);
    res.json(job);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to create job' });
  }
});

app.put('/api/jobs/:id', requireAuth, async (req, res) => {
  const existing = stmts.getJobById.get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Job not found' });
  if (req.user.role !== 'admin' && existing.pm !== req.user.display_name)
    return res.status(403).json({ error: 'You can only edit jobs assigned to you' });

  const { name, location, division, crew, labor_type, pm, site_super, status, start_date, end_date, progress, notes, next_milestone, job_number, material_status, material_path } = req.body;

  const fields = { name, location, division, crew, labor_type, pm, site_super, status, start_date, end_date, progress: String(progress), notes, next_milestone, job_number, material_status, material_path };
  const existingF = { name:existing.name, location:existing.location, division:existing.division, crew:existing.crew, labor_type:existing.labor_type, pm:existing.pm, site_super:existing.site_super, status:existing.status, start_date:existing.start_date, end_date:existing.end_date, progress:String(existing.progress), notes:existing.notes, next_milestone:existing.next_milestone, job_number:existing.job_number, material_status:existing.material_status, material_path:existing.material_path };

  db.transaction(() => {
    for (const [f, nv] of Object.entries(fields)) {
      if (String(nv||'') !== String(existingF[f]||''))
        stmts.logChange.run(existing.id, req.user.id, f, existingF[f]||null, nv||null);
    }
  })();

  // Auto-detect track from Plexxis when job_number is newly set or changed
  let job_track = existing.job_track || 'A';
  const jobNumberChanged = job_number && job_number !== existing.job_number;
  if (jobNumberChanged && plexxis) {
    try {
      const plexxisJob = await plexxis.getJobByNumber(job_number);
      if (plexxisJob) {
        job_track = plexxis.detectTrackFromJobType(plexxisJob.job_type);
        console.log(`Track auto-detected for ${job_number}: ${plexxisJob.job_type} → Track ${job_track}`);
      }
    } catch (e) {
      console.warn(`Track detection failed for ${job_number}: ${e.message}`);
    }
  }

  try {
    stmts.updateJob.run({
      id: parseInt(req.params.id), name, location: location||null, division, crew: crew||null,
      labor_type: labor_type||null, pm, site_super: site_super||null, status, start_date, end_date,
      progress: progress||0, notes: notes||null, next_milestone: next_milestone||null, job_number: job_number||null,
      material_status: material_status||existing.material_status||'not_started', material_path: material_path||existing.material_path||null,
      job_track,
    });
    res.json(stmts.getJobById.get(req.params.id));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to update job' });
  }
});

app.delete('/api/jobs/:id', requireAuth, requireAdmin, (req, res) => {
  const job = stmts.getJobById.get(req.params.id);
  if (!job) return res.status(404).json({ error: 'Job not found' });

  // Helper: delete all table rows that reference a given job_id.
  // Explicit cleanup covers every table regardless of whether ON DELETE CASCADE
  // is active in the production DB (avoids FK failures on legacy schema).
  function cleanJobRefs(jobId) {
    // T&M: labor/materials must go before tickets (FK chain)
    const tickets = db.prepare('SELECT id FROM tm_tickets WHERE job_id = ?').all(jobId);
    for (const t of tickets) {
      db.prepare('DELETE FROM tm_ticket_labor    WHERE ticket_id = ?').run(t.id);
      db.prepare('DELETE FROM tm_ticket_materials WHERE ticket_id = ?').run(t.id);
    }
    db.prepare('DELETE FROM tm_tickets          WHERE job_id = ?').run(jobId);
    db.prepare('DELETE FROM tm_settings         WHERE job_id = ?').run(jobId);
    // Genesis / intake
    db.prepare('DELETE FROM genesis_steps        WHERE job_id = ?').run(jobId);
    db.prepare('DELETE FROM job_worksheet_items  WHERE job_id = ?').run(jobId);
    db.prepare('DELETE FROM genesis_intake       WHERE job_id = ?').run(jobId);
    db.prepare('DELETE FROM job_documents        WHERE job_id = ?').run(jobId);
    // Non-cascade tables
    db.prepare('DELETE FROM billing_items        WHERE job_id = ?').run(jobId);
    db.prepare('DELETE FROM job_history          WHERE job_id = ?').run(jobId);
    db.prepare('DELETE FROM inbox_suggestions    WHERE job_id = ?').run(jobId);
    db.prepare('UPDATE bids SET linked_job_id = NULL WHERE linked_job_id = ?').run(jobId);
  }

  try {
    db.transaction(() => {
      // 1. Clean all child scope jobs first
      const children = db.prepare('SELECT id FROM jobs WHERE parent_id = ?').all(req.params.id);
      for (const child of children) {
        cleanJobRefs(child.id);
      }
      // 2. Delete child job rows (FK references already gone)
      db.prepare('DELETE FROM jobs WHERE parent_id = ?').run(req.params.id);
      // 3. Clean parent job references
      cleanJobRefs(req.params.id);
      // 4. Delete parent job
      stmts.deleteJob.run(req.params.id);
    })();
    res.json({ success: true });
  } catch (err) {
    console.error('Job delete error (id=%s):', req.params.id, err.message);
    res.status(500).json({ error: safeError(err) });
  }
});

app.get('/api/jobs/:id/history', requireAuth, (req, res) => res.json(stmts.getJobHistory.all(req.params.id)));

// ── MATERIAL PIPELINE ──
app.put('/api/jobs/:id/material', requireAuth, (req, res) => {
  const job = stmts.getJobById.get(req.params.id);
  if (!job) return res.status(404).json({ error: 'Job not found' });
  if (req.user.role !== 'admin' && job.pm !== req.user.display_name)
    return res.status(403).json({ error: 'You can only update jobs assigned to you' });

  const { material_status, material_path } = req.body;
  const now = new Date().toISOString().split('T')[0];

  const dates = {
    submittal_sent_date: job.submittal_sent_date,
    submittal_approved_date: job.submittal_approved_date,
    queued_date: job.queued_date,
    released_date: job.released_date,
  };

  if (material_status === 'submittals_sent' && !dates.submittal_sent_date) dates.submittal_sent_date = now;
  if (material_status === 'approved' && !dates.submittal_approved_date) dates.submittal_approved_date = now;
  if (material_status === 'queued' && !dates.queued_date) dates.queued_date = now;
  if (material_status === 'released' && !dates.released_date) dates.released_date = now;

  try {
    if (material_status && material_status !== job.material_status) {
      stmts.logChange.run(job.id, req.user.id, 'material_status', job.material_status || 'not_started', material_status);
    }
    if (material_path && material_path !== job.material_path) {
      stmts.logChange.run(job.id, req.user.id, 'material_path', job.material_path || null, material_path);
    }

    stmts.updateMaterialStatus.run({
      id: job.id,
      material_status: material_status || job.material_status || 'not_started',
      submittal_sent_date: dates.submittal_sent_date || null,
      submittal_approved_date: dates.submittal_approved_date || null,
      queued_date: dates.queued_date || null,
      released_date: dates.released_date || null,
    });

    if (material_path && material_path !== job.material_path) {
      db.prepare('UPDATE jobs SET material_path = ? WHERE id = ?').run(material_path, job.id);
    }

    res.json(stmts.getJobById.get(job.id));
  } catch (err) {
    console.error('Material update error:', err);
    res.status(500).json({ error: 'Failed to update material status' });
  }
});

app.get('/api/pipeline', requireAuth, (req, res) => {
  try {
    const allJobs = stmts.getAllJobs.all();
    const jobs = allJobs.map(j => {
      if (j.division === 'Package Project') {
        const scopes = stmts.getJobScopes.all(j.id);
        return { ...j, scopes };
      }
      return { ...j, scopes: [] };
    });

    const activeJobs = jobs.filter(j => j.status !== 'done');
    const summary = stmts.getPipelineSummary.all();
    res.json({ jobs: activeJobs, summary });
  } catch (err) {
    console.error('Pipeline error:', err);
    res.status(500).json({ error: 'Failed to load pipeline data' });
  }
});

// ── INBOX: Email Webhook (from Mailgun) ──
const multer = require('multer');
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } });

app.post('/api/inbox/webhook', webhookLimiter, upload.any(), async (req, res) => {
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

app.post('/api/inbox/manual', requireAuth, async (req, res) => {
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

app.post('/api/inbox/:id/parse', requireAuth, async (req, res) => {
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

app.get('/api/inbox', requireAuth, (req, res) => res.json(stmts.getInboxEmails.all()));

app.get('/api/inbox/suggestions', requireAuth, (req, res) => {
  const pending = req.query.status === 'pending';
  res.json(pending ? stmts.getPendingSuggestions.all() : stmts.getAllSuggestions.all());
});

app.post('/api/inbox/suggestions/:id/approve', requireAuth, (req, res) => {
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
    res.status(500).json({ error: 'Failed to apply update' });
  }
});

app.post('/api/inbox/suggestions/:id/reject', requireAuth, (req, res) => {
  stmts.updateSuggestionStatus.run('rejected', req.user.id, req.params.id);
  res.json({ success: true });
});

app.delete('/api/inbox/:id', requireAuth, requireAdmin, (req, res) => {
  stmts.deleteInboxEmail.run(req.params.id);
  res.json({ success: true });
});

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


// ═══════════════════════════════════════════════════════════
// PLEXXIS INTEGRATION
// ═══════════════════════════════════════════════════════════

let plexxis = null;
try {
  if (process.env.PLEXXIS_CLIENT_ID && process.env.PLEXXIS_CLIENT_SECRET) {
    plexxis = require('./plexxis');
    console.log('  Plexxis integration enabled');
  } else {
    console.log('  Plexxis integration disabled (no credentials)');
  }
} catch (e) {
  console.error('  Plexxis module load error:', e.message);
}

// ── Stone: Unbilled lots for a specific neighborhood ──
app.get('/api/plexxis/stone-lots/:jobNumber', requireAuth, async (req, res) => {
  if (!plexxis) return res.status(503).json({ error: 'Plexxis integration not configured' });
  try {
    const lots = await plexxis.getUnbilledLots(req.params.jobNumber);
    res.json({ job_number: req.params.jobNumber, lots });
  } catch (err) {
    console.error('Plexxis lots error:', err.message);
    res.status(500).json({ error: 'Failed to fetch Plexxis data' });
  }
});

// ── Stone: ALL neighborhoods with unbilled lots ──
app.get('/api/plexxis/stone-summary', requireAuth, async (req, res) => {
  if (!plexxis) return res.status(503).json({ error: 'Plexxis integration not configured' });
  try {
    const summary = await plexxis.getStoneSummary();
    res.json(summary);
  } catch (err) {
    console.error('Plexxis summary error:', err.message);
    res.status(500).json({ error: 'Failed to fetch Plexxis data' });
  }
});


// ── FEATURE 1A: Job Financials — Budget vs. Actual (legacy route, now proxies getJobFinancialSummary) ──
// DEBUG routes — only registered in non-production environments
if (!IS_PROD) {

// DEBUG: raw progress_billing_details — verify field names
app.get('/api/plexxis/raw-billing-details/:jobNumber', requireAuth, async (req, res) => {
  if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
  try {
    const data = await plexxis.getJobProgressBillingDetails(req.params.jobNumber);
    res.json({ count: data.length, first: data[0] || null, all_keys: data[0] ? Object.keys(data[0]) : [] });
  } catch (e) {
    res.status(500).json({ error: safeError(e) });
  }
});

// DEBUG: stone job subsections + billing details — diagnose lot matching
app.get('/api/plexxis/raw-stone-debug/:jobNumber', requireAuth, async (req, res) => {
  if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
  try {
    const [subs, details] = await Promise.all([
      plexxis.getJobSubsections(req.params.jobNumber),
      plexxis.getJobProgressBillingDetails(req.params.jobNumber)
    ]);
    const latestDetails = details.filter(b => b.pb_detail_id === b.latest_rev_pb_detail_id);
    res.json({
      subsections_count: subs.length,
      subsections_sample: subs.slice(0, 3),
      billing_details_total: details.length,
      billing_details_latest: latestDetails.length,
      billing_sample: latestDetails.slice(0, 3).map(b => ({
        pb_detail_id: b.pb_detail_id,
        code: b.code,
        contract_ref: b.contract_ref,
        description: b.description,
        total_subcontract: b.total_subcontract,
        outstanding_amount: b.outstanding_amount,
        invoice_amount: b.invoice_amount
      }))
    });
  } catch (e) {
    res.status(500).json({ error: safeError(e) });
  }
});

// ── Stone: Mark lot billed / unbilled ──
app.post('/api/stone/lots/:jobNumber/:contractRef/billed', requireAuth, (req, res) => {
  try {
    const user = req.user?.display_name || req.user?.username || 'Unknown';
    stmts.markStoneLotBilled.run(user, req.params.jobNumber, decodeURIComponent(req.params.contractRef));
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: safeError(e) });
  }
});

app.post('/api/stone/lots/:jobNumber/:contractRef/unbilled', requireAuth, (req, res) => {
  try {
    stmts.markStoneLotUnbilled.run(req.params.jobNumber, decodeURIComponent(req.params.contractRef));
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: safeError(e) });
  }
});

// DEBUG: raw ar_invoice_details — check invoiced amounts per lot reference
app.get('/api/plexxis/raw-invoice-details/:jobNumber', requireAuth, async (req, res) => {
  if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
  try {
    const data = await plexxis.getARInvoiceDetails(req.params.jobNumber);
    const byRef = {};
    data.forEach(d => {
      const ref = d.contract_ref || d.contract_reference || d.ref || '__no_ref__';
      byRef[ref] = (byRef[ref] || 0) + (d.line_amount || 0);
    });
    res.json({
      count: data.length,
      all_keys: data[0] ? Object.keys(data[0]) : [],
      sample: data.slice(0, 5),
      totals_by_ref: byRef
    });
  } catch (e) {
    res.status(500).json({ error: safeError(e) });
  }
});

// DEBUG: raw contracts for a job — verify field names (status, outstanding_amount, etc.)
app.get('/api/plexxis/raw-contracts/:jobNumber', requireAuth, async (req, res) => {
  if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
  try {
    const data = await plexxis.getJobContracts(req.params.jobNumber);
    res.json({ count: data.length, all_keys: data[0] ? Object.keys(data[0]) : [], items: data });
  } catch (e) {
    res.status(500).json({ error: safeError(e) });
  }
});

// DEBUG: probe invoice_billings endpoint — stone lots use invoice billing not progress billing
app.get('/api/plexxis/raw-invoice-billings/:jobNumber', requireAuth, async (req, res) => {
  if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
  try {
    const { plexxisFetch } = require('./plexxis');
    // Try several possible endpoint names
    const endpoints = ['/invoice_billings', '/invoice_billing_details', '/lot_billings', '/lot_billing_details'];
    const results = {};
    for (const ep of endpoints) {
      try {
        const data = await plexxisFetch(ep, { job_number: { $eq: req.params.jobNumber } });
        results[ep] = { count: data.length, sample: data[0] || null };
      } catch (e) {
        results[ep] = { error: e.message };
      }
    }
    res.json(results);
  } catch (e) {
    res.status(500).json({ error: safeError(e) });
  }
});


// DEBUG: raw cost_projections payload — verify field names from Plexxis
app.get('/api/plexxis/raw-projections/:jobNumber', requireAuth, async (req, res) => {
  if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
  try {
    const data = await plexxis.getJobCostProjections(req.params.jobNumber);
    res.json({ count: data.length, first: data[0] || null, all_keys: data[0] ? Object.keys(data[0]) : [] });
  } catch (e) {
    res.status(500).json({ error: safeError(e) });
  }
});

} // end DEBUG routes

app.get('/api/plexxis/job-financials/:jobNumber', requireAuth, async (req, res) => {
  if (!plexxis) return res.status(503).json({ error: 'Plexxis integration not configured' });
  try {
    const financials = await plexxis.getJobFinancialSummary(req.params.jobNumber);
    res.json(financials);
  } catch (err) {
    console.error('Plexxis financials error:', err.message);
    res.status(500).json({ error: 'Failed to fetch financial data' });
  }
});

// ── FEATURE 1C: Reconciliation — Plexxis vs Board ──
app.get('/api/plexxis/reconciliation', requireAuth, async (req, res) => {
  if (!plexxis) return res.status(503).json({ error: 'Plexxis integration not configured' });
  try {
    const plexxisJobs = await plexxis.getActiveJobs();
    const boardJobs = stmts.getAllJobsFlat.all();

    const boardByNumber = {};
    const boardWithoutNumber = [];
    boardJobs.forEach(j => {
      if (j.job_number) {
        boardByNumber[j.job_number] = j;
      } else if (j.status !== 'done') {
        boardWithoutNumber.push(j);
      }
    });

    const plexxisByNumber = {};
    plexxisJobs.forEach(j => {
      plexxisByNumber[j.job_number] = j;
    });

    // Track B jobs (job_track='B') use internal T&M numbering (526T-XXX) which never
    // matches Plexxis job numbers — exclude them from the number-based reconciliation.
    // Plexxis T&M-type jobs are also excluded from "Missing from Board" for the same reason.
    const isTMNumber = (num) => /^\d{3}T-/.test(num || '');

    const missingFromBoard = plexxisJobs.filter(pj => {
      if (boardByNumber[pj.job_number]) return false; // matched
      if (pj.job_type === 'Time & Material') return false; // T&M jobs tracked separately
      return true;
    });

    const matched = [];
    Object.entries(boardByNumber).forEach(([num, bj]) => {
      if (bj.job_track === 'B' || isTMNumber(num)) return; // skip Track B
      const pj = plexxisByNumber[num];
      if (pj) {
        matched.push({
          job_number: num,
          board_name: bj.name,
          plexxis_name: pj.job_name,
          board_status: bj.status,
          plexxis_status: pj.status,
          board_pm: bj.pm,
          plexxis_pm: pj.pm,
          board_division: bj.division,
          plexxis_division: pj.division,
        });
      }
    });

    const notInPlexxis = Object.entries(boardByNumber)
      .filter(([num, bj]) => {
        if (bj.status === 'done') return false;
        if (bj.job_track === 'B' || isTMNumber(num)) return false; // Track B excluded
        return !plexxisByNumber[num];
      })
      .map(([num, bj]) => ({ job_number: num, name: bj.name, status: bj.status, pm: bj.pm, division: bj.division }));

    res.json({
      summary: {
        plexxis_active: plexxisJobs.length,
        board_total: boardJobs.filter(j => j.status !== 'done').length,
        matched: matched.length,
        missing_from_board: missingFromBoard.length,
        board_without_number: boardWithoutNumber.length,
        board_not_in_plexxis: notInPlexxis.length,
      },
      missing_from_board: missingFromBoard,
      board_without_number: boardWithoutNumber.map(j => ({ id: j.id, name: j.name, status: j.status, pm: j.pm, division: j.division })),
      board_not_in_plexxis: notInPlexxis,
      matched,
    });
  } catch (err) {
    console.error('Reconciliation error:', err.message);
    res.status(500).json({ error: 'Failed to run reconciliation' });
  }
});

// ── Force refresh Plexxis cache ──
app.post('/api/plexxis/refresh', requireAuth, (req, res) => {
  if (!plexxis) return res.status(503).json({ error: 'Plexxis integration not configured' });
  plexxis.clearCache();
  res.json({ success: true, message: 'Plexxis cache cleared' });
});

// ── Job Statuses — lookup table (code, job_status_id, name) ──
app.get('/api/plexxis/job-statuses', requireAuth, async (req, res) => {
  if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
  try {
    const statuses = await plexxis.getJobStatuses();
    res.json(statuses);
  } catch (e) {
    res.status(500).json({ error: safeError(e) });
  }
});

// ── All jobs from Plexxis ──
app.get('/api/plexxis/jobs', requireAuth, async (req, res) => {
  if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
  try {
    const jobs = await plexxis.getJobs();
    res.json(jobs);
  } catch (e) {
    res.status(500).json({ error: safeError(e) });
  }
});

// ── All cost projections (richest financial overview endpoint) ──
// Returns: job_name, job_number, job_status, customer_name, percent_complete,
//   original_contract, approved_change_orders, pending_change_orders,
//   budget_cost, cost_to_complete, cost_as_of_date
app.get('/api/plexxis/cost-projections', requireAuth, async (req, res) => {
  if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
  try {
    const projections = await plexxis.getAllCostProjections();
    res.json(projections);
  } catch (e) {
    res.status(500).json({ error: safeError(e) });
  }
});

// ── Cost projections for a single job ──
app.get('/api/plexxis/cost-projections/:jobNumber', requireAuth, async (req, res) => {
  if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
  try {
    const projections = await plexxis.getJobCostProjections(req.params.jobNumber);
    res.json(projections);
  } catch (e) {
    res.status(500).json({ error: safeError(e) });
  }
});

// ── Budget vs Actual — all jobs (used for underperformer report) ──
app.get('/api/plexxis/budget-vs-actual', requireAuth, async (req, res) => {
  if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
  try {
    const bva = await plexxis.getAllBudgetVsActual();
    res.json(bva);
  } catch (e) {
    res.status(500).json({ error: safeError(e) });
  }
});

// ── Budget vs Actual — single job ──
app.get('/api/plexxis/budget-vs-actual/:jobNumber', requireAuth, async (req, res) => {
  if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
  try {
    const bva = await plexxis.getJobBudgetVsActual(req.params.jobNumber);
    res.json(bva);
  } catch (e) {
    res.status(500).json({ error: safeError(e) });
  }
});

// ── Underperformer report ──
// Groups all BVA data by job, flags where actual > budget by threshold %
// Query param: ?threshold=5  (default 5%)
app.get('/api/plexxis/underperformers', requireAuth, async (req, res) => {
  if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
  try {
    const threshold = parseFloat(req.query.threshold) || 5;
    const jobs = await plexxis.getUnderperformers(threshold);
    res.json({ threshold_pct: threshold, count: jobs.length, jobs });
  } catch (e) {
    res.status(500).json({ error: safeError(e) });
  }
});

// ── Progress billings for a job ──
app.get('/api/plexxis/progress-billings/:jobNumber', requireAuth, async (req, res) => {
  if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
  try {
    const billings = await plexxis.getJobProgressBillings(req.params.jobNumber);
    res.json(billings);
  } catch (e) {
    res.status(500).json({ error: safeError(e) });
  }
});

// ── Progress billing details for a job ──
// Fields: code, invoice_amount, outstanding_amount, total_approved,
//   stored_materials, hold_back_amount, hold_back_outstanding
app.get('/api/plexxis/progress-billing-details/:jobNumber', requireAuth, async (req, res) => {
  if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
  try {
    const details = await plexxis.getJobProgressBillingDetails(req.params.jobNumber);
    res.json(details);
  } catch (e) {
    res.status(500).json({ error: safeError(e) });
  }
});

// ── Job subsections (lots, contract sections) ──
app.get('/api/plexxis/job-subsections/:jobNumber', requireAuth, async (req, res) => {
  if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
  try {
    const subsections = await plexxis.getJobSubsections(req.params.jobNumber);
    res.json(subsections);
  } catch (e) {
    res.status(500).json({ error: safeError(e) });
  }
});

// ── Job PM docs (RFIs, submittals, COs) ──
app.get('/api/plexxis/pm-docs/:jobNumber', requireAuth, async (req, res) => {
  if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
  try {
    const docs = await plexxis.getJobPMDocs(req.params.jobNumber);
    res.json(docs);
  } catch (e) {
    res.status(500).json({ error: safeError(e) });
  }
});

// ── AR Invoices ──
app.get('/api/plexxis/ar-invoices', requireAuth, async (req, res) => {
  if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
  try {
    const invoices = await plexxis.getARInvoices(req.query.jobNumber || null);
    res.json(invoices);
  } catch (e) {
    res.status(500).json({ error: safeError(e) });
  }
});

// ── Divisions lookup ──
app.get('/api/plexxis/divisions', requireAuth, async (req, res) => {
  if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
  try {
    const divisions = await plexxis.getDivisions();
    res.json(divisions);
  } catch (e) {
    res.status(500).json({ error: safeError(e) });
  }
});


// ═══════════════════════════════════════════════════════════
// PHASE 2A: FISHBOWL INVENTORY / SKY SUPPLY CHAIN
// ═══════════════════════════════════════════════════════════

app.post('/api/inventory/sync', (req, res) => {
  const syncSecret = process.env.FISHBOWL_SYNC_SECRET;
  if (syncSecret && req.query.secret !== syncSecret && req.headers['x-sync-secret'] !== syncSecret) {
    return res.status(403).json({ error: 'Invalid sync secret' });
  }

  const { parts, inventory } = req.body;
  if (!parts && !inventory) return res.status(400).json({ error: 'No data to sync' });

  const logResult = stmts.createSyncLog.run('push', 'running');
  const logId = logResult.lastInsertRowid;
  let partCount = 0, invCount = 0;
  const errors = [];

  try {
    db.transaction(() => {
      if (parts && Array.isArray(parts)) {
        for (const p of parts) {
          try {
            const prefix = (p.part_number || p.num || '').split('-')[0].toUpperCase();
            const categoryMap = { ST: 'Stone', ES: 'EIFS/Stucco', CW: 'Coatings', BA: 'Beads/Accessories', MI: 'Siding/Misc', SF: 'Fasteners', JR: 'JRE Items' };
            const category = categoryMap[prefix] || 'Other';

            stmts.upsertPart.run({
              fb_part_id: p.id || p.partId || null,
              part_number: p.part_number || p.num || p.partNumber,
              description: p.description || p.desc || '',
              category,
              uom: p.uom || p.unitOfMeasure || 'EA',
              active: p.active !== false && p.activeFlag !== false ? 1 : 0,
              avg_cost: p.avg_cost || p.avgCost || 0,
              std_cost: p.std_cost || p.stdCost || 0,
              last_cost: p.last_cost || p.lastCost || 0,
              vendor: p.vendor || p.defaultVendor || null,
            });
            partCount++;
          } catch (e) {
            errors.push(`Part ${p.part_number || p.num}: ${e.message}`);
          }
        }
      }

      if (inventory && Array.isArray(inventory)) {
        stmts.clearInventory.run();
        for (const inv of inventory) {
          try {
            stmts.upsertInventory.run({
              part_number: inv.part_number || inv.partNumber || inv.num,
              location_name: inv.location || inv.locationName || 'Main',
              qty_on_hand: inv.qty_on_hand || inv.qtyOnHand || 0,
              qty_allocated: inv.qty_allocated || inv.qtyAllocated || 0,
              qty_available: inv.qty_available || inv.qtyAvailable || 0,
              qty_on_order: inv.qty_on_order || inv.qtyOnOrder || 0,
            });
            invCount++;
          } catch (e) {
            errors.push(`Inventory ${inv.part_number || inv.num}: ${e.message}`);
          }
        }
      }
    })();

    stmts.updateSyncLog.run('completed', partCount, invCount, errors.length ? errors.join('; ') : null, logId);
    console.log(`  Fishbowl sync: ${partCount} parts, ${invCount} inventory records${errors.length ? ', ' + errors.length + ' errors' : ''}`);
    res.json({ success: true, parts_synced: partCount, inventory_synced: invCount, errors: errors.length });
  } catch (err) {
    stmts.updateSyncLog.run('failed', partCount, invCount, err.message, logId);
    console.error('Sync error:', err);
    res.status(500).json({ error: 'Sync failed: ' + err.message });
  }
});

app.get('/api/inventory/summary', requireAuth, (req, res) => {
  try {
    const categories = stmts.getInventorySummary.all();
    const totalParts = stmts.getPartsCount.get();
    const withStock = stmts.getPartsWithStock.get();
    const lastSync = stmts.getLastSync.get();
    const pendingCounts = stmts.getPendingCounts.all();

    res.json({
      total_parts: totalParts.count,
      parts_with_stock: withStock.count,
      categories,
      last_sync: lastSync || null,
      pending_cycle_counts: pendingCounts.length,
      sync_status: lastSync ? 'connected' : 'awaiting_first_sync',
    });
  } catch (err) {
    console.error('Inventory summary error:', err);
    res.status(500).json({ error: 'Failed to load inventory summary' });
  }
});

app.get('/api/inventory/parts', requireAuth, (req, res) => {
  try {
    const { category, search } = req.query;
    let parts;
    if (search) {
      const term = '%' + search + '%';
      parts = stmts.searchParts.all(term, term);
    } else if (category && category !== 'All') {
      parts = stmts.getPartsByCategory.all(category);
    } else {
      parts = stmts.getAllParts.all();
    }
    res.json(parts);
  } catch (err) {
    console.error('Parts fetch error:', err);
    res.status(500).json({ error: 'Failed to load parts' });
  }
});

app.get('/api/inventory/parts/:partNumber', requireAuth, (req, res) => {
  try {
    const part = stmts.getPartByNumber.get(req.params.partNumber);
    if (!part) return res.status(404).json({ error: 'Part not found' });
    const inventory = stmts.getInventoryForPart.all(req.params.partNumber);
    const counts = stmts.getCountsByPart.all(req.params.partNumber);
    res.json({ ...part, inventory, count_history: counts });
  } catch (err) {
    console.error('Part detail error:', err);
    res.status(500).json({ error: 'Failed to load part detail' });
  }
});

app.get('/api/inventory/counts', requireAuth, (req, res) => {
  try {
    const status = req.query.status;
    const counts = status === 'pending' ? stmts.getPendingCounts.all() : stmts.getCounts.all();
    res.json(counts);
  } catch (err) {
    console.error('Counts fetch error:', err);
    res.status(500).json({ error: 'Failed to load counts' });
  }
});

app.post('/api/inventory/counts', requireAuth, (req, res) => {
  const { part_number, location_name, counted_qty, notes } = req.body;
  if (!part_number || counted_qty === undefined) return res.status(400).json({ error: 'Part number and counted quantity required' });
  try {
    const part = stmts.getPartByNumber.get(part_number);
    const partDesc = part ? part.description : '';
    const invRows = stmts.getInventoryForPart.all(part_number);
    const systemQty = invRows.reduce((s, r) => s + r.qty_on_hand, 0);
    const variance = counted_qty - systemQty;
    const variancePct = systemQty > 0 ? Math.round((variance / systemQty) * 100) : (counted_qty > 0 ? 100 : 0);

    const result = stmts.createCount.run({
      part_number, part_description: partDesc, location_name: location_name || 'Main',
      system_qty: systemQty, counted_qty, variance, variance_pct: variancePct,
      counted_by: req.user.id, counted_by_name: req.user.display_name || 'Unknown',
      notes: notes || null, status: 'pending',
    });

    res.json({
      id: result.lastInsertRowid, part_number, system_qty: systemQty,
      counted_qty, variance, variance_pct: variancePct, status: 'pending',
    });
  } catch (err) {
    console.error('Count create error:', err);
    res.status(500).json({ error: 'Failed to record count' });
  }
});

app.post('/api/inventory/counts/:id/approve', requireAuth, (req, res) => {
  const id = parseInt(req.params.id);
  if (isNaN(id)) return res.status(400).json({ error: 'Invalid count id' });
  try { stmts.updateCountStatus.run('approved', req.user.id, id); res.json({ success: true }); }
  catch (err) { res.status(500).json({ error: 'Failed to approve count' }); }
});

app.post('/api/inventory/counts/:id/reject', requireAuth, (req, res) => {
  const id = parseInt(req.params.id);
  if (isNaN(id)) return res.status(400).json({ error: 'Invalid count id' });
  try { stmts.updateCountStatus.run('rejected', req.user.id, id); res.json({ success: true }); }
  catch (err) { res.status(500).json({ error: 'Failed to reject count' }); }
});

app.get('/api/inventory/sync-status', requireAuth, (req, res) => {
  try {
    const lastSync = stmts.getLastSync.get();
    const recent = stmts.getRecentSyncs.all();
    res.json({ last_sync: lastSync || null, recent_syncs: recent });
  } catch (err) { res.status(500).json({ error: 'Failed to load sync status' }); }
});

app.get('/api/inventory/storage', requireAuth, (req, res) => {
  try {
    const locations = stmts.getStorageLocations.all();
    const summary = stmts.getStorageSummary.all();
    res.json({ locations, summary });
  } catch (err) { res.status(500).json({ error: 'Failed to load storage data' }); }
});

app.post('/api/inventory/storage', requireAuth, (req, res) => {
  const { name, description, facility, zone_type, sq_feet, covered, conditioned, max_pallets, current_utilization, notes } = req.body;
  if (!name || !facility) return res.status(400).json({ error: 'Name and facility required' });
  try {
    stmts.upsertStorageLocation.run({
      name, description: description || null, facility, zone_type: zone_type || null,
      sq_feet: sq_feet || 0, covered: covered ? 1 : 0, conditioned: conditioned ? 1 : 0,
      max_pallets: max_pallets || 0, current_utilization: current_utilization || 0, notes: notes || null,
    });
    const locations = stmts.getStorageLocations.all();
    const summary = stmts.getStorageSummary.all();
    res.json({ success: true, locations, summary });
  } catch (err) {
    console.error('Storage upsert error:', err);
    res.status(500).json({ error: 'Failed to save storage location' });
  }
});

app.delete('/api/inventory/storage/:id', requireAuth, requireAdmin, (req, res) => {
  const loc = stmts.getStorageById.get(req.params.id);
  if (!loc) return res.status(404).json({ error: 'Storage location not found' });
  try {
    stmts.deleteStorageLocation.run(req.params.id);
    res.json({ success: true });
  } catch (err) {
    console.error('Storage delete error:', err);
    res.status(500).json({ error: 'Failed to delete storage location' });
  }
});

// ── MATERIAL INTELLIGENCE ──
// Overview: all active cost projections — job_name, job_status, customer_name,
//   percent_complete, original_contract, budget_cost, cost_to_complete, approved_change_orders
app.get('/api/plexxis/intel/overview', requireAuth, async (req, res) => {
  if (!plexxis) return res.status(503).json({ error: 'Plexxis integration not configured' });
  try {
    const [allBVA, projections] = await Promise.all([
  plexxis.getAllBudgetVsActual(),
  plexxis.getAllCostProjections()
]);

// Use board's active jobs as the filter — Plexxis status is unreliable for commercial jobs
const boardActiveJobs = stmts.getAllJobsFlat.all()
  .filter(j => j.status !== 'done' && j.job_number);
const activeJobNumbers = new Set(boardActiveJobs.map(j => j.job_number));

    // Projection lookup for enrichment (job_name, estimator, job_group)
    const projMap = {};
    for (const p of projections) projMap[p.job_number] = p;

    // Material line identification
    function isMaterial(row) {
      const et = (row.expense_type || '').toLowerCase();
      const cc = (row.cost_code || '');
      return et.includes('material') || cc.endsWith('.02');
    }

    const byJob = {};
    for (const row of allBVA) {
      const jn = row.job_number;
      if (!jn) continue;
      if (!byJob[jn]) {
        byJob[jn] = {
          job_number:         jn,
          material_budget:    0,
          material_posted:    0,
          material_committed: 0,
        };
      }
      if (isMaterial(row)) {
        byJob[jn].material_budget    += row.cost_budget_revised || row.cost_budget_original || 0;
        byJob[jn].material_posted    += row.cost_actual_posted  || 0;
        byJob[jn].material_committed += row.cost_actual_committed || 0;
      }
    }

    const jobs = [];
    for (const [jn, j] of Object.entries(byJob)) {
      if (!activeJobNumbers.has(jn)) continue;
      if (j.material_budget <= 0) continue;

      const proj = projMap[jn] || {};
      const pct_used          = j.material_budget > 0 ? Math.round((j.material_posted / j.material_budget) * 100) : 0;
      const pct_with_committed = j.material_budget > 0 ? Math.round(((j.material_posted + j.material_committed) / j.material_budget) * 100) : 0;
      const variance          = j.material_budget - j.material_posted - j.material_committed;

      let status = 'ok';
      if (pct_with_committed > 100) status = 'overrun';
      else if (pct_with_committed > 90) status = 'warning';

      jobs.push({
        job_number:                    jn,
        job_name:                      proj.job_name    || jn,
        pm:                            proj.estimator   || '',
        division:                      proj.job_group   || '',
        material_budget:               j.material_budget,
        material_posted:               j.material_posted,
        material_committed:            j.material_committed,
        material_variance_with_committed: variance,
        material_pct_used:             pct_used,
        material_pct_with_committed:   pct_with_committed,
        status
      });
    }

    // Sort: overruns first, then warnings, then by job_number
    const statusOrder = { overrun: 0, warning: 1, ok: 2 };
    jobs.sort((a, b) => (statusOrder[a.status] - statusOrder[b.status]) || a.job_number.localeCompare(b.job_number));

    const overruns = jobs.filter(j => j.status === 'overrun').length;
    const warnings = jobs.filter(j => j.status === 'warning').length;

    res.json({
      total_jobs:               jobs.length,
      overruns,
      warnings,
      total_material_budget:    jobs.reduce((s, j) => s + j.material_budget,    0),
      total_material_posted:    jobs.reduce((s, j) => s + j.material_posted,    0),
      total_material_committed: jobs.reduce((s, j) => s + j.material_committed, 0),
      jobs
    });
  } catch (err) {
    console.error('Intel overview error:', err.message);
    res.status(500).json({ error: 'Failed to fetch material intelligence data' });
  }
});

// Per-job: budget vs actual detail broken out by cost code / expense type
app.get('/api/plexxis/intel/job/:jobNumber', requireAuth, async (req, res) => {
  if (!plexxis) return res.status(503).json({ error: 'Plexxis integration not configured' });
  try {
    const jobNumber = req.params.jobNumber;
    const [bvaRows, projections] = await Promise.all([
      plexxis.getJobBudgetVsActual(jobNumber),
      plexxis.getJobCostProjections(jobNumber)
    ]);

    const proj = projections[0] || {};

    function isMaterial(row) {
      const et = (row.expense_type || '').toLowerCase();
      const cc = (row.cost_code || '');
      return et.includes('material') || cc.endsWith('.02');
    }

    const lines = bvaRows.map(row => {
      const budget_revised    = row.cost_budget_revised || row.cost_budget_original || 0;
      const actual_total      = row.cost_actual_total   || 0;
      const actual_committed  = row.cost_actual_committed || 0;
      const variance          = budget_revised - actual_total - actual_committed;
      return {
        cost_code:        row.cost_code      || '',
        division:         row.division       || '',
        expense_type:     row.expense_type   || '',
        budget_revised,
        actual_total,
        actual_committed,
        variance,
        is_material:      isMaterial(row)
      };
    });

    const totals = {
      budget_revised:   lines.reduce((s, l) => s + l.budget_revised,   0),
      actual_total:     lines.reduce((s, l) => s + l.actual_total,     0),
      actual_committed: lines.reduce((s, l) => s + l.actual_committed, 0),
      variance:         lines.reduce((s, l) => s + l.variance,         0),
    };

    res.json({
      bva: {
        job_name: proj.job_name || jobNumber,
        lines,
        totals
      }
    });
  } catch (err) {
    console.error('Intel job error:', err.message);
    res.status(500).json({ error: 'Failed to fetch job intel' });
  }
});

// ─────────────────────────────────────────────────────────────
// BILLING ENGINE — SOV LINE MODEL
//
// Source of truth: Plexxis /progress_billing_details
// Each SOV line has:
//   total_subcontract  — Scheduled Value (G703 Col C)
//   total_approved     — Billed to Date cumulative (G703 Col G)
//   outstanding_amount — Balance remaining, pre-calculated by Plexxis
//
// Formula:  billable = outstanding_amount × aggressiveness%
//
// Cost to Release = BVA material actual_posted + actual_committed
//   What Sky actually paid / committed at vendors for this job's material.
//   Source: /job_budget_vs_actual, lines where expense_type includes "material"
//
// Margin = billable − cost_to_release
//
// Material SOV line filter (isMaterialSovLine):
//   INCLUDE: description contains "material" (case-insensitive)
//   INCLUDE: contract_type === "Change Order"
//   EXCLUDE: description contains "labor", "mobilization", "preconstruction"
// ─────────────────────────────────────────────────────────────

function isMaterialSovLine(line) {
  const desc = (line.description || '').toLowerCase();
  const type = (line.contract_type || '').toLowerCase();
  if (desc.includes('labor'))           return false;
  if (desc.includes('mobilization'))    return false;
  if (desc.includes('preconstruction')) return false;
  if (desc.includes('material'))        return true;
  if (type === 'change order')          return true;
  return false;
}

// Create new billing cycle
app.post('/api/billing/cycles', requireAuth, async (req, res) => {
  try {
    const { cycle_month, cycle_year, aggressiveness = 100, notes } = req.body;
    if (!cycle_month || !cycle_year) return res.status(400).json({ error: 'cycle_month and cycle_year required' });

    const existing = stmts.getBillingCycleByMonth.get(cycle_month, cycle_year);
    if (existing) return res.status(409).json({ error: 'A cycle already exists for this month', cycle: existing });

    const target_date = `${cycle_year}-${String(cycle_month).padStart(2,'0')}-19`;
    const aggPct = Math.min(100, Math.max(0, Number(aggressiveness))) / 100;

    const allEligibleJobs = stmts.getBillableJobs.all();

    // Deduplicate by job_number|division.
    // Key includes division so Package Project children (each a different trade on the same
    // job_number) each get their own billing item. Without the division suffix, only the first
    // qualifying child would be kept and the rest silently dropped (e.g. VA Home Masonry lost).
    // Simple standalone jobs have a unique job_number so the key is effectively just job_number.
    const jobsByKey = new Map();
    for (const job of allEligibleJobs) {
      if (!job.job_number) {
        // No job_number → include as-is (board-only job, won't call Plexxis)
        jobsByKey.set(`__id_${job.id}`, job);
        continue;
      }
      const key = `${job.job_number}|${job.division}`;
      if (!jobsByKey.has(key)) {
        jobsByKey.set(key, job);
      }
    }
    const eligibleJobs = Array.from(jobsByKey.values());
    if (allEligibleJobs.length !== eligibleJobs.length) {
      console.log(`Billing: deduped ${allEligibleJobs.length} eligible rows → ${eligibleJobs.length} unique job+trade combos (${allEligibleJobs.length - eligibleJobs.length} true duplicates removed)`);
    }

    const cycleResult = stmts.createBillingCycle.run({
      cycle_month, cycle_year, target_date,
      aggressiveness: Math.round(aggPct * 100),
      status: 'draft',
      generated_by: req.user.id
    });
    const cycleId = cycleResult.lastInsertRowid;

    const BATCH = 8;
    let totalBillable = 0, totalCost = 0, totalMargin = 0;
    const items = [];

    for (let i = 0; i < eligibleJobs.length; i += BATCH) {
      const batch = eligibleJobs.slice(i, i + BATCH);
      await Promise.all(batch.map(async (job) => {
        let materialLines = [];
        let totalOutstanding = 0;
        let costToRelease = 0;
        let neverBilled = false;

        if (job.job_number && plexxis) {
          try {
            // SOV lines → billable amount
            // CRITICAL: filter to latest revision only. /progress_billing_details returns one row
            // per billing application per SOV line. Jobs billed multiple times (e.g. Seminole) will
            // have duplicate lines — summing all of them inflates outstanding amounts by Nx.
            const details = await plexxis.getJobProgressBillingDetails(job.job_number);

            if (details.length > 0) {
              // Normal path: job has at least one billing application — deduplicate to latest revision
              const latestDetails = details.filter(d => d.pb_detail_id === d.latest_rev_pb_detail_id);
              materialLines = latestDetails.filter(isMaterialSovLine);
              totalOutstanding = materialLines.reduce((s, l) => s + (l.outstanding_amount || 0), 0);
            } else {
              // Never-billed fallback: /progress_billing_details returns zero rows when no billing
              // application has ever been created for this job in Plexxis.
              // Fall back to /contracts scheduled values — since nothing has been billed yet,
              // outstanding = full contract_value.
              neverBilled = true;
              const contracts = await plexxis.getJobContracts(job.job_number);
              const contractLines = contracts.map(c => ({
                description:        c.description         || c.contract_description || c.subsection_name || '',
                contract_type:      c.contract_type       || c.contract_style       || '',
                outstanding_amount: c.contract_value      || c.total_subcontract    || 0,
              }));
              materialLines = contractLines.filter(isMaterialSovLine);
              totalOutstanding = materialLines.reduce((s, l) => s + (l.outstanding_amount || 0), 0);
              if (totalOutstanding > 0) {
                console.log(`Billing: never-billed fallback OK for ${job.job_number} — ${materialLines.length} contract line(s), $${Math.round(totalOutstanding).toLocaleString()} billable`);
              } else {
                console.log(`Billing: never-billed fallback for ${job.job_number} — no material contract lines matched (${contracts.length} total contracts)`);
              }
            }
          } catch (e) {
            console.warn(`Billing: skipped SOV fetch for ${job.job_number}: ${e.message}`);
          }

          try {
            // BVA material lines → cost to release (what Sky paid/committed at vendors)
            // Trade-scoped: only includes cost codes matching this job's division
            // (e.g. Cedarfield EIFS billing sees 07.20/09.24 lines only, not Windows/other trades)
            // Package Project and other unmapped divisions fall back to all material lines.
            costToRelease = await plexxis.getTradeMatCost(job.job_number, job.division);
          } catch (e) {
            console.warn(`Billing: skipped BVA fetch for ${job.job_number}: ${e.message}`);
          }
        }

        if (totalOutstanding <= 0) return;

        const billableAmount = totalOutstanding * aggPct;
        const costAmount     = costToRelease    * aggPct;
        const marginAmount   = billableAmount   - costAmount;
        const marginPct      = billableAmount > 0 ? (marginAmount / billableAmount) * 100 : 0;

        items.push({ job, materialLines, totalOutstanding, costToRelease, billableAmount, costAmount, marginAmount, marginPct, neverBilled });
        totalBillable += billableAmount;
        totalCost     += costAmount;
        totalMargin   += marginAmount;
      }));
    }

    // Insert job-level items and their SOV lines
    for (const { job, materialLines, totalOutstanding, costToRelease, billableAmount, costAmount, marginAmount, marginPct, neverBilled } of items) {
      const itemResult = stmts.createBillingItem.run({
        cycle_id:        cycleId,
        job_id:          job.id,
        job_name:        job.name,
        job_number:      job.job_number || null,
        division:        job.division,
        pm:              job.pm,
        material_status: job.material_status,
        contract_value:  totalOutstanding,  // SOV outstanding — the billable base (stored at 100% for recalc)
        material_cost:   costToRelease,     // BVA actual+committed material cost (stored at 100% for recalc)
        billable_amount: billableAmount,
        margin_amount:   marginAmount,
        margin_pct:      marginPct,
        item_status:     'pending',
        notes:           neverBilled ? '⚠️ No prior pay app in Plexxis — amounts from contract scheduled values' : null
      });
      const itemId = itemResult.lastInsertRowid;

      // SOV line detail — skipped for never-billed jobs (no pb_detail_id available from contracts)
      if (!neverBilled && stmts.createBillingSovLine) {
        try {
          for (const line of materialLines) {
            stmts.createBillingSovLine.run({
              cycle_id:           cycleId,
              item_id:            itemId,
              job_id:             job.id,
              job_number:         job.job_number || null,
              pb_detail_id:       line.pb_detail_id       || null,
              seq:                line.seq                 || null,
              group_name:         line.group_name          || null,
              description:        line.description         || null,
              contract_ref:       line.contract_ref        || null,
              contract_type:      line.contract_type       || null,
              total_subcontract:  line.total_subcontract   || 0,
              total_approved:     line.total_approved      || 0,
              outstanding_amount: line.outstanding_amount  || 0,
              billable_amount:    (line.outstanding_amount || 0) * aggPct,
            });
          }
        } catch (sovErr) {
          console.warn(`SOV line insert skipped for ${job.job_number}: ${sovErr.message}`);
        }
      }
    }

    stmts.updateBillingCycle.run({
      id:             cycleId,
      status:         'draft',
      total_billable: totalBillable,
      total_cost:     totalCost,
      total_margin:   totalMargin,
      items_count:    items.length,
      aggressiveness: Math.round(aggPct * 100),
      notes:          notes || null
    });

    const cycle     = stmts.getBillingCycle.get(cycleId);
    const lineItems = stmts.getBillingItemsByCycle.all(cycleId);
    res.json({ cycle, items: lineItems });
  } catch (err) {
    console.error('Create billing cycle error:', err.message);
    res.status(500).json({ error: safeError(err) });
  }
});

// List all billing cycles
app.get('/api/billing/cycles', requireAuth, (req, res) => {
  try {
    const cycles = stmts.getAllBillingCycles.all();
    res.json(cycles);
  } catch (err) {
    res.status(500).json({ error: safeError(err) });
  }
});

// Get single cycle with line items
app.get('/api/billing/cycles/:id', requireAuth, (req, res) => {
  try {
    const cycle = stmts.getBillingCycle.get(Number(req.params.id));
    if (!cycle) return res.status(404).json({ error: 'Cycle not found' });
    const items = stmts.getBillingItemsByCycle.all(cycle.id);
    res.json({ cycle, items });
  } catch (err) {
    res.status(500).json({ error: safeError(err) });
  }
});

// Update cycle aggressiveness / notes — recalculates billable amounts from stored SOV outstanding_amount
app.put('/api/billing/cycles/:id', requireAuth, (req, res) => {
  try {
    const cycle = stmts.getBillingCycle.get(Number(req.params.id));
    if (!cycle) return res.status(404).json({ error: 'Cycle not found' });
    if (cycle.status === 'submitted') return res.status(400).json({ error: 'Cannot edit a submitted cycle' });

    const { aggressiveness, notes, status } = req.body;
    const aggPct = Math.min(100, Math.max(0, Number(aggressiveness ?? cycle.aggressiveness))) / 100;

    const items = stmts.getBillingItemsByCycle.all(cycle.id);
    let totalBillable = 0, totalCost = 0, totalMargin = 0;

    for (const item of items) {
      const sovLines = stmts.getBillingSovLinesByItem.all(item.id);
      let itemBillable = 0;

      if (sovLines.length > 0) {
        // SOV-based recalc: outstanding_amount is the immutable snapshot from cycle creation
        for (const line of sovLines) {
          const lineBillable = (line.outstanding_amount || 0) * aggPct;
          stmts.updateBillingSovLine.run({ id: line.id, billable_amount: lineBillable });
          itemBillable += lineBillable;
        }
      } else {
        // Fallback for pre-rebuild cycles: contract_value stored the full outstanding base
        itemBillable = item.contract_value * aggPct;
      }

      stmts.updateBillingItem.run({
        id:               item.id,
        has_photos:       item.has_photos,
        has_bill_of_sale: item.has_bill_of_sale,
        has_coi:          item.has_coi,
        doc_complete:     item.doc_complete,
        item_status:      item.item_status,
        notes:            item.notes,
        billable_amount:  itemBillable,
        margin_amount:    itemBillable - (item.material_cost * aggPct),
        margin_pct:       itemBillable > 0 ? ((itemBillable - (item.material_cost * aggPct)) / itemBillable) * 100 : 0
      });

      totalBillable += itemBillable;
      totalCost     += item.material_cost * aggPct;
      totalMargin   += itemBillable - (item.material_cost * aggPct);
    }

    stmts.updateBillingCycle.run({
      id:             cycle.id,
      status:         status || cycle.status,
      total_billable: totalBillable,
      total_cost:     totalCost,
      total_margin:   totalMargin,
      items_count:    items.length,
      aggressiveness: Math.round(aggPct * 100),
      notes:          notes !== undefined ? notes : cycle.notes
    });

    const updated      = stmts.getBillingCycle.get(cycle.id);
    const updatedItems = stmts.getBillingItemsByCycle.all(cycle.id);
    res.json({ cycle: updated, items: updatedItems });
  } catch (err) {
    res.status(500).json({ error: safeError(err) });
  }
});

// Submit cycle (lock it)
app.post('/api/billing/cycles/:id/submit', requireAuth, (req, res) => {
  try {
    const cycle = stmts.getBillingCycle.get(Number(req.params.id));
    if (!cycle) return res.status(404).json({ error: 'Cycle not found' });
    stmts.submitBillingCycle.run(req.user.id, cycle.id);

    // Auto-advance jobs to 'billed' if all 3 docs are complete and item is not excluded
    const items = stmts.getBillingItemsByCycle.all(cycle.id);
    const advanceStmt = db.prepare(`UPDATE jobs SET material_status='billed', updated_at=datetime('now') WHERE id=?`);
    let advancedCount = 0;
    for (const item of items) {
      if (item.doc_complete && item.item_status !== 'excluded') {
        advanceStmt.run(item.job_id);
        advancedCount++;
      }
    }
    console.log(`Billing cycle ${cycle.id} submitted — ${advancedCount} jobs advanced to 'billed'`);
    res.json({ success: true, cycle: stmts.getBillingCycle.get(cycle.id), advanced_count: advancedCount });
  } catch (err) {
    res.status(500).json({ error: safeError(err) });
  }
});

// Delete cycle (draft only)
app.delete('/api/billing/cycles/:id', requireAuth, (req, res) => {
  try {
    const cycle = stmts.getBillingCycle.get(Number(req.params.id));
    if (!cycle) return res.status(404).json({ error: 'Cycle not found' });
    if (cycle.status === 'submitted') return res.status(400).json({ error: 'Cannot delete a submitted cycle' });
    stmts.deleteBillingCycle.run(cycle.id);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: safeError(err) });
  }
});

// Update individual billing line item (docs, override amount, status, notes)
app.put('/api/billing/items/:id', requireAuth, (req, res) => {
  try {
    const item = stmts.getBillingItem.get(Number(req.params.id));
    if (!item) return res.status(404).json({ error: 'Item not found' });
    const { has_photos, has_bill_of_sale, has_coi, item_status, notes, billable_amount } = req.body;

    const newPhotos = has_photos       !== undefined ? has_photos       : item.has_photos;
    const newBos    = has_bill_of_sale !== undefined ? has_bill_of_sale : item.has_bill_of_sale;
    const newCoi    = has_coi          !== undefined ? has_coi          : item.has_coi;
    const autoDocComplete = (newPhotos && newBos && newCoi) ? 1 : 0;

    const newBillable = billable_amount !== undefined ? billable_amount : item.billable_amount;
    const cycle = stmts.getBillingCycle.get(item.cycle_id);
    const aggPct = cycle ? (cycle.aggressiveness / 100) : 1;
    const newCost = item.material_cost * aggPct;
    const newMargin = newBillable - newCost;
    const newMarginPct = newBillable > 0 ? (newMargin / newBillable) * 100 : 0;

    stmts.updateBillingItem.run({
      id:               item.id,
      has_photos:       newPhotos,
      has_bill_of_sale: newBos,
      has_coi:          newCoi,
      doc_complete:     autoDocComplete,
      item_status:      item_status !== undefined ? item_status : item.item_status,
      notes:            notes       !== undefined ? notes       : item.notes,
      billable_amount:  newBillable,
      margin_amount:    newMargin,
      margin_pct:       newMarginPct
    });
    res.json({ success: true, item: stmts.getBillingItem.get(item.id) });
  } catch (err) {
    res.status(500).json({ error: safeError(err) });
  }
});

// Get SOV line detail for a billing item (drill-down view)
app.get('/api/billing/items/:id/sov-lines', requireAuth, (req, res) => {
  try {
    const item = stmts.getBillingItem.get(Number(req.params.id));
    if (!item) return res.status(404).json({ error: 'Item not found' });
    const lines = stmts.getBillingSovLinesByItem.all(item.id);
    res.json({ item_id: item.id, job_name: item.job_name, job_number: item.job_number, lines });
  } catch (err) {
    res.status(500).json({ error: safeError(err) });
  }
});

// ── SKY ORDERING QUEUE ──
// Jobs at approved → received stages — Erin's daily ordering view
app.get('/api/sky/queue', requireAuth, (req, res) => {
  try {
    const jobs = db.prepare(`
      SELECT j.*, CAST((julianday(j.start_date) - julianday('now')) AS INTEGER) as days_to_start
      FROM jobs j
      WHERE j.material_status IN ('approved','queued','released','ordered','received')
        AND j.status IN ('active','pending','delayed','demobilizing')
        AND j.division != 'Comm/Res Repairs'
        AND j.parent_id IS NULL
      ORDER BY j.start_date ASC, j.division
    `).all();

    const scopes = db.prepare(`
      SELECT j.*, CAST((julianday(j.start_date) - julianday('now')) AS INTEGER) as days_to_start,
        p.name as parent_name, p.job_number as parent_job_number
      FROM jobs j JOIN jobs p ON j.parent_id = p.id
      WHERE j.material_status IN ('approved','queued','released','ordered','received')
        AND j.status IN ('active','pending','delayed','demobilizing')
        AND j.division != 'Comm/Res Repairs'
        AND j.parent_id IS NOT NULL
      ORDER BY j.start_date ASC
    `).all();

    const allItems = [...jobs, ...scopes];
    res.json({
      jobs: allItems,
      summary: {
        needs_order: allItems.filter(j => ['approved','queued'].includes(j.material_status)).length,
        in_progress: allItems.filter(j => j.material_status === 'released').length,
        ordered: allItems.filter(j => j.material_status === 'ordered').length,
        received: allItems.filter(j => j.material_status === 'received').length,
        urgent: allItems.filter(j => j.days_to_start !== null && j.days_to_start >= 0 && j.days_to_start < 12).length,
      }
    });
  } catch (e) {
    res.status(500).json({ error: safeError(e) });
  }
});

// ── REFERENCE DATA ──
app.get('/api/reference', requireAuth, (req, res) => {
  res.json({
    divisions: {
      "Unit Masonry": ["K. Harper", "M. Hennig", "D. Johnson", "J. Thomas", "B. Zhe"],
      "EIFS/Stucco": ["MC Stucco"],
      "Siding & Trim": ["S Trim", "ML Exteriors"],
      "Joint Sealants": ["MC Stucco", "Bankston"],
      "Stone": ["Stone Quality", "J&J Stoneworks"],
      "Comm/Res Repairs": ["MC Stucco", "Bankston"],
      "Air & Water Barrier": ["MC Stucco", "Bankston"],
      "Package Project": ["K. Harper", "M. Hennig", "D. Johnson", "J. Thomas", "B. Zhe", "MC Stucco", "Bankston", "S Trim", "ML Exteriors", "Stone Quality", "J&J Stoneworks"],
    },
    scope_divisions: ["Unit Masonry", "EIFS/Stucco", "Siding & Trim", "Joint Sealants", "Stone", "Comm/Res Repairs", "Air & Water Barrier"],
    pms: ["Gladwell", "Weaver", "Butner", "Castellanos", "Bankston", "Hunter"],
    statuses: ["active", "pending", "demobilizing", "delayed", "done"],
    jre_masonry_crews: ["K. Harper", "M. Hennig", "D. Johnson", "J. Thomas", "B. Zhe"],
    thomas_labor_types: ["JRE", "MMA"],
  });
});




// ═══════════════════════════════════════════════════════════
// PLEXXIS JOB CREATION
// ═══════════════════════════════════════════════════════════

// Division prefix → single digit for job number generation
const DIVISION_PREFIX = {
  'Unit Masonry':                     '1',
  'Joint Sealants':                   '2',
  'Fluid-Applied Air Barrier':        '2',
  'Siding/Misc':                      '3',
  'EIFS/Stucco':                      '4',
  'Coatings':                         '4',
  'Commercial & Residential Repairs': '5',
  'Stone':                            '6',
  'Package Project':                  '7',
};

// Budget placeholder ranges — T&M or unknown-value jobs
// budget_range: 'small' ($0-5k, mid $2,500) | 'medium' ($5k-20k, mid $12,500) | 'large' (PM enters value)
const BUDGET_RANGE_MIDPOINTS = { small: 2500, medium: 12500 };

// Cost code structure for repair/T&M budgets
// Residential = 17.xx, Commercial = 18.xx
function buildBudgetLines(budget_id, baseCode, label, totalValue) {
  const v = totalValue;
  return [
    { budget_id, cost_code: `${baseCode}.00`, description: `${label} Equipment`,  tab: 'Other Costs', expense_type: 'Equipment',     cost: Math.round(v * 0.05) },
    { budget_id, cost_code: `${baseCode}.01`, description: `${label} Labor`,       tab: 'LAB',         expense_type: 'Labor',          cost: Math.round(v * 0.20) },
    { budget_id, cost_code: `${baseCode}.02`, description: `${label} Material`,    tab: 'MAT',         expense_type: 'Material',        cost: Math.round(v * 0.20) },
    { budget_id, cost_code: `${baseCode}.04`, description: `${label} Sub Labor`,   tab: 'LAB',         expense_type: 'Sub-Contract',    cost: Math.round(v * 0.30) },
  ];
}

// GET /api/plexxis/customers — autocomplete list
// Derived from /jobs (customer_name + customer_code) — /customers requires AR permissions
app.get('/api/plexxis/customers', requireAuth, async (req, res) => {
  if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
  try {
    const jobs = await plexxis.getJobs();
    const custMap = {};
    for (const j of jobs) {
      if (j.customer_name && j.customer_code) {
        custMap[j.customer_code] = j.customer_name;
      }
    }
    const customers = Object.entries(custMap)
      .map(([code, name]) => ({ code, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
    res.json(customers);
  } catch (e) {
    console.error('Customers fetch error:', e.message);
    res.status(500).json({ error: safeError(e) });
  }
});

// POST /api/plexxis/create-job — generate number, create in Plexxis + board
app.post('/api/plexxis/create-job', requireAuth, async (req, res) => {
  if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });

  const {
    name, location, division, sub_trade, crew, labor_type,
    pm, site_super, status, start_date, end_date,
    notes, next_milestone, customer, customer_code, job_type,
    contract_value,   // known lump-sum value (or null)
    budget_range,     // 'small' | 'medium' | 'large' — for T&M / unknown
    budget_value,     // PM-entered value when budget_range === 'large'
  } = req.body;

  if (!name)     return res.status(400).json({ error: 'Job name required' });
  if (!customer && !customer_code) return res.status(400).json({ error: 'Customer/GC required for Plexxis' });
  if (!division) return res.status(400).json({ error: 'Division required' });

  // Use customer_code if provided (more reliable than name for Plexxis validation)
  const plexxisCustomer = customer_code || customer;

  const prefix = DIVISION_PREFIX[division] || '5';
  const today  = new Date().toISOString().split('T')[0];
  const isTM   = (job_type === 'Time & Material');

  // Determine track from job_type
  const job_track = plexxis.detectTrackFromJobType(job_type || 'Commercial');

  try {
    // 1 ── Generate job number (T&M gets 526T-XXX format)
    const job_number = await plexxis.getNextJobNumber(prefix, isTM);

    // 2 ── Create job in Plexxis
    await plexxis.plexxisPost('/jobs_upsert', {
      job_number,
      job_name:             name,
      job_type:             job_type || 'Commercial',
      branch:               'GENERAL',
      customer:             plexxisCustomer,
      project_manager:      pm   || null,
      address1:             location || null,
      start_date:           start_date || null,
      est_completion_date:  end_date   || null,
      original_contract:    contract_value || 0,
      original_estimate:    contract_value || 0,
    });

    // 3 ── Create budget header
    let budget_id = null;
    try {
      const budgetResp = await plexxis.plexxisPost('/budget_upsert', {
        budget_type:    'Contract Budget',
        job_number:     job_number,
        description:    name,
        reference_date: today,
      });
      // Response shape varies; try common paths
      budget_id = budgetResp?.budget_id
        || budgetResp?.items?.[0]?.budget_id
        || budgetResp?.id
        || null;
    } catch (be) {
      console.warn('Budget creation warning (non-fatal):', be.message);
    }

    // 4 ── Create budget detail lines (T&M placeholder or known value)
    if (budget_id) {
      const effectiveValue = contract_value
        || BUDGET_RANGE_MIDPOINTS[budget_range]
        || Number(budget_value)
        || 0;

      if (effectiveValue > 0) {
        const isResidential = (job_type === 'Residential') || (division === 'Stone');
        const baseCode = isResidential ? '17.00' : '18.00';
        const label    = isResidential ? 'Residential Repairs' : 'Commercial Repairs';
        const lines    = buildBudgetLines(budget_id, baseCode, label, effectiveValue);

        try {
          await plexxis.plexxisPost('/budget_details_upsert', { data: lines });
        } catch (de) {
          console.warn('Budget details warning (non-fatal):', de.message);
        }
      }
    }

    // 5 ── Create board job
    const result = stmts.createJob.run({
      name,
      location:        location        || null,
      division,
      crew:            crew            || null,
      labor_type:      labor_type      || null,
      pm:              pm              || null,
      site_super:      site_super      || null,
      status:          status          || 'pending',
      start_date:      start_date      || null,
      end_date:        end_date        || null,
      progress:        0,
      notes:           notes           || null,
      next_milestone:  next_milestone  || null,
      parent_id:       null,
      created_by:      req.user.id,
      job_number,
      material_status: 'not_started',
      material_path:   isTM ? null : (job_type === 'Residential' ? 'residential_stone' : 'standard'),
      job_track,
    });

    const job = stmts.getJobById.get(result.lastInsertRowid);
    res.json({ success: true, job_number, job });
  } catch (e) {
    console.error('create-job error:', e.message);
    res.status(500).json({ error: safeError(e) });
  }
});



// ═══════════════════════════════════════════════════════════
// PHASE 3A: BID CALENDAR (M365 Graph + local metadata layer)
// ═══════════════════════════════════════════════════════════

const MS_GRAPH_ENABLED = !!(
  process.env.MS_TENANT_ID && process.env.MS_CLIENT_ID && process.env.MS_CLIENT_SECRET
);
if (MS_GRAPH_ENABLED) {
  console.log('  M365 Graph integration enabled (Bid Calendar)');
} else {
  console.log('  M365 Graph integration disabled — set MS_TENANT_ID, MS_CLIENT_ID, MS_CLIENT_SECRET');
}

const BIDS_MAILBOX = 'bids@jamesriverexteriors.com';
const BIDS_CALENDAR_NAME = 'JRE Bids';

let _graphToken = null;
let _graphTokenExpiry = 0;
let _bidCalendarId = null;

async function getGraphToken() {
  if (_graphToken && Date.now() < _graphTokenExpiry) return _graphToken;
  const resp = await fetch(
    `https://login.microsoftonline.com/${process.env.MS_TENANT_ID}/oauth2/v2.0/token`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: process.env.MS_CLIENT_ID,
        client_secret: process.env.MS_CLIENT_SECRET,
        scope: 'https://graph.microsoft.com/.default',
      }).toString(),
    }
  );
  if (!resp.ok) throw new Error('Graph auth failed: ' + resp.status);
  const data = await resp.json();
  _graphToken = data.access_token;
  _graphTokenExpiry = Date.now() + ((data.expires_in || 3600) - 60) * 1000;
  return _graphToken;
}

async function graphGet(path, params = {}) {
  const token = await getGraphToken();
  const qs = new URLSearchParams(params).toString();
  const url = `https://graph.microsoft.com/v1.0${path}${qs ? '?' + qs : ''}`;
  const resp = await fetch(url, { headers: { Authorization: 'Bearer ' + token } });
  if (!resp.ok) throw new Error(`Graph GET ${path} failed: ${resp.status}`);
  return resp.json();
}

async function getBidCalendarId() {
  if (_bidCalendarId) return _bidCalendarId;
  const result = await graphGet(`/users/${BIDS_MAILBOX}/calendars`);
  const cal = (result.value || []).find(c => c.name === BIDS_CALENDAR_NAME);
  if (!cal) throw new Error(`"${BIDS_CALENDAR_NAME}" calendar not found in ${BIDS_MAILBOX}`);
  _bidCalendarId = cal.id;
  return _bidCalendarId;
}

function stripHtml(html = '') {
  return html
    .replace(/<style[^>]*>.*?<\/style>/gis, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/?(p|div|tr|li|td|th|h[1-6])[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .split('\n').map(l => l.trim()).filter(Boolean).join('\n');
}

// Extract key fields from the intake form HTML body written by bid-automation
function parseBidBody(html = '') {
  const text = stripHtml(html);
  const extract = (label) => {
    const re = new RegExp(label + '[:\\s]+([^\\n]+)', 'i');
    const m = text.match(re);
    return m ? m[1].trim() : '';
  };
  return {
    gc_name:          extract('GC Name'),
    project_location: extract('Project Location') || extract('Location'),
    estimated_value:  extract('Estimated Value'),
    jre_scope:        extract('JRE Scope'),
    bond_required:    extract('Bond Required'),
    prevailing_wage:  extract('Prevailing Wage'),
    gc_notes:         extract('GC NOTES') || extract('GC Notes'),
    forwarded_by:     extract('Forwarded By'),
  };
}

// Suggest a board division from the parsed JRE scope text
function scopeToDivision(scope = '') {
  const s = scope.toLowerCase();
  if (s.includes('stone'))                                   return 'Stone';
  if (s.includes('eifs') || s.includes('stucco'))           return 'EIFS/Stucco';
  if (s.includes('cmu') || s.includes('masonry') || s.includes('brick')) return 'Unit Masonry';
  if (s.includes('siding') || s.includes('fiber cement') || s.includes('metal panel')) return 'Siding & Trim';
  if (s.includes('sealant') || s.includes('caulk'))         return 'Joint Sealants';
  if (s.includes('waterproof') || s.includes('air barrier')) return 'Air & Water Barrier';
  return null;
}

// GET /api/bids — Merge M365 calendar events with local bid metadata
app.get('/api/bids', requireAuth, async (req, res) => {
  try {
    const localBids = stmts.getAllBids.all();
    const localByEventId = {};
    localBids.forEach(b => { localByEventId[b.event_id] = b; });

    let graphEvents = [];
    if (MS_GRAPH_ENABLED) {
      try {
        // calendarView is the correct Graph endpoint for date-range queries.
        // /events + $filter on start/dateTime is unreliable and often returns nothing.
        const startDT = new Date();
        startDT.setDate(startDT.getDate() - 90);
        const endDT = new Date();
        endDT.setDate(endDT.getDate() + 120);

        const calId = await getBidCalendarId();
        const eventsResp = await graphGet(
          `/users/${BIDS_MAILBOX}/calendars/${calId}/calendarView`,
          {
            'startDateTime': startDT.toISOString(),
            'endDateTime':   endDT.toISOString(),
            '$select': 'id,subject,start,end,location,body,createdDateTime',
            '$orderby': 'start/dateTime asc',
            '$top': '200',
          }
        );
        graphEvents = eventsResp.value || [];
        console.log(`  Bid calendar: ${graphEvents.length} events from Graph`);
      } catch (graphErr) {
        console.warn('Graph calendar fetch failed:', graphErr.message);
        // Fall through — return local-only bids
      }
    }

    // Build merged list from Graph events
    const seenEventIds = new Set();
    const merged = graphEvents.map(evt => {
      seenEventIds.add(evt.id);
      const local = localByEventId[evt.id] || {};
      const parsed = parseBidBody(evt.body?.content || '');
      const suggestedDiv = scopeToDivision(parsed.jre_scope);
      return {
        event_id:         evt.id,
        project_name:     evt.subject || '(No title)',
        bid_due:          evt.start?.dateTime || null,
        bid_due_tz:       evt.start?.timeZone || null,
        project_location: evt.location?.displayName || parsed.project_location || '',
        gc_name:          parsed.gc_name || '',
        estimated_value:  parsed.estimated_value || '',
        jre_scope:        parsed.jre_scope || '',
        gc_notes:         parsed.gc_notes || '',
        forwarded_by:     parsed.forwarded_by || '',
        bond_required:    parsed.bond_required || '',
        created_at:       evt.createdDateTime || null,
        // Local board metadata (editable)
        local_id:          local.id || null,
        result:            local.result || 'Pending',
        estimator:         local.estimator || null,
        division:          local.division || suggestedDiv || null,
        estimated_amount:  local.estimated_amount || null,
        board_notes:       local.board_notes || null,
        linked_job_id:     local.linked_job_id || null,
      };
    });

    // Append local-only bid records (no matching Graph event — Graph was down, or event deleted)
    localBids
      .filter(b => !seenEventIds.has(b.event_id))
      .forEach(b => {
        merged.push({
          event_id:         b.event_id,
          project_name:     '(M365 event unavailable)',
          bid_due:          null,
          project_location: '',
          gc_name:          '',
          local_id:         b.id,
          result:           b.result || 'Pending',
          estimator:        b.estimator || null,
          division:         b.division || null,
          estimated_amount: b.estimated_amount || null,
          board_notes:      b.board_notes || null,
          linked_job_id:    b.linked_job_id || null,
          _local_only: true,
        });
      });

    res.json({ bids: merged, graph_connected: MS_GRAPH_ENABLED, count: merged.length });
  } catch (err) {
    console.error('Bids fetch error:', err.message);
    res.status(500).json({ error: safeError(err) });
  }
});

// PUT /api/bids/:eventId — Update local metadata for a bid (result, estimator, division, notes, amount)
app.put('/api/bids/:eventId', requireAuth, (req, res) => {
  const { eventId } = req.params;
  const { result, estimator, co_estimators, division, estimated_amount, board_notes } = req.body;
  try {
    stmts.upsertBid.run({
      event_id: eventId,
      result: result || null,
      estimator: estimator || null,
      co_estimators: co_estimators || null,
      division: division || null,
      estimated_amount: estimated_amount || null,
      board_notes: board_notes || null,
    });
    res.json(stmts.getBid.get(eventId));
  } catch (err) {
    console.error('Bid update error:', err.message);
    res.status(500).json({ error: safeError(err) });
  }
});

// POST /api/bids/:eventId/promote — Win → create job in Plexxis + board + Genesis checklist
// Flow:
//   1. Attempt to auto-match gc_name against Plexxis customer list (fuzzy)
//   2. If match found → create job in Plexxis, generate job number, create board job
//   3. If no match → create board job only (job_number null), flag needs_customer_match
//      Frontend shows banner: "Plexxis setup needed — customer not found"
app.post('/api/bids/:eventId/promote', requireAuth, async (req, res) => {
  const { eventId } = req.params;
  const {
    project_name, gc_name, location, division, pm, estimator,
    start_date, end_date, notes, estimated_amount,
    customer_code,  // optional override — sent if user manually selects from dropdown
  } = req.body;

  if (!project_name || !division || !pm || !start_date || !end_date) {
    return res.status(400).json({ error: 'project_name, division, pm, start_date, end_date required' });
  }

  const autoNotes = [
    gc_name ? `GC: ${gc_name}` : null,
    estimated_amount ? `Est. bid: $${Number(estimated_amount).toLocaleString()}` : null,
    notes || null,
  ].filter(Boolean).join(' | ') || null;

  // ── Step 1: Try to match GC name → Plexxis customer code ──
  let resolvedCustomerCode = customer_code || null;
  let plexxisJobNumber      = null;
  let plexxisCreated        = false;
  let needsCustomerMatch    = false;

  if (plexxis && gc_name && !resolvedCustomerCode) {
    try {
      // /customers requires AR permissions — use /jobs to extract customer name+code pairs instead
      const jobs    = await plexxis.getJobs();
      const gcLower = gc_name.toLowerCase().trim();

      // Build deduplicated customer list from jobs
      const custMap = {};
      for (const j of jobs) {
        if (j.customer_name && j.customer_code) {
          custMap[j.customer_code] = j.customer_name;
        }
      }
      const customers = Object.entries(custMap).map(([code, name]) => ({ code, name }));

      // Try exact match first, then starts-with, then includes
      const exact      = customers.find(c => c.name.toLowerCase() === gcLower);
      const startsWith = customers.find(c => c.name.toLowerCase().startsWith(gcLower) || gcLower.startsWith(c.name.toLowerCase()));
      const includes   = customers.find(c => c.name.toLowerCase().includes(gcLower) || gcLower.includes(c.name.toLowerCase()));
      const match      = exact || startsWith || includes;

      if (match) {
        resolvedCustomerCode = match.code;
        console.log(`Promote: matched "${gc_name}" → "${resolvedCustomerCode}" (${match.name})`);
      } else {
        needsCustomerMatch = true;
        console.log(`Promote: no Plexxis customer match for "${gc_name}"`);
      }
    } catch (e) {
      console.warn(`Promote: customer lookup failed (non-fatal): ${e.message}`);
      needsCustomerMatch = true;
    }
  }

  // ── Step 2: Create in Plexxis if we have a customer code ──
  if (plexxis && resolvedCustomerCode) {
    try {
      const prefix = DIVISION_PREFIX[division] || '5';
      plexxisJobNumber = await plexxis.getNextJobNumber(prefix, false);

      await plexxis.plexxisPost('/jobs_upsert', {
        job_number:           plexxisJobNumber,
        job_name:             project_name,
        job_type:             'Commercial',
        branch:               'GENERAL',
        customer:             resolvedCustomerCode,
        project_manager:      pm || null,
        address1:             location || null,
        start_date:           start_date || null,
        est_completion_date:  end_date   || null,
        original_contract:    Number(estimated_amount) || 0,
        original_estimate:    Number(estimated_amount) || 0,
      });

      plexxisCreated = true;
      console.log(`Promote: created Plexxis job ${plexxisJobNumber} for "${project_name}"`);
    } catch (e) {
      console.warn(`Promote: Plexxis job creation failed (non-fatal): ${e.message}`);
      plexxisJobNumber   = null;
      plexxisCreated     = false;
      needsCustomerMatch = true;
    }
  }

  // ── Step 3: Create board job ──
  try {
    const jobResult = stmts.createJob.run({
      name:             project_name,
      location:         location || null,
      division,
      crew:             null,
      labor_type:       null,
      pm,
      site_super:       null,
      status:           'pending',
      start_date,
      end_date,
      progress:         0,
      notes:            autoNotes,
      next_milestone:   'Subcontract execution',
      parent_id:        null,
      created_by:       req.user.id,
      job_number:       plexxisJobNumber || null,
      material_status:  'not_started',
      material_path:    null,
      job_track:        'A',
    });
    const newJobId = jobResult.lastInsertRowid;

    _initGenesisSteps(newJobId);

    // Preserve existing co_estimators when promoting (upsertBid would otherwise null them out)
    const existingBid = stmts.getBid.get(eventId);
    stmts.upsertBid.run({
      event_id:         eventId,
      result:           'Win',
      estimator:        estimator || null,
      co_estimators:    existingBid ? existingBid.co_estimators : null,
      division:         division || null,
      estimated_amount: estimated_amount || null,
      board_notes:      null,
    });
    stmts.linkBidToJob.run(newJobId, eventId);

    const job   = stmts.getJobById.get(newJobId);
    const steps = stmts.getGenesisSteps.all(newJobId);

    res.json({
      success:            true,
      job,
      genesis_steps:      steps,
      plexxis_created:    plexxisCreated,
      plexxis_job_number: plexxisJobNumber,
      needs_customer_match: needsCustomerMatch,
    });
  } catch (err) {
    console.error('Promote bid error:', err.message);
    res.status(500).json({ error: safeError(err) });
  }
});

// Force-clear the cached calendar ID (useful if calendar was recreated)
app.post('/api/bids/refresh-calendar', requireAuth, (req, res) => {
  _bidCalendarId = null;
  _graphToken = null;
  _graphTokenExpiry = 0;
  res.json({ success: true, message: 'Graph calendar cache cleared' });
});

// DEBUG: Inspect raw Graph responses to diagnose empty calendar
if (!IS_PROD) {
app.get('/api/bids/debug', requireAuth, async (req, res) => {
  if (!MS_GRAPH_ENABLED) return res.json({ error: 'Graph not configured' });
  try {
    const token = await getGraphToken();
    const out = { token_ok: true, steps: [] };

    // Step 1: list all calendars on the mailbox
    const calList = await graphGet(`/users/${BIDS_MAILBOX}/calendars`, { '$top': '20' });
    out.calendars = (calList.value || []).map(c => ({ id: c.id, name: c.name }));
    out.steps.push(`Found ${out.calendars.length} calendars`);

    // Step 2: try to find JRE Bids calendar
    const jreCal = out.calendars.find(c => c.name === BIDS_CALENDAR_NAME);
    out.jre_bids_found = !!jreCal;
    out.jre_bids_calendar_name_searched = BIDS_CALENDAR_NAME;
    if (!jreCal) {
      out.steps.push(`"${BIDS_CALENDAR_NAME}" NOT found — check calendar name spelling`);
      return res.json(out);
    }
    out.steps.push(`Found calendar: ${jreCal.name} (${jreCal.id.slice(0,20)}...)`);

    // Step 3: try calendarView
    const startDT = new Date(); startDT.setDate(startDT.getDate() - 180);
    const endDT = new Date(); endDT.setDate(endDT.getDate() + 180);
    const cvResp = await graphGet(
      `/users/${BIDS_MAILBOX}/calendars/${jreCal.id}/calendarView`,
      { startDateTime: startDT.toISOString(), endDateTime: endDT.toISOString(), '$top': '10', '$select': 'id,subject,start,end' }
    );
    out.calendarView_count = (cvResp.value || []).length;
    out.calendarView_events = (cvResp.value || []).map(e => ({ id: e.id.slice(0,20), subject: e.subject, start: e.start }));
    out.steps.push(`calendarView returned ${out.calendarView_count} events`);

    // Step 4: also try the DEFAULT calendar calendarView (no calendar ID)
    const defResp = await graphGet(
      `/users/${BIDS_MAILBOX}/calendarView`,
      { startDateTime: startDT.toISOString(), endDateTime: endDT.toISOString(), '$top': '10', '$select': 'id,subject,start,end,calendar' }
    );
    out.default_calview_count = (defResp.value || []).length;
    out.default_calview_events = (defResp.value || []).map(e => ({ subject: e.subject, start: e.start }));
    out.steps.push(`Default calendarView returned ${out.default_calview_count} events`);

    res.json(out);
  } catch (err) {
    res.json({ error: err.message, stack: err.stack });
  }
});
} // end bids DEBUG


// ═══════════════════════════════════════════════════════════
// PHASE 3A: JOB GENESIS / ONBOARDING CHECKLIST
// ═══════════════════════════════════════════════════════════

const GENESIS_STEPS = [
  { num: 1,  name: 'Subcontract received from GC',            owner: 'PM' },
  { num: 2,  name: 'Legal review (if needed)',                owner: 'Michelle / Erin / Mike / Brian' },
  { num: 3,  name: 'Addendum drafted & sent to GC',           owner: 'Michelle' },
  { num: 4,  name: 'Subcontract executed (signed)',           owner: 'Mike / Brian' },
  { num: 5,  name: 'COI issued',                              owner: 'Michelle' },
  { num: 6,  name: 'W-9 / GC paperwork submitted',           owner: 'Michelle' },
  { num: 7,  name: 'Job set up in Plexxis',                   owner: 'Michelle / Brian' },
  { num: 8,  name: 'Submittal log started & submittals sent', owner: 'PM' },
  { num: 9,  name: 'Material orders placed',                  owner: 'PM' },
  { num: 10, name: 'Crew assigned',                           owner: 'PM' },
];

function _initGenesisSteps(jobId) {
  let created = 0;
  for (const step of GENESIS_STEPS) {
    try {
      const r = stmts.initGenesisStep.run({
        job_id:     jobId,
        step_num:   step.num,
        step_name:  step.name,
        step_owner: step.owner,
      });
      if (r.changes > 0) created++;
    } catch (e) {
      console.error(`_initGenesisSteps: failed on step ${step.num} for job ${jobId}:`, e.message);
    }
  }
  console.log(`_initGenesisSteps: job ${jobId} → ${created} steps created`);
  return created;
}

// GET /api/genesis/:jobId — Fetch Genesis checklist for a job (auto-inits if any steps missing)
app.get('/api/genesis/:jobId', requireAuth, (req, res) => {
  const jobId = parseInt(req.params.jobId);
  const job = stmts.getJobById.get(jobId);
  if (!job) return res.status(404).json({ error: 'Job not found' });

  let steps = stmts.getGenesisSteps.all(jobId);
  // Always run initGenesisStep — INSERT OR IGNORE means it only creates missing rows
  if (steps.length < GENESIS_STEPS.length) {
    _initGenesisSteps(jobId);
    steps = stmts.getGenesisSteps.all(jobId);
  }

  const completed = steps.filter(s => s.completed).length;
  res.json({ job_id: jobId, steps, completed, total: steps.length, pct: Math.round((completed / steps.length) * 100) });
});

// PUT /api/genesis/:jobId/steps/:stepNum — Toggle a step complete / incomplete
app.put('/api/genesis/:jobId/steps/:stepNum', requireAuth, (req, res) => {
  const jobId   = parseInt(req.params.jobId);
  const stepNum = parseInt(req.params.stepNum);
  const { completed, notes } = req.body;

  const step = stmts.getGenesisStep.get(jobId, stepNum);
  if (!step) return res.status(404).json({ error: 'Step not found' });

  stmts.updateGenesisStep.run({
    job_id:       jobId,
    step_num:     stepNum,
    completed:    completed ? 1 : 0,
    completed_by: completed ? req.user.display_name : null,
    completed_at: completed ? new Date().toISOString() : null,
    notes:        notes !== undefined ? notes : step.notes,
  });

  const updated = stmts.getGenesisStep.get(jobId, stepNum);
  const all     = stmts.getGenesisSteps.all(jobId);
  const done    = all.filter(s => s.completed).length;
  res.json({ step: updated, completed: done, total: all.length, pct: Math.round((done / all.length) * 100) });
});

// POST /api/genesis/:jobId/init — Manually initialize Genesis for an existing job
app.post('/api/genesis/:jobId/init', requireAuth, (req, res) => {
  const jobId = parseInt(req.params.jobId);
  const job   = stmts.getJobById.get(jobId);
  if (!job) return res.status(404).json({ error: 'Job not found' });

  const existing = stmts.getGenesisSteps.all(jobId);
  if (existing.length) return res.json({ steps: existing, already_initialized: true });

  _initGenesisSteps(jobId);
  res.json({ steps: stmts.getGenesisSteps.all(jobId), initialized: true });
});

// ══════════════════════════════════════════════════
// GENESIS INTAKE — CONTRACT DOCUMENT + AI PARSE
// ══════════════════════════════════════════════════

// Helper: call Claude API to extract contract fields from PDF
async function parseDocumentWithClaude(base64Data, mimeType, jobName) {
  if (!process.env.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY not set');

  const Anthropic = require('@anthropic-ai/sdk');
  const client = new Anthropic();

  const prompt = `You are reviewing a construction subcontract document for James River Exteriors.
Extract the following fields and return ONLY valid JSON (no markdown, no preamble):

{
  "contract_value": <number or null>,
  "gc_name": <string or null>,
  "gc_contact_name": <string or null>,
  "gc_contact_email": <string or null>,
  "location": <full project address as string or null>,
  "scope_notes": <2-3 sentence summary of scope or null>,
  "start_date": <ISO date YYYY-MM-DD or null>,
  "end_date": <ISO date YYYY-MM-DD or null>,
  "confidence": {
    "contract_value": <"high"|"medium"|"low">,
    "gc_name": <"high"|"medium"|"low">,
    "gc_contact_name": <"high"|"medium"|"low">,
    "gc_contact_email": <"high"|"medium"|"low">,
    "location": <"high"|"medium"|"low">,
    "start_date": <"high"|"medium"|"low">,
    "end_date": <"high"|"medium"|"low">
  }
}

Job context: ${jobName}`;

  const response = await client.messages.create({
    model: 'claude-sonnet-4-20250514',
    max_tokens: 1000,
    messages: [{
      role: 'user',
      content: [
        { type: 'document', source: { type: 'base64', media_type: mimeType, data: base64Data } },
        { type: 'text', text: prompt },
      ],
    }],
  });

  const text = response.content.map(b => b.text || '').join('');
  const clean = text.replace(/```json|```/g, '').trim();
  return JSON.parse(clean);
}

// POST /api/genesis/:jobId/upload — Upload contract PDF, fire Claude parse in background
app.post('/api/genesis/:jobId/upload', requireAuth, async (req, res) => {
  const jobId = parseInt(req.params.jobId);
  const job   = stmts.getJobById.get(jobId);
  if (!job) return res.status(404).json({ error: 'Job not found' });

  const { file_name, mime_type, file_data, file_size } = req.body;
  if (!file_data) return res.status(400).json({ error: 'file_data required' });

  const docId = stmts.createDocument.run({
    job_id:       jobId,
    doc_type:     'contract',
    file_name:    file_name || 'contract.pdf',
    file_data:    file_data,
    mime_type:    mime_type || 'application/pdf',
    file_size:    file_size || 0,
    uploaded_by:  req.user.display_name,
    parse_status: 'pending',
  }).lastInsertRowid;

  // Upsert intake record as 'parsing'
  stmts.upsertIntake.run({
    job_id: jobId, doc_id: docId,
    contract_value: null, gc_name: null, gc_contact_name: null,
    gc_contact_email: null, location: null, scope_notes: null,
    start_date: null, end_date: null, confidence: null, status: 'parsing',
  });

  res.json({ doc_id: docId, status: 'parsing' });

  // Background parse
  parseDocumentWithClaude(file_data, mime_type || 'application/pdf', job.name)
    .then(parsed => {
      stmts.updateDocumentParse.run({
        id: docId,
        parse_status: 'complete',
        parsed_data:  JSON.stringify(parsed),
        parse_error:  null,
      });
      stmts.upsertIntake.run({
        job_id:           jobId,
        doc_id:           docId,
        contract_value:   parsed.contract_value || null,
        gc_name:          parsed.gc_name || null,
        gc_contact_name:  parsed.gc_contact_name || null,
        gc_contact_email: parsed.gc_contact_email || null,
        location:         parsed.location || null,
        scope_notes:      parsed.scope_notes || null,
        start_date:       parsed.start_date || null,
        end_date:         parsed.end_date || null,
        confidence:       JSON.stringify(parsed.confidence || {}),
        status:           'review',
      });
    })
    .catch(err => {
      stmts.updateDocumentParse.run({ id: docId, parse_status: 'error', parsed_data: null, parse_error: err.message });
      stmts.upsertIntake.run({
        job_id: jobId, doc_id: docId,
        contract_value: null, gc_name: null, gc_contact_name: null,
        gc_contact_email: null, location: null, scope_notes: null,
        start_date: null, end_date: null, confidence: null, status: 'error',
      });
    });
});

// GET /api/genesis/:jobId/intake — Return intake record + document list
app.get('/api/genesis/:jobId/intake', requireAuth, (req, res) => {
  const jobId = parseInt(req.params.jobId);
  const intake = stmts.getIntake.get(jobId) || null;
  const docs   = stmts.getDocumentsByJob.all(jobId);
  const worksheetItems = stmts.getWorksheetItems.all(jobId);
  const worksheetSummary = stmts.getWorksheetSummary.all(jobId);
  res.json({ intake, docs, worksheet_items: worksheetItems, worksheet_summary: worksheetSummary });
});

// PUT /api/genesis/:jobId/intake — Save manually edited intake fields
app.put('/api/genesis/:jobId/intake', requireAuth, (req, res) => {
  const jobId = parseInt(req.params.jobId);
  const job   = stmts.getJobById.get(jobId);
  if (!job) return res.status(404).json({ error: 'Job not found' });

  const { contract_value, gc_name, gc_contact_name, gc_contact_email, location, scope_notes, start_date, end_date } = req.body;
  const existing = stmts.getIntake.get(jobId);

  stmts.upsertIntake.run({
    job_id:           jobId,
    doc_id:           existing ? existing.doc_id : null,
    contract_value:   contract_value || null,
    gc_name:          gc_name || null,
    gc_contact_name:  gc_contact_name || null,
    gc_contact_email: gc_contact_email || null,
    location:         location || null,
    scope_notes:      scope_notes || null,
    start_date:       start_date || null,
    end_date:         end_date || null,
    confidence:       existing ? existing.confidence : null,
    status:           'review',
  });

  res.json({ intake: stmts.getIntake.get(jobId) });
});

// DELETE /api/genesis/:jobId/document/:docId
app.delete('/api/genesis/:jobId/document/:docId', requireAuth, (req, res) => {
  const docId = parseInt(req.params.docId);
  if (isNaN(docId)) return res.status(400).json({ error: 'Invalid document id' });
  stmts.deleteDocument.run(docId);
  res.json({ ok: true });
});

// ══════════════════════════════════════════════════
// GENESIS PRICING MODULE — EXCEL PARSE + STORE
// ══════════════════════════════════════════════════

function parsePricingModuleExcel(base64Data) {
  const buf  = Buffer.from(base64Data, 'base64');
  const wb   = XLSX.read(buf, { type: 'buffer', cellDates: true });
  const items = [];
  let sort = 0;

  // ── Read cost codes from Quick Reference sheet ──
  const costCodes = { material: '07.46.02', equipment: '07.46.00' };
  const qrSheet = wb.Sheets['Quick Reference'];
  if (qrSheet) {
    const qrRows = XLSX.utils.sheet_to_json(qrSheet, { header: 1, defval: null });
    for (const row of qrRows) {
      if (!row) continue;
      const label = String(row[1] || '').trim();
      const val   = String(row[2] || '').trim();
      if (label === 'Material Cost Code' && val) costCodes.material = val;
      if (label === 'Equipment Cost Code' && val) costCodes.equipment = val;
    }
  }

  // ── MATERIAL CALC sheet ──
  const matSheet = wb.Sheets['Material Calc'];
  if (matSheet) {
    const rows = XLSX.utils.sheet_to_json(matSheet, { header: 1, defval: null });
    let category = 'Materials';
    for (const row of rows) {
      if (!row || !row[1]) continue;
      const col1 = String(row[1]).trim();
      // Category headers (contain a number and a dot, e.g. "1. PANELS")
      if (/^\d+\./.test(col1) && !row[2]) { category = col1.replace(/^\d+\.\s*/, '').split('—')[0].trim(); continue; }
      // Subtotal/total rows — skip
      if (/SUBTOTAL|TOTAL|Sales Tax|Freight|EQUIPMENT/i.test(col1)) continue;
      // Data rows: col1=description, col2=qty, col3=unit, col4=unit$, col5=extended, col6=w/tax
      const qty      = row[2] != null ? Number(row[2]) : null;
      const unit     = row[3] ? String(row[3]).trim() : null;
      const unitCost = row[4] != null ? Number(row[4]) : null;
      const extended = row[5] != null ? Number(row[5]) : null;
      const withTax  = row[6] != null ? Number(row[6]) : null;
      if (extended == null || extended === 0 || isNaN(extended)) continue;
      items.push({
        source: 'Material Calc', category, description: col1,
        qty, unit, unit_cost: unitCost,
        extended_cost: extended, cost_with_tax: withTax,
        cost_code: costCodes.material, tab: 'MAT', expense_type: 'Material',
        sort_order: sort++,
      });
    }

    // Freight row
    for (const row of rows) {
      if (!row) continue;
      const col1 = String(row[1] || '').trim();
      if (/^Freight/i.test(col1)) {
        const ext = row[5] != null ? Number(row[5]) : null;
        if (ext && ext > 0) {
          items.push({
            source: 'Material Calc', category: 'Freight', description: col1,
            qty: null, unit: 'ls', unit_cost: null,
            extended_cost: ext, cost_with_tax: ext,
            cost_code: costCodes.material, tab: 'MAT', expense_type: 'Material',
            sort_order: sort++,
          });
        }
        break;
      }
    }
  }

  // ── EQUIPMENT CALC sheet ──
  const eqSheet = wb.Sheets['Equipment Calc'];
  if (eqSheet) {
    const rows = XLSX.utils.sheet_to_json(eqSheet, { header: 1, defval: null });
    let inData = false;
    for (const row of rows) {
      if (!row) continue;
      const col1 = String(row[1] || '').trim();
      if (/RENTAL EQUIPMENT|CONSUMABLES/i.test(col1)) { inData = true; continue; }
      if (/^EQUIPMENT TOTAL$|^PLEXXIS BUDGET/i.test(col1)) break;
      if (!inData || !col1) continue;
      // col1=item, col2=qty, col3=unit, col4=unit_cost, col5=duration, col6=extended
      const qty      = row[2] != null ? Number(row[2]) : null;
      const unit     = row[3] ? String(row[3]).trim() : null;
      const unitCost = row[4] != null ? Number(row[4]) : null;
      const duration = row[5] != null ? Number(row[5]) : null;
      const extended = row[6] != null ? Number(row[6]) : null;
      if (!extended || extended === 0) continue;
      const description = duration && duration > 1 ? `${col1} × ${duration} mo` : col1;
      items.push({
        source: 'Equipment Calc', category: 'Equipment', description,
        qty, unit, unit_cost: unitCost,
        extended_cost: extended, cost_with_tax: extended,
        cost_code: costCodes.equipment, tab: 'EQP', expense_type: 'Equipment',
        sort_order: sort++,
      });
    }
  }

  // ── PRICING SUMMARY: Labor + Burden → Sub Trades ──
  const psSheet = wb.Sheets['Pricing Summary'];
  if (psSheet) {
    const rows = XLSX.utils.sheet_to_json(psSheet, { header: 1, defval: null });
    let stLabor = 0, laborBurden = 0;
    const laborCode = costCodes.material.replace('.02', '.04');
    for (const row of rows) {
      if (!row) continue;
      const label = String(row[1] || '').trim();
      const amt   = row[2] != null ? Number(row[2]) : 0;
      if (/S&T Labor/i.test(label) && amt > 0) stLabor = amt;
      if (/Labor Burden/i.test(label) && amt > 0) laborBurden = amt;
    }
    if (stLabor > 0) {
      const total = stLabor + laborBurden;
      items.push({
        source: 'Pricing Summary', category: 'Labor', description: `S&T Labor + Burden${laborBurden > 0 ? ` (burden: $${laborBurden.toLocaleString()})` : ''}`,
        qty: null, unit: null, unit_cost: null,
        extended_cost: total, cost_with_tax: total,
        cost_code: laborCode, tab: 'SUB', expense_type: 'Sub-Contract',
        sort_order: sort++,
      });
    }
  }

  // ── Read project info ──
  let projectInfo = {};
  const piSheet = wb.Sheets['Project Info'];
  if (piSheet) {
    const rows = XLSX.utils.sheet_to_json(piSheet, { header: 1, defval: null });
    for (const row of rows) {
      if (!row) continue;
      const lbl = String(row[1] || '').replace(':', '').trim();
      const val = row[2];
      if (lbl === 'Job Number')        projectInfo.job_number = val;
      if (lbl === 'Project Name')      projectInfo.project_name = val;
      if (lbl === 'General Contractor') projectInfo.gc_name = val;
      if (lbl === 'Attn')              projectInfo.gc_contact_name = val;
      if (lbl === 'Email')             projectInfo.gc_contact_email = val;
      if (lbl === 'Address')           projectInfo.address = val;
      if (lbl === 'City / State')      projectInfo.city_state = val;
    }
  }

  return { items, cost_codes: costCodes, project_info: projectInfo };
}

// POST /api/genesis/:jobId/upload-pricing — Parse pricing module Excel, store line items
app.post('/api/genesis/:jobId/upload-pricing', requireAuth, (req, res) => {
  const jobId = parseInt(req.params.jobId);
  const job   = stmts.getJobById.get(jobId);
  if (!job) return res.status(404).json({ error: 'Job not found' });

  const { file_data, file_name } = req.body;
  if (!file_data) return res.status(400).json({ error: 'file_data required' });

  try {
    const { items, cost_codes, project_info } = parsePricingModuleExcel(file_data);

    // Clear existing worksheet items for this job
    stmts.deleteWorksheetItems.run(jobId);

    // Insert all line items
    const insertMany = db.transaction((rows) => {
      for (const item of rows) {
        if (item.extended_cost == null || isNaN(item.extended_cost)) continue;
        stmts.insertWorksheetItem.run({ job_id: jobId, ...item });
      }
    });
    insertMany(items);

    // Auto-fill intake gc fields if intake is empty
    const existing = stmts.getIntake.get(jobId);
    if (project_info.gc_name && (!existing || !existing.gc_name)) {
      stmts.upsertIntake.run({
        job_id:           jobId,
        doc_id:           existing ? existing.doc_id : null,
        contract_value:   existing ? existing.contract_value : null,
        gc_name:          project_info.gc_name,
        gc_contact_name:  project_info.gc_contact_name || (existing ? existing.gc_contact_name : null),
        gc_contact_email: project_info.gc_contact_email || (existing ? existing.gc_contact_email : null),
        location:         project_info.address ? `${project_info.address}, ${project_info.city_state || ''}`.trim() : (existing ? existing.location : null),
        scope_notes:      existing ? existing.scope_notes : null,
        start_date:       existing ? existing.start_date : null,
        end_date:         existing ? existing.end_date : null,
        confidence:       existing ? existing.confidence : null,
        status:           existing ? existing.status : 'review',
      });
    }

    const summary = stmts.getWorksheetSummary.all(jobId);
    res.json({ ok: true, item_count: items.length, summary, project_info, cost_codes });
  } catch (err) {
    console.error('Pricing parse error:', err);
    res.status(500).json({ error: safeError(err) });
  }
});

// GET /api/genesis/:jobId/worksheet — Return worksheet items + summary
app.get('/api/genesis/:jobId/worksheet', requireAuth, (req, res) => {
  const jobId = parseInt(req.params.jobId);
  res.json({
    items:   stmts.getWorksheetItems.all(jobId),
    summary: stmts.getWorksheetSummary.all(jobId),
  });
});

// POST /api/genesis/:jobId/push-to-plexxis — Push budget lines to Plexxis
app.post('/api/genesis/:jobId/push-to-plexxis', requireAuth, async (req, res) => {
  const jobId = parseInt(req.params.jobId);
  const job   = stmts.getJobById.get(jobId);
  if (!job) return res.status(404).json({ error: 'Job not found' });

  const intake    = stmts.getIntake.get(jobId);
  const wsItems   = stmts.getWorksheetItems.all(jobId);
  const jobNumber = job.job_number;
  if (!jobNumber) return res.status(400).json({ error: 'Job has no Plexxis job number' });
  if (!plexxis)   return res.status(503).json({ error: 'Plexxis not configured' });

  try {
    const contractValue = intake ? (intake.contract_value || 0) : 0;
    const today = new Date().toISOString().split('T')[0];

    // 1. Ensure job exists in Plexxis — resolve customer code from gc_name
    const gcName = intake ? (intake.gc_name || null) : null;
    let customerCode = null;
    if (plexxis && gcName) {
      try {
        const jobs    = await plexxis.getJobs();
        const gcLower = gcName.toLowerCase().trim();
        const custMap = {};
        for (const j of jobs) {
          if (j.customer_name && j.customer_code) custMap[j.customer_code] = j.customer_name;
        }
        const customers  = Object.entries(custMap).map(([code, name]) => ({ code, name }));
        const exact      = customers.find(c => c.name.toLowerCase() === gcLower);
        const startsWith = customers.find(c => c.name.toLowerCase().startsWith(gcLower) || gcLower.startsWith(c.name.toLowerCase()));
        const includes   = customers.find(c => c.name.toLowerCase().includes(gcLower) || gcLower.includes(c.name.toLowerCase()));
        const match      = exact || startsWith || includes;
        if (match) customerCode = match.code;
      } catch (e) {
        console.warn('Customer lookup failed (non-fatal):', e.message);
      }
    }
    // Only pass customer if we resolved a confirmed Plexxis code — display name causes silent failure
    const jobUpsertPayload = {
      job_number:          jobNumber,
      job_name:            job.name,
      job_type:            'Commercial',
      branch:              'GENERAL',
      // project_manager intentionally omitted — Plexxis requires exact PM username, not display name
      address1:            intake ? (intake.location || null) : null,
      start_date:          job.start_date || null,
      est_completion_date: job.end_date   || null,
      original_contract:   contractValue,
      original_estimate:   contractValue,
    };
    if (customerCode) jobUpsertPayload.customer = customerCode;

    const jobUpsertResp = await plexxis.plexxisPost('/jobs_upsert', jobUpsertPayload);
    console.log('[Genesis] jobs_upsert response:', JSON.stringify(jobUpsertResp));
    if (jobUpsertResp && jobUpsertResp.success === false) {
      throw new Error('jobs_upsert failed: ' + (jobUpsertResp.error || JSON.stringify(jobUpsertResp)));
    }

    // 2. Create budget header — reuse stored budget_id if already pushed; never create duplicates
    let budgetId = intake?.plexxis_budget_id ? parseInt(intake.plexxis_budget_id) : null;
    if (!budgetId) {
      const budgetData = await plexxis.plexxisPost('/budget_upsert', {
        budget_type:       'Contract Budget',
        job_number:        jobNumber,
        description:       job.name,
        reference_date:    today,
        original_estimate: contractValue,
      });
      budgetId = budgetData?.budget_id || budgetData?.items?.[0]?.budget_id || budgetData?.id;
      if (!budgetId) throw new Error(`Budget upsert returned no budget_id: ${JSON.stringify(budgetData)}`);
      console.log('[Genesis] New budget created:', budgetId);
    } else {
      console.log('[Genesis] Reusing existing budget_id:', budgetId);
    }

    // 3. Fetch active Plexxis inventory items and build lookup map
    // MAT tab requires item_code + dimension_code from Plexxis inventory.
    // We fetch all inventory items, then match worksheet lines by description (uppercase).
    // Confirmed via SQL: dimension_code === main_uom for all SIDING items (SQFT, LF, EA).
    // Items not found in inventory fall back to 'Other Costs' tab (lump sum, no item lookup).
    let itemLookup = {}; // key: CODE_UPPERCASE → { item_code, dimension_code, uom }
    try {
      const inventoryItems = await plexxis.getInventoryItems();
      for (const inv of (inventoryItems || [])) {
        // Field names from /inventory_items endpoint
        const code    = inv.code || inv.item_code || inv.CODE;
        const uom     = inv.main_uom || inv.uom || inv.MAIN_UOM || 'EA';
        const active  = inv.is_active !== undefined ? inv.is_active : inv.IS_ACTIVE;
        if (code && (active === 1 || active === true || active === '1')) {
          // dimension_code = main_uom (confirmed for all JRE siding items via SQL)
          itemLookup[code.toUpperCase()] = {
            item_code:      code,
            dimension_code: uom,
            uom:            uom,
          };
        }
      }
      console.log(`[Genesis] Item lookup built: ${Object.keys(itemLookup).length} active items`);
    } catch (e) {
      // Non-fatal — if item lookup fails, all MAT lines fall back to Other Costs
      console.warn('[Genesis] Item lookup failed (non-fatal), falling back to Other Costs:', e.message);
    }

    // Valid Plexxis tab values confirmed via live testing:
    //   MAT         → item_code + dimension_code + quantity + unit_cost + uom  (inventory match required)
    //   SUB         → quantity + unit_cost
    //   LAB         → quantity + unit_cost
    //   Other Costs → cost (lump sum only — no quantity/unit_cost)
    //   EQP         → INVALID (use Other Costs with expense_type: 'Equipment')

    // 4. Build detail lines array
    let lines = [];
    if (wsItems.length > 0) {
      lines = wsItems.map(item => {
        const expType    = item.expense_type || '';
        const isMaterial = expType.toLowerCase() === 'material' ||
                           item.tab === 'MAT' || item.tab === 'Material';
        const isEquip    = expType.toLowerCase() === 'equipment' ||
                           item.tab === 'EQP' || item.tab === 'EGP' || item.tab === 'Equipment';
        const isSub      = expType.toLowerCase().includes('sub') ||
                           item.tab === 'SUB' || item.tab === 'Sub Trades';
        const isLab      = expType.toLowerCase() === 'labor' || expType.toLowerCase() === 'labour' ||
                           item.tab === 'LAB';

        const extCost = Number(item.extended_cost) > 0
          ? Number(item.extended_cost)
          : (Number(item.qty) || 1) * (Number(item.unit_cost) || 0);

        const base = {
          budget_id:    budgetId,
          cost_code:    item.cost_code,
          description:  item.description,
          expense_type: expType,
        };

        if (isMaterial) {
          // Try to match against Plexxis inventory for native MAT tab (qty + rate display)
          const invMatch = itemLookup[item.description.toUpperCase()];
          if (invMatch) {
            return {
              ...base,
              tab:            'MAT',
              item_code:      invMatch.item_code,
              dimension_code: invMatch.dimension_code,
              uom:            invMatch.uom,
              quantity:       Number(item.qty) > 0 ? Number(item.qty) : 1,
              unit_cost:      Number(item.unit_cost) > 0 ? Number(item.unit_cost) : extCost,
            };
          }
          // No inventory match — fall back to Other Costs lump sum
          return { ...base, tab: 'Other Costs', cost: Math.round(extCost * 100) / 100 };
        }

        if (isEquip) {
          // Equipment always uses Other Costs (EQP tab is invalid in Plexxis)
          return { ...base, tab: 'Other Costs', cost: Math.round(extCost * 100) / 100 };
        }

        if (isSub || isLab) {
          const tabCode = isSub ? 'SUB' : 'LAB';
          return {
            ...base,
            tab:       tabCode,
            quantity:  Number(item.qty) > 0 ? Number(item.qty) : 1,
            unit_cost: Number(item.unit_cost) > 0 ? Number(item.unit_cost) : extCost,
          };
        }

        // Unknown type — Other Costs fallback
        return { ...base, tab: 'Other Costs', cost: Math.round(extCost * 100) / 100 };
      });
    } else {
      const cv   = contractValue;
      const base = job.division === 'Siding & Trim' ? '07.46' : '07.20';
      lines = [
        { budget_id: budgetId, cost_code: `${base}.02`, description: 'Material',  tab: 'Other Costs', expense_type: 'Material',     cost: Math.round(cv * 0.44) },
        { budget_id: budgetId, cost_code: `${base}.00`, description: 'Equipment', tab: 'Other Costs', expense_type: 'Equipment',    cost: Math.round(cv * 0.05) },
        { budget_id: budgetId, cost_code: `${base}.04`, description: 'S&T Labor', tab: 'SUB',         expense_type: 'Sub-Contract', quantity: 1, unit_cost: Math.round(cv * 0.32) },
      ];
    }

    // 5. Push all lines — with self-healing retry if stored budget_id is stale
    console.log('[Genesis] budget_details_upsert lines sample:', JSON.stringify(lines.slice(0, 2)));

    async function pushLines(bId, lineData) {
      return await plexxis.plexxisPost('/budget_details_upsert', { data: lineData.map(l => ({ ...l, budget_id: bId })) });
    }

    let detailsResp = await pushLines(budgetId, lines);
    console.log('[Genesis] budget_details_upsert response:', JSON.stringify(detailsResp));

    // Self-healing: if ALL lines fail with budget-related errors, the stored budget_id is stale.
    // Create a fresh budget and retry once.
    const allFailed = detailsResp?.successful === 0 && detailsResp?.errors > 0;
    const budgetError = allFailed && detailsResp?.results?.every(r =>
      r.error && (r.error.includes('Budget ID does not exist') || r.error.includes('Budget is locked'))
    );

    if (budgetError) {
      console.warn('[Genesis] Stale budget_id detected — creating fresh budget and retrying');
      const freshBudgetData = await plexxis.plexxisPost('/budget_upsert', {
        budget_type:       'Contract Budget',
        job_number:        jobNumber,
        description:       job.name,
        reference_date:    today,
        original_estimate: contractValue,
      });
      const freshBudgetId = freshBudgetData?.budget_id || freshBudgetData?.items?.[0]?.budget_id || freshBudgetData?.id;
      if (!freshBudgetId) throw new Error(`Fresh budget upsert returned no budget_id: ${JSON.stringify(freshBudgetData)}`);
      console.log('[Genesis] Fresh budget created:', freshBudgetId);
      budgetId = freshBudgetId;
      detailsResp = await pushLines(budgetId, lines);
      console.log('[Genesis] Retry budget_details_upsert response:', JSON.stringify(detailsResp));
    }

    stmts.markIntakePushed.run({ plexxis_budget_id: String(budgetId), pushed_by: req.user.display_name, job_id: jobId });
    res.json({ ok: true, budget_id: budgetId, lines_pushed: lines.length, mode: wsItems.length > 0 ? 'worksheet' : 'estimates' });
  } catch (err) {
    console.error('Push to Plexxis error:', err);
    res.status(500).json({ error: safeError(err) });
  }
});

// POST /api/genesis/:jobId/reset-push-state — Clear stored budget_id so next push creates fresh
app.post('/api/genesis/:jobId/reset-push-state', requireAuth, (req, res) => {
  const jobId = parseInt(req.params.jobId);
  if (!jobId) return res.status(400).json({ error: 'Invalid job id' });
  db.prepare(`UPDATE genesis_intake SET plexxis_budget_id = NULL, status = 'pending', pushed_at = NULL, pushed_by = NULL WHERE job_id = ?`).run(jobId);
  res.json({ ok: true, job_id: jobId, message: 'Push state cleared — next push will create a new Plexxis budget' });
});

// ═══════════════════════════════════════════════════════════
// TRACK B: TIME & MATERIAL TICKET ENDPOINTS
// ═══════════════════════════════════════════════════════════

// ── Helper: Push cumulative T&M cost code totals to Plexxis budget (non-fatal) ──
async function _pushTMToPlexxis(job) {
  if (!plexxis || !job.job_number) return;
  try {
    const today = new Date().toISOString().split('T')[0];
    const tickets = stmts.getTMTickets.all(job.id);
    let jreLabor = 0, subLabor = 0, matRaw = 0;
    for (const t of tickets) {
      const laborLines = stmts.getTMLabor.all(t.id);
      const matLines   = stmts.getTMMaterials.all(t.id);
      for (const l of laborLines) {
        if ((l.labor_type || 'jre') === 'sub') subLabor += (l.total || 0);
        else                                    jreLabor += (l.total || 0);
      }
      for (const m of matLines) matRaw += (m.raw_amount || 0);
    }

    // Step 1: Verify job exists in Plexxis — T&M jobs are created manually by Michelle
    // Don't auto-create; if not in Plexxis yet, skip silently
    const existingJob = await plexxis.getJobByNumber(job.job_number).catch(() => null);
    if (!existingJob) {
      console.log(`T&M push skipped for ${job.job_number} — not yet in Plexxis (Michelle creates these)`);
      return;
    }

    // Step 2: Get or create the job's budget in Plexxis
    const budgetResp = await plexxis.plexxisPost('/budget_upsert', {
      budget_type:    'Contract Budget',
      job_number:     job.job_number,
      description:    job.name,
      reference_date: today,
    });
    console.log(`T&M budget_upsert response for ${job.job_number}:`, JSON.stringify(budgetResp));
    const budgetId = budgetResp?.budget_id
      || budgetResp?.items?.[0]?.budget_id
      || budgetResp?.id
      || budgetResp?.data?.[0]?.budget_id
      || (Array.isArray(budgetResp) ? budgetResp[0]?.budget_id : null);
    if (!budgetId) { console.warn('T&M push: no budget_id returned — raw:', JSON.stringify(budgetResp)); return; }

    const lines = [];
    // Compute total hours per type for proper qty/rate format
    let jreHours = 0, subHours = 0;
    for (const t of tickets) {
      const laborLines = stmts.getTMLabor.all(t.id);
      for (const l of laborLines) {
        const hrs = Number(l.men) * Number(l.hours);
        if ((l.labor_type || 'jre') === 'sub') subHours += hrs;
        else jreHours += hrs;
      }
    }
    const jreRate = jreHours > 0 ? Math.round((jreLabor / jreHours) * 100) / 100 : 90;
    const subRate = subHours > 0 ? Math.round((subLabor / subHours) * 100) / 100 : 90;

    if (jreLabor > 0) lines.push({
      budget_id:     budgetId,
      cost_code:     '17.00.01',
      activity_code: '17.00.01',
      description:   'JRE Field Labor',
      tab:           'LAB',
      expense_type:  'Labor',
      quantity:      Math.round(jreHours * 100) / 100,
      unit_cost:     jreRate,
      uom:           'HR',
    });
    if (subLabor > 0) lines.push({
      budget_id:     budgetId,
      cost_code:     '17.00.04',
      item_code:     'RESIDENTIAL REPAIR SUB (HR)',
      description:   'Sub Labor',
      tab:           'SUB',
      expense_type:  'Sub-Contract',
      quantity:      Math.round(subHours * 100) / 100,
      unit_cost:     subRate,
      uom:           'HR',
    });
    if (matRaw > 0) lines.push({
      budget_id:    budgetId,
      cost_code:    '17.00.02',
      description:  'Materials (T&M)',
      tab:          'Other Costs',
      expense_type: 'Material',
      cost:         Math.round(matRaw * 100) / 100,
    });

    if (lines.length > 0) {
      await plexxis.plexxisPost('/budget_details_upsert', { data: lines });
      console.log(`T&M Plexxis push OK: ${job.job_number} — JRE $${jreLabor.toFixed(2)}, Sub $${subLabor.toFixed(2)}, Mat $${matRaw.toFixed(2)}`);
    }
  } catch (e) {
    console.warn(`T&M Plexxis push failed for ${job.job_number}: ${e.message}`);
  }
}

// ── Helper: Send daily ticket email via Mailgun to GC contact + PM ──
async function _sendTicketEmail(job, ticket, laborLines, materialLines) {
  if (!process.env.MAILGUN_API_KEY || !process.env.MAILGUN_DOMAIN) return;
  try {
    const intake = stmts.getIntake ? stmts.getIntake.get(job.id) : null;
    const gcEmail  = intake ? intake.gc_contact_email : null;
    const gcName   = intake ? intake.gc_contact_name  : null;
    const pmSlug   = (job.pm || '').toLowerCase().replace(/\s+/g, '');
    const pmEmail  = `${pmSlug}@jamesriverexteriors.com`;

    const recipients = [pmEmail];
    if (gcEmail) recipients.push(gcEmail);

    const fmt = v => '$' + Number(v || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const fmtDate = d => d ? new Date(d + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }) : '';

    const jreLines = laborLines.filter(l => (l.labor_type || 'jre') !== 'sub');
    const subLines = laborLines.filter(l => (l.labor_type || 'jre') === 'sub');
    const jreTotal = jreLines.reduce((s, l) => s + (l.total || 0), 0);
    const subTotal = subLines.reduce((s, l) => s + (l.total || 0), 0);
    const matTotal = materialLines.reduce((s, m) => s + (m.marked_up_amount || 0), 0);

    const rowStyle = 'border:1px solid #e5e7eb;padding:6px 10px;';
    const thStyle  = 'background:#f3f4f6;border:1px solid #e5e7eb;padding:6px 10px;text-align:left;font-size:11px;font-weight:700;color:#374151;';

    let body = `<div style="font-family:Arial,sans-serif;font-size:13px;color:#1f2937;max-width:600px;">
<div style="background:#92400e;color:white;padding:12px 16px;border-radius:6px 6px 0 0;">
  <div style="font-size:10px;opacity:0.7;text-transform:uppercase;letter-spacing:0.1em;">James River Exteriors — T&M Daily Ticket</div>
  <div style="font-size:18px;font-weight:700;margin-top:2px;">${fmtDate(ticket.ticket_date)}</div>
</div>
<div style="background:#fffbeb;border:1px solid #fde68a;border-top:none;padding:12px 16px;margin-bottom:12px;">
  <strong>${job.name}</strong> ${job.job_number ? `(${job.job_number})` : ''}<br>
  ${job.location ? `📍 ${job.location}<br>` : ''}
  Supervisor: <strong>${ticket.supervisor || 'Not specified'}</strong> &nbsp;|&nbsp; PM: ${job.pm}
  ${gcName ? `<br>GC Contact: ${gcName}` : ''}
</div>`;

    if (jreLines.length > 0) {
      body += `<h3 style="font-size:12px;font-weight:700;color:#374151;margin:12px 0 6px;text-transform:uppercase;letter-spacing:0.05em;">JRE Field Labor — Cost Code 17.00.01</h3>
<table style="width:100%;border-collapse:collapse;font-size:12px;">
<tr><th style="${thStyle}">Men</th><th style="${thStyle}">Hours</th><th style="${thStyle}">Rate</th><th style="${thStyle}">Total</th></tr>`;
      for (const l of jreLines) body += `<tr><td style="${rowStyle}">${l.men}</td><td style="${rowStyle}">${l.hours}</td><td style="${rowStyle}">${fmt(l.rate)}/hr</td><td style="${rowStyle}"><strong>${fmt(l.total)}</strong></td></tr>`;
      body += `<tr style="background:#fef3c7;"><td colspan="3" style="${rowStyle}"><strong>JRE Labor Subtotal</strong></td><td style="${rowStyle}"><strong>${fmt(jreTotal)}</strong></td></tr></table>`;
    }

    if (subLines.length > 0) {
      body += `<h3 style="font-size:12px;font-weight:700;color:#374151;margin:12px 0 6px;text-transform:uppercase;letter-spacing:0.05em;">Sub Labor — Cost Code 17.00.04</h3>
<table style="width:100%;border-collapse:collapse;font-size:12px;">
<tr><th style="${thStyle}">Men</th><th style="${thStyle}">Hours</th><th style="${thStyle}">Rate</th><th style="${thStyle}">Total</th></tr>`;
      for (const l of subLines) body += `<tr><td style="${rowStyle}">${l.men}</td><td style="${rowStyle}">${l.hours}</td><td style="${rowStyle}">${fmt(l.rate)}/hr</td><td style="${rowStyle}"><strong>${fmt(l.total)}</strong></td></tr>`;
      body += `<tr style="background:#fef3c7;"><td colspan="3" style="${rowStyle}"><strong>Sub Labor Subtotal</strong></td><td style="${rowStyle}"><strong>${fmt(subTotal)}</strong></td></tr></table>`;
    }

    if (materialLines.length > 0) {
      body += `<h3 style="font-size:12px;font-weight:700;color:#374151;margin:12px 0 6px;text-transform:uppercase;letter-spacing:0.05em;">Materials — Cost Code 17.00.02</h3>
<table style="width:100%;border-collapse:collapse;font-size:12px;">
<tr><th style="${thStyle}">Vendor</th><th style="${thStyle}">Raw Amount</th><th style="${thStyle}">Markup</th><th style="${thStyle}">Billed</th></tr>`;
      for (const m of materialLines) body += `<tr><td style="${rowStyle}">${m.vendor || '—'}</td><td style="${rowStyle}">${fmt(m.raw_amount)}</td><td style="${rowStyle}">${m.markup_pct}%</td><td style="${rowStyle}"><strong>${fmt(m.marked_up_amount)}</strong></td></tr>`;
      body += `<tr style="background:#fef3c7;"><td colspan="3" style="${rowStyle}"><strong>Materials Subtotal (billed)</strong></td><td style="${rowStyle}"><strong>${fmt(matTotal)}</strong></td></tr></table>`;
    }

    if (ticket.notes || ticket.work_description) {
      body += `<h3 style="font-size:12px;font-weight:700;color:#374151;margin:12px 0 6px;text-transform:uppercase;letter-spacing:0.05em;">Work Description</h3>
<p style="background:#f9fafb;border:1px solid #e5e7eb;padding:10px 12px;border-radius:4px;margin:0;">${(ticket.work_description || ticket.notes || '').replace(/\n/g, '<br>')}</p>`;
    }

    body += `<div style="background:#92400e;color:white;padding:12px 16px;border-radius:0 0 6px 6px;margin-top:12px;display:flex;justify-content:space-between;">
<div><div style="font-size:10px;opacity:0.7;text-transform:uppercase;">Day Total</div><div style="font-size:18px;font-weight:800;">${fmt(ticket.day_total)}</div></div>
<div><div style="font-size:10px;opacity:0.7;text-transform:uppercase;">Cumulative Total</div><div style="font-size:18px;font-weight:800;">${fmt(ticket.cumulative_total)}</div></div>
</div></div>`;

    const formData = new URLSearchParams();
    formData.append('from', `JRE Field Tickets <tickets@${process.env.MAILGUN_DOMAIN}>`);
    formData.append('to', recipients.join(', '));
    formData.append('subject', `T&M Ticket — ${job.name} — ${ticket.ticket_date}`);
    formData.append('html', body);

    const resp = await fetch(`https://api.mailgun.net/v3/${process.env.MAILGUN_DOMAIN}/messages`, {
      method: 'POST',
      headers: { 'Authorization': 'Basic ' + Buffer.from('api:' + process.env.MAILGUN_API_KEY).toString('base64') },
      body: formData,
    });
    if (resp.ok) console.log(`T&M email sent → ${recipients.join(', ')}`);
    else console.warn(`T&M email failed: ${resp.status} ${await resp.text().catch(() => '')}`);
  } catch (e) {
    console.warn('T&M email error:', e.message);
  }
}

// ── Field role: T&M jobs assigned to this user as site_super ──
app.get('/api/tm/field-jobs', requireAuth, (req, res) => {
  const displayName = req.user.display_name;
  const jobs = db.prepare(`
    SELECT * FROM jobs
    WHERE job_track = 'B'
      AND status NOT IN ('done')
      AND site_super = ?
    ORDER BY name
  `).all(displayName);
  res.json(jobs);
});

// GET /api/tm/:jobId/settings
app.get('/api/tm/:jobId/settings', requireAuth, (req, res) => {
  const jobId = parseInt(req.params.jobId);
  const settings = stmts.getTMSettings.get(jobId);
  res.json(settings || { job_id: jobId, labor_rate: 90.00, material_markup_pct: 20.00 });
});

// PUT /api/tm/:jobId/settings
app.put('/api/tm/:jobId/settings', requireAuth, (req, res) => {
  const jobId = parseInt(req.params.jobId);
  const { labor_rate, material_markup_pct } = req.body;
  stmts.upsertTMSettings.run({ job_id: jobId, labor_rate: Number(labor_rate) || 90, material_markup_pct: Number(material_markup_pct) || 20 });
  res.json(stmts.getTMSettings.get(jobId));
});

// GET /api/tm/:jobId/tickets — returns tickets with their labor + material lines
app.get('/api/tm/:jobId/tickets', requireAuth, (req, res) => {
  const jobId = parseInt(req.params.jobId);
  const tickets = stmts.getTMTickets.all(jobId);
  const result = tickets.map(t => ({
    ...t,
    labor:     stmts.getTMLabor.all(t.id),
    materials: stmts.getTMMaterials.all(t.id),
  }));
  res.json(result);
});

// POST /api/tm/:jobId/tickets — create ticket with labor + material lines
// Recalculates day_total and cumulative_total server-side
app.post('/api/tm/:jobId/tickets', requireAuth, async (req, res) => {
  const jobId = parseInt(req.params.jobId);
  const { ticket_date, supervisor, labor = [], materials = [], notes, work_description } = req.body;
  if (!ticket_date) return res.status(400).json({ error: 'ticket_date required' });

  // Compute day total
  const laborTotal    = labor.reduce((s, l) => s + (Number(l.men) * Number(l.hours) * Number(l.rate)), 0);
  const materialTotal = materials.reduce((s, m) => s + (Number(m.raw_amount) * (1 + Number(m.markup_pct) / 100)), 0);
  const day_total     = Math.round((laborTotal + materialTotal) * 100) / 100;

  // Compute cumulative: sum of all prior tickets for this job + this day
  const prior = stmts.getTMTickets.all(jobId);
  const priorTotal = prior.reduce((s, t) => s + (t.day_total || 0), 0);
  const cumulative_total = Math.round((priorTotal + day_total) * 100) / 100;

  const insert = db.transaction(() => {
    const r = stmts.createTMTicket.run({ job_id: jobId, ticket_date, supervisor: supervisor || null, day_total, cumulative_total, notes: notes || null, work_description: work_description || null, created_by: req.user.id });
    const ticketId = r.lastInsertRowid;

    for (const l of labor) {
      const total = Math.round(Number(l.men) * Number(l.hours) * Number(l.rate) * 100) / 100;
      stmts.insertTMLabor.run({ ticket_id: ticketId, men: Number(l.men), hours: Number(l.hours), rate: Number(l.rate), total, labor_type: l.labor_type || 'jre', notes: l.notes || null });
    }
    for (const m of materials) {
      const marked_up_amount = Math.round(Number(m.raw_amount) * (1 + Number(m.markup_pct) / 100) * 100) / 100;
      stmts.insertTMMaterial.run({ ticket_id: ticketId, vendor: m.vendor || null, raw_amount: Number(m.raw_amount), markup_pct: Number(m.markup_pct), marked_up_amount, notes: m.notes || null });
    }
    return ticketId;
  });

  const ticketId = insert();

  // Recalculate ALL cumulative totals in date order (handles inserts out of order)
  _recalcCumulatives(jobId);

  const ticket    = stmts.getTMTicket.get(ticketId);
  const laborOut  = stmts.getTMLabor.all(ticketId);
  const matsOut   = stmts.getTMMaterials.all(ticketId);

  // Non-blocking: push to Plexxis + send email
  const job = stmts.getJobById.get(jobId);
  if (job) {
    _pushTMToPlexxis(job).catch(() => {});
    _sendTicketEmail(job, ticket, laborOut, matsOut).catch(() => {});
  }

  res.json({ ...ticket, labor: laborOut, materials: matsOut });
});

// PUT /api/tm/tickets/:ticketId — update ticket + replace labor/material lines
app.put('/api/tm/tickets/:ticketId', requireAuth, async (req, res) => {
  const ticketId = parseInt(req.params.ticketId);
  const existing = stmts.getTMTicket.get(ticketId);
  if (!existing) return res.status(404).json({ error: 'Ticket not found' });

  // Field users can only edit their own tickets
  if (req.user.role === 'field' && existing.created_by !== req.user.id) {
    return res.status(403).json({ error: 'You can only edit your own tickets' });
  }

  const { ticket_date, supervisor, labor = [], materials = [], notes, work_description } = req.body;

  const laborTotal    = labor.reduce((s, l) => s + (Number(l.men) * Number(l.hours) * Number(l.rate)), 0);
  const materialTotal = materials.reduce((s, m) => s + (Number(m.raw_amount) * (1 + Number(m.markup_pct) / 100)), 0);
  const day_total     = Math.round((laborTotal + materialTotal) * 100) / 100;

  db.transaction(() => {
    stmts.updateTMTicket.run({ id: ticketId, ticket_date: ticket_date || existing.ticket_date, supervisor: supervisor ?? existing.supervisor, day_total, cumulative_total: 0, notes: notes ?? existing.notes, work_description: work_description !== undefined ? work_description : existing.work_description });
    stmts.deleteTMLabor.run(ticketId);
    stmts.deleteTMMaterials.run(ticketId);
    for (const l of labor) {
      const total = Math.round(Number(l.men) * Number(l.hours) * Number(l.rate) * 100) / 100;
      stmts.insertTMLabor.run({ ticket_id: ticketId, men: Number(l.men), hours: Number(l.hours), rate: Number(l.rate), total, labor_type: l.labor_type || 'jre', notes: l.notes || null });
    }
    for (const m of materials) {
      const marked_up_amount = Math.round(Number(m.raw_amount) * (1 + Number(m.markup_pct) / 100) * 100) / 100;
      stmts.insertTMMaterial.run({ ticket_id: ticketId, vendor: m.vendor || null, raw_amount: Number(m.raw_amount), markup_pct: Number(m.markup_pct), marked_up_amount, notes: m.notes || null });
    }
  })();

  _recalcCumulatives(existing.job_id);

  const ticket   = stmts.getTMTicket.get(ticketId);
  const laborOut = stmts.getTMLabor.all(ticketId);
  const matsOut  = stmts.getTMMaterials.all(ticketId);

  const job = stmts.getJobById.get(existing.job_id);
  if (job) _pushTMToPlexxis(job).catch(() => {});

  res.json({ ...ticket, labor: laborOut, materials: matsOut });
});

// DELETE /api/tm/tickets/:ticketId
app.delete('/api/tm/tickets/:ticketId', requireAuth, (req, res) => {
  const ticketId = parseInt(req.params.ticketId);
  const ticket = stmts.getTMTicket.get(ticketId);
  if (!ticket) return res.status(404).json({ error: 'Ticket not found' });

  // Field users can only delete their own tickets
  if (req.user.role === 'field' && ticket.created_by !== req.user.id) {
    return res.status(403).json({ error: 'You can only delete your own tickets' });
  }

  stmts.deleteTMTicket.run(ticketId);
  _recalcCumulatives(ticket.job_id);
  const job = stmts.getJobById.get(ticket.job_id);
  if (job) _pushTMToPlexxis(job).catch(() => {});
  res.json({ ok: true });
});

// GET /api/tm/:jobId/invoice — compile all tickets into billable invoice summary
app.get('/api/tm/:jobId/invoice', requireAuth, (req, res) => {
  const jobId = parseInt(req.params.jobId);
  const job = stmts.getJobById.get(jobId);
  if (!job) return res.status(404).json({ error: 'Job not found' });

  const tickets = stmts.getTMTickets.all(jobId).map(t => ({
    ...t,
    labor:     stmts.getTMLabor.all(t.id),
    materials: stmts.getTMMaterials.all(t.id),
  }));

  const total_labor    = tickets.reduce((s, t) => s + t.labor.reduce((ls, l) => ls + l.total, 0), 0);
  const total_mat_raw  = tickets.reduce((s, t) => s + t.materials.reduce((ms, m) => ms + m.raw_amount, 0), 0);
  const total_mat_billed = tickets.reduce((s, t) => s + t.materials.reduce((ms, m) => ms + m.marked_up_amount, 0), 0);
  const grand_total    = tickets.reduce((s, t) => s + t.day_total, 0);

  res.json({
    job: { id: job.id, name: job.name, job_number: job.job_number, location: job.location, pm: job.pm },
    tickets,
    summary: {
      ticket_count:      tickets.length,
      total_labor:       Math.round(total_labor * 100) / 100,
      total_mat_raw:     Math.round(total_mat_raw * 100) / 100,
      total_mat_billed:  Math.round(total_mat_billed * 100) / 100,
      grand_total:       Math.round(grand_total * 100) / 100,
    },
    generated_at: new Date().toISOString(),
  });
});

// Helper: recalculate cumulative totals in date order after any ticket change
function _recalcCumulatives(jobId) {
  const tickets = stmts.getTMTickets.all(jobId); // ordered by ticket_date ASC, id ASC
  let running = 0;
  const upd = db.prepare('UPDATE tm_tickets SET cumulative_total=? WHERE id=?');
  db.transaction(() => {
    for (const t of tickets) {
      running = Math.round((running + (t.day_total || 0)) * 100) / 100;
      upd.run(running, t.id);
    }
  })();
}

app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

app.listen(PORT, () => console.log(`\n  JRE Production Board running at http://localhost:${PORT}\n`));
