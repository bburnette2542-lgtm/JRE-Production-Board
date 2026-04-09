const express = require('express');
const router = express.Router();

module.exports = function ({ db, stmts, safeError, requireAuth, getPlexxis, initGenesisSteps }) {

  // POST /api/lot-intake/parse — upload PO, return parsed data
  router.post('/api/lot-intake/parse', requireAuth, async (req, res) => {
    try {
      const { file_data, file_name, builder_name, neighborhood } = req.body;

      let parsed = {};

      // If Anthropic API key is available, use Claude to parse the PO PDF
      if (file_data && process.env.ANTHROPIC_API_KEY) {
        try {
          const Anthropic = require('@anthropic-ai/sdk');
          const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

          const resp = await client.messages.create({
            model: 'claude-sonnet-4-20250514',
            max_tokens: 2000,
            messages: [{
              role: 'user',
              content: [
                { type: 'image', source: { type: 'base64', media_type: 'application/pdf', data: file_data } },
                { type: 'text', text: 'Parse this builder PO document. Extract: builder_name, lot_number, address, neighborhood/community, scope_of_work, po_amount (number), start_date, any special notes. Return ONLY valid JSON with these fields. If a field is not found, use null.' }
              ]
            }],
          });

          const text = resp.content[0].text;
          const jsonMatch = text.match(/\{[\s\S]*\}/);
          if (jsonMatch) {
            parsed = JSON.parse(jsonMatch[0]);
          }
        } catch (aiErr) {
          console.warn('[Lot Intake] AI parse failed:', aiErr.message);
        }
      }

      // Merge manual overrides
      if (builder_name) parsed.builder_name = builder_name;
      if (neighborhood) parsed.neighborhood = neighborhood;

      // Look up matching parent neighborhood
      let parentJob = null;
      if (parsed.neighborhood) {
        const neighborhoods = db.prepare("SELECT * FROM stone_neighborhoods WHERE neighborhood_name LIKE ? LIMIT 1").all('%' + parsed.neighborhood + '%');
        if (neighborhoods.length > 0) {
          const nh = neighborhoods[0];
          if (nh.job_number) {
            const pj = db.prepare("SELECT * FROM jobs WHERE job_number = ? LIMIT 1").get(nh.job_number);
            if (pj) parentJob = { id: pj.id, name: pj.name, job_number: pj.job_number };
          }
        }
      }

      // Suggest next job number (stone division = 626-XXX pattern)
      let suggestedJobNumber = null;
      try {
        const lastStone = db.prepare("SELECT job_number FROM jobs WHERE job_number LIKE '626-%' ORDER BY job_number DESC LIMIT 1").get();
        if (lastStone) {
          const num = parseInt(lastStone.job_number.split('-')[1]) + 1;
          suggestedJobNumber = '626-' + String(num).padStart(3, '0');
        } else {
          suggestedJobNumber = '626-001';
        }
      } catch (e) { /* ignore */ }

      // Store in queue
      const result = stmts.insertLotIntake.run({
        builder_name: parsed.builder_name || null,
        neighborhood: parsed.neighborhood || null,
        lot_number: parsed.lot_number || null,
        address: parsed.address || null,
        scope: parsed.scope_of_work || null,
        po_amount: parsed.po_amount || null,
        start_date: parsed.start_date || null,
        po_file_name: file_name || null,
        po_file_data: file_data || null,
        parsed_data: JSON.stringify(parsed),
        suggested_job_number: suggestedJobNumber,
        parent_job_id: parentJob ? parentJob.id : null,
        status: 'pending',
      });

      const intake = stmts.getLotIntakeById.get(result.lastInsertRowid);
      res.json({
        success: true,
        intake: { ...intake, po_file_data: undefined },
        parsed,
        parent_job: parentJob,
        suggested_job_number: suggestedJobNumber,
      });
    } catch (e) {
      console.error('[Lot Intake] Parse error:', e.message);
      res.status(500).json({ error: safeError(e) });
    }
  });

  // POST /api/lot-intake/confirm — create job from parsed + confirmed data
  router.post('/api/lot-intake/confirm', requireAuth, async (req, res) => {
    try {
      const { intake_id, job_number, name, location, division, pm, parent_id, start_date, end_date, push_to_plexxis } = req.body;
      if (!intake_id) return res.status(400).json({ error: 'intake_id is required' });

      const intake = stmts.getLotIntakeById.get(intake_id);
      if (!intake) return res.status(404).json({ error: 'Intake record not found' });
      if (intake.status !== 'pending') return res.status(400).json({ error: 'Intake already processed' });

      const jobName = name || ((intake.neighborhood || 'Lot') + ' - Lot ' + (intake.lot_number || '?'));
      const jobStart = start_date || intake.start_date || new Date().toISOString().split('T')[0];
      const endDate = end_date || new Date(new Date(jobStart).getTime() + 90 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];

      // Create the job locally
      const result = stmts.createJob.run({
        name: jobName,
        location: location || intake.address || '',
        division: division || 'Stone',
        crew: null,
        labor_type: null,
        pm: pm || 'weaver',
        site_super: null,
        status: 'pending',
        start_date: jobStart,
        end_date: endDate,
        progress: 0,
        notes: 'Auto-created from builder PO. Builder: ' + (intake.builder_name || 'Unknown') + ', PO Amount: $' + (intake.po_amount || 0),
        next_milestone: null,
        parent_id: parent_id || intake.parent_job_id || null,
        created_by: req.user.id,
        job_number: job_number || intake.suggested_job_number || null,
        material_status: 'not_started',
        material_path: 'residential_stone',
        job_track: 'C',
      });

      const jobId = result.lastInsertRowid;

      // Init genesis steps
      if (initGenesisSteps) {
        initGenesisSteps(jobId);
      }

      // Update intake record
      stmts.updateLotIntakeConfirmed.run({
        id: intake_id,
        created_job_id: jobId,
        confirmed_by: req.user.display_name,
      });

      // Optionally push to Plexxis
      let plexxisResult = null;
      if (push_to_plexxis) {
        const p = getPlexxis();
        if (p) {
          try {
            const resp = await p.jobsUpsert({
              number: job_number || intake.suggested_job_number,
              name: jobName,
              branch: 'JRE',
              project_manager: pm || 'weaver',
            });
            if (p.isUpsertSuccess(resp)) {
              plexxisResult = { success: true };
            } else {
              plexxisResult = { success: false, error: p.extractUpsertError(resp) };
            }
          } catch (pe) {
            plexxisResult = { success: false, error: pe.message };
          }
        }
      }

      const job = stmts.getJobById.get(jobId);
      res.json({ success: true, job, plexxis: plexxisResult });
    } catch (e) {
      console.error('[Lot Intake] Confirm error:', e.message);
      res.status(500).json({ error: safeError(e) });
    }
  });

  // GET /api/lot-intake/queue — pending POs awaiting confirmation
  router.get('/api/lot-intake/queue', requireAuth, (req, res) => {
    try {
      const items = stmts.getPendingLotIntakes.all();
      res.json(items.map(function(i) { return { ...i, po_file_data: undefined }; }));
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  // GET /api/lot-intake/all — all intakes (history)
  router.get('/api/lot-intake/all', requireAuth, (req, res) => {
    try {
      const items = stmts.getAllLotIntakes.all();
      res.json(items.map(function(i) { return { ...i, po_file_data: undefined }; }));
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  // PATCH /api/lot-intake/:id/skip — mark as skipped
  router.patch('/api/lot-intake/:id/skip', requireAuth, (req, res) => {
    try {
      stmts.updateLotIntakeStatus.run('skipped', parseInt(req.params.id));
      res.json({ success: true });
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  return router;
};
