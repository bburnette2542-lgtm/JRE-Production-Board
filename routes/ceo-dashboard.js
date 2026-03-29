const express = require('express');
const router = express.Router();

module.exports = function ({ db, stmts, requireAuth, requireAdmin, getPlexxis }) {

  // ── CEO DASHBOARD — Aggregate metrics ──
  router.get('/api/ceo/dashboard', requireAuth, async (req, res) => {
    if (!['admin', 'office'].includes(req.user.role)) return res.status(403).json({ error: 'Admin access required' });

    try {
      // ═══ SECTION 1: FINANCIAL BIG NUMBERS (local + Plexxis) ═══
      const activeCount = stmts.getActiveJobCount.get();
      const pendingCount = stmts.getPendingJobCount.get();
      const contractSum = stmts.getActiveContractSum.get();
      const latestCycles = stmts.getLatest3BillingCycles.all();
      const monthlyRevenue = latestCycles.length > 0 ? latestCycles[0].total_billable : 0;

      // Try Plexxis AR data
      let arOutstanding = 0;
      const plexxis = getPlexxis();
      if (plexxis) {
        try {
          const activeJobs = db.prepare("SELECT job_number FROM jobs WHERE status IN ('active','pending') AND job_number IS NOT NULL AND parent_id IS NULL").all();
          let arTotal = 0;
          // Sample up to 10 jobs for AR estimate (avoid hammering API)
          const sample = activeJobs.slice(0, 10);
          for (const j of sample) {
            try {
              const invoices = await plexxis.getARInvoices(j.job_number);
              if (Array.isArray(invoices)) {
                for (const inv of invoices) {
                  const balance = (inv.invoice_amount || 0) - (inv.amount_paid || 0);
                  if (balance > 0) arTotal += balance;
                }
              }
            } catch (e) { /* skip job */ }
          }
          // Extrapolate if we only sampled
          if (sample.length > 0 && activeJobs.length > sample.length) {
            arTotal = arTotal * (activeJobs.length / sample.length);
          }
          arOutstanding = arTotal;
        } catch (e) {
          console.warn('[CEO] AR fetch failed:', e.message);
        }
      }

      // ═══ SECTION 2: BID PIPELINE ═══
      const bidsWon = stmts.getBidsWonThisMonth.get();
      const bidsPending = stmts.getBidsPending.get();
      const bidsDecided = stmts.getBidsDecidedLast90.all();
      const avgBidSize = stmts.getAvgBidSize.get();

      let winCount = 0, lossCount = 0;
      for (const r of bidsDecided) {
        if (r.result === 'Win') winCount = r.count;
        if (r.result === 'Loss') lossCount = r.count;
      }
      const winRate = (winCount + lossCount) > 0 ? Math.round((winCount / (winCount + lossCount)) * 100) : 0;

      // ═══ SECTION 3: OPERATIONS PULSE ═══
      const matCounts = stmts.getMaterialStatusCounts.all();
      const materialPipeline = {};
      for (const m of matCounts) materialPipeline[m.material_status] = m.count;

      const billingQueueRow = stmts.getPendingBillingCount.get('pending');
      const overdueJobs = stmts.getOverdueJobs.all();
      const upcomingMobs = stmts.getUpcomingMobilizations.all();
      const fleetGrade = stmts.getFleetGradeAvg.get();
      const worst3 = stmts.getWorst3Jobs.all();

      const gradeLetter = !fleetGrade || !fleetGrade.avg_score ? 'N/A' :
        fleetGrade.avg_score >= 90 ? 'A' :
        fleetGrade.avg_score >= 80 ? 'B' :
        fleetGrade.avg_score >= 70 ? 'C' :
        fleetGrade.avg_score >= 60 ? 'D' : 'F';

      // ═══ SECTION 4: AR/AP AGING ═══
      const pendingCO = stmts.getPendingCOTotal.get();
      const marginTrend = latestCycles.map(c => ({
        month: c.cycle_month, year: c.cycle_year,
        billable: c.total_billable, cost: c.total_cost, margin: c.total_margin,
        margin_pct: c.total_billable > 0 ? Math.round((c.total_margin / c.total_billable) * 100) : 0,
      }));

      res.json({
        financial: {
          total_active_contract_value: contractSum ? contractSum.total : 0,
          total_ar_outstanding: Math.round(arOutstanding),
          active_backlog: contractSum ? contractSum.total : 0,
          stone_pipeline_value: (function() { try { var nh = stmts.getAllNeighborhoods ? stmts.getAllNeighborhoods.all() : []; return Math.round(nh.reduce(function(s,n) { return s + (n.total_planned_lots || 0) * (n.avg_lot_value || 0); }, 0)); } catch(e) { return 0; } })(),
          monthly_revenue: monthlyRevenue || 0,
          active_jobs: activeCount ? activeCount.count : 0,
          pending_jobs: pendingCount ? pendingCount.count : 0,
        },
        bids: {
          won_this_month: { count: bidsWon ? bidsWon.count : 0, value: bidsWon ? bidsWon.value : 0 },
          pending: { count: bidsPending ? bidsPending.count : 0, value: bidsPending ? bidsPending.value : 0 },
          win_rate_pct: winRate,
          avg_bid_size: avgBidSize ? Math.round(avgBidSize.avg_size || 0) : 0,
        },
        operations: {
          material_pipeline: materialPipeline,
          billing_queue_pending: billingQueueRow ? billingQueueRow.count : 0,
          overdue_jobs: overdueJobs,
          upcoming_mobilizations: upcomingMobs,
          fleet_grade: { avg_score: fleetGrade ? Math.round(fleetGrade.avg_score || 0) : 0, letter: gradeLetter },
          worst_3: worst3,
        },
        aging: {
          margin_trend: marginTrend,
          co_exposure: pendingCO ? pendingCO.total : 0,
        },
      });
    } catch (e) {
      console.error('[CEO] Dashboard error:', e);
      res.status(500).json({ error: 'Failed to load dashboard' });
    }
  });

  return router;
};
