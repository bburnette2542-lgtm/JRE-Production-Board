const express = require('express');
const router = express.Router();

let Anthropic;
try { Anthropic = require('@anthropic-ai/sdk'); } catch (e) {
  console.error('[GRADE] @anthropic-ai/sdk not installed:', e.message);
}

module.exports = function ({ db, stmts, safeError, requireAuth, requireAdmin, getPlexxis }) {

  // ═══════════════════════════════════════════════════════════
  // JOB PERFORMANCE GRADE ENGINE — Claude AI-powered
  // ═══════════════════════════════════════════════════════════

  // ── Formula-based grade (server-side fallback when AI unavailable) ──
  function formulaGrade(job) {
    if (!job || job.status === 'archived' || job.status === 'completing') return { score: 0, grade: '—', factors: [], summary: '' };
    const now = new Date();
    const parseD = s => s ? new Date(s) : null;
    const diffD = (a, b) => a && b ? Math.round((b - a) / 86400000) : 0;
    const start = parseD(job.start_date), end = parseD(job.end_date);
    const totalDays = Math.max(diffD(start, end), 1);
    const elapsed = diffD(start, now);
    const timelinePct = Math.min(Math.max(elapsed / totalDays * 100, 0), 100);
    const factors = [];
    let score = 0;

    if (job.status === 'pending') {
      const daysToStart = diffD(now, start);
      if (job.crew) { score += 20; factors.push({ label: 'Crew assigned', pts: 20, max: 20 }); }
      else { factors.push({ label: 'No crew assigned', pts: 0, max: 20 }); }
      if (job.site_super && job.site_super !== 'TBD') { score += 10; factors.push({ label: 'Super assigned', pts: 10, max: 10 }); }
      else { factors.push({ label: 'No super assigned', pts: 0, max: 10 }); }
      const matPts = job.material_status === 'delivered' ? 30 : job.material_status === 'in_production' ? 20 : 10;
      score += matPts; factors.push({ label: 'Material pipeline', pts: matPts, max: 30 });
      if (job.material_path === 'no_submittals' || job.material_path === 'residential_stone') {
        score += 25; factors.push({ label: 'No submittals needed', pts: 25, max: 25 });
      } else {
        const ms = job.material_status || 'not_started';
        const subPts = (ms === 'not_started' || ms === 'submittals_pending') ? (daysToStart > 30 ? 15 : daysToStart > 14 ? 8 : 0) : 25;
        score += subPts; factors.push({ label: 'Submittal status', pts: subPts, max: 25 });
      }
      if (job.job_number) { score += 15; factors.push({ label: 'Job # assigned', pts: 15, max: 15 }); }
      else { factors.push({ label: 'No job number', pts: 0, max: 15 }); }
    } else if (job.status === 'active') {
      const progress = job.progress || 0;
      const paceDelta = progress - timelinePct;
      const pacePts = paceDelta >= 0 ? 35 : paceDelta >= -10 ? 28 : paceDelta >= -20 ? 20 : paceDelta >= -35 ? 12 : 5;
      const paceLabel = paceDelta >= 0 ? 'Ahead of schedule' : paceDelta >= -10 ? 'Roughly on pace' : `Behind schedule (${Math.round(progress)}% done, ${Math.round(timelinePct)}% elapsed)`;
      score += pacePts; factors.push({ label: paceLabel, pts: pacePts, max: 35 });
      const matPts2 = job.material_status === 'delivered' ? 25 : job.material_status === 'in_production' ? 18 : 10;
      score += matPts2; factors.push({ label: 'Materials', pts: matPts2, max: 25 });
      if (job.crew) { score += 10; factors.push({ label: 'Crew assigned', pts: 10, max: 10 }); }
      else { factors.push({ label: 'No crew on active job', pts: 0, max: 10 }); }
      if (job.site_super && job.site_super !== 'TBD') { score += 10; factors.push({ label: 'Super assigned', pts: 10, max: 10 }); }
      else { factors.push({ label: 'No super assigned', pts: 0, max: 10 }); }
      if (job.next_milestone) { score += 10; factors.push({ label: 'Milestone set', pts: 10, max: 10 }); }
      else { factors.push({ label: 'No milestone set', pts: 0, max: 10 }); }
      const daysLeft = diffD(now, end);
      if (daysLeft >= 0) { score += 10; factors.push({ label: daysLeft + 'd remaining', pts: 10, max: 10 }); }
      else { factors.push({ label: Math.abs(daysLeft) + 'd past due', pts: 0, max: 10 }); }
    } else if (job.status === 'demobilized') {
      score = (job.progress || 0) >= 100 ? 90 : 70;
      factors.push({ label: 'Closeout', pts: score, max: 100 });
    }

    score = Math.max(0, Math.min(100, Math.round(score)));
    const grade = score >= 97 ? 'A+' : score >= 90 ? 'A' : score >= 83 ? 'B+' : score >= 75 ? 'B' : score >= 67 ? 'C+' : score >= 58 ? 'C' : score >= 45 ? 'D' : 'F';
    const summary = `Formula grade for ${job.status} job based on ${factors.length} factors.`;
    return { score, grade, factors, summary };
  }

  // Helper: gather all context for a job
  async function gatherJobContext(job) {
    const ctx = { job };

    // Genesis intake (contract value, scope notes)
    try {
      ctx.intake = stmts.getIntake.get(job.id) || null;
    } catch (e) { ctx.intake = null; }

    // Latest billing item (margin, billable, docs)
    try {
      ctx.billing = stmts.getLatestBillingItemForJob.get(job.id) || null;
    } catch (e) { ctx.billing = null; }

    // Scopes for package projects
    if (job.division === 'Package Project') {
      try { ctx.scopes = stmts.getJobScopes.all(job.id); } catch (e) { ctx.scopes = []; }
    }

    // Worksheet budget totals
    try {
      const ws = stmts.getWorksheetSummary.all(job.id);
      if (ws && ws.length > 0) {
        const totals = { material: 0, labor: 0, equipment: 0, total: 0 };
        for (const row of ws) {
          const cost = row.total_with_tax || row.total_cost || 0;
          if (row.tab === 'MAT' || row.expense_type === 'Material') totals.material += cost;
          else if (row.tab === 'LAB' || row.expense_type === 'Labor') totals.labor += cost;
          else if (row.tab === 'EQP' || row.expense_type === 'Equipment') totals.equipment += cost;
          totals.total += cost;
        }
        if (totals.total > 0) ctx.budget = totals;
      }
    } catch (e) { /* no worksheet data */ }

    // Plexxis financials (budget vs actual)
    if (job.job_number && getPlexxis) {
      try {
        const plexxis = getPlexxis();
        if (plexxis) {
          ctx.plexxisFin = await plexxis.getJobFinancialSummary(job.job_number);
        }
      } catch (e) { /* Plexxis unavailable */ }
    }

    // Timeline calculations
    const now = new Date();
    const start = new Date(job.start_date);
    const end = new Date(job.end_date);
    const totalDays = Math.max(Math.round((end - start) / 864e5), 1);
    const elapsed = Math.round((now - start) / 864e5);
    const daysLeft = Math.round((end - now) / 864e5);
    ctx.timeline = {
      totalDays,
      elapsed,
      daysLeft,
      elapsedPct: Math.min(Math.max(elapsed / totalDays * 100, 0), 100),
      progress: job.progress || 0,
    };

    return ctx;
  }

  // Helper: build the prompt for Claude
  function buildGradePrompt(ctx) {
    const { job, intake, billing, timeline } = ctx;

    const financialBlock = [];
    // Contract value: prefer intake, fall back to job-level
    const contractVal = (intake && intake.contract_value) ? intake.contract_value : job.contract_value;
    if (contractVal) {
      financialBlock.push(`Contract Value: $${Number(contractVal).toLocaleString()}`);
    }
    if (ctx.budget) {
      financialBlock.push(`Internal Budget (from pricing worksheet): $${Number(ctx.budget.total).toLocaleString()}`);
      if (contractVal && ctx.budget.total) {
        const margin = contractVal - ctx.budget.total;
        const marginPct = (margin / contractVal * 100).toFixed(1);
        financialBlock.push(`Estimated Margin: ${marginPct}% ($${Number(margin).toLocaleString()})`);
      }
    }
    // Plexxis budget vs actual (richest financial data source)
    if (ctx.plexxisFin) {
      const pf = ctx.plexxisFin;
      if (pf.original_contract) financialBlock.push(`Plexxis Contract (Approved): $${Number(pf.original_contract).toLocaleString()}`);
      if (pf.total_budget) financialBlock.push(`Total Budget (Plexxis BVA): $${Number(pf.total_budget).toLocaleString()}`);
      if (pf.total_actual) financialBlock.push(`Actual Cost to Date: $${Number(pf.total_actual).toLocaleString()}`);
      if (pf.total_committed) financialBlock.push(`Total Committed: $${Number(pf.total_committed).toLocaleString()}`);
      if (pf.total_budget && pf.original_contract) {
        const plxMargin = pf.original_contract - pf.total_budget;
        const plxPct = (plxMargin / pf.original_contract * 100).toFixed(1);
        financialBlock.push(`Projected Margin: ${plxPct}% ($${Number(plxMargin).toLocaleString()})`);
      }
      if (pf.billed_to_date) financialBlock.push(`Billed to Date: $${Number(pf.billed_to_date).toLocaleString()}`);
      if (pf.balance_to_bill) financialBlock.push(`Balance to Bill: $${Number(pf.balance_to_bill).toLocaleString()}`);
    }
    if (billing) {
      if (billing.contract_value) financialBlock.push(`Billing Contract (SOV): $${Number(billing.contract_value).toLocaleString()}`);
      if (billing.material_cost) financialBlock.push(`Material Cost: $${Number(billing.material_cost).toLocaleString()}`);
      if (billing.billable_amount) financialBlock.push(`Billable Amount: $${Number(billing.billable_amount).toLocaleString()}`);
      if (billing.margin_pct !== null && billing.margin_pct !== undefined) financialBlock.push(`Margin: ${Number(billing.margin_pct).toFixed(1)}% ($${Number(billing.margin_amount || 0).toLocaleString()})`);
      financialBlock.push(`Documentation: Photos=${billing.has_photos ? 'Yes' : 'No'}, Bill of Sale=${billing.has_bill_of_sale ? 'Yes' : 'No'}, COI=${billing.has_coi ? 'Yes' : 'No'}, Complete=${billing.doc_complete ? 'Yes' : 'No'}`);
    }

    return `You are the AI performance analyst for James River Exteriors (JRE), a commercial masonry/EIFS/siding exterior contractor in Richmond, VA. You grade construction jobs on a 0-100 scale based on how well they are executing at their current lifecycle stage.

GRADING CRITERIA — Score each factor, then sum for total (100 points max):

FOR PENDING JOBS (not yet mobilized):
1. Crew Readiness (0-15): Is a crew assigned? Site super assigned?
2. Material Pipeline (0-25): How far along is material procurement relative to start date? Submittals should be moving BEFORE mobilization.
3. Pre-Construction Prep (0-20): Job number assigned? Contract value documented? Genesis/intake data populated?
4. Financial Health (0-20): Is contract value reasonable? Margin healthy (>20% good, <10% concern)? Budget set?
5. Timeline Risk (0-20): Days until start — is everything tracking to mobilize on time?

FOR ACTIVE JOBS (in production):
1. Pace (0-25): Progress % vs. timeline elapsed %. Ahead = great, behind = bad.
2. Material Pipeline (0-20): Materials should be received/staged for active jobs. Still at submittals = problem.
3. Financial Performance (0-25): Margin health, billing progress, cost overruns. Margin >20% = strong. <10% = concern. Negative = critical.
4. Documentation (0-10): Photos, bill of sale, COI — needed for billing.
5. Operations (0-20): Crew assigned, super on site, milestone set, not overdue.

FOR DEMOBILIZED JOBS:
Grade on closeout: Is billing complete? Documentation done? Progress at 100%?

LETTER GRADE SCALE:
95-100 = A+ (Crushing it), 85-94 = A (On track), 78-84 = B+ (Solid), 70-77 = B (Good),
60-69 = C+ (Watch), 50-59 = C (Needs work), 35-49 = D (Behind), 0-34 = F (Critical)

JOB DATA:
- Name: ${job.name}
- Division: ${job.division}
- Status: ${job.status}
- PM: ${job.pm}
- Crew: ${job.crew || 'NONE ASSIGNED'}
- Site Super: ${job.site_super || 'NONE ASSIGNED'}
- Labor Type: ${job.labor_type || 'N/A'}
- Job Number: ${job.job_number || 'NOT ASSIGNED'}
- Job Track: ${job.job_track === 'A' ? 'Lump Sum/GMP' : job.job_track === 'B' ? 'T&M' : job.job_track === 'C' ? 'Builder PO' : 'Standard'}
- Material Status: ${job.material_status || 'not_started'}
- Material Path: ${job.material_path || 'standard'}
- Progress: ${job.progress || 0}%
- Start Date: ${job.start_date}
- End Date: ${job.end_date}
- Days Elapsed: ${timeline.elapsed} of ${timeline.totalDays} total (${Math.round(timeline.elapsedPct)}% of timeline)
- Days Remaining: ${timeline.daysLeft}
- Next Milestone: ${job.next_milestone || 'NONE SET'}
- Location: ${job.location || 'N/A'}
${financialBlock.length ? '\nFINANCIAL DATA:\n' + financialBlock.join('\n') : '\nFINANCIAL DATA: No financial data available yet — this itself is a concern if the job is active.'}

Respond with ONLY valid JSON (no markdown, no backticks):
{
  "score": <number 0-100>,
  "grade": "<letter grade>",
  "factors": [
    {"label": "<factor name>", "pts": <points earned>, "max": <points possible>, "detail": "<1-sentence explanation>"}
  ],
  "summary": "<2-3 sentence executive summary of this job's performance — be direct, specific, and actionable. Reference specific data points. If something needs attention, say what and why.>"
}`;
  }

  // ── Grade a single job ──
  // ── Diagnostic endpoint — hit /api/grade-debug in browser to check config ──
  router.get('/api/grade-debug', (req, res) => {
    res.json({
      sdk_loaded: !!Anthropic,
      api_key_set: !!process.env.ANTHROPIC_API_KEY,
      api_key_prefix: process.env.ANTHROPIC_API_KEY ? process.env.ANTHROPIC_API_KEY.substring(0, 10) + '...' : 'NOT SET',
      node_version: process.version,
    });
  });

  router.post('/api/jobs/:id/grade', requireAuth, async (req, res) => {
    console.log(`[GRADE] Route hit for job ${req.params.id}`);
    try {
      const job = stmts.getJobById.get(req.params.id);
      if (!job) return res.status(404).json({ error: 'Job not found' });
      if (job.status === 'archived') return res.json({ score: 0, grade: '—', factors: [], summary: 'Archived' });

      const ctx = await gatherJobContext(job);

      // Attempt AI grading if configured
      if (process.env.ANTHROPIC_API_KEY && Anthropic) {
        try {
          const client = new Anthropic();
          const prompt = buildGradePrompt(ctx);
          console.log(`[GRADE] Job ${job.name} (${job.id}): calling AI... Financial data: ${ctx.plexxisFin ? 'Plexxis' : ctx.budget ? 'Worksheet' : ctx.intake?.contract_value ? 'Intake CV=$'+ctx.intake.contract_value : 'NONE'}`);

          let response;
          try {
            response = await client.messages.create({
              model: 'claude-sonnet-4-6',
              max_tokens: 1500,
              messages: [{ role: 'user', content: prompt }],
            });
          } catch (modelErr) {
            console.warn(`[GRADE] Primary model failed (${modelErr.status}), trying fallback...`);
            response = await client.messages.create({
              model: 'claude-sonnet-4-20250514',
              max_tokens: 1500,
              messages: [{ role: 'user', content: prompt }],
            });
          }

          const text = response.content.map(b => b.text || '').join('');
          const clean = text.replace(/```json|```/g, '').trim();
          const result = JSON.parse(clean);
          console.log(`[GRADE] Job ${job.name}: AI returned ${result.score}/100 (${result.grade})`);

          stmts.updateJobGrade.run({
            id: job.id,
            grade_score: result.score,
            grade_letter: result.grade,
            grade_factors: JSON.stringify(result.factors),
            grade_summary: result.summary,
          });

          return res.json(result);
        } catch (aiErr) {
          console.error('[GRADE] AI failed, falling back to formula:', aiErr.status, aiErr.message);
        }
      } else {
        console.warn('[GRADE] AI not configured, using formula grading');
      }

      // ── Formula fallback — always return a grade, never an error ──
      const result = formulaGrade(job);
      stmts.updateJobGrade.run({
        id: job.id,
        grade_score: result.score,
        grade_letter: result.grade,
        grade_factors: JSON.stringify(result.factors),
        grade_summary: result.summary,
      });
      res.json(result);
    } catch (err) {
      console.error('Grade error for job', req.params.id, ':', err.message);
      res.status(500).json({ error: err.message || 'Unknown error' });
    }
  });

  // ── Bulk grade all active jobs (admin only, background) ──
  router.post('/api/jobs/grade-all', requireAuth, async (req, res) => {
    if (req.user.role !== 'admin' && req.user.role !== 'office') {
      return res.status(403).json({ error: 'Admin or office only' });
    }

    const jobs = stmts.getJobsNeedingGrade.all();
    res.json({ queued: jobs.length, message: `Grading ${jobs.length} jobs in background...` });

    const aiAvailable = process.env.ANTHROPIC_API_KEY && Anthropic;
    const client = aiAvailable ? new Anthropic() : null;

    for (const job of jobs) {
      try {
        let result;
        if (client) {
          try {
            const ctx = await gatherJobContext(job);
            const prompt = buildGradePrompt(ctx);
            let response;
            try {
              response = await client.messages.create({
                model: 'claude-sonnet-4-6',
                max_tokens: 1500,
                messages: [{ role: 'user', content: prompt }],
              });
            } catch (modelErr) {
              console.warn(`[GRADE-ALL] Primary model failed (${modelErr.status}), trying fallback...`);
              response = await client.messages.create({
                model: 'claude-sonnet-4-20250514',
                max_tokens: 1500,
                messages: [{ role: 'user', content: prompt }],
              });
            }
            const text = response.content.map(b => b.text || '').join('');
            const clean = text.replace(/```json|```/g, '').trim();
            result = JSON.parse(clean);
          } catch (aiErr) {
            console.warn(`[GRADE-ALL] AI failed for ${job.name}, using formula:`, aiErr.message);
            result = formulaGrade(job);
          }
        } else {
          result = formulaGrade(job);
        }

        stmts.updateJobGrade.run({
          id: job.id,
          grade_score: result.score,
          grade_letter: result.grade,
          grade_factors: JSON.stringify(result.factors),
          grade_summary: result.summary,
        });
        console.log(`  Graded: ${job.name} → ${result.grade} (${result.score})`);
      } catch (err) {
        console.error(`  Grade failed for ${job.name}:`, err.message);
      }
    }
  });

  // ── Get cached grades for all jobs ──
  router.get('/api/jobs/grades', requireAuth, (req, res) => {
    try {
      const rows = db.prepare(`SELECT id, grade_score, grade_letter, grade_factors, grade_summary, grade_updated_at FROM jobs WHERE grade_score IS NOT NULL AND parent_id IS NULL`).all();
      const grades = {};
      rows.forEach(r => {
        grades[r.id] = {
          score: r.grade_score,
          grade: r.grade_letter,
          factors: JSON.parse(r.grade_factors || '[]'),
          summary: r.grade_summary,
          updated_at: r.grade_updated_at,
        };
      });
      res.json(grades);
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  return router;
};
