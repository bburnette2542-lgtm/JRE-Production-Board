const express = require('express');
const router = express.Router();

module.exports = function ({ db, stmts, requireAuth, requireAdmin, getPlexxis }) {

  // ── CEO DASHBOARD — Aggregate metrics ──
  router.get('/api/ceo/dashboard', requireAuth, async (req, res) => {
    if (!['admin', 'office'].includes(req.user.role)) return res.status(403).json({ error: 'Admin access required' });

    try {
      const activeCount = stmts.getActiveJobCount.get();
      const pendingCount = stmts.getPendingJobCount.get();
      const plexxis = getPlexxis();

      // ═══ SECTION 1: FINANCIAL BIG NUMBERS — All from Plexxis ═══
      let totalContractValue = 0, totalBilledToDate = 0, totalCostToDate = 0;
      let arOutstanding = 0, monthlyBilling = 0;
      let activeJobCount = 0, pendingJobCount = 0;
      let marginTrend = [];
      const warnings = [];

      if (plexxis) {
        // Fetch all Plexxis data in parallel
        let allCostProjections = [], allContracts = [], allBillingDetails = [], allARInvoices = [];

        const fetches = await Promise.allSettled([
          plexxis.getAllCostProjections(),
          plexxis.getAllContracts(),
          plexxis.getAllProgressBillingDetails(),
          plexxis.getARInvoices(),
        ]);

        if (fetches[0].status === 'fulfilled') allCostProjections = fetches[0].value || [];
        else warnings.push('Cost projections unavailable');

        if (fetches[1].status === 'fulfilled') allContracts = fetches[1].value || [];
        else warnings.push('Contracts unavailable');

        if (fetches[2].status === 'fulfilled') allBillingDetails = fetches[2].value || [];
        else warnings.push('Billing details unavailable');

        if (fetches[3].status === 'fulfilled') allARInvoices = fetches[3].value || [];
        else warnings.push('AR invoices unavailable');

        console.log('[CEO] Plexxis data: ' + allCostProjections.length + ' cost projections, ' +
          allContracts.length + ' contracts, ' + allBillingDetails.length + ' billing details, ' +
          allARInvoices.length + ' AR invoices' + (warnings.length > 0 ? ' (' + warnings.join(', ') + ')' : ''));

        // ── Contract Value: from cost_projections (most reliable) + contracts sum fallback ──
        // Deduplicate by job_number — take the best contract value per job
        const projByJob = {};
        for (const p of allCostProjections) {
          if (!p.job_number) continue;
          // Only count active jobs
          const status = (p.job_active_status || '').toString().toLowerCase();
          if (status === 'inactive' || status === 'closed') continue;
          if (!projByJob[p.job_number] || (p.original_contract || 0) > (projByJob[p.job_number].original_contract || 0)) {
            projByJob[p.job_number] = p;
          }
        }

        // Also build contract sums (for stone jobs where sum of lots > single projection)
        const contractSumByJob = {};
        for (const c of allContracts) {
          const jn = c.job_number;
          if (!jn) continue;
          contractSumByJob[jn] = (contractSumByJob[jn] || 0) + (c.committed_amount || c.approved_amount || 0);
        }

        // Per-job: take MAX of projection.original_contract vs contract sum
        const jobNumbers = new Set([...Object.keys(projByJob), ...Object.keys(contractSumByJob)]);
        for (const jn of jobNumbers) {
          const proj = projByJob[jn];
          const projContract = proj ? (proj.original_contract || 0) : 0;
          const sumContract = contractSumByJob[jn] || 0;
          totalContractValue += Math.max(projContract, sumContract);
        }

        // Count active vs pending from Plexxis
        for (const jn of Object.keys(projByJob)) {
          const p = projByJob[jn];
          const status = (p.job_active_status || '').toString().toLowerCase();
          if (status === 'active') activeJobCount++;
          else pendingJobCount++;
        }

        // ── Billed-to-Date: from progress billing details (deduped to latest revision) ──
        const billedByJob = {};
        const currentMonthBillingByJob = {};
        const now = new Date();
        const currentMonth = now.getMonth() + 1;
        const currentYear = now.getFullYear();

        for (const d of allBillingDetails) {
          // Dedup: only latest revision
          if (d.pb_detail_id !== d.latest_rev_pb_detail_id) continue;
          const jn = d.job_number;
          if (!jn) continue;

          const billed = (d.total_subcontract || 0) - (d.outstanding_amount || 0);
          billedByJob[jn] = (billedByJob[jn] || 0) + billed;

          // Current month billing from invoice amounts
          const invoiceAmt = d.invoice_amount || 0;
          if (invoiceAmt > 0) {
            currentMonthBillingByJob[jn] = (currentMonthBillingByJob[jn] || 0) + invoiceAmt;
          }
        }

        for (const jn of Object.keys(billedByJob)) {
          totalBilledToDate += billedByJob[jn];
        }

        // Monthly billing = sum of all current invoice amounts
        for (const jn of Object.keys(currentMonthBillingByJob)) {
          monthlyBilling += currentMonthBillingByJob[jn];
        }

        // ── AR Outstanding: from AR invoices (full dataset, not sampled) ──
        for (const inv of allARInvoices) {
          const balance = (inv.invoice_amount || 0) - (inv.amount_paid || 0);
          if (balance > 0) arOutstanding += balance;
        }

        // ── Margin Trend from cost projections (budget_cost vs original_contract per job) ──
        // Group by recent activity — use cost projection data to derive margin
        let totalBudgetCost = 0;
        for (const jn of Object.keys(projByJob)) {
          const p = projByJob[jn];
          totalBudgetCost += p.budget_cost || 0;
        }
        const totalContract = totalContractValue;
        const overallMarginPct = totalContract > 0 ? Math.round((totalContract - totalBudgetCost) / totalContract * 100) : 0;
        marginTrend = [{
          month: currentMonth, year: currentYear,
          billable: Math.round(monthlyBilling),
          cost: Math.round(totalBudgetCost / 12), // Approximate monthly
          margin: Math.round(monthlyBilling - totalBudgetCost / 12),
          margin_pct: overallMarginPct,
        }];

      } else {
        // Fallback to local data if Plexxis is not configured
        const contractSum = stmts.getActiveContractSum.get();
        totalContractValue = contractSum ? contractSum.total : 0;
        activeJobCount = activeCount ? activeCount.count : 0;
        pendingJobCount = pendingCount ? pendingCount.count : 0;
        warnings.push('Plexxis not configured — using local data');
      }

      const activeBacklog = totalContractValue - totalBilledToDate;

      // ═══ SECTION 2: BID PIPELINE (local — bids are tracked in the board) ═══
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

      // ═══ SECTION 3: OPERATIONS PULSE (local) ═══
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

      // ═══ SECTION 4: FINANCIAL DETAIL ═══
      const pendingCO = stmts.getPendingCOTotal.get();

      res.json({
        financial: {
          total_active_contract_value: Math.round(totalContractValue),
          total_ar_outstanding: Math.round(arOutstanding),
          active_backlog: Math.round(activeBacklog),
          total_billed_to_date: Math.round(totalBilledToDate),
          total_cost_to_date: Math.round(totalCostToDate),
          stone_pipeline_value: (function() { try { var nh = stmts.getAllNeighborhoods ? stmts.getAllNeighborhoods.all() : []; return Math.round(nh.reduce(function(s,n) { return s + (n.total_planned_lots || 0) * (n.avg_lot_value || 0); }, 0)); } catch(e) { return 0; } })(),
          monthly_revenue: Math.round(monthlyBilling),
          active_jobs: activeJobCount || (activeCount ? activeCount.count : 0),
          pending_jobs: pendingJobCount || (pendingCount ? pendingCount.count : 0),
          data_source: plexxis ? 'plexxis' : 'local',
          warnings: warnings,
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
