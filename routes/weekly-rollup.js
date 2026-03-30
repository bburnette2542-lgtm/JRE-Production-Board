const express = require('express');
const router = express.Router();

let Anthropic;
try { Anthropic = require('@anthropic-ai/sdk'); } catch (e) {
  console.error('[WEEKLY-ROLLUP] @anthropic-ai/sdk not installed:', e.message);
}

module.exports = function ({ db, stmts, safeError, requireAuth, getPlexxis }) {

  // ── Generate Weekly Rollup ──
  router.post('/api/weekly-rollup/generate', requireAuth, async (req, res) => {
    try {
      if (!process.env.ANTHROPIC_API_KEY || !Anthropic) {
        return res.status(503).json({ error: 'AI not configured — set ANTHROPIC_API_KEY' });
      }

      // 1. Find PM check-in meetings from the past 5 days (Fri-Tue window)
      const checkins = db.prepare(`
        SELECT m.id, m.title, m.meeting_date, m.channel
        FROM meetings m
        WHERE m.channel = 'pm_checkin'
          AND m.status = 'complete'
          AND m.meeting_date >= date('now', '-5 days')
        ORDER BY m.meeting_date DESC
      `).all();

      // 2. Get all recaps from those check-ins, grouped by PM
      const recapsByPM = {};
      const allJobNumbers = new Set();
      for (const checkin of checkins) {
        const recaps = db.prepare(`
          SELECT mr.*, j.name as job_name, j.job_number, j.pm, j.division, j.status as job_status,
                 j.material_status, j.progress, j.start_date, j.end_date
          FROM meeting_recaps mr
          LEFT JOIN jobs j ON mr.job_id = j.id
          WHERE mr.meeting_id = ?
        `).all(checkin.id);

        for (const recap of recaps) {
          const pm = recap.pm || 'Unknown PM';
          if (!recapsByPM[pm]) recapsByPM[pm] = [];

          // Parse custom_sections for pm_checkin fields
          let sections = {};
          try { sections = JSON.parse(recap.custom_sections || '{}'); } catch (e) {}

          recapsByPM[pm].push({
            job_number: recap.job_number,
            job_name: recap.job_name || recap.job_number,
            division: recap.division,
            job_status: recap.job_status,
            material_status: recap.material_status,
            progress: recap.progress,
            meeting_date: checkin.meeting_date,
            field_status: sections.field_status || recap.status_update,
            blockers: sections.blockers || recap.issues_risks,
            material_needs: sections.material_needs,
            schedule_outlook: sections.schedule_outlook,
            asks_of_brian: sections.asks_of_brian || recap.owner_direction,
            speakers: recap.speakers,
            confidence: recap.confidence,
          });

          if (recap.job_number) allJobNumbers.add(recap.job_number);
        }
      }

      // 3. Pull Plexxis financial data for mentioned jobs
      const plexxis = getPlexxis ? getPlexxis() : null;
      const jobFinancials = {};
      if (plexxis) {
        for (const jn of allJobNumbers) {
          try {
            const [bva, cp, pb] = await Promise.all([
              plexxis.getJobBudgetVsActual(jn).catch(() => []),
              plexxis.getJobCostProjections(jn).catch(() => []),
              plexxis.getJobProgressBillingDetails(jn).catch(() => []),
            ]);

            // Aggregate BVA
            let budgetTotal = 0, actualTotal = 0, committedTotal = 0;
            for (const row of bva) {
              budgetTotal += row.cost_budget_revised || row.cost_budget_original || 0;
              actualTotal += row.cost_actual_posted || 0;
              committedTotal += row.cost_actual_committed || 0;
            }

            // Cost projection summary
            const proj = cp[0] || {};

            // Billing progress (deduplicate to latest revision)
            const latestPB = pb.filter(r => r.pb_detail_id === r.latest_rev_pb_detail_id);
            let billedTotal = 0, contractTotal = 0;
            for (const line of latestPB) {
              billedTotal += line.current_billed || 0;
              contractTotal += line.sov_value || 0;
            }

            jobFinancials[jn] = {
              budget: Math.round(budgetTotal),
              actual_posted: Math.round(actualTotal),
              committed: Math.round(committedTotal),
              percent_complete: proj.percent_complete || null,
              original_contract: proj.original_contract || Math.round(contractTotal),
              cost_to_complete: proj.cost_to_complete || null,
              billed_to_date: Math.round(billedTotal),
              over_budget: actualTotal > budgetTotal * 1.05,
              budget_consumed_pct: budgetTotal > 0 ? Math.round((actualTotal / budgetTotal) * 100) : null,
            };
          } catch (e) {
            console.warn(`[WEEKLY-ROLLUP] Plexxis data failed for ${jn}:`, e.message);
          }
        }
      }

      // 4. Pull board data: material pipeline stuck items, T&M tickets pending
      const stuckMaterial = db.prepare(`
        SELECT j.name, j.job_number, j.pm, j.material_status, j.start_date,
               CAST((julianday(j.start_date) - julianday('now')) AS INTEGER) as days_to_start
        FROM jobs j
        WHERE j.material_status IN ('submittals_pending','submittals_sent','approved','queued')
          AND j.status IN ('active','pending')
          AND j.parent_id IS NULL
        ORDER BY j.start_date
      `).all();

      let pendingTM = [];
      try {
        pendingTM = db.prepare(`
          SELECT t.*, j.name as job_name, j.job_number
          FROM tm_tickets t
          LEFT JOIN jobs j ON t.job_id = j.id
          ORDER BY t.ticket_date DESC
          LIMIT 20
        `).all();
      } catch (e) { console.warn('[WEEKLY-ROLLUP] T&M query skipped:', e.message); }

      // 4b. Stone pipeline data
      let stonePipeline = null;
      try {
        const neighborhoods = db.prepare('SELECT * FROM stone_neighborhoods').all();
        if (neighborhoods.length > 0) {
          const totalPlanned = neighborhoods.reduce((s, n) => s + (n.total_planned_lots || 0), 0);
          const totalAvgValue = neighborhoods.reduce((s, n) => s + (n.total_planned_lots || 0) * (n.avg_lot_value || 0), 0);
          // We don't call Plexxis here to keep it fast — use local estimates
          stonePipeline = {
            total_neighborhoods: neighborhoods.length,
            total_planned_lots: totalPlanned,
            estimated_pipeline_value: totalAvgValue,
            builders: [...new Set(neighborhoods.map(n => n.builder))],
          };
        }
      } catch (e) { console.warn('[WEEKLY-ROLLUP] Stone pipeline data skipped:', e.message); }

      // 4c. Repair/maintenance job context
      let repairContext = null;
      try {
        const repairJobs = db.prepare(`SELECT j.job_number, j.name, j.pm FROM jobs j WHERE j.division = 'Comm/Res Repairs' AND j.status = 'active' AND j.job_number IS NOT NULL`).all();
        if (repairJobs.length > 0) {
          repairContext = { active_repair_jobs: repairJobs.length, jobs: repairJobs.map(j => j.name + ' (' + j.job_number + ')') };
        }
      } catch (e) { console.warn('[WEEKLY-ROLLUP] Repair data skipped:', e.message); }

      // 4d. FI expense breakdown + P&L summary
      let costBreakdownContext = null;
      let plSummaryContext = null;
      if (plexxis) {
        try {
          const financialIntel = require('../financial_intelligence');
          const localJobs = stmts.getAllJobsFlat ? stmts.getAllJobsFlat.all().filter(j => j.status === 'active' && j.job_number) : [];
          const fiReport = await financialIntel.buildReport(plexxis, { includeCommitted: false, localJobs });
          const cb = fiReport.metrics && fiReport.metrics.costBreakdown;
          if (cb) {
            const fmt = v => v >= 1000000 ? '$' + (v / 1000000).toFixed(1) + 'M' : v >= 1000 ? '$' + Math.round(v / 1000) + 'K' : '$' + Math.round(v);
            costBreakdownContext = {
              equipment: 'Actual: ' + fmt(cb.equipment.actual) + ' vs Budget: ' + fmt(cb.equipment.budget) + ' (' + (cb.equipment.budget > 0 ? Math.round(cb.equipment.actual / cb.equipment.budget * 100) : 0) + '% consumed)',
              material: 'Actual: ' + fmt(cb.material.actual) + ' vs Budget: ' + fmt(cb.material.budget) + ' (' + (cb.material.budget > 0 ? Math.round(cb.material.actual / cb.material.budget * 100) : 0) + '% consumed)',
              labor: 'Actual: ' + fmt(cb.labor.actual) + ' vs Budget: ' + fmt(cb.labor.budget),
              sub: 'Actual: ' + fmt(cb.sub.actual) + ' vs Budget: ' + fmt(cb.sub.budget) + ', Committed: ' + fmt(cb.sub.committed),
              overhead: 'Actual: ' + fmt(cb.overhead.actual) + ' vs Budget: ' + fmt(cb.overhead.budget),
            };
          }
        } catch (e) { console.warn('[WEEKLY-ROLLUP] FI expense breakdown skipped:', e.message); }

        try {
          const balances = await plexxis.getGLBalanceByFiscalPeriod();
          const lastYear = new Date().getFullYear() - 1;
          const plRows = balances.filter(r => r.is_profit_loss_account && (r.fiscal_year || r.year) == lastYear);
          let totalRevenue = 0, totalExpenses = 0;
          for (const r of plRows) {
            const period = r.fiscal_period || r.period;
            if (period === 13 || period === '13') continue;
            const amt = r.period_debit_balance || r.PERIOD_DEBIT_BALANCE || 0;
            const acct = String(r.account_number || r.gl_account || '');
            const num = parseFloat(acct);
            if (num >= 4000 && num < 5000) totalRevenue += Math.abs(amt);
            else totalExpenses += amt;
          }
          const netIncome = totalRevenue - totalExpenses;
          const fmt = v => v >= 1000000 ? '$' + (v / 1000000).toFixed(1) + 'M' : '$' + Math.round(v / 1000) + 'K';
          plSummaryContext = {
            fiscal_year: lastYear,
            revenue: fmt(totalRevenue),
            total_expenses: fmt(totalExpenses),
            net_income: fmt(netIncome),
            net_margin_pct: totalRevenue > 0 ? Math.round(netIncome / totalRevenue * 100) + '%' : 'N/A',
          };
        } catch (e) { console.warn('[WEEKLY-ROLLUP] P&L summary skipped:', e.message); }
      }

      // 5. Build the context package for Claude
      const context = {
        pm_checkins: recapsByPM,
        job_financials: jobFinancials,
        material_pipeline_stuck: stuckMaterial.map(j => ({
          job: j.name,
          job_number: j.job_number,
          pm: j.pm,
          status: j.material_status,
          days_to_start: j.days_to_start,
        })),
        stone_pipeline: stonePipeline,
        repair_maintenance: repairContext,
        pending_tm_invoices: pendingTM.length,
        cost_breakdown_by_type: costBreakdownContext,
        pl_summary: plSummaryContext,
        today: new Date().toISOString().slice(0, 10),
      };

      // 6. Call Claude with the rollup prompt
      const client = new Anthropic();
      const response = await client.messages.create({
        model: 'claude-sonnet-4-6',
        max_tokens: 4000,
        system: `You are Brian's executive briefing AI at James River Exteriors (JRE), a specialty exterior contractor.

Your job: synthesize PM check-in notes, Plexxis financial data, and material pipeline status into a prioritized Tuesday production meeting agenda.

CROSS-REFERENCE RULES (critical — these are insights the PMs won't say themselves):
- If a PM said "on track" but Plexxis shows budget consumed % is significantly higher than percent_complete, FLAG IT
- If a PM didn't mention a job that has material arriving this week or is stuck in pipeline, FLAG IT
- If two PMs mentioned needing the same crew, equipment, or delivery window, FLAG IT as a coordination issue
- If a PM asked Brian for a decision, it goes in Tier 1 no matter what

OUTPUT FORMAT (strict JSON):
{
  "week_label": "Week of March 24, 2026",
  "executive_summary": "3-4 sentence overview of where the company stands this week",
  "tier_1_needs_decision": [
    {
      "job_number": "XXX-XXX",
      "job_name": "...",
      "pm": "PM Name",
      "headline": "One-line summary of the issue",
      "detail": "2-3 sentences with context — what the PM said + what the data shows",
      "data_flag": "The specific data point that flagged this (transcript quote OR Plexxis metric)",
      "suggested_action": "What to discuss or decide"
    }
  ],
  "tier_2_coordination": [
    {
      "headline": "One-line summary",
      "jobs_involved": ["job names"],
      "pms_involved": ["PM names"],
      "detail": "What needs to be aligned",
      "suggested_action": "Recommendation"
    }
  ],
  "tier_3_status_awareness": [
    {
      "job_number": "XXX-XXX",
      "job_name": "...",
      "pm": "PM Name",
      "one_liner": "Everything tracking — brief status note"
    }
  ],
  "material_alerts": [
    "Any jobs with stuck material pipeline or upcoming deliveries not mentioned in check-ins"
  ],
  "financial_flags": [
    "Any jobs where financial data contradicts field reports"
  ]
}`,
        messages: [{
          role: 'user',
          content: `Generate the Tuesday production meeting agenda from this week's PM check-ins and live data:\n\n${JSON.stringify(context, null, 2)}`
        }],
      });

      const text = response.content.map(b => b.text || '').join('');
      const clean = text.replace(/```json|```/g, '').trim();
      let agenda;
      try { agenda = JSON.parse(clean); } catch (parseErr) {
        console.error('[WEEKLY-ROLLUP] Failed to parse Claude response:', clean.substring(0, 300));
        return res.status(500).json({ error: 'AI returned invalid format' });
      }

      // 7. Store the rollup
      const checkinIds = checkins.map(c => c.id);
      const result = db.prepare(`
        INSERT INTO weekly_rollups (week_label, checkin_ids, agenda_json, summary, created_by)
        VALUES (?, ?, ?, ?, ?)
      `).run(
        agenda.week_label || 'Week of ' + new Date().toLocaleDateString(),
        JSON.stringify(checkinIds),
        JSON.stringify(agenda),
        agenda.executive_summary || '',
        req.user.display_name || req.user.username
      );

      console.log(`[WEEKLY-ROLLUP] Generated agenda with ${(agenda.tier_1_needs_decision || []).length} Tier 1, ${(agenda.tier_2_coordination || []).length} Tier 2, ${(agenda.tier_3_status_awareness || []).length} Tier 3 items from ${checkins.length} check-ins`);

      res.json({
        id: result.lastInsertRowid,
        agenda,
        checkins_used: checkins.length,
        jobs_with_financials: Object.keys(jobFinancials).length,
      });
    } catch (e) {
      console.error('[WEEKLY-ROLLUP] generate error:', e.message);
      res.status(500).json({ error: 'Rollup generation failed: ' + e.message });
    }
  });

  // ── Get latest rollup ──
  router.get('/api/weekly-rollup/latest', requireAuth, (req, res) => {
    try {
      const rollup = db.prepare('SELECT * FROM weekly_rollups ORDER BY generated_at DESC LIMIT 1').get();
      if (!rollup) return res.json(null);
      rollup.agenda_json = JSON.parse(rollup.agenda_json || '{}');
      rollup.checkin_ids = JSON.parse(rollup.checkin_ids || '[]');
      res.json(rollup);
    } catch (e) {
      res.status(500).json({ error: safeError(e, 'Failed to load rollup') });
    }
  });

  // ── List rollups ──
  router.get('/api/weekly-rollup/list', requireAuth, (req, res) => {
    try {
      const rollups = db.prepare('SELECT id, week_label, summary, generated_at, created_by FROM weekly_rollups ORDER BY generated_at DESC LIMIT 20').all();
      res.json(rollups);
    } catch (e) {
      res.status(500).json({ error: safeError(e, 'Failed to list rollups') });
    }
  });

  return router;
};
