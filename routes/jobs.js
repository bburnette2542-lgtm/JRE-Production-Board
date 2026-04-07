const express = require('express');
const router = express.Router();

module.exports = function ({ db, stmts, safeError, requireAuth, requireAdmin, getPlexxis, initGenesisSteps }) {

  // Helper: attach phase-support counts to a job object
  function attachPhaseCounts(j) {
    const c = stmts.getJobPhaseCounts.get(j.id, j.id, j.id, j.id, j.id, j.id, j.id, j.id, j.id);
    if (c) { j.worksheet_item_count = c.worksheet_item_count; j.temp_po_count = c.temp_po_count; j.temp_po_status = c.temp_po_status; j.submittal_count = c.submittal_count; j.genesis_complete_count = c.genesis_complete_count; j.sov_line_count = c.sov_line_count; j.sov_config_count = c.sov_config_count; j.sov_config_pushed_count = c.sov_config_pushed_count; }
    return j;
  }

  router.get('/api/jobs', requireAuth, async (req, res) => {
    // Admin and office roles see all jobs; pm and field see only assigned jobs
    const role = req.user.role;
    let jobs;
    if (role === 'admin' || role === 'office') {
      jobs = stmts.getAllJobs.all();
    } else {
      const dn = req.user.display_name;
      jobs = stmts.getAllJobsForUser.all(req.user.id, dn, dn, dn, dn);
    }

    // Build Plexxis job_status lookup (cached — non-fatal if Plexxis is down)
    let plexxisStatusMap = {};
    const plexxis = getPlexxis();
    if (plexxis) {
      try {
        const plexxisJobs = await plexxis.getJobs();
        for (const pj of plexxisJobs) {
          if (pj.job_number) plexxisStatusMap[pj.job_number] = pj.job_status || null;
        }
      } catch (_) { /* non-fatal — cards render without Plexxis status */ }
    }

    const result = jobs.map(j => {
      attachPhaseCounts(j);
      // Enrich with Plexxis WIP status
      if (j.job_number && plexxisStatusMap[j.job_number]) {
        j.plexxis_status = plexxisStatusMap[j.job_number];
      }
      // Include assigned user IDs for edit permission checks
      try {
        const jobUsers = stmts.getJobUsers.all(j.id);
        j.assigned_user_ids = jobUsers.map(u => u.user_id);
      } catch (_) { j.assigned_user_ids = []; }
      if (j.division === 'Package Project') {
        const scopes = stmts.getJobScopes.all(j.id);
        return { ...j, scopes };
      }
      return { ...j, scopes: [] };
    });
    res.json(result);
  });

  router.get('/api/jobs/flat', requireAuth, (req, res) => {
    res.json(stmts.getAllJobsFlat.all());
  });

  router.get('/api/jobs/:id', requireAuth, async (req, res) => {
    const job = stmts.getJobById.get(req.params.id);
    if (!job) return res.status(404).json({ error: 'Job not found' });
    attachPhaseCounts(job);
    if (job.division === 'Package Project') {
      job.scopes = stmts.getJobScopes.all(job.id);
    }
    // Enrich with live PM from Plexxis job_contacts (fall back to SQLite pm field)
    const plexxis = getPlexxis();
    if (plexxis && job.job_number) {
      try {
        const livePM = await plexxis.getJobPM(job.job_number);
        if (livePM && livePM.name) {
          job.plexxis_pm = livePM;
        }
      } catch (_) { /* non-fatal — SQLite pm field is the fallback */ }
    }
    res.json(job);
  });

  // Phase I Setup Checklist — returns completion status of all Phase I tasks
  router.get('/api/jobs/:id/setup-checklist', requireAuth, (req, res) => {
    const job = stmts.getJobById.get(req.params.id);
    if (!job) return res.status(404).json({ error: 'Job not found' });
    const c = stmts.getJobPhaseCounts.get(job.id, job.id, job.id, job.id, job.id, job.id, job.id, job.id, job.id);
    const overrides = job.setup_overrides ? JSON.parse(job.setup_overrides) : {};
    const createdAt = new Date(job.created_at);
    const deadline = new Date(createdAt.getTime() + 7 * 24 * 60 * 60 * 1000);
    const now = new Date();
    const daysRemaining = Math.ceil((deadline - now) / (24 * 60 * 60 * 1000));
    res.json({
      budget_uploaded: overrides.budget_uploaded || (c?.worksheet_item_count || 0) > 0,
      budget_pushed_to_plexxis: overrides.budget_pushed_to_plexxis || !!(job.job_number && (c?.worksheet_item_count || 0) > 0),
      mobilization_date_set: overrides.mobilization_date_set || !!(job.start_date && job.start_date !== '2025-01-01'),
      sov_configured: overrides.sov_configured || job.sov_config_status === 'pushed',
      temp_pos_created: overrides.temp_pos_created || (c?.temp_po_count || 0) > 0,
      submittals_generated: overrides.submittals_generated || (c?.submittal_count || 0) > 0,
      sov_config_count: c?.sov_config_count || 0,
      sov_config_pushed_count: c?.sov_config_pushed_count || 0,
      overrides,
      setup_started_at: job.created_at,
      setup_deadline: deadline.toISOString(),
      days_remaining: daysRemaining,
    });
  });

  // Bypass a setup checklist item for legacy/existing jobs
  router.post('/api/jobs/:id/setup-override', requireAuth, (req, res) => {
    const job = stmts.getJobById.get(req.params.id);
    if (!job) return res.status(404).json({ error: 'Job not found' });
    const { key, value } = req.body;
    const validKeys = ['budget_uploaded', 'budget_pushed_to_plexxis', 'mobilization_date_set', 'sov_configured', 'temp_pos_created', 'submittals_generated'];
    if (!validKeys.includes(key)) return res.status(400).json({ error: 'Invalid checklist key' });
    const overrides = job.setup_overrides ? JSON.parse(job.setup_overrides) : {};
    if (value) { overrides[key] = true; } else { delete overrides[key]; }
    db.prepare('UPDATE jobs SET setup_overrides = ? WHERE id = ?').run(JSON.stringify(overrides), job.id);
    res.json({ ok: true, overrides });
  });

  // Bypass ALL setup checklist items at once (for legacy jobs)
  router.post('/api/jobs/:id/setup-override-all', requireAuth, (req, res) => {
    const job = stmts.getJobById.get(req.params.id);
    if (!job) return res.status(404).json({ error: 'Job not found' });
    const overrides = { budget_uploaded: true, budget_pushed_to_plexxis: true, mobilization_date_set: true, sov_configured: true, temp_pos_created: true, submittals_generated: true };
    db.prepare('UPDATE jobs SET setup_overrides = ? WHERE id = ?').run(JSON.stringify(overrides), job.id);
    res.json({ ok: true, overrides });
  });

  router.post('/api/jobs', requireAuth, (req, res) => {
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
      if (initGenesisSteps) try { initGenesisSteps(job.id); } catch(e) { console.error('Genesis init failed:', e.message); }
      res.json(job);
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: 'Failed to create job' });
    }
  });

  router.put('/api/jobs/:id', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    const existing = stmts.getJobById.get(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Job not found' });
    if (req.user.role !== 'admin' && req.user.role !== 'office' && existing.pm !== req.user.display_name)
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

  router.delete('/api/jobs/:id', requireAuth, requireAdmin, (req, res) => {
    const job = stmts.getJobById.get(req.params.id);
    if (!job) return res.status(404).json({ error: 'Job not found' });

    function cleanJobRefs(jobId) {
      const tickets = db.prepare('SELECT id FROM tm_tickets WHERE job_id = ?').all(jobId);
      for (const t of tickets) {
        db.prepare('DELETE FROM tm_ticket_labor    WHERE ticket_id = ?').run(t.id);
        db.prepare('DELETE FROM tm_ticket_materials WHERE ticket_id = ?').run(t.id);
      }
      db.prepare('DELETE FROM tm_tickets          WHERE job_id = ?').run(jobId);
      db.prepare('DELETE FROM tm_settings         WHERE job_id = ?').run(jobId);
      db.prepare('DELETE FROM genesis_steps        WHERE job_id = ?').run(jobId);
      db.prepare('DELETE FROM job_worksheet_items  WHERE job_id = ?').run(jobId);
      db.prepare('DELETE FROM genesis_intake       WHERE job_id = ?').run(jobId);
      db.prepare('DELETE FROM job_documents        WHERE job_id = ?').run(jobId);
      db.prepare('DELETE FROM billing_items        WHERE job_id = ?').run(jobId);
      db.prepare('DELETE FROM job_users             WHERE job_id = ?').run(jobId);
      db.prepare('DELETE FROM job_history          WHERE job_id = ?').run(jobId);
      db.prepare('DELETE FROM inbox_suggestions    WHERE job_id = ?').run(jobId);
      db.prepare('UPDATE bids SET linked_job_id = NULL WHERE linked_job_id = ?').run(jobId);
    }

    try {
      db.transaction(() => {
        const children = db.prepare('SELECT id FROM jobs WHERE parent_id = ?').all(req.params.id);
        for (const child of children) {
          cleanJobRefs(child.id);
        }
        db.prepare('DELETE FROM jobs WHERE parent_id = ?').run(req.params.id);
        cleanJobRefs(req.params.id);
        stmts.deleteJob.run(req.params.id);
      })();
      res.json({ success: true });
    } catch (err) {
      console.error('Job delete error (id=%s):', req.params.id, err.message);
      res.status(500).json({ error: safeError(err) });
    }
  });

  router.get('/api/jobs/:id/history', requireAuth, (req, res) => res.json(stmts.getJobHistory.all(req.params.id)));

  // ── JOB USER ASSIGNMENTS ──
  router.get('/api/jobs/:id/users', requireAuth, (req, res) => {
    res.json(stmts.getJobUsers.all(req.params.id));
  });

  router.put('/api/jobs/:id/users', requireAuth, (req, res) => {
    const job = stmts.getJobById.get(req.params.id);
    if (!job) return res.status(404).json({ error: 'Job not found' });
    // Admin, office, or the job's PM can assign users
    if (req.user.role !== 'admin' && req.user.role !== 'office' && job.pm !== req.user.display_name)
      return res.status(403).json({ error: 'Only admin, office, or the PM can assign users to this job' });

    const { user_ids } = req.body; // array of user IDs to assign
    if (!Array.isArray(user_ids)) return res.status(400).json({ error: 'user_ids must be an array' });

    try {
      db.transaction(() => {
        stmts.removeAllJobUsers.run(job.id);
        for (const uid of user_ids) {
          stmts.addJobUser.run(job.id, uid, req.user.id);
        }
      })();
      res.json(stmts.getJobUsers.all(job.id));
    } catch (err) {
      console.error('Job users update error:', err);
      res.status(500).json({ error: safeError(err) });
    }
  });

  // ── MATERIAL PIPELINE ──
  router.put('/api/jobs/:id/material', requireAuth, (req, res) => {
    const job = stmts.getJobById.get(req.params.id);
    if (!job) return res.status(404).json({ error: 'Job not found' });
    if (req.user.role !== 'admin' && req.user.role !== 'office' && job.pm !== req.user.display_name)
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

  router.get('/api/pipeline', requireAuth, (req, res) => {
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

  // ── REFERENCE DATA ──
  router.get('/api/reference', requireAuth, (req, res) => {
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

  return router;
};
