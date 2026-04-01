const express = require('express');
const router = express.Router();

// Historical annual data for YoY trending
const ANNUAL_HISTORY = {
  2022: { revenue: 12964105, gm_pct: 24.4, net_pct: 2.4, net_income: 312411 },
  2023: { revenue: 14208331, gm_pct: 29.0, net_pct: 6.9, net_income: 979608 },
  2024: { revenue: 17596378, gm_pct: 29.1, net_pct: 9.9, net_income: 1749608 },
  2025: { revenue: 20058823, gm_pct: 23.6, net_pct: 4.5, net_income: 911940, ar: 4305834 },
};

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
      let arDays = 0;

      if (plexxis) {
        // Fetch all Plexxis data in parallel (including GL for real margin data)
        let allCostProjections = [], allContracts = [], allBillingDetails = [], allARInvoices = [];
        let glBalanceRows = [];

        const now = new Date();
        const currentMonth = now.getMonth() + 1;
        const currentYear = now.getFullYear();

        const fetches = await Promise.allSettled([
          plexxis.getActiveCostProjections ? plexxis.getActiveCostProjections() : plexxis.getAllCostProjections(),
          plexxis.getAllContracts(),
          plexxis.getAllProgressBillingDetails(),
          plexxis.getOpenARInvoices ? plexxis.getOpenARInvoices() : plexxis.getARInvoices(),
          currentYear >= 2026 ? plexxis.getGLBalanceByFiscalYear(currentYear) : Promise.resolve([]),
        ]);

        if (fetches[0].status === 'fulfilled') allCostProjections = fetches[0].value || [];
        else warnings.push('Cost projections unavailable');

        if (fetches[1].status === 'fulfilled') allContracts = fetches[1].value || [];
        else warnings.push('Contracts unavailable');

        if (fetches[2].status === 'fulfilled') allBillingDetails = fetches[2].value || [];
        else warnings.push('Billing details unavailable');

        if (fetches[3].status === 'fulfilled') allARInvoices = fetches[3].value || [];
        else warnings.push('AR invoices unavailable');

        if (fetches[4].status === 'fulfilled') glBalanceRows = fetches[4].value || [];
        else if (currentYear >= 2026) warnings.push('GL balance data unavailable');

        console.log('[CEO] Plexxis data: ' + allCostProjections.length + ' cost projections, ' +
          allContracts.length + ' contracts, ' + allBillingDetails.length + ' billing details, ' +
          allARInvoices.length + ' AR invoices, ' + glBalanceRows.length + ' GL rows' +
          (warnings.length > 0 ? ' (' + warnings.join(', ') + ')' : ''));

        // ── Contract Value: from cost_projections (most reliable) + contracts sum fallback ──
        // Only count jobs with active status
        const projByJob = {};
        for (const p of allCostProjections) {
          if (!p.job_number) continue;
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
        // Only include jobs that appear in projByJob (active filter applied)
        for (const jn of Object.keys(projByJob)) {
          const proj = projByJob[jn];
          const projContract = proj ? (proj.original_contract || 0) : 0;
          const sumContract = contractSumByJob[jn] || 0;
          const bestContract = Math.max(projContract, sumContract);
          totalContractValue += bestContract;
          totalCostToDate += proj.budget_cost || 0;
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

        // ── AR Outstanding: from AR invoices — sum outstanding_amount (balance due) ──
        for (const inv of allARInvoices) {
          const balance = inv.outstanding_amount != null ? inv.outstanding_amount : ((inv.invoice_amount || 0) - (inv.amount_paid || 0));
          if (balance > 0) arOutstanding += balance;
        }

        // Calculate AR days
        if (monthlyBilling > 0) {
          arDays = Math.round(arOutstanding / monthlyBilling * 30);
        }

        // ── Margin Trend: use GL balance data for real monthly margins (2026+) ──
        if (glBalanceRows.length > 0) {
          // Group GL rows by period to get real monthly P&L
          const byPeriod = {};
          for (const r of glBalanceRows) {
            const period = parseInt(r.fiscal_period);
            if (period < 1 || period > 12 || period === 13) continue;
            if (!byPeriod[period]) byPeriod[period] = { revenue: 0, cogs: 0 };
            const amt = r.period_debit_balance_c != null ? r.period_debit_balance_c : (r.period_debit_balance || 0);
            const atype = (r.account_type || '').toLowerCase();
            if (atype === 'income') byPeriod[period].revenue += Math.abs(amt);
            else if (atype === 'cost of goods sold') byPeriod[period].cogs += amt;
          }
          marginTrend = [];
          const periods = Object.keys(byPeriod).map(Number).sort(function (a, b) { return a - b; });
          for (const p of periods) {
            const rev = byPeriod[p].revenue;
            const cost = byPeriod[p].cogs;
            if (Math.round(rev) === 0 && Math.round(cost) === 0) continue; // Skip empty months
            const gp = rev - cost;
            const mpct = rev > 0 ? Math.round(gp / rev * 1000) / 10 : 0;
            marginTrend.push({
              month: p, year: currentYear,
              billable: Math.round(rev), cost: Math.round(cost),
              margin: Math.round(gp), margin_pct: mpct,
            });
          }
        } else {
          // Fallback: use 2025 historical data for trend context
          const h = ANNUAL_HISTORY[2025];
          marginTrend = [{ month: 12, year: 2025, billable: Math.round(h.revenue / 12), cost: Math.round(h.revenue * (1 - h.gm_pct / 100) / 12), margin: Math.round(h.revenue * h.gm_pct / 100 / 12), margin_pct: h.gm_pct }];
        }

      } else {
        // Fallback to local data if Plexxis is not configured
        const contractSum = stmts.getActiveContractSum.get();
        totalContractValue = contractSum ? contractSum.total : 0;
        activeJobCount = activeCount ? activeCount.count : 0;
        pendingJobCount = pendingCount ? pendingCount.count : 0;
        warnings.push('Plexxis not configured — using local data');
      }

      const activeBacklog = totalContractValue - totalBilledToDate;

      // ── YoY Trending: compare current pace to last year ──
      const prevYear = ANNUAL_HISTORY[2025] || {};
      const now = new Date();
      const currentMonth = now.getMonth() + 1;
      // Annualized pace from monthly billing
      const SEASONALITY = [6.58, 7.19, 8.17, 8.53, 8.16, 9.33, 9.47, 8.42, 10.16, 8.94, 8.16, 6.90];
      const share = (SEASONALITY[currentMonth - 1] || 8) / 100;
      const annualizedRevenue = monthlyBilling > 0 ? Math.round(monthlyBilling / share) : 0;
      const revenueVsLastYear = prevYear.revenue > 0 ? Math.round((annualizedRevenue - prevYear.revenue) / prevYear.revenue * 100) : 0;
      // Latest margin from trend
      const latestMargin = marginTrend.length > 0 ? marginTrend[marginTrend.length - 1].margin_pct : 0;
      const marginVsLastYear = prevYear.gm_pct > 0 ? Math.round((latestMargin - prevYear.gm_pct) * 10) / 10 : 0;
      const arVsLastYear = prevYear.ar > 0 ? Math.round((arOutstanding - prevYear.ar) / prevYear.ar * 100) : 0;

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
          // Trending indicators
          annualized_revenue: annualizedRevenue,
          revenue_vs_last_year_pct: revenueVsLastYear,
          latest_gm_pct: latestMargin,
          margin_vs_last_year_pts: marginVsLastYear,
          ar_days: arDays,
          ar_vs_last_year_pct: arVsLastYear,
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

  // ── CEO: Billings vs Cost — per-job with monthly columns (Last 3 months) ──
  // Matches the spreadsheet report: grouped by PM, monthly Billing/Cost/Diff columns
  router.get('/api/ceo/billings-vs-cost', requireAuth, async (req, res) => {
    if (!['admin', 'office'].includes(req.user.role)) return res.status(403).json({ error: 'Admin access required' });

    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis integration not configured' });

    const includeCommitted = req.query.committed === 'true';

    try {
      // Determine last 3 months (e.g. for April 2026 → Jan, Feb, Mar)
      const now = new Date();
      const months = [];
      for (let i = 3; i >= 1; i--) {
        const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
        const key = d.toISOString().substring(0, 7); // "2026-01"
        const label = d.toLocaleString('en-US', { month: 'long' });
        months.push({ key, label });
      }

      // Fetch all data in parallel
      const [activeJobs, allContracts, allBillingDetails, allBVA, allCostBalances, arInvResult, arPBResult] = await Promise.all([
        plexxis.getActiveJobs(),
        plexxis.getAllContracts(),
        plexxis.getAllProgressBillingDetails(),
        plexxis.getAllBudgetVsActual(),
        plexxis.getAllCostBalances(),
        plexxis.getARInvoices().catch(e => { console.warn('[BVC] getARInvoices failed:', e.message); return []; }),
        plexxis.getARProgressBillings().catch(e => { console.warn('[BVC] getARProgressBillings failed:', e.message); return []; }),
      ]);

      // Log what we got for debugging
      console.log('[BVC] AR invoices:', arInvResult.length, 'records',
        arInvResult.length > 0 ? 'fields: ' + Object.keys(arInvResult[0]).join(', ') : '(empty)');
      console.log('[BVC] AR progress billings:', arPBResult.length, 'records',
        arPBResult.length > 0 ? 'fields: ' + Object.keys(arPBResult[0]).join(', ') : '(empty)');
      if (arInvResult.length > 0) console.log('[BVC] AR invoice sample:', JSON.stringify(arInvResult[0]));
      if (arPBResult.length > 0) console.log('[BVC] AR PB sample:', JSON.stringify(arPBResult[0]));

      // Build active job set — ONLY these jobs appear in the report
      const activeJobMap = {};
      for (const j of activeJobs) {
        if (j.job_number) activeJobMap[j.job_number] = j;
      }

      // ── Contract value by job (committed_amount = Revised Contract) ──
      const contractByJob = {};
      for (const c of allContracts) {
        const jn = c.job_number;
        if (!jn || !activeJobMap[jn]) continue;
        contractByJob[jn] = (contractByJob[jn] || 0) + (c.committed_amount || 0);
      }

      // ── Billed-to-date by job (deduped to latest revision) ──
      const billedByJob = {};
      for (const d of allBillingDetails) {
        if (d.pb_detail_id !== d.latest_rev_pb_detail_id) continue;
        const jn = d.job_number;
        if (!jn || !activeJobMap[jn]) continue;
        billedByJob[jn] = (billedByJob[jn] || 0) + ((d.total_subcontract || 0) - (d.outstanding_amount || 0));
      }

      // ── Posted Cost + Est Cost (BVA totals) ──
      // Posted Cost = always cost_actual_posted
      // Est Cost = cost_actual_posted when committed excluded, cost_actual_total when included
      const postedCostByJob = {};
      const estCostByJob = {};
      for (const row of allBVA) {
        const jn = row.job_number;
        if (!jn || !activeJobMap[jn]) continue;
        if (row.is_burden) continue;
        postedCostByJob[jn] = (postedCostByJob[jn] || 0) + (row.cost_actual_posted || 0);
        estCostByJob[jn] = (estCostByJob[jn] || 0) + (includeCommitted ? (row.cost_actual_total || 0) : (row.cost_actual_posted || 0));
      }

      // ── Monthly Cost from job_cost_balances (transaction_date bucketed) ──
      // Fields: transaction_date, job_number, cost_posted, cost_total, is_burden
      const monthKeys = new Set(months.map(m => m.key));
      const monthlyCostByJob = {}; // { jobNumber: { "2026-01": amount, ... } }
      for (const row of allCostBalances) {
        const jn = row.job_number;
        if (!jn || !activeJobMap[jn]) continue;
        if (row.is_burden) continue;
        const txDate = row.transaction_date || '';
        const monthKey = txDate.substring(0, 7);
        if (!monthKeys.has(monthKey)) continue;
        if (!monthlyCostByJob[jn]) monthlyCostByJob[jn] = {};
        const costVal = includeCommitted ? (row.cost_total || 0) : (row.cost_posted || 0);
        monthlyCostByJob[jn][monthKey] = (monthlyCostByJob[jn][monthKey] || 0) + costVal;
      }

      // ── Monthly Billing — try AR invoices first, fall back to AR progress billings ──
      const monthlyBillingByJob = {};

      // Try AR invoices (invoice_date + invoice_amount)
      const allARInvoices = arInvResult || [];
      for (const inv of allARInvoices) {
        const jn = inv.job_number;
        if (!jn || !activeJobMap[jn]) continue;
        // Try multiple date field names
        const invDate = inv.invoice_date || inv.date || inv.transaction_date || '';
        const monthKey = invDate.substring(0, 7);
        if (!monthKeys.has(monthKey)) continue;
        if (!monthlyBillingByJob[jn]) monthlyBillingByJob[jn] = {};
        monthlyBillingByJob[jn][monthKey] = (monthlyBillingByJob[jn][monthKey] || 0) + (inv.invoice_amount || inv.amount || 0);
      }

      // If AR invoices yielded nothing, try AR progress billings
      if (Object.keys(monthlyBillingByJob).length === 0 && arPBResult.length > 0) {
        console.log('[BVC] AR invoices empty, trying AR progress billings...');
        for (const pb of arPBResult) {
          const jn = pb.job_number;
          if (!jn || !activeJobMap[jn]) continue;
          const pbDate = pb.invoice_date || pb.thru_date || pb.date || '';
          const monthKey = pbDate.substring(0, 7);
          if (!monthKeys.has(monthKey)) continue;
          if (!monthlyBillingByJob[jn]) monthlyBillingByJob[jn] = {};
          monthlyBillingByJob[jn][monthKey] = (monthlyBillingByJob[jn][monthKey] || 0) + (pb.invoice_amount || pb.billed_amount || pb.amount || 0);
        }
      }

      const billingJobCount = Object.keys(monthlyBillingByJob).length;
      console.log('[BVC] Monthly billing populated for', billingJobCount, 'jobs');

      // ── Local jobs for fallback PM ──
      const localJobs = stmts.getAllJobsFlat.all();
      const localJobMap = {};
      for (const j of localJobs) {
        if (j.job_number) localJobMap[j.job_number] = j;
      }

      // ── Build rows ──
      const rows = [];
      for (const jn of Object.keys(activeJobMap)) {
        const pJob = activeJobMap[jn];
        const contract = contractByJob[jn] || 0;
        const billed = billedByJob[jn] || 0;
        const posted = postedCostByJob[jn] || 0;
        const est = estCostByJob[jn] || 0;
        if (contract === 0 && posted === 0) continue;

        // Monthly columns
        const jobMonths = {};
        for (const m of months) {
          const billing = (monthlyBillingByJob[jn] || {})[m.key] || 0;
          const cost = (monthlyCostByJob[jn] || {})[m.key] || 0;
          jobMonths[m.key] = {
            billing: Math.round(billing),
            cost: Math.round(cost),
            diff: Math.round(billing - cost),
          };
        }

        rows.push({
          job_number: jn,
          job_name: pJob.job_name || (localJobMap[jn] ? localJobMap[jn].name : jn),
          pm: pJob.project_manager || (localJobMap[jn] ? localJobMap[jn].pm : ''),
          revised_contract: Math.round(contract),
          billings_to_date: Math.round(billed),
          posted_cost: Math.round(posted),
          est_cost: Math.round(est),
          months: jobMonths,
        });
      }

      // ── Filter out zero-activity jobs ──
      const activeRows = rows.filter(function (r) {
        if (r.revised_contract !== 0 || r.billings_to_date !== 0 || r.posted_cost !== 0) return true;
        for (var i = 0; i < months.length; i++) {
          var mv = r.months[months[i].key] || {};
          if (mv.billing !== 0 || mv.cost !== 0) return true;
        }
        return false;
      });

      // ── Group by PM ──
      const pmGroups = {};
      for (const row of activeRows) {
        const pm = row.pm || 'Unassigned';
        if (!pmGroups[pm]) pmGroups[pm] = { pm_name: pm, jobs: [], totals: {} };
        pmGroups[pm].jobs.push(row);
      }

      // Sort jobs within each PM group by job_number
      const pmList = Object.values(pmGroups).sort((a, b) => a.pm_name.localeCompare(b.pm_name));
      for (const group of pmList) {
        group.jobs.sort((a, b) => a.job_number.localeCompare(b.job_number));
        // Compute PM totals
        let tContract = 0, tBilled = 0, tPosted = 0, tEst = 0;
        const tMonths = {};
        for (const m of months) tMonths[m.key] = { billing: 0, cost: 0, diff: 0 };
        for (const j of group.jobs) {
          tContract += j.revised_contract;
          tBilled += j.billings_to_date;
          tPosted += j.posted_cost;
          tEst += j.est_cost;
          for (const m of months) {
            tMonths[m.key].billing += j.months[m.key].billing;
            tMonths[m.key].cost += j.months[m.key].cost;
            tMonths[m.key].diff += j.months[m.key].diff;
          }
        }
        group.totals = {
          revised_contract: tContract,
          billings_to_date: tBilled,
          posted_cost: tPosted,
          est_cost: tEst,
          months: tMonths,
        };
      }

      // Grand totals
      let gContract = 0, gBilled = 0, gPosted = 0, gEst = 0;
      const gMonths = {};
      for (const m of months) gMonths[m.key] = { billing: 0, cost: 0, diff: 0 };
      for (const g of pmList) {
        gContract += g.totals.revised_contract;
        gBilled += g.totals.billings_to_date;
        gPosted += g.totals.posted_cost;
        gEst += g.totals.est_cost;
        for (const m of months) {
          gMonths[m.key].billing += g.totals.months[m.key].billing;
          gMonths[m.key].cost += g.totals.months[m.key].cost;
          gMonths[m.key].diff += g.totals.months[m.key].diff;
        }
      }

      res.json({
        report_name: 'Billings vs Cost (Last 3 months)',
        company: 'James River Exteriors',
        as_of: now.toISOString().substring(0, 10),
        committed_cost_excluded: !includeCommitted,
        months: months,
        pm_groups: pmList,
        grand_totals: {
          revised_contract: gContract,
          billings_to_date: gBilled,
          posted_cost: gPosted,
          est_cost: gEst,
          months: gMonths,
          job_count: activeRows.length,
        },
      });
    } catch (e) {
      console.error('[CEO] Billings vs Cost error:', e);
      res.status(500).json({ error: 'Failed to load billings vs cost data' });
    }
  });

  return router;
};
