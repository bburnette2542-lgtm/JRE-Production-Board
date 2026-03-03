require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const { db, stmts } = require('./db');
const { hashPassword, verifyPassword, generateToken, requireAuth, requireAdmin } = require('./auth');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json({ limit: '10mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// ── AUTH ──
app.post('/api/login', (req, res) => {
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
  const { name, location, division, crew, labor_type, pm, site_super, status, start_date, end_date, progress, notes, next_milestone, parent_id, job_number, material_status, material_path } = req.body;
  if (!name || !division || !pm || !start_date || !end_date) return res.status(400).json({ error: 'Name, division, PM, start and end date required' });
  try {
    const result = stmts.createJob.run({
      name, location: location||null, division, crew: crew||null, labor_type: labor_type||null,
      pm, site_super: site_super||null, status: status||'pending', start_date, end_date,
      progress: progress||0, notes: notes||null, next_milestone: next_milestone||null,
      parent_id: parent_id||null, created_by: req.user.id, job_number: job_number||null,
      material_status: material_status||'not_started', material_path: material_path||null,
    });
    const job = stmts.getJobById.get(result.lastInsertRowid);
    res.json(job);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to create job' });
  }
});

app.put('/api/jobs/:id', requireAuth, (req, res) => {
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

  try {
    stmts.updateJob.run({
      id: parseInt(req.params.id), name, location: location||null, division, crew: crew||null,
      labor_type: labor_type||null, pm, site_super: site_super||null, status, start_date, end_date,
      progress: progress||0, notes: notes||null, next_milestone: next_milestone||null, job_number: job_number||null,
      material_status: material_status||existing.material_status||'not_started', material_path: material_path||existing.material_path||null,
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
  db.transaction(() => {
    const children = db.prepare('SELECT id FROM jobs WHERE parent_id = ?').all(req.params.id);
    for (const child of children) {
      db.prepare('DELETE FROM job_history WHERE job_id = ?').run(child.id);
      db.prepare('DELETE FROM inbox_suggestions WHERE job_id = ?').run(child.id);
    }
    db.prepare('DELETE FROM jobs WHERE parent_id = ?').run(req.params.id);
    db.prepare('DELETE FROM job_history WHERE job_id = ?').run(req.params.id);
    db.prepare('DELETE FROM inbox_suggestions WHERE job_id = ?').run(req.params.id);
    stmts.deleteJob.run(req.params.id);
  })();
  res.json({ success: true });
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

  // Build date fields based on status advancement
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
    // Log changes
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

    // If material_path changed, update that too via a separate exec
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
    // Include scopes for package projects
    const jobs = allJobs.map(j => {
      if (j.division === 'Package Project') {
        const scopes = stmts.getJobScopes.all(j.id);
        return { ...j, scopes };
      }
      return { ...j, scopes: [] };
    });

    // Filter to non-done jobs only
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

app.post('/api/inbox/webhook', upload.any(), async (req, res) => {
  const webhookSecret = process.env.INBOX_WEBHOOK_SECRET;
  if (webhookSecret && req.query.secret !== webhookSecret) {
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

    stmts.logChange.run(job.id, req.user.id, suggestion.field_name, suggestion.current_value, suggestion.suggested_value);
    stmts.updateJob.run(updateData);
    stmts.updateSuggestionStatus.run('approved', req.user.id, suggestion.id);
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

// ── FEATURE 1A: Job Financials — Budget vs. Actual ──
app.get('/api/plexxis/job-financials/:jobNumber', requireAuth, async (req, res) => {
  if (!plexxis) return res.status(503).json({ error: 'Plexxis integration not configured' });
  try {
    const financials = await plexxis.getJobFinancials(req.params.jobNumber);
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

    // Build lookup maps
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

    // Jobs in Plexxis WIP but NOT on the board
    const missingFromBoard = plexxisJobs.filter(pj => !boardByNumber[pj.job_number]);

    // Jobs on the board with a Plexxis number — check for matches
    const matched = [];
    Object.entries(boardByNumber).forEach(([num, bj]) => {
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

    // Board jobs with numbers not found in active Plexxis (might be closed in Plexxis)
    const notInPlexxis = Object.entries(boardByNumber)
      .filter(([num, bj]) => !plexxisByNumber[num] && bj.status !== 'done')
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
  try { stmts.updateCountStatus.run('approved', req.user.id, req.params.id); res.json({ success: true }); }
  catch (err) { res.status(500).json({ error: 'Failed to approve count' }); }
});

app.post('/api/inventory/counts/:id/reject', requireAuth, (req, res) => {
  try { stmts.updateCountStatus.run('rejected', req.user.id, req.params.id); res.json({ success: true }); }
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

// ═══════════════════════════════════════════════════════════
// PHASE 2E: STORED MATERIAL BILLING ENGINE
// ═══════════════════════════════════════════════════════════

// Get all billing cycles
app.get('/api/billing/cycles', requireAuth, (req, res) => {
  try {
    const cycles = stmts.getAllBillingCycles.all();
    res.json(cycles);
  } catch (err) {
    console.error('Billing cycles error:', err);
    res.status(500).json({ error: 'Failed to load billing cycles' });
  }
});

// Get a specific cycle with its items
app.get('/api/billing/cycles/:id', requireAuth, (req, res) => {
  try {
    const cycle = stmts.getBillingCycle.get(req.params.id);
    if (!cycle) return res.status(404).json({ error: 'Cycle not found' });
    const items = stmts.getBillingItemsByCycle.all(cycle.id);
    res.json({ ...cycle, items });
  } catch (err) {
    console.error('Billing cycle detail error:', err);
    res.status(500).json({ error: 'Failed to load billing cycle' });
  }
});

// Preview what the engine would pull in at a given aggressiveness
app.get('/api/billing/preview', requireAuth, async (req, res) => {
  try {
    const aggressiveness = parseInt(req.query.aggressiveness) || 100;

    // Get all non-done jobs with material tracking
    const allJobs = stmts.getBillableJobs.all();

    // Also pull scopes from package projects
    const parentJobs = stmts.getAllJobs.all();
    const scopeJobs = [];
    parentJobs.forEach(j => {
      if (j.division === 'Package Project') {
        const scopes = stmts.getJobScopes.all(j.id);
        scopes.forEach(s => {
          if (s.material_status && s.material_status !== 'not_started' && s.material_status !== 'billed' && s.status !== 'done') {
            scopeJobs.push({ ...s, _parentName: j.name, _parentJobNumber: j.job_number });
          }
        });
      }
    });

    const combined = [...allJobs.filter(j => !j.parent_id), ...scopeJobs];

    // Aggressiveness determines which pipeline stages get pulled in:
    // 100% = staged + received + ordered + released + queued + approved (everything ready or close)
    // 75%  = staged + received + ordered (material in motion)
    // 50%  = staged + received (material at hand)
    // 25%  = staged only (already documented and ready)
    // 0%   = nothing
    let eligibleStatuses;
    if (aggressiveness >= 100) {
      eligibleStatuses = ['staged', 'received', 'ordered', 'released', 'queued', 'approved'];
    } else if (aggressiveness >= 75) {
      eligibleStatuses = ['staged', 'received', 'ordered'];
    } else if (aggressiveness >= 50) {
      eligibleStatuses = ['staged', 'received'];
    } else if (aggressiveness > 0) {
      eligibleStatuses = ['staged'];
    } else {
      eligibleStatuses = [];
    }

    const eligible = combined.filter(j => eligibleStatuses.includes(j.material_status));

    // For each eligible job, pull material SOV from Plexxis or estimate at 54%
    const items = [];
    const DEFAULT_MATERIAL_PCT = 0.54; // 54% of contract for jobs without SOV

    for (const job of eligible) {
      let contractValue = 0, materialBillable = 0, releaseCost = 0;
      let sovSource = 'none'; // 'sov' = from Plexxis SOV, 'est' = 54% estimate, 'none' = no data

      const jobNum = job.job_number || (job._parentJobNumber || null);

      if (plexxis && jobNum) {
        try {
          // Try to get material breakdown from SOV (budget details)
          const matData = await plexxis.getMaterialBreakdown(jobNum);

          if (matData && matData.contract_value > 0) {
            contractValue = matData.contract_value;

            if (matData.has_sov && matData.material_billable > 0) {
              // Has real SOV data — use actual material lines
              materialBillable = matData.material_billable;
              releaseCost = matData.material_cost;
              sovSource = 'sov';
            } else {
              // Has Plexxis contract data but no SOV breakdown — use 54%
              materialBillable = Math.round(contractValue * DEFAULT_MATERIAL_PCT);
              // Estimate release cost from budget proportionally
              if (matData.budget_cost > 0 && contractValue > 0) {
                releaseCost = Math.round(matData.budget_cost * DEFAULT_MATERIAL_PCT);
              }
              sovSource = 'est';
            }
          }
        } catch (e) {
          // Plexxis unavailable — leave as no data
        }
      }

      // No Plexxis data at all — flag as needing job number
      if (contractValue === 0) {
        sovSource = 'none';
      }

      const marginAmount = materialBillable - releaseCost;
      const marginPct = materialBillable > 0 ? Math.round((marginAmount / materialBillable) * 100) : 0;

      items.push({
        job_id: job.id,
        job_name: job.name,
        job_number: jobNum,
        division: job.division,
        pm: job.pm,
        material_status: job.material_status,
        contract_value: contractValue,
        material_billable: materialBillable,
        release_cost: releaseCost,
        margin_amount: marginAmount,
        margin_pct: marginPct,
        sov_source: sovSource, // 'sov' | 'est' | 'none'
        _parentName: job._parentName || null,
      });
    }

    // Get storage capacity for constraint check
    const storageSummary = stmts.getStorageSummary.all();
    const totalPallets = storageSummary.reduce((s, f) => s + (f.total_pallets || 0), 0);
    const avgUtilization = storageSummary.length > 0 ? Math.round(storageSummary.reduce((s, f) => s + (f.avg_utilization || 0), 0) / storageSummary.length) : 0;

    const totalBillable = items.reduce((s, i) => s + i.material_billable, 0);
    const totalCost = items.reduce((s, i) => s + i.release_cost, 0);
    const totalMargin = items.reduce((s, i) => s + i.margin_amount, 0);

    // Group by stage for breakdown
    const byStage = {};
    items.forEach(i => {
      if (!byStage[i.material_status]) byStage[i.material_status] = { count: 0, billable: 0 };
      byStage[i.material_status].count++;
      byStage[i.material_status].billable += i.material_billable;
    });

    // Count SOV vs estimate
    const sovCount = items.filter(i => i.sov_source === 'sov').length;
    const estCount = items.filter(i => i.sov_source === 'est').length;
    const noDataCount = items.filter(i => i.sov_source === 'none').length;

    res.json({
      aggressiveness,
      items,
      summary: {
        total_items: items.length,
        total_billable: totalBillable,
        total_cost: totalCost,
        total_margin: totalMargin,
        margin_pct: totalBillable > 0 ? Math.round((totalMargin / totalBillable) * 100) : 0,
        by_stage: byStage,
        sov_count: sovCount,
        est_count: estCount,
        no_data_count: noDataCount,
      },
      storage: {
        total_pallets: totalPallets,
        avg_utilization: avgUtilization,
        facilities: storageSummary,
      },
    });
  } catch (err) {
    console.error('Billing preview error:', err);
    res.status(500).json({ error: 'Failed to generate billing preview' });
  }
});

// Create/generate a billing cycle from preview
app.post('/api/billing/cycles', requireAuth, async (req, res) => {
  const { cycle_month, cycle_year, aggressiveness, items, notes } = req.body;
  if (!cycle_month || !cycle_year) return res.status(400).json({ error: 'Month and year required' });

  // Check for existing cycle
  const existing = stmts.getBillingCycleByMonth.get(cycle_month, cycle_year);
  if (existing && existing.status !== 'draft') {
    return res.status(409).json({ error: 'A billing cycle already exists for this month. Delete the draft first to regenerate.' });
  }

  try {
    let cycleId;

    // If draft exists, reuse it (clear old items)
    if (existing) {
      cycleId = existing.id;
      stmts.deleteBillingItemsByCycle.run(cycleId);
    } else {
      // Target date = 19th of the month
      const targetDate = `${cycle_year}-${String(cycle_month).padStart(2, '0')}-19`;
      const result = stmts.createBillingCycle.run({
        cycle_month, cycle_year, target_date: targetDate,
        aggressiveness: aggressiveness || 100, status: 'draft',
        generated_by: req.user.id,
      });
      cycleId = result.lastInsertRowid;
    }

    // Insert billing items
    let totalBillable = 0, totalCost = 0, totalMargin = 0;

    if (items && Array.isArray(items)) {
      db.transaction(() => {
        for (const item of items) {
          // Accept both old (billable_amount/material_cost) and new (material_billable/release_cost) field names
          const billable = item.material_billable || item.billable_amount || 0;
          const cost = item.release_cost || item.material_cost || 0;
          const margin = item.margin_amount || (billable - cost);

          stmts.createBillingItem.run({
            cycle_id: cycleId,
            job_id: item.job_id,
            job_name: item.job_name,
            job_number: item.job_number || null,
            division: item.division,
            pm: item.pm,
            material_status: item.material_status,
            contract_value: item.contract_value || 0,
            material_cost: cost,
            billable_amount: billable,
            margin_amount: margin,
            margin_pct: billable > 0 ? Math.round((margin / billable) * 100) : 0,
            item_status: item.material_status === 'staged' ? 'ready' : 'pending',
            notes: item.sov_source ? ('Source: ' + (item.sov_source === 'sov' ? 'Plexxis SOV' : '54% Est.') + (item.notes ? ' | ' + item.notes : '')) : (item.notes || null),
          });
          totalBillable += billable;
          totalCost += cost;
          totalMargin += margin;
        }
      })();
    }

    // Update cycle totals
    stmts.updateBillingCycle.run({
      id: cycleId, status: 'draft',
      total_billable: totalBillable, total_cost: totalCost, total_margin: totalMargin,
      items_count: items ? items.length : 0,
      aggressiveness: aggressiveness || 100,
      notes: notes || null,
    });

    stmts.markCycleGenerated.run(cycleId);

    const cycle = stmts.getBillingCycle.get(cycleId);
    const billingItems = stmts.getBillingItemsByCycle.all(cycleId);
    res.json({ ...cycle, items: billingItems });
  } catch (err) {
    console.error('Create billing cycle error:', err);
    res.status(500).json({ error: 'Failed to create billing cycle' });
  }
});

// Update a billing item (documentation checklist, status, amount override)
app.put('/api/billing/items/:id', requireAuth, (req, res) => {
  const item = stmts.getBillingItem.get(req.params.id);
  if (!item) return res.status(404).json({ error: 'Billing item not found' });

  const { has_photos, has_bill_of_sale, has_coi, item_status, notes, billable_amount } = req.body;

  const photos = has_photos !== undefined ? (has_photos ? 1 : 0) : item.has_photos;
  const bos = has_bill_of_sale !== undefined ? (has_bill_of_sale ? 1 : 0) : item.has_bill_of_sale;
  const coi = has_coi !== undefined ? (has_coi ? 1 : 0) : item.has_coi;
  const docComplete = (photos && bos && coi) ? 1 : 0;

  try {
    stmts.updateBillingItem.run({
      id: item.id,
      has_photos: photos,
      has_bill_of_sale: bos,
      has_coi: coi,
      doc_complete: docComplete,
      item_status: item_status || item.item_status,
      notes: notes !== undefined ? notes : item.notes,
      billable_amount: billable_amount !== undefined ? billable_amount : item.billable_amount,
    });

    // Recalculate cycle totals
    const cycle = stmts.getBillingCycle.get(item.cycle_id);
    if (cycle) {
      const allItems = stmts.getBillingItemsByCycle.all(cycle.id);
      const totals = allItems.reduce((acc, i) => ({
        billable: acc.billable + (i.billable_amount || 0),
        cost: acc.cost + (i.material_cost || 0),
        margin: acc.margin + ((i.billable_amount || 0) - (i.material_cost || 0)),
      }), { billable: 0, cost: 0, margin: 0 });

      stmts.updateBillingCycle.run({
        id: cycle.id, status: cycle.status,
        total_billable: totals.billable, total_cost: totals.cost, total_margin: totals.margin,
        items_count: allItems.length, aggressiveness: cycle.aggressiveness, notes: cycle.notes,
      });
    }

    res.json(stmts.getBillingItem.get(item.id));
  } catch (err) {
    console.error('Update billing item error:', err);
    res.status(500).json({ error: 'Failed to update billing item' });
  }
});

// Submit a billing cycle (marks it as submitted, advances staged jobs to billed)
app.post('/api/billing/cycles/:id/submit', requireAuth, (req, res) => {
  const cycle = stmts.getBillingCycle.get(req.params.id);
  if (!cycle) return res.status(404).json({ error: 'Cycle not found' });
  if (cycle.status === 'submitted') return res.status(400).json({ error: 'Cycle already submitted' });

  try {
    db.transaction(() => {
      stmts.submitBillingCycle.run(req.user.id, cycle.id);

      // Advance all ready/doc-complete items' jobs to "billed" in the pipeline
      const items = stmts.getBillingItemsByCycle.all(cycle.id);
      for (const item of items) {
        if (item.item_status === 'ready' || item.doc_complete) {
          const job = stmts.getJobById.get(item.job_id);
          if (job && job.material_status === 'staged') {
            stmts.updateMaterialStatus.run({
              id: job.id, material_status: 'billed',
              submittal_sent_date: job.submittal_sent_date,
              submittal_approved_date: job.submittal_approved_date,
              queued_date: job.queued_date,
              released_date: job.released_date,
            });
            stmts.logChange.run(job.id, req.user.id, 'material_status', 'staged', 'billed');
          }
        }
      }
    })();

    const updated = stmts.getBillingCycle.get(cycle.id);
    const items = stmts.getBillingItemsByCycle.all(cycle.id);
    res.json({ ...updated, items });
  } catch (err) {
    console.error('Submit billing cycle error:', err);
    res.status(500).json({ error: 'Failed to submit billing cycle' });
  }
});

// Delete a draft billing cycle
app.delete('/api/billing/cycles/:id', requireAuth, requireAdmin, (req, res) => {
  const cycle = stmts.getBillingCycle.get(req.params.id);
  if (!cycle) return res.status(404).json({ error: 'Cycle not found' });
  if (cycle.status === 'submitted') return res.status(400).json({ error: 'Cannot delete submitted cycle' });

  try {
    db.transaction(() => {
      stmts.deleteBillingItemsByCycle.run(cycle.id);
      stmts.deleteBillingCycle.run(cycle.id);
    })();
    res.json({ success: true });
  } catch (err) {
    console.error('Delete billing cycle error:', err);
    res.status(500).json({ error: 'Failed to delete billing cycle' });
  }
});

// Get billing engine dashboard summary
app.get('/api/billing/dashboard', requireAuth, async (req, res) => {
  try {
    const cycles = stmts.getAllBillingCycles.all();
    const stagedJobs = stmts.getStagedJobs.all();

    // Also get scopes from package projects
    const parentJobs = stmts.getAllJobs.all();
    let scopeStaged = 0;
    parentJobs.forEach(j => {
      if (j.division === 'Package Project') {
        const scopes = stmts.getJobScopes.all(j.id);
        scopes.forEach(s => {
          if (['staged', 'received', 'ordered'].includes(s.material_status) && s.status !== 'done') scopeStaged++;
        });
      }
    });

    const currentMonth = new Date().getMonth() + 1;
    const currentYear = new Date().getFullYear();
    const currentCycle = cycles.find(c => c.cycle_month === currentMonth && c.cycle_year === currentYear);

    // Historical totals
    const submitted = cycles.filter(c => c.status === 'submitted');
    const totalBilledAllTime = submitted.reduce((s, c) => s + (c.total_billable || 0), 0);

    // Storage capacity
    const storageSummary = stmts.getStorageSummary.all();

    res.json({
      current_cycle: currentCycle || null,
      staged_jobs_count: stagedJobs.length + scopeStaged,
      total_cycles: cycles.length,
      submitted_cycles: submitted.length,
      total_billed_all_time: totalBilledAllTime,
      recent_cycles: cycles.slice(0, 6),
      storage: storageSummary,
    });
  } catch (err) {
    console.error('Billing dashboard error:', err);
    res.status(500).json({ error: 'Failed to load billing dashboard' });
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

app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

app.listen(PORT, () => console.log(`\n  JRE Production Board running at http://localhost:${PORT}\n`));
