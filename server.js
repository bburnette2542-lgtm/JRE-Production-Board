require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const { db, stmts } = require('./db');
const { hashPassword, verifyPassword, generateToken, requireAuth, requireAdmin } = require('./auth');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());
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
  const { name, location, division, crew, labor_type, pm, site_super, status, start_date, end_date, progress, notes, next_milestone, parent_id, job_number } = req.body;
  if (!name || !division || !pm || !start_date || !end_date) return res.status(400).json({ error: 'Name, division, PM, start and end date required' });
  try {
    const result = stmts.createJob.run({
      name,
      location: location||null,
      division,
      crew: crew||null,
      labor_type: labor_type||null,
      pm,
      site_super: site_super||null,
      status: status||'pending',
      start_date,
      end_date,
      progress: progress||0,
      notes: notes||null,
      next_milestone: next_milestone||null,
      parent_id: parent_id||null,
      created_by: req.user.id,
      job_number: job_number||null,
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

  const { name, location, division, crew, labor_type, pm, site_super, status, start_date, end_date, progress, notes, next_milestone, job_number } = req.body;

  const fields = { name, location, division, crew, labor_type, pm, site_super, status, start_date, end_date, progress: String(progress), notes, next_milestone, job_number };
  const existingF = { name:existing.name, location:existing.location, division:existing.division, crew:existing.crew, labor_type:existing.labor_type, pm:existing.pm, site_super:existing.site_super, status:existing.status, start_date:existing.start_date, end_date:existing.end_date, progress:String(existing.progress), notes:existing.notes, next_milestone:existing.next_milestone, job_number:existing.job_number };

  db.transaction(() => {
    for (const [f, nv] of Object.entries(fields)) {
      if (String(nv||'') !== String(existingF[f]||''))
        stmts.logChange.run(existing.id, req.user.id, f, existingF[f]||null, nv||null);
    }
  })();

  try {
    stmts.updateJob.run({
      id: parseInt(req.params.id),
      name,
      location: location||null,
      division,
      crew: crew||null,
      labor_type: labor_type||null,
      pm,
      site_super: site_super||null,
      status,
      start_date,
      end_date,
      progress: progress||0,
      notes: notes||null,
      next_milestone: next_milestone||null,
      job_number: job_number||null,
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
      sender: sender || req.user.display_name,
      subject: subject || 'Manual submission',
      body_text,
      raw_from: sender || req.user.display_name,
      status: 'received'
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
          email_id: emailId,
          job_id: s.job_id,
          job_name: s.job_name || (job ? job.name : 'Unknown'),
          field_name: s.field_name,
          current_value: job ? String(job[s.field_name] || '') : '',
          suggested_value: String(s.suggested_value),
          reason: s.reason || '',
          status: 'pending',
        });
      }
    })();
    stmts.updateInboxStatus.run('parsed', emailId);
  } catch (parseErr) {
    console.error('JSON parse error:', parseErr, text);
    stmts.updateInboxStatus.run('parse_error', emailId);
  }
}

// ── PLEXXIS INTEGRATION ──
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

// Get unbilled lots for a specific stone neighborhood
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

// Get ALL residential neighborhoods with unbilled lots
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

// Force refresh Plexxis cache
app.post('/api/plexxis/refresh', requireAuth, (req, res) => {
  if (!plexxis) return res.status(503).json({ error: 'Plexxis integration not configured' });
  plexxis.clearCache();
  res.json({ success: true, message: 'Plexxis cache cleared' });
});

// Get financials for a single job (contract/billing view)
app.get('/api/plexxis/job-financials/:jobNumber', requireAuth, async (req, res) => {
  if (!plexxis) return res.status(503).json({ error: 'Plexxis integration not configured' });
  try {
    const financials = await plexxis.getJobFinancials(req.params.jobNumber);
    res.json(financials);
  } catch (err) {
    console.error('Plexxis financials error:', err.message);
    res.status(500).json({ error: 'Failed to fetch Plexxis financials' });
  }
});

// Get financials for ALL active jobs (batch)
app.get('/api/plexxis/all-financials', requireAuth, async (req, res) => {
  if (!plexxis) return res.status(503).json({ error: 'Plexxis integration not configured' });
  try {
    const boardJobs = stmts.getAllJobsFlat.all();
    const jobNumbers = [...new Set(boardJobs.filter(j => j.job_number).map(j => j.job_number))];
    const data = await plexxis.getBatchFinancials(jobNumbers);
    res.json(data);
  } catch (err) {
    console.error('Plexxis all-financials error:', err.message);
    res.status(500).json({ error: 'Failed to fetch Plexxis financials' });
  }
});

// ══════════════════════════════════════════════════════════════
// BUDGET VS ACTUAL (actual cost tracking from Plexxis)
// ══════════════════════════════════════════════════════════════

// Get budget vs actual for a single job
app.get('/api/plexxis/job-actuals/:jobNumber', requireAuth, async (req, res) => {
  if (!plexxis) return res.status(503).json({ error: 'Plexxis integration not configured' });
  try {
    const data = await plexxis.getJobBudgetVsActual(req.params.jobNumber);
    res.json(data);
  } catch (err) {
    console.error('Plexxis actuals error:', err.message);
    res.status(500).json({ error: 'Failed to fetch Plexxis actuals' });
  }
});

// Get budget vs actual for ALL active jobs (batch)
app.get('/api/plexxis/all-actuals', requireAuth, async (req, res) => {
  if (!plexxis) return res.status(503).json({ error: 'Plexxis integration not configured' });
  try {
    const boardJobs = stmts.getAllJobsFlat.all();
    const jobNumbers = [...new Set(boardJobs.filter(j => j.job_number).map(j => j.job_number))];
    const data = await plexxis.getBatchBudgetVsActual(jobNumbers);
    res.json(data);
  } catch (err) {
    console.error('Plexxis all-actuals error:', err.message);
    res.status(500).json({ error: 'Failed to fetch Plexxis actuals' });
  }
});

// ── PLEXXIS JOB CREATION ──

app.get('/api/plexxis/next-job-number/:prefix', requireAuth, async (req, res) => {
  if (!plexxis) return res.status(503).json({ error: 'Plexxis integration not configured' });
  try {
    const nextNumber = await plexxis.getNextJobNumber(req.params.prefix);
    res.json({ next_job_number: nextNumber, prefix: req.params.prefix });
  } catch (err) {
    console.error('Next job number error:', err.message);
    res.status(500).json({ error: 'Failed to get next job number from Plexxis' });
  }
});

app.get('/api/plexxis/trade-map', requireAuth, (req, res) => {
  if (!plexxis) return res.status(503).json({ error: 'Plexxis integration not configured' });
  res.json({ trades: plexxis.TRADE_PREFIX_MAP, pm_names: plexxis.PM_NAME_MAP });
});

app.get('/api/plexxis/customers', requireAuth, async (req, res) => {
  if (!plexxis) return res.status(503).json({ error: 'Plexxis integration not configured' });
  try {
    const search = req.query.search || '';
    const query = search ? { customer_name: { $like: '%' + search + '%' } } : {};
    const customers = await plexxis.plexxisFetchPublic('/customers', query);
    res.json(customers);
  } catch (err) {
    try {
      const jobs = await plexxis.plexxisFetchPublic('/jobs', {});
      const names = [...new Set(jobs.map(j => j.customer_name).filter(Boolean))].sort();
      res.json(names.map(n => ({ customer_name: n })));
    } catch (err2) {
      console.error('Customers error:', err2.message);
      res.status(500).json({ error: 'Failed to fetch customers' });
    }
  }
});

app.post('/api/plexxis/create-job', requireAuth, async (req, res) => {
  if (!plexxis) return res.status(503).json({ error: 'Plexxis integration not configured' });
  
  const { name, location, division, sub_trade, crew, labor_type, pm, site_super, status,
          start_date, end_date, notes, next_milestone, customer, job_type } = req.body;
  
  if (!name || !division || !pm || !start_date || !end_date) {
    return res.status(400).json({ error: 'Name, division, PM, start and end date required' });
  }
  if (!customer) {
    return res.status(400).json({ error: 'Customer/GC name required for Plexxis' });
  }

  try {
    const tradeKey = sub_trade || division;
    const tradeInfo = plexxis.TRADE_PREFIX_MAP[tradeKey];
    if (!tradeInfo) {
      return res.status(400).json({ error: 'Unknown trade: ' + tradeKey });
    }

    const job_number = await plexxis.getNextJobNumber(tradeInfo.prefix);
    console.log('Generated job number:', job_number, 'for trade:', tradeKey);

    const plexxisDivision = tradeInfo.divisions[0] || null;
    const plexxisResult = await plexxis.createJobInPlexxis({
      job_number,
      job_name: name,
      job_type: job_type || 'Commercial',
      customer,
      division: plexxisDivision,
      project_manager: pm,
      start_date,
      est_completion_date: end_date,
      city: location || null,
    });
    console.log('Plexxis create result:', JSON.stringify(plexxisResult));

    if (plexxisResult.success === 'false' || plexxisResult.success === false || plexxisResult.errors > 0) {
      const errMsg = plexxisResult.error || 'Plexxis rejected the job creation';
      console.error('Plexxis create failed:', errMsg);
      return res.status(400).json({ 
        error: 'Plexxis error: ' + errMsg,
        job_number,
        plexxis_response: plexxisResult 
      });
    }

    const boardResult = stmts.createJob.run({
      name,
      location: location || null,
      division,
      crew: crew || null,
      labor_type: labor_type || null,
      pm,
      site_super: site_super || null,
      status: status || 'pending',
      start_date,
      end_date,
      progress: 0,
      notes: notes || null,
      next_milestone: next_milestone || null,
      parent_id: null,
      created_by: req.user.id,
      job_number,
    });
    
    const job = stmts.getJobById.get(boardResult.lastInsertRowid);
    
    res.json({
      success: true,
      job,
      job_number,
      plexxis_response: plexxisResult,
    });
  } catch (err) {
    console.error('Create job error:', err.message);
    res.status(500).json({ error: 'Failed to create job: ' + err.message });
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
