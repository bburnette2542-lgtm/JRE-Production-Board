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
      let cashOnHand = 0, glARBalance = 0, glAPBalance = 0;
      let ytdRevenue = 0, ytdCogs = 0, ytd4001 = 0, completed4001 = 0;
      let bsActual = {}, bsProjected = {};
      const now = new Date();
      const currentMonth = now.getMonth() + 1;
      const currentYear = now.getFullYear();

      if (plexxis) {
        // Fetch all Plexxis data in parallel (including GL for real margin data)
        let allCostProjections = [], allContracts = [], allBillingDetails = [], allARInvoices = [];
        let glBalanceRows = [];

        const fetches = await Promise.allSettled([
          plexxis.getActiveCostProjections ? plexxis.getActiveCostProjections() : plexxis.getAllCostProjections(),
          plexxis.getAllContracts(),
          plexxis.getAllProgressBillingDetails(),
          plexxis.getOpenARInvoices ? plexxis.getOpenARInvoices() : plexxis.getARInvoices(),
          currentYear >= 2026 ? plexxis.getGLBalanceByFiscalYear(currentYear) : Promise.resolve([]),
          plexxis.getActiveJobs(),
          plexxis.getARInvoices(),
          plexxis.getAllBudgetVsActual(),
          currentYear >= 2026 && plexxis.getGLBalanceSheet ? plexxis.getGLBalanceSheet(currentYear) : Promise.resolve([]),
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

        const allActiveJobs = fetches[5] && fetches[5].status === 'fulfilled' ? fetches[5].value || [] : [];
        const allARInvoicesAll = fetches[6] && fetches[6].status === 'fulfilled' ? fetches[6].value || [] : [];
        const allBVARows = fetches[7] && fetches[7].status === 'fulfilled' ? fetches[7].value || [] : [];
        const bsData = fetches[8] && fetches[8].status === 'fulfilled' ? fetches[8].value || {} : {};

        // ── Balance Sheet: actual (last month) + projected (current month) ──
        bsActual = bsData.actual || {};
        bsProjected = bsData.projected || {};
        cashOnHand = bsActual.cash || 0;
        glARBalance = bsActual.ar || 0;
        glAPBalance = bsActual.ap || 0;

        console.log('[CEO] Plexxis data: ' + allCostProjections.length + ' cost projections, ' +
          allContracts.length + ' contracts, ' + allBillingDetails.length + ' billing details, ' +
          allARInvoices.length + ' AR invoices, ' + glBalanceRows.length + ' GL rows, ' + allActiveJobs.length + ' active jobs, ' +
          'BS: Cash $' + Math.round(cashOnHand/1000) + 'K AR $' + Math.round(glARBalance/1000) + 'K AP $' + Math.round(glAPBalance/1000) + 'K' +
          (warnings.length > 0 ? ' (' + warnings.join(', ') + ')' : ''));

        // ── Contract Value: from contracts sum keyed to active jobs ──
        // cost_projections is not used at JRE — always 0 records. Use getActiveJobs()
        // + sum of committed_amount from contracts instead (same approach as BVC route).
        const activeJobSet = new Set(allActiveJobs.map(j => j.job_number).filter(Boolean));
        const contractSumByJob = {};
        for (const c of allContracts) {
          const jn = c.job_number;
          if (!jn) continue;
          contractSumByJob[jn] = (contractSumByJob[jn] || 0) + (c.committed_amount || c.approved_amount || 0);
        }
        for (const jn of activeJobSet) {
          totalContractValue += contractSumByJob[jn] || 0;
        }
        activeJobCount = allActiveJobs.filter(j => (j.job_status || '').toLowerCase().includes('progress')).length;
        pendingJobCount = allActiveJobs.filter(j => (j.job_status || '').toLowerCase().includes('billing')).length;

        // ── Billed-to-Date: from AR invoices filtered to active jobs ──
        // AR invoices handle all job types (commercial + residential Track C)
        // Filter to activeJobSet so we only count currently active jobs
        const billedByJob = {};
        for (const inv of allARInvoicesAll) {
          const jn = inv.main_job_number;
          if (!jn || !activeJobSet.has(jn)) continue;
          billedByJob[jn] = (billedByJob[jn] || 0) + (inv.full_sales || 0);
        }
        for (const jn of Object.keys(billedByJob)) {
          totalBilledToDate += billedByJob[jn];
        }

        // ── Total Cost to Date: from BVA actual posted costs (active jobs only) ──
        for (const row of allBVARows) {
          if (!row.job_number || !activeJobSet.has(row.job_number)) continue;
          if (row.is_burden) continue;
          totalCostToDate += (row.cost_actual_posted || 0);
        }

        // ── Current month billing: from progress billing invoice_amount ──
        const currentMonthBillingByJob = {};
        for (const d of allBillingDetails) {
          if (d.pb_detail_id !== d.latest_rev_pb_detail_id) continue;
          const jn = d.job_number;
          if (!jn) continue;
          const invoiceAmt = d.invoice_amount || 0;
          if (invoiceAmt > 0) {
            currentMonthBillingByJob[jn] = (currentMonthBillingByJob[jn] || 0) + invoiceAmt;
          }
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
          // Exclude account 4001 (Over/Under Billings) from current partial month only.
          // 4001 is Brian's month-end WIP adjustment — stale intra-month but valid for completed months.
          // Revenue = 4000 + 4005 + 4001 (completed months only).
          const byPeriod = {};
          for (const r of glBalanceRows) {
            const period = parseInt(r.fiscal_period);
            if (period < 1 || period > 12 || period === 13) continue;
            if (!byPeriod[period]) byPeriod[period] = { revenue: 0, cogs: 0 };
            const amt = r.period_debit_balance_c != null ? r.period_debit_balance_c : (r.period_debit_balance || 0);
            const atype = (r.account_type || '').toLowerCase();
            const acct = (r.account_number || '').toString();
            if (atype === 'income') {
              // 4001 Over/Under Billings: include for completed months, exclude for current
              if (acct === '4001') {
                var amt4001 = Math.abs(amt);
                ytd4001 += amt4001;
                if (period < currentMonth) {
                  completed4001 += amt4001;
                  // Include in period revenue so per-month margin matches P&L
                  byPeriod[period].revenue += amt4001;
                }
                continue;
              }
              byPeriod[period].revenue += Math.abs(amt);
            }
            else if (atype === 'cost of goods sold') byPeriod[period].cogs += amt;
          }
          marginTrend = [];
          const periods = Object.keys(byPeriod).map(Number).sort(function (a, b) { return a - b; });
          // YTD totals: include ALL periods (even current partial month)
          for (const p of periods) {
            ytdRevenue += byPeriod[p].revenue;
            ytdCogs += byPeriod[p].cogs;
          }
          // Margin trend: skip current partial month for chart accuracy
          for (const p of periods) {
            const rev = byPeriod[p].revenue;
            const cost = byPeriod[p].cogs;
            if (Math.round(rev) === 0 && Math.round(cost) === 0) continue;
            // Skip current partial month — early in month has revenue but minimal COGS
            // giving fake high margins. Use completed months only.
            if (p === currentMonth && now.getDate() <= 20) continue;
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
      // Annualized pace from monthly billing
      const SEASONALITY = [6.58, 7.19, 8.17, 8.53, 8.16, 9.33, 9.47, 8.42, 10.16, 8.94, 8.16, 6.90];
      const share = (SEASONALITY[currentMonth - 1] || 8) / 100;
      const annualizedRevenue = monthlyBilling > 0 ? Math.round(monthlyBilling / share) : 0;
      const revenueVsLastYear = prevYear.revenue > 0 ? Math.round((annualizedRevenue - prevYear.revenue) / prevYear.revenue * 100) : 0;
      // Latest margin from trend
      // Gross margin: use YTD average across all periods (not just latest period)
      // Latest period alone is unreliable — early in a month has revenue but minimal COGS
      const latestMargin = (function() {
        // Live YTD margin — 4001 excluded, includes current partial month
        if (ytdRevenue > 0) return Math.round((ytdRevenue - ytdCogs) / ytdRevenue * 1000) / 10;
        if (marginTrend.length === 0) return 0;
        var ytdRev = 0, ytdCost = 0;
        for (var mi = 0; mi < marginTrend.length; mi++) {
          ytdRev += marginTrend[mi].billable;
          ytdCost += marginTrend[mi].cost;
        }
        return ytdRev > 0 ? Math.round((ytdRev - ytdCost) / ytdRev * 1000) / 10 : 0;
      })();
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

      // Bid log grouped by division → result totals
      const bidsByDivRows = stmts.getBidsByDivision.all();
      const bidsByDivision = {};
      for (const row of bidsByDivRows) {
        if (!bidsByDivision[row.division]) bidsByDivision[row.division] = { division: row.division, won: 0, won_value: 0, pending: 0, pending_value: 0, loss: 0, loss_value: 0, no_bid: 0, no_bid_value: 0, total: 0, total_value: 0 };
        const d = bidsByDivision[row.division];
        const r = (row.result || '').toLowerCase();
        if (r === 'win') { d.won = row.count; d.won_value = Math.round(row.total_value); }
        else if (r === 'pending') { d.pending = row.count; d.pending_value = Math.round(row.total_value); }
        else if (r === 'loss') { d.loss = row.count; d.loss_value = Math.round(row.total_value); }
        else if (r === 'no-bid' || r === 'no bid') { d.no_bid = row.count; d.no_bid_value = Math.round(row.total_value); }
        d.total += row.count;
        d.total_value += Math.round(row.total_value);
      }
      // Compute win rate per division
      const bidsByDivArray = Object.values(bidsByDivision).map(function(d) {
        var decided = d.won + d.loss;
        d.win_rate = decided > 0 ? Math.round(d.won / decided * 100) : null;
        return d;
      }).sort(function(a, b) { return b.total_value - a.total_value; });

      // ═══ SECTION 3: OPERATIONS PULSE (local) ═══
      const matCounts = stmts.getMaterialStatusCounts.all();
      const materialPipeline = {};
      for (const m of matCounts) materialPipeline[m.material_status] = m.count;

      const billingQueueRow = stmts.getPendingBillingCount.get('pending');
      const overdueJobs = stmts.getOverdueJobs.all();
      const upcomingMobs = stmts.getUpcomingMobilizations.all();
      const stalePOs = stmts.getStalePOs.all();
      const stalePOValue = stalePOs.reduce(function(s, p) { return s + (p.total || 0); }, 0);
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
          // Balance Sheet: actual (last completed month) + projected (current month)
          bs_actual: {
            cash: Math.round(bsActual.cash || 0),
            ar: Math.round(bsActual.ar || 0),
            ap: Math.round(bsActual.ap || 0),
            label: bsActual.label || '',
          },
          bs_projected: {
            cash: Math.round(bsProjected.cash || 0),
            ar: Math.round(bsProjected.ar || 0),
            ap: Math.round(bsProjected.ap || 0),
            label: bsProjected.label || '',
          },
          // Legacy fields (keep for backward compat)
          cash_on_hand: Math.round(bsActual.cash || 0),
          gl_ar_balance: Math.round(bsActual.ar || 0),
          gl_ap_balance: Math.round(bsActual.ap || 0),
          // P&L Actual (completed months, 4001 now included in per-month billable)
          pl_actual: (function(){
            var rev=marginTrend.reduce(function(s,m){return s+m.billable},0);
            var cost=marginTrend.reduce(function(s,m){return s+m.cost},0);
            var gp=rev-cost;
            var monthNames=['','Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
            return {
              revenue:Math.round(rev),cogs:Math.round(cost),gross_profit:Math.round(gp),
              gm_pct:rev>0?Math.round(gp/rev*1000)/10:0,
              label:monthNames[currentMonth>1?currentMonth-1:12]+' '+currentYear+' (Actual)'
            };
          })(),
          // P&L Live (through today, 4001 tracked separately for toggle)
          pl_live: {
            revenue: Math.round(ytdRevenue),
            cogs: Math.round(ytdCogs),
            gross_profit: Math.round(ytdRevenue - ytdCogs),
            gm_pct: ytdRevenue > 0 ? Math.round((ytdRevenue - ytdCogs) / ytdRevenue * 1000) / 10 : 0,
            ytd_4001: Math.round(ytd4001),
            label: 'Live (excl. 4001)',
          },
          // Legacy fields
          ytd_revenue: Math.round(ytdRevenue),
          ytd_cogs: Math.round(ytdCogs),
          ytd_gross_profit: Math.round(ytdRevenue - ytdCogs),
          ytd_4001: Math.round(ytd4001),
        },
        bids: {
          won_this_month: { count: bidsWon ? bidsWon.count : 0, value: bidsWon ? bidsWon.value : 0 },
          pending: { count: bidsPending ? bidsPending.count : 0, value: bidsPending ? bidsPending.value : 0 },
          win_rate_pct: winRate,
          avg_bid_size: avgBidSize ? Math.round(avgBidSize.avg_size || 0) : 0,
          by_division: bidsByDivArray,
        },
        operations: {
          material_pipeline: materialPipeline,
          billing_queue_pending: billingQueueRow ? billingQueueRow.count : 0,
          overdue_jobs: overdueJobs,
          upcoming_mobilizations: upcomingMobs,
          fleet_grade: { avg_score: fleetGrade ? Math.round(fleetGrade.avg_score || 0) : 0, letter: gradeLetter },
          worst_3: worst3,
          stale_pos: { count: stalePOs.length, total_value: stalePOValue, items: stalePOs.slice(0, 5) },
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
    const monthCount = Math.min(Math.max(parseInt(req.query.months) || 3, 1), 12);
    const includeCurrent = req.query.current === 'true';

    try {
      // Determine last N months (e.g. for April 2026, 3 months → Jan, Feb, Mar)
      // If includeCurrent, also add current (partial) month
      const now = new Date();
      const months = [];
      const startOffset = includeCurrent ? monthCount - 1 : monthCount;
      const endOffset = includeCurrent ? 0 : 1;
      for (let i = startOffset; i >= endOffset; i--) {
        const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
        const key = d.toISOString().substring(0, 7); // "2026-01"
        const label = d.toLocaleString('en-US', { month: 'short', year: '2-digit' });
        months.push({ key, label: label + (i === 0 ? ' *' : '') });
      }

      // Fetch all data in parallel
      // Note: billings_to_date now derived from AR invoices (works for all job types incl. residential)
      // Use date-bounded cost balances — only need data for the requested month range (+1 buffer)
      const [activeJobs, allContracts, allBVA, allCostBalances, arInvResult] = await Promise.all([
        plexxis.getActiveJobs(),
        plexxis.getAllContracts(),
        plexxis.getAllBudgetVsActual(),
        (plexxis.getAllCostBalancesRecent ? plexxis.getAllCostBalancesRecent(monthCount + 1) : plexxis.getAllCostBalances()),
        plexxis.getARInvoices().catch(e => { console.warn('[BVC] getARInvoices failed:', e.message); return []; }),
      ]);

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

      // ── Billed-to-date by job (cumulative from AR invoices — works for all job types) ──
      // Using AR invoices instead of progress_billing_details because residential builder
      // jobs (Track C: HHHR, SB, SH, etc.) bill directly as AR invoices without creating
      // progress_billing_details records. full_sales = gross billing before holdback.
      const allARInvoices = arInvResult || [];
      const billedByJob = {};
      for (const inv of allARInvoices) {
        const jn = inv.main_job_number;
        if (!jn || !activeJobMap[jn]) continue;
        billedByJob[jn] = (billedByJob[jn] || 0) + (inv.full_sales || 0);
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

      // ── Monthly Billing from AR invoices (invoice_date bucketed) ──
      // AR invoice fields: main_job_number, full_sales (gross billing),
      //   sub_total (after holdback), invoice_date (ISO format "2026-01-15T00:00:00Z")
      const monthlyBillingByJob = {};
      for (const inv of allARInvoices) {
        const jn = inv.main_job_number;
        if (!jn || !activeJobMap[jn]) continue;
        const invDate = inv.invoice_date || '';
        const monthKey = invDate.substring(0, 7);
        if (!monthKeys.has(monthKey)) continue;
        if (!monthlyBillingByJob[jn]) monthlyBillingByJob[jn] = {};
        monthlyBillingByJob[jn][monthKey] = (monthlyBillingByJob[jn][monthKey] || 0) + (inv.full_sales || 0);
      }
      console.log('[BVC] Monthly billing populated for', Object.keys(monthlyBillingByJob).length, 'jobs from', allARInvoices.length, 'AR invoices');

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

      // ── Normalize PM names (Plexxis sometimes returns last-name-only) ──
      const allPmNames = activeRows.map(r => r.pm).filter(Boolean);
      const pmNormMap = {};
      for (const name of allPmNames) {
        const parts = name.trim().split(/\s+/);
        if (parts.length === 1) {
          // Single-word name — find a longer name ending with this last name
          const full = allPmNames.find(n => n.trim().split(/\s+/).length > 1 && n.trim().split(/\s+/).pop().toLowerCase() === parts[0].toLowerCase());
          if (full) pmNormMap[name] = full;
        }
      }
      for (const row of activeRows) {
        if (row.pm && pmNormMap[row.pm]) row.pm = pmNormMap[row.pm];
      }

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
        report_name: 'Billings vs Cost',
        month_count: monthCount,
        include_current: includeCurrent,
        company: 'James River Exteriors',
        as_of: now.toISOString().substring(0, 10),
        date_range: months.length > 0 ? months[0].label.replace(' *', '') + ' – ' + months[months.length - 1].label.replace(' *', '') : '',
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

  // ── CEO: Billings vs Cost PDF Export ──
  router.get('/api/ceo/billings-vs-cost/pdf', requireAuth, async (req, res) => {
    if (!['admin', 'office'].includes(req.user.role)) return res.status(403).json({ error: 'Admin access required' });

    // Fetch the same data the JSON endpoint returns
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });

    try {
      // Re-use the same logic — call the JSON endpoint internally
      const months = parseInt(req.query.months) || 3;
      const includeCommitted = req.query.committed === 'true';
      const includeCurrent = req.query.current === 'true';
      const trendFilter = req.query.trend || '';

      // Build data by fetching from our own endpoint data logic
      // We'll reconstruct it here for PDF
      const http = require('http');
      const dataUrl = `http://localhost:${req.socket.localPort}/api/ceo/billings-vs-cost?months=${months}${includeCommitted ? '&committed=true' : ''}${includeCurrent ? '&current=true' : ''}`;
      const token = req.headers.authorization;

      const data = await new Promise(function (resolve, reject) {
        const r = http.get(dataUrl, { headers: { 'Authorization': token } }, function (resp) {
          let body = '';
          resp.on('data', function (c) { body += c; });
          resp.on('end', function () {
            try { resolve(JSON.parse(body)); } catch (e) { reject(e); }
          });
        });
        r.on('error', reject);
      });

      if (!data || !data.pm_groups) return res.status(500).json({ error: 'No data' });

      const PDFDocument = require('pdfkit');
      const doc = new PDFDocument({ size: 'LETTER', layout: 'landscape', margins: { top: 36, bottom: 36, left: 30, right: 30 } });

      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', 'attachment; filename="Billings-vs-Cost-' + new Date().toISOString().split('T')[0] + '.pdf"');
      doc.pipe(res);

      const ms = data.months || [];
      const gt = data.grand_totals || {};
      const fmt = function (v) { var n = Math.round(Number(v || 0)); return n < 0 ? '-$' + Math.abs(n).toLocaleString() : '$' + n.toLocaleString(); };

      // Trend classifier (same logic as frontend)
      var classifyTrend = function (monthsData) {
        var costs = ms.map(function (m) { return (monthsData[m.key] || {}).cost || 0; });
        var hasData = costs.some(function (c) { return c > 0; });
        if (!hasData) return 'none';
        var first = costs[0], last = costs[costs.length - 1];
        var avg = costs.reduce(function (s, c) { return s + c; }, 0) / (costs.length || 1);
        var pct = avg > 0 ? (last - first) / avg : 0;
        return pct < -0.15 ? 'declining' : pct > 0.15 ? 'accelerating' : 'stable';
      };
      var trendSymbol = { accelerating: '↑', declining: '↓', stable: '→', none: '—' };

      // ── Page Header ──
      doc.fontSize(14).font('Helvetica-Bold').fillColor('#333333').text('Billings vs Cost', 30, 36);
      doc.fontSize(9).font('Helvetica').fillColor('#666666').text('James River Exteriors', 30, 52);
      doc.fontSize(7).fillColor('#999999').text((data.date_range || '') + ' · As of ' + (data.as_of || '') + (data.committed_cost_excluded ? ' · Committed Cost excluded' : '') + (includeCurrent ? ' · Current month (partial)' : ''), 30, 63);

      // ── Column layout — fits 3 months on landscape letter (732pt usable) ──
      var LEFT = 30;
      var monthCount = ms.length;
      // Monthly cols get remaining space after fixed columns
      var fixedW = 420;
      var remainW = 732 - fixedW;
      var monthGroupW = Math.floor(remainW / Math.max(monthCount, 1));
      var monthColW = Math.floor(monthGroupW / 3);
      var monthStart = LEFT + fixedW;

      var COL = {
        job: { x: LEFT, w: 48 },
        name: { x: LEFT + 48, w: 112 },
        contract: { x: LEFT + 160, w: 58 },
        billed: { x: LEFT + 218, w: 58 },
        posted: { x: LEFT + 276, w: 58 },
        est: { x: LEFT + 334, w: 58 },
        trend: { x: LEFT + 392, w: 28 },
      };

      // ── Table Header ──
      var headerY = 80;
      var rowH = 12;

      // Month group headers
      doc.fontSize(6.5).font('Helvetica-Bold');
      ms.forEach(function (m, i) {
        var mx = monthStart + i * monthGroupW;
        doc.fillColor('#2563eb').text(m.label, mx, headerY, { width: monthGroupW, align: 'center' });
      });

      headerY += rowH;
      // Column headers
      doc.fontSize(5.5).font('Helvetica-Bold').fillColor('#666666');
      doc.text('JOB', COL.job.x, headerY, { width: COL.job.w });
      doc.text('JOB NAME', COL.name.x, headerY, { width: COL.name.w });
      doc.text('CONTRACT', COL.contract.x, headerY, { width: COL.contract.w, align: 'right' });
      doc.text('BILLED', COL.billed.x, headerY, { width: COL.billed.w, align: 'right' });
      doc.text('POSTED', COL.posted.x, headerY, { width: COL.posted.w, align: 'right' });
      doc.text('EST COST', COL.est.x, headerY, { width: COL.est.w, align: 'right' });
      doc.text('TR', COL.trend.x, headerY, { width: COL.trend.w, align: 'center' });
      ms.forEach(function (m, i) {
        var mx = monthStart + i * monthGroupW;
        doc.text('BILLING', mx, headerY, { width: monthColW, align: 'right' });
        doc.text('COST', mx + monthColW, headerY, { width: monthColW, align: 'right' });
        doc.text('DIFF', mx + monthColW * 2, headerY, { width: monthColW, align: 'right' });
      });

      // Line under header
      headerY += rowH;
      doc.moveTo(LEFT, headerY).lineTo(monthStart + ms.length * monthGroupW, headerY).strokeColor('#cccccc').lineWidth(0.5).stroke();

      var y = headerY + 4;

      // ── Data Rows ──
      data.pm_groups.forEach(function (group) {
        var filteredJobs = trendFilter ? group.jobs.filter(function (j) { return classifyTrend(j.months || {}) === trendFilter; }) : group.jobs;
        if (trendFilter && filteredJobs.length === 0) return;

        if (y > 560) { doc.addPage(); y = 40; }

        // PM Header
        doc.fontSize(7).font('Helvetica-Bold').fillColor('#2563eb');
        doc.text(group.pm_name + ' (' + filteredJobs.length + ' job' + (filteredJobs.length !== 1 ? 's' : '') + ')', LEFT, y, { width: fixedW });
        y += rowH + 1;

        // Job rows
        doc.font('Helvetica').fontSize(5.5);
        filteredJobs.forEach(function (j) {
          if (y > 560) { doc.addPage(); y = 40; }

          var trend = classifyTrend(j.months || {});
          doc.fillColor('#333333');
          doc.text(j.job_number || '', COL.job.x, y, { width: COL.job.w });
          doc.text((j.job_name || '').substring(0, 24), COL.name.x, y, { width: COL.name.w });
          doc.text(fmt(j.revised_contract), COL.contract.x, y, { width: COL.contract.w, align: 'right' });
          doc.text(fmt(j.billings_to_date), COL.billed.x, y, { width: COL.billed.w, align: 'right' });
          doc.text(fmt(j.posted_cost), COL.posted.x, y, { width: COL.posted.w, align: 'right' });
          doc.text(fmt(j.est_cost), COL.est.x, y, { width: COL.est.w, align: 'right' });

          // Trend symbol with color
          var tColor = trend === 'accelerating' ? '#dc2626' : trend === 'declining' ? '#16a34a' : '#d97706';
          doc.fillColor(tColor).text(trendSymbol[trend] || '—', COL.trend.x, y, { width: COL.trend.w, align: 'center' });

          // Monthly columns
          ms.forEach(function (m, mi) {
            var mv = (j.months || {})[m.key] || {};
            var mx = monthStart + mi * monthGroupW;
            doc.fillColor('#333333').text(fmt(mv.billing), mx, y, { width: monthColW, align: 'right' });
            doc.fillColor('#333333').text(fmt(mv.cost), mx + monthColW, y, { width: monthColW, align: 'right' });
            var diff = mv.diff || 0;
            doc.fillColor(diff > 0 ? '#2563eb' : diff < 0 ? '#dc2626' : '#999999').text(fmt(diff), mx + monthColW * 2, y, { width: monthColW, align: 'right' });
          });

          y += rowH;
        });

        // PM Totals row
        if (y > 560) { doc.addPage(); y = 40; }
        doc.moveTo(LEFT, y).lineTo(monthStart + ms.length * monthGroupW, y).strokeColor('#dddddd').lineWidth(0.3).stroke();
        y += 2;
        doc.font('Helvetica-Bold').fontSize(5.5).fillColor('#333333');
        doc.text('Totals for ' + group.pm_name, COL.job.x, y, { width: COL.job.w + COL.name.w });
        var gt2 = group.totals || {};
        doc.text(fmt(gt2.revised_contract), COL.contract.x, y, { width: COL.contract.w, align: 'right' });
        doc.text(fmt(gt2.billings_to_date), COL.billed.x, y, { width: COL.billed.w, align: 'right' });
        doc.text(fmt(gt2.posted_cost), COL.posted.x, y, { width: COL.posted.w, align: 'right' });
        doc.text(fmt(gt2.est_cost), COL.est.x, y, { width: COL.est.w, align: 'right' });
        ms.forEach(function (m, mi) {
          var mv = (gt2.months || {})[m.key] || {};
          var mx = monthStart + mi * monthGroupW;
          doc.fillColor('#333333');
          doc.text(fmt(mv.billing), mx, y, { width: monthColW, align: 'right' });
          doc.text(fmt(mv.cost), mx + monthColW, y, { width: monthColW, align: 'right' });
          var diff = mv.diff || 0;
          doc.fillColor(diff > 0 ? '#2563eb' : diff < 0 ? '#dc2626' : '#999999');
          doc.text(fmt(diff), mx + monthColW * 2, y, { width: monthColW, align: 'right' });
        });
        y += rowH + 6;
      });

      // ── Grand Totals ──
      if (y > 560) { doc.addPage(); y = 40; }
      doc.moveTo(LEFT, y).lineTo(monthStart + ms.length * monthGroupW, y).strokeColor('#333333').lineWidth(1).stroke();
      y += 4;
      doc.font('Helvetica-Bold').fontSize(6.5).fillColor('#000000');
      doc.text('GRAND TOTAL', COL.job.x, y, { width: COL.job.w + COL.name.w });
      doc.text(fmt(gt.revised_contract), COL.contract.x, y, { width: COL.contract.w, align: 'right' });
      doc.text(fmt(gt.billings_to_date), COL.billed.x, y, { width: COL.billed.w, align: 'right' });
      doc.text(fmt(gt.posted_cost), COL.posted.x, y, { width: COL.posted.w, align: 'right' });
      doc.text(fmt(gt.est_cost), COL.est.x, y, { width: COL.est.w, align: 'right' });
      ms.forEach(function (m, mi) {
        var mv = (gt.months || {})[m.key] || {};
        var mx = monthStart + mi * monthGroupW;
        doc.fillColor('#000000');
        doc.text(fmt(mv.billing), mx, y, { width: monthColW, align: 'right' });
        doc.text(fmt(mv.cost), mx + monthColW, y, { width: monthColW, align: 'right' });
        var diff = mv.diff || 0;
        doc.fillColor(diff > 0 ? '#2563eb' : diff < 0 ? '#dc2626' : '#999999');
        doc.text(fmt(diff), mx + monthColW * 2, y, { width: monthColW, align: 'right' });
      });

      // ── Legend ──
      y += rowH + 12;
      if (y > 560) { doc.addPage(); y = 40; }
      doc.font('Helvetica').fontSize(6).fillColor('#999999');
      doc.text('Trend Legend:  ↑ Accelerating (costs ramping up)  ·  ↓ Declining (costs winding down)  ·  → Stable (steady burn)  ·  — No Data', LEFT, y);
      y += 10;
      doc.text('Generated ' + new Date().toISOString().split('T')[0] + ' · ' + (gt.job_count || 0) + ' active jobs · JRE Production Board', LEFT, y);

      doc.end();
    } catch (e) {
      console.error('[CEO] Billings vs Cost PDF error:', e);
      if (!res.headersSent) res.status(500).json({ error: 'PDF generation failed' });
    }
  });

  return router;
};
