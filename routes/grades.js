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

      if (!process.env.ANTHROPIC_API_KEY) {
        // No AI key — use formula fallback instead of stale cache
        return res.status(503).json({ error: 'AI not configured — set ANTHROPIC_API_KEY' });
      }

      if (!Anthropic) {
        return res.status(503).json({ error: '@anthropic-ai/sdk not installed on server' });
      }
      const client = new Anthropic();
      const prompt = buildGradePrompt(ctx);
      console.log(`[GRADE] Job ${job.name} (${job.id}): calling AI... Financial data: ${ctx.plexxisFin ? 'Plexxis' : ctx.budget ? 'Worksheet' : ctx.intake?.contract_value ? 'Intake CV=$'+ctx.intake.contract_value : 'NONE'}`);

      let response;
      try {
        response = await client.messages.create({
          model: 'claude-sonnet-4-20250514',
          max_tokens: 1500,
          messages: [{ role: 'user', content: prompt }],
        });
      } catch (modelErr) {
        console.warn(`[GRADE] Primary model failed (${modelErr.status}), trying fallback model...`);
        response = await client.messages.create({
          model: 'claude-3-5-sonnet-20241022',
          max_tokens: 1500,
          messages: [{ role: 'user', content: prompt }],
        });
      }

      const text = response.content.map(b => b.text || '').join('');
      const clean = text.replace(/```json|```/g, '').trim();
      const result = JSON.parse(clean);
      console.log(`[GRADE] Job ${job.name}: AI returned ${result.score}/100 (${result.grade})`);

      // Persist grade to DB
      stmts.updateJobGrade.run({
        id: job.id,
        grade_score: result.score,
        grade_letter: result.grade,
        grade_factors: JSON.stringify(result.factors),
        grade_summary: result.summary,
      });

      res.json(result);
    } catch (err) {
      console.error('Grade error for job', req.params.id, ':', err.status, err.message, err.error?.message);
      const detail = err.error?.message || err.message || 'Unknown error';
      const msg = err.status === 401 ? 'API key invalid — check ANTHROPIC_API_KEY' :
                  err.status === 429 ? 'Rate limited — try again in a minute' :
                  err.status === 404 ? 'Model not found — claude-sonnet-4-20250514 may not be available on your plan' :
                  err.status >= 500 ? 'AI service temporarily unavailable' :
                  err.message?.includes('JSON') ? 'AI returned invalid response' :
                  detail;
      res.status(500).json({ error: msg });
    }
  });

  // ── Bulk grade all active jobs (admin only, background) ──
  router.post('/api/jobs/grade-all', requireAuth, async (req, res) => {
    if (req.user.role !== 'admin' && req.user.role !== 'office') {
      return res.status(403).json({ error: 'Admin or office only' });
    }

    if (!process.env.ANTHROPIC_API_KEY) {
      return res.status(503).json({ error: 'AI not configured — set ANTHROPIC_API_KEY' });
    }

    // Get jobs needing grading (stale or never graded)
    const jobs = stmts.getJobsNeedingGrade.all();
    res.json({ queued: jobs.length, message: `Grading ${jobs.length} jobs in background...` });

    // Process in background
    const Anthropic = require('@anthropic-ai/sdk');
    const client = new Anthropic();

    for (const job of jobs) {
      try {
        const ctx = await gatherJobContext(job);
        const prompt = buildGradePrompt(ctx);

        const response = await client.messages.create({
          model: 'claude-sonnet-4-20250514',
          max_tokens: 1500,
          messages: [{ role: 'user', content: prompt }],
        });

        const text = response.content.map(b => b.text || '').join('');
        const clean = text.replace(/```json|```/g, '').trim();
        const result = JSON.parse(clean);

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
