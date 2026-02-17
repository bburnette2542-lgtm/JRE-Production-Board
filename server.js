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
  // Attach scopes to package projects
  const result = jobs.map(j => {
    if (j.division === 'Package Project') {
      const scopes = stmts.getJobScopes.all(j.id);
      return { ...j, scopes };
    }
    return { ...j, scopes: [] };
  });
  res.json(result);
});

// Flat list (all jobs including scopes) for calendar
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
  const { name, location, division, crew, labor_type, pm, site_super, status, start_date, end_date, progress, notes, next_milestone, parent_id } = req.body;
  if (!name || !division || !pm || !start_date || !end_date) return res.status(400).json({ error: 'Name, division, PM, start and end date required' });
  try {
    const result = stmts.createJob.run({
      name, location: location||null, division, crew: crew||null, labor_type: labor_type||null,
      pm, site_super: site_super||null, status: status||'pending', start_date, end_date,
      progress: progress||0, notes: notes||null, next_milestone: next_milestone||null,
      parent_id: parent_id||null, created_by: req.user.id,
    });
    const job = stmts.getJobById.get(result.lastInsertRowid);
    res.json(job);
  } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to create job' }); }
});

app.put('/api/jobs/:id', requireAuth, (req, res) => {
  const existing = stmts.getJobById.get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Job not found' });
  if (req.user.role !== 'admin' && existing.pm !== req.user.display_name) return res.status(403).json({ error: 'You can only edit jobs assigned to you' });

  const { name, location, division, crew, labor_type, pm, site_super, status, start_date, end_date, progress, notes, next_milestone } = req.body;

  const fields = { name, location, division, crew, labor_type, pm, site_super, status, start_date, end_date, progress: String(progress), notes, next_milestone };
  const existingF = { name:existing.name, location:existing.location, division:existing.division, crew:existing.crew, labor_type:existing.labor_type, pm:existing.pm, site_super:existing.site_super, status:existing.status, start_date:existing.start_date, end_date:existing.end_date, progress:String(existing.progress), notes:existing.notes, next_milestone:existing.next_milestone };

  db.transaction(() => {
    for (const [f, nv] of Object.entries(fields)) {
      if (String(nv||'') !== String(existingF[f]||'')) stmts.logChange.run(existing.id, req.user.id, f, existingF[f]||null, nv||null);
    }
  })();

  try {
    stmts.updateJob.run({ id:parseInt(req.params.id), name, location:location||null, division, crew:crew||null, labor_type:labor_type||null, pm, site_super:site_super||null, status, start_date, end_date, progress:progress||0, notes:notes||null, next_milestone:next_milestone||null });
    res.json(stmts.getJobById.get(req.params.id));
  } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to update job' }); }
});

app.delete('/api/jobs/:id', requireAuth, requireAdmin, (req, res) => {
  const job = stmts.getJobById.get(req.params.id);
  if (!job) return res.status(404).json({ error: 'Job not found' });
  stmts.deleteJob.run(req.params.id);
  res.json({ success: true });
});

app.get('/api/jobs/:id/history', requireAuth, (req, res) => res.json(stmts.getJobHistory.all(req.params.id)));

// ── REFERENCE DATA ──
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
    scope_divisions: ["Unit Masonry", "EIFS/Stucco", "Siding & Trim", "Joint Sealants", "Stone", "Comm/Res Repairs"],
    pms: ["Gladwell", "Weaver", "Butner", "Castellanos", "Bankston", "Hunter"],
    statuses: ["active", "pending", "completing", "delayed"],
    jre_masonry_crews: ["K. Harper", "M. Hennig", "D. Johnson", "J. Thomas"],
    thomas_labor_types: ["JRE", "MMA"],
  });
});

app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
app.listen(PORT, () => console.log(`\n  JRE Production Board running at http://localhost:${PORT}\n`));
