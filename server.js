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

// Serve static frontend files
app.use(express.static(path.join(__dirname, 'public')));

// ──────────────────────────────────────────────
// AUTH ROUTES
// ──────────────────────────────────────────────

app.post('/api/login', (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) {
    return res.status(400).json({ error: 'Username and password required' });
  }

  const user = stmts.getUserByUsername.get(username.toLowerCase());
  if (!user || !verifyPassword(password, user.password_hash)) {
    return res.status(401).json({ error: 'Invalid credentials' });
  }

  const token = generateToken(user);
  res.json({
    token,
    user: { id: user.id, username: user.username, display_name: user.display_name, role: user.role }
  });
});

app.get('/api/me', requireAuth, (req, res) => {
  const user = stmts.getUserById.get(req.user.id);
  if (!user) return res.status(404).json({ error: 'User not found' });
  res.json(user);
});

// ──────────────────────────────────────────────
// USER MANAGEMENT (admin only)
// ──────────────────────────────────────────────

app.get('/api/users', requireAuth, (req, res) => {
  const users = stmts.getAllUsers.all();
  res.json(users);
});

app.post('/api/users', requireAuth, requireAdmin, (req, res) => {
  const { username, password, display_name, role } = req.body;
  if (!username || !password || !display_name) {
    return res.status(400).json({ error: 'Username, password, and display name required' });
  }

  try {
    const hash = hashPassword(password);
    const result = stmts.createUser.run(username.toLowerCase(), hash, display_name, role || 'pm');
    res.json({ id: result.lastInsertRowid, username, display_name, role: role || 'pm' });
  } catch (err) {
    if (err.message.includes('UNIQUE')) {
      return res.status(409).json({ error: 'Username already exists' });
    }
    res.status(500).json({ error: 'Failed to create user' });
  }
});

// ──────────────────────────────────────────────
// JOB ROUTES
// ──────────────────────────────────────────────

// Get all jobs (any authenticated user)
app.get('/api/jobs', requireAuth, (req, res) => {
  const jobs = stmts.getAllJobs.all();
  res.json(jobs);
});

// Get single job
app.get('/api/jobs/:id', requireAuth, (req, res) => {
  const job = stmts.getJobById.get(req.params.id);
  if (!job) return res.status(404).json({ error: 'Job not found' });
  res.json(job);
});

// Create job (any authenticated user)
app.post('/api/jobs', requireAuth, (req, res) => {
  const { name, location, division, crew, labor_type, pm, status, start_date, end_date, progress, notes, next_milestone } = req.body;

  if (!name || !division || !pm || !start_date || !end_date) {
    return res.status(400).json({ error: 'Name, division, PM, start date, and end date are required' });
  }

  try {
    const result = stmts.createJob.run({
      name, location: location || null, division,
      crew: crew || null, labor_type: labor_type || null,
      pm, status: status || 'pending',
      start_date, end_date,
      progress: progress || 0,
      notes: notes || null, next_milestone: next_milestone || null,
      created_by: req.user.id,
    });

    const job = stmts.getJobById.get(result.lastInsertRowid);
    res.json(job);
  } catch (err) {
    console.error('Create job error:', err);
    res.status(500).json({ error: 'Failed to create job' });
  }
});

// Update job (PM assigned to job, or admin)
app.put('/api/jobs/:id', requireAuth, (req, res) => {
  const existing = stmts.getJobById.get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Job not found' });

  // PMs can edit jobs assigned to them; admins can edit any job
  if (req.user.role !== 'admin' && existing.pm !== req.user.display_name) {
    return res.status(403).json({ error: 'You can only edit jobs assigned to you' });
  }

  const { name, location, division, crew, labor_type, pm, status, start_date, end_date, progress, notes, next_milestone } = req.body;

  // Track changes for history
  const fields = { name, location, division, crew, labor_type, pm, status, start_date, end_date, progress: String(progress), notes, next_milestone };
  const existingFields = {
    name: existing.name, location: existing.location, division: existing.division,
    crew: existing.crew, labor_type: existing.labor_type, pm: existing.pm,
    status: existing.status, start_date: existing.start_date, end_date: existing.end_date,
    progress: String(existing.progress), notes: existing.notes, next_milestone: existing.next_milestone,
  };

  const logChanges = db.transaction(() => {
    for (const [field, newVal] of Object.entries(fields)) {
      const oldVal = existingFields[field];
      if (String(newVal || '') !== String(oldVal || '')) {
        stmts.logChange.run(existing.id, req.user.id, field, oldVal || null, newVal || null);
      }
    }
  });
  logChanges();

  try {
    stmts.updateJob.run({
      id: parseInt(req.params.id), name, location: location || null, division,
      crew: crew || null, labor_type: labor_type || null,
      pm, status, start_date, end_date,
      progress: progress || 0,
      notes: notes || null, next_milestone: next_milestone || null,
    });

    const updated = stmts.getJobById.get(req.params.id);
    res.json(updated);
  } catch (err) {
    console.error('Update job error:', err);
    res.status(500).json({ error: 'Failed to update job' });
  }
});

// Delete job (admin only)
app.delete('/api/jobs/:id', requireAuth, requireAdmin, (req, res) => {
  const job = stmts.getJobById.get(req.params.id);
  if (!job) return res.status(404).json({ error: 'Job not found' });

  stmts.deleteJob.run(req.params.id);
  res.json({ success: true });
});

// Get job change history
app.get('/api/jobs/:id/history', requireAuth, (req, res) => {
  const history = stmts.getJobHistory.all(req.params.id);
  res.json(history);
});

// ──────────────────────────────────────────────
// REFERENCE DATA
// ──────────────────────────────────────────────

app.get('/api/reference', requireAuth, (req, res) => {
  res.json({
    divisions: {
      "Unit Masonry": ["K. Harper", "M. Hennig", "D. Johnson", "J. Thomas"],
      "EIFS/Stucco": ["MC Stucco"],
      "Siding & Trim": ["S Trim", "ML Exteriors"],
      "Joint Sealants": ["MC Stucco", "Bankston"],
      "Stone": ["Stone Quality", "J&J Stoneworks"],
      "Comm/Res Repairs": ["MC Stucco", "Bankston"],
      "Package Project": ["K. Harper", "M. Hennig", "D. Johnson", "J. Thomas", "MC Stucco", "Bankston", "S Trim", "ML Exteriors", "Stone Quality", "J&J Stoneworks"],
    },
    pms: ["Gladwell", "Weaver", "Butner", "Castellanos", "Bankston", "Hunter"],
    statuses: ["active", "pending", "completing", "delayed"],
    jre_masonry_crews: ["K. Harper", "M. Hennig", "D. Johnson", "J. Thomas"],
    thomas_labor_types: ["JRE", "MMA"],
  });
});

// ──────────────────────────────────────────────
// CATCH-ALL: serve frontend for any non-API route
// ──────────────────────────────────────────────

app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// ──────────────────────────────────────────────
// START
// ──────────────────────────────────────────────

app.listen(PORT, () => {
  console.log(`\n  JRE Production Board running at http://localhost:${PORT}\n`);
});
