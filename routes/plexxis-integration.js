const express = require('express');
const router = express.Router();

module.exports = function ({ db, stmts, safeError, requireAuth, requireAdmin, IS_PROD, getPlexxis }) {

  // ── Stone: Unbilled lots for a specific neighborhood ──
  router.get('/api/plexxis/stone-lots/:jobNumber', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis integration not configured' });
    try {
      const lots = await plexxis.getUnbilledLots(req.params.jobNumber);
      res.json({ job_number: req.params.jobNumber, lots });
    } catch (err) {
      console.error('Plexxis lots error:', err.message);
      res.status(500).json({ error: 'Failed to fetch Plexxis data' });
    }
  });

  // ── Stone: ALL neighborhoods with unbilled lots ──
  router.get('/api/plexxis/stone-summary', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis integration not configured' });
    try {
      const summary = await plexxis.getStoneSummary();
      res.json(summary);
    } catch (err) {
      console.error('Plexxis summary error:', err.message);
      res.status(500).json({ error: 'Failed to fetch Plexxis data' });
    }
  });

  // DEBUG routes — only registered in non-production environments
  if (!IS_PROD) {

  router.get('/api/plexxis/raw-billing-details/:jobNumber', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
    try {
      const data = await plexxis.getJobProgressBillingDetails(req.params.jobNumber);
      res.json({ count: data.length, first: data[0] || null, all_keys: data[0] ? Object.keys(data[0]) : [] });
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  router.get('/api/plexxis/raw-stone-debug/:jobNumber', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
    try {
      const [subs, details] = await Promise.all([
        plexxis.getJobSubsections(req.params.jobNumber),
        plexxis.getJobProgressBillingDetails(req.params.jobNumber)
      ]);
      const latestDetails = details.filter(b => b.pb_detail_id === b.latest_rev_pb_detail_id);
      res.json({
        subsections_count: subs.length,
        subsections_sample: subs.slice(0, 3),
        billing_details_total: details.length,
        billing_details_latest: latestDetails.length,
        billing_sample: latestDetails.slice(0, 3).map(b => ({
          pb_detail_id: b.pb_detail_id,
          code: b.code,
          contract_ref: b.contract_ref,
          description: b.description,
          total_subcontract: b.total_subcontract,
          outstanding_amount: b.outstanding_amount,
          invoice_amount: b.invoice_amount
        }))
      });
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  router.post('/api/stone/lots/:jobNumber/:contractRef/billed', requireAuth, (req, res) => {
    try {
      const user = req.user?.display_name || req.user?.username || 'Unknown';
      stmts.markStoneLotBilled.run(user, req.params.jobNumber, decodeURIComponent(req.params.contractRef));
      res.json({ ok: true });
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  router.post('/api/stone/lots/:jobNumber/:contractRef/unbilled', requireAuth, (req, res) => {
    try {
      stmts.markStoneLotUnbilled.run(req.params.jobNumber, decodeURIComponent(req.params.contractRef));
      res.json({ ok: true });
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  router.get('/api/plexxis/raw-invoice-details/:jobNumber', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
    try {
      const data = await plexxis.getARInvoiceDetails(req.params.jobNumber);
      const byRef = {};
      data.forEach(d => {
        const ref = d.contract_ref || d.contract_reference || d.ref || '__no_ref__';
        byRef[ref] = (byRef[ref] || 0) + (d.line_amount || 0);
      });
      res.json({
        count: data.length,
        all_keys: data[0] ? Object.keys(data[0]) : [],
        sample: data.slice(0, 5),
        totals_by_ref: byRef
      });
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  router.get('/api/plexxis/raw-contracts/:jobNumber', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
    try {
      const data = await plexxis.getJobContracts(req.params.jobNumber);
      res.json({ count: data.length, all_keys: data[0] ? Object.keys(data[0]) : [], items: data });
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  router.get('/api/plexxis/raw-invoice-billings/:jobNumber', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
    try {
      const { plexxisFetch } = require('../plexxis');
      const endpoints = ['/invoice_billings', '/invoice_billing_details', '/lot_billings', '/lot_billing_details'];
      const results = {};
      for (const ep of endpoints) {
        try {
          const data = await plexxisFetch(ep, { job_number: { $eq: req.params.jobNumber } });
          results[ep] = { count: data.length, sample: data[0] || null };
        } catch (e) {
          results[ep] = { error: e.message };
        }
      }
      res.json(results);
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  router.get('/api/plexxis/raw-projections/:jobNumber', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
    try {
      const data = await plexxis.getJobCostProjections(req.params.jobNumber);
      res.json({ count: data.length, first: data[0] || null, all_keys: data[0] ? Object.keys(data[0]) : [] });
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  } // end DEBUG routes

  router.get('/api/plexxis/job-financials/:jobNumber', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis integration not configured' });
    try {
      const financials = await plexxis.getJobFinancialSummary(req.params.jobNumber);
      res.json(financials);
    } catch (err) {
      console.error('Plexxis financials error:', err.message);
      res.status(500).json({ error: 'Failed to fetch financial data' });
    }
  });

  // ── Job Master — Full Plexxis Job Master report data ──
  router.get('/api/plexxis/job-master/:jobNumber', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis integration not configured' });
    const jobNumber = req.params.jobNumber;
    try {
      const boardJob = stmts.getJobByNumber ? stmts.getJobByNumber.get(jobNumber) : null;
      const [projections, bva, progressBillings, billingDetails, contracts, arInvoices, apBillDetails, arPaymentDetails] = await Promise.all([
        plexxis.getJobCostProjections(jobNumber),
        plexxis.getJobBudgetVsActual(jobNumber),
        plexxis.getJobProgressBillings(jobNumber),
        plexxis.getJobProgressBillingDetails(jobNumber),
        plexxis.getJobContracts(jobNumber),
        plexxis.getARInvoices(jobNumber).catch(() => []),
        plexxis.getAPBillDetails({ job_number: { $eq: jobNumber } }).catch(() => []),
        plexxis.getARPaymentDetails(jobNumber).catch(() => [])
      ]);

      const proj = projections[0] || {};

      // ── Contract Status ──
      // cost_projections fields: original_contract, approved_change_orders, pending_change_orders
      // contracts endpoint: committed_amount per contract record
      const contractCommitted = contracts.reduce((s, c) => s + (c.committed_amount || 0), 0);
      // original_contract from contracts = first/main contract's original_amount or committed on base contract
      const baseContract = contracts.find(c => !c.description || !(c.description || '').toLowerCase().includes('change'));
      const originalContract = proj.original_contract || (baseContract ? (baseContract.original_amount || baseContract.committed_amount || 0) : 0);
      const approvedExtras = proj.approved_change_orders || (contractCommitted - originalContract);
      const pendingContracts = proj.pending_change_orders || 0;
      const projectedRevised = originalContract + approvedExtras + pendingContracts;

      // Contract detail breakdown
      const openContracts = contracts.filter(c => (c.contract_status || '').toLowerCase().includes('open')).reduce((s, c) => s + (c.committed_amount || 0), 0);
      const voidContracts = contracts.filter(c => (c.contract_status || '').toLowerCase().includes('void')).reduce((s, c) => s + (c.committed_amount || 0), 0);
      const onHoldContracts = contracts.filter(c => (c.contract_status || '').toLowerCase().includes('hold')).reduce((s, c) => s + (c.committed_amount || 0), 0);

      // ── Budget Status (from BVA) ──
      const budgetOriginal = bva.reduce((s, r) => s + (r.cost_budget_original || 0), 0);
      const budgetRevised = bva.reduce((s, r) => s + (r.cost_budget_revised || r.cost_budget_original || 0), 0);
      const budgetAdjustments = budgetRevised - budgetOriginal;

      // ── Cost by expense type (Job Master grid rows) ──
      // CRITICAL: Plexxis cost_actual_total INCLUDES committed costs
      // True actual = cost_actual_total - cost_actual_committed
      // We store both so the frontend can handle the toggle
      const expenseTypes = ['Material', 'Labor', 'Sub-Contract', 'Equipment'];
      const byExpenseType = {};
      for (const et of expenseTypes) {
        byExpenseType[et] = { budget_original: 0, budget_revised: 0, actual_total: 0, actual_net: 0, committed: 0, posted: 0 };
      }
      byExpenseType['Other'] = { budget_original: 0, budget_revised: 0, actual_total: 0, actual_net: 0, committed: 0, posted: 0 };

      for (const row of bva) {
        const et = expenseTypes.includes(row.expense_type) ? row.expense_type : 'Other';
        const committed = row.cost_actual_committed || 0;
        const actualTotal = row.cost_actual_total || 0;
        byExpenseType[et].budget_original += row.cost_budget_original || 0;
        byExpenseType[et].budget_revised += row.cost_budget_revised || row.cost_budget_original || 0;
        byExpenseType[et].actual_total += actualTotal;
        byExpenseType[et].actual_net += actualTotal - committed; // true actual without committed
        byExpenseType[et].committed += committed;
        byExpenseType[et].posted += row.cost_actual_posted || 0;
      }

      // Totals — actual_total from Plexxis INCLUDES committed
      const totalBudget = budgetRevised;
      const totalActualTotal = bva.reduce((s, r) => s + (r.cost_actual_total || 0), 0);
      const totalCommitted = bva.reduce((s, r) => s + (r.cost_actual_committed || 0), 0);
      const totalActualNet = totalActualTotal - totalCommitted; // true actual spent
      const totalPosted = bva.reduce((s, r) => s + (r.cost_actual_posted || 0), 0);
      // JTD with committed = actual_total (already includes committed)
      // JTD without committed = actual_net
      const jobToDate = totalActualTotal; // actual_total already includes committed
      const remainingTotal = budgetRevised - jobToDate;

      // ── Progress Billing / Receivable ──
      const latestDetails = billingDetails.filter(b => b.pb_detail_id === b.latest_rev_pb_detail_id);
      const grossBilled = latestDetails.reduce((s, b) => s + ((b.total_subcontract || 0) - (b.outstanding_amount || 0)), 0);
      const retainageAR = latestDetails.reduce((s, b) => s + (b.hold_back_outstanding || 0), 0);
      const netBilled = grossBilled - retainageAR;
      const balanceToBill = latestDetails.reduce((s, b) => s + (b.outstanding_amount || 0), 0);
      const storedMaterials = latestDetails.reduce((s, b) => s + (b.stored_materials || 0), 0);

      // Latest billing header
      const latestBilling = progressBillings.sort((a, b) => (b.revision_number || 0) - (a.revision_number || 0))[0] || {};

      // ── AR Status ──
      // AR Invoices: full_sales (gross), holdback (retainage), sub_total, paid_amount, outstanding_amount
      // AR Payment Details: net_payment per payment application, job_number for filtering
      const totalARInvoiced = arInvoices.reduce((s, i) => s + (i.full_sales || i.invoice_amount || 0), 0);
      const totalAROutstanding = arInvoices.reduce((s, i) => s + (i.outstanding_amount || 0), 0);
      // Use AR Payment Details for payments received (most accurate, matches Plexxis Job Master)
      const totalARPaid = arPaymentDetails.length > 0
        ? arPaymentDetails.reduce((s, p) => s + (p.net_payment || 0), 0)
        : arInvoices.reduce((s, i) => s + (i.paid_amount || 0), 0); // fallback to AR Invoices
      const lastInvoiceDate = arInvoices.length > 0 ? arInvoices.sort((a, b) => (b.invoice_date || '').localeCompare(a.invoice_date || ''))[0].invoice_date : null;
      // Last payment date from AR Payment Details → look up payment header date
      const lastPaymentDetail = arPaymentDetails.length > 0 ? arPaymentDetails.sort((a, b) => (b.create_date || '').localeCompare(a.create_date || ''))[0] : null;

      // ── Margins ──
      const revisedContract = contractCommitted || (originalContract + approvedExtras);
      const grossMargin = revisedContract - totalBudget;
      const grossMarginPct = revisedContract > 0 ? (grossMargin / revisedContract) * 100 : 0;
      const actualMargin = grossBilled - totalPosted;
      const pctSpent = budgetRevised > 0 ? (jobToDate / budgetRevised) * 100 : 0;
      const pctBilled = revisedContract > 0 ? (grossBilled / revisedContract) * 100 : 0;

      // ── Over/Under Billings (WIP calculation) ──
      // % Complete = JTD (actual only, excl committed) / Revised Budget
      // Earned Revenue = % Complete × Revised Contract
      // Over/Under = Gross Billed - Earned Revenue (positive = overbilled, negative = underbilled)
      const wipPctComplete = budgetRevised > 0 ? (totalActualNet / budgetRevised) * 100 : 0;
      const percentComplete = proj.percent_complete || wipPctComplete;
      const earnedRevenue = revisedContract * (wipPctComplete / 100);
      const overUnderBillings = grossBilled - earnedRevenue;

      // ── Cash Flow (from AP Bill Details filtered by job) ──
      const totalAPBilled = apBillDetails.reduce((s, d) => s + (d.line_total || d.line_amount || 0), 0);
      const totalAPPaid = apBillDetails.reduce((s, d) => s + (d.paid_amount || 0), 0);
      const totalAPOutstanding = apBillDetails.reduce((s, d) => s + (d.outstanding_amount || 0), 0);
      const netCashFlow = totalARPaid - totalAPPaid;

      res.json({
        job_number: jobNumber,
        job_name: proj.job_name || '',
        job_status: proj.job_status || '',
        customer_name: proj.customer_name || '',
        percent_complete: percentComplete,

        // Job Overview Grid (rows × columns)
        grid: {
          revenue: {
            contract: revisedContract,
            original: originalContract,
            extras: approvedExtras,
            pending: pendingContracts,
            revised: revisedContract,
            billed: grossBilled,
            balance: balanceToBill
          },
          by_expense_type: byExpenseType,
          totals: {
            budget_original: budgetOriginal,
            budget_revised: budgetRevised,
            actual_total: totalActualTotal,
            actual_net: totalActualNet,
            committed: totalCommitted,
            posted: totalPosted,
            job_to_date: jobToDate,
            remaining: remainingTotal,
            pct_spent: pctSpent
          },
          gross_margin: {
            amount: grossMargin,
            pct: grossMarginPct,
            actual: actualMargin
          }
        },

        // Five Status Blocks
        contract_status: {
          original_contract: originalContract,
          approved_extras: approvedExtras,
          pending_contracts: pendingContracts,
          projected_revised: projectedRevised,
          on_hold: onHoldContracts,
          open: openContracts,
          void: voidContracts
        },
        budget_status: {
          original_budget: budgetOriginal,
          approved_adjustments: budgetAdjustments,
          revised_budget: budgetRevised,
          open_budget: 0  // Open = pending/unapproved budget adjustments (not remaining)
        },
        receivable_status: {
          gross_billed: grossBilled,
          retainage_ar: retainageAR,
          net_billed: netBilled,
          payments_received: totalARPaid,
          total_ar: totalAROutstanding,
          last_date_billed: (latestBilling.thru_date || lastInvoiceDate || '').slice(0, 10) || null,
          last_date_paid: lastPaymentDetail ? (lastPaymentDetail.create_date || '').slice(0, 10) : null
        },
        cash_flow_status: {
          posted_cost: totalPosted,
          total_ap: totalAPBilled,
          retainage_ap: 0, // AP retainage not directly available from this endpoint
          payments_made: totalAPPaid,
          payments_received: totalARPaid,
          net_cash_flow: netCashFlow
        },
        project_status: {
          over_under_billings: overUnderBillings,
          pct_billed: pctBilled,
          pct_complete: percentComplete,
          job_start_date: boardJob ? boardJob.start_date : null,
          job_end_date: boardJob ? boardJob.end_date : null,
          job_status: proj.job_status || '',
          stored_materials: storedMaterials
        },

        // Buyout status (for Item 3)
        buyout: Object.entries(byExpenseType).map(([type, data]) => ({
          expense_type: type,
          budget: data.budget_revised,
          actual: data.actual_net,
          committed: data.committed,
          bought_out: data.actual_total,
          open: data.budget_revised - data.actual_total,
          pct: data.budget_revised > 0 ? Math.round((data.actual_total / data.budget_revised) * 100) : 0
        })).filter(b => b.budget > 0)
      });
    } catch (err) {
      console.error('Job Master error:', err.message);
      res.status(500).json({ error: 'Failed to fetch Job Master data: ' + err.message });
    }
  });

  // ── Budget Lines for PO Creation (Item 4) ──
  router.get('/api/plexxis/budget-lines/:jobNumber', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
    try {
      const bva = await plexxis.getJobBudgetVsActual(req.params.jobNumber);
      // Return material and sub-contract lines grouped by cost code
      const lines = bva
        .filter(r => r.expense_type && (r.cost_budget_revised || r.cost_budget_original || 0) > 0)
        .map(r => ({
          cost_code: r.cost_code || '',
          description: r.description || r.cost_code || '',
          expense_type: r.expense_type || 'Other',
          budget: r.cost_budget_revised || r.cost_budget_original || 0,
          actual: r.cost_actual_total || 0,
          committed: r.cost_actual_committed || 0,
          open: (r.cost_budget_revised || r.cost_budget_original || 0) - (r.cost_actual_total || 0) - (r.cost_actual_committed || 0),
          item_code: r.item_code || null,
          activity_code: r.activity_code || null,
          subsection_code: r.subsection_code || null
        }))
        .sort((a, b) => a.cost_code.localeCompare(b.cost_code));
      res.json({ lines, job_number: req.params.jobNumber });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── Vendor Search (for PO creation) ──
  router.get('/api/plexxis/vendor-search', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
    try {
      const vendors = await plexxis.getVendors();
      const q = (req.query.q || '').toLowerCase();
      const filtered = q
        ? vendors.filter(v => v.name && (v.name.toLowerCase().includes(q) || (v.code || '').toLowerCase().includes(q)))
        : vendors;
      res.json(filtered.slice(0, 50).map(v => ({ code: v.code, name: v.name })));
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── Billings vs Cost Trend (per job, last 6 months) ──
  router.get('/api/plexxis/job-billings-trend/:jobNumber', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
    const jobNumber = req.params.jobNumber;
    try {
      // Use date-bounded queries — only fetch last 7 months of data (6 months + buffer)
      const [arInvoices, costBalances, progressBillings] = await Promise.all([
        plexxis.getARInvoicesRecent(jobNumber, 7).catch(() => []),
        plexxis.getJobCostBalancesRecent(jobNumber, 7).catch(() => []),
        plexxis.getJobProgressBillings(jobNumber).catch(() => [])
      ]);

      // Build last 6 months labels
      const months = [];
      const now = new Date();
      for (let i = 5; i >= 0; i--) {
        const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
        months.push({
          key: d.toISOString().slice(0, 7), // YYYY-MM
          label: d.toLocaleDateString('en-US', { month: 'short', year: '2-digit' }),
          billed: 0,
          cost: 0
        });
      }
      const monthKeys = months.map(m => m.key);

      // Try AR invoices first for billing data (field: main_job_number, full_sales)
      for (const inv of arInvoices) {
        if (!inv.invoice_date) continue;
        const mk = (inv.invoice_date || '').substring(0, 7);
        const idx = monthKeys.indexOf(mk);
        if (idx >= 0) months[idx].billed += inv.full_sales || inv.invoice_amount || 0;
      }

      // If no AR invoice data, use progress billings (thru_date + invoice amounts)
      const hasBillingData = months.some(m => m.billed > 0);
      if (!hasBillingData && progressBillings.length > 0) {
        for (const pb of progressBillings) {
          const dateStr = pb.thru_date || pb.invoice_date || '';
          const mk = dateStr.substring(0, 7);
          const idx = monthKeys.indexOf(mk);
          if (idx >= 0) months[idx].billed += pb.invoice_amount || pb.total_amount || 0;
        }
      }

      // Group cost balances by transaction_date (matching CEO dashboard approach)
      // Job Cost Balances fields: transaction_date, cost_posted, cost_total, is_burden
      for (const cb of costBalances) {
        if (!cb.transaction_date) continue;
        if (cb.is_burden) continue; // exclude burden costs like CEO dashboard
        const mk = (cb.transaction_date || '').substring(0, 7);
        const idx = monthKeys.indexOf(mk);
        if (idx >= 0) months[idx].cost += cb.cost_posted || cb.cost_total || 0;
      }

      // If cost_balances didn't have per-period data, fall back to flat total from BVA
      const hasCostData = months.some(m => m.cost > 0);
      if (!hasCostData) {
        // Use budget transactions as fallback
        try {
          const txns = await plexxis.getJobBudgetTransactions(jobNumber);
          for (const t of txns) {
            const dateStr = t.transaction_date || t.posting_date || t.cost_date || '';
            const mk = dateStr.slice(0, 7);
            const idx = monthKeys.indexOf(mk);
            if (idx >= 0) months[idx].cost += t.amount_actual || t.cost_amount || 0;
          }
        } catch (_) {}
      }

      // Calculate running margin
      let cumBilled = 0, cumCost = 0;
      for (const m of months) {
        cumBilled += m.billed;
        cumCost += m.cost;
        m.cumulative_margin = cumBilled - cumCost;
      }

      res.json({ months, job_number: jobNumber });
    } catch (err) {
      console.error('Billings trend error:', err.message);
      res.status(500).json({ error: err.message });
    }
  });

  // ── Reconciliation — Plexxis vs Board ──
  router.get('/api/plexxis/reconciliation', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis integration not configured' });
    try {
      const plexxisJobs = await plexxis.getActiveJobs();
      const boardJobs = stmts.getAllJobsFlat.all();

      const boardByNumber = {};
      const boardWithoutNumber = [];
      boardJobs.forEach(j => {
        if (j.job_number) {
          boardByNumber[j.job_number] = j;
        } else if (j.status !== 'done') {
          boardWithoutNumber.push(j);
        }
      });

      const plexxisByNumber = {};
      plexxisJobs.forEach(j => {
        plexxisByNumber[j.job_number] = j;
      });

      const isTMNumber = (num) => /^\d{3}T-/.test(num || '');

      const missingFromBoard = plexxisJobs.filter(pj => {
        if (boardByNumber[pj.job_number]) return false;
        if (pj.job_type === 'Time & Material') return false;
        return true;
      });

      const matched = [];
      Object.entries(boardByNumber).forEach(([num, bj]) => {
        if (bj.job_track === 'B' || isTMNumber(num)) return;
        const pj = plexxisByNumber[num];
        if (pj) {
          matched.push({
            job_number: num,
            board_name: bj.name,
            plexxis_name: pj.job_name,
            board_status: bj.status,
            plexxis_status: pj.status,
            board_pm: bj.pm,
            plexxis_pm: pj.pm,
            board_division: bj.division,
            plexxis_division: pj.division,
          });
        }
      });

      const notInPlexxis = Object.entries(boardByNumber)
        .filter(([num, bj]) => {
          if (bj.status === 'done') return false;
          if (bj.job_track === 'B' || isTMNumber(num)) return false;
          return !plexxisByNumber[num];
        })
        .map(([num, bj]) => ({ job_number: num, name: bj.name, status: bj.status, pm: bj.pm, division: bj.division }));

      res.json({
        summary: {
          plexxis_active: plexxisJobs.length,
          board_total: boardJobs.filter(j => j.status !== 'done').length,
          matched: matched.length,
          missing_from_board: missingFromBoard.length,
          board_without_number: boardWithoutNumber.length,
          board_not_in_plexxis: notInPlexxis.length,
        },
        missing_from_board: missingFromBoard,
        board_without_number: boardWithoutNumber.map(j => ({ id: j.id, name: j.name, status: j.status, pm: j.pm, division: j.division })),
        board_not_in_plexxis: notInPlexxis,
        matched,
      });
    } catch (err) {
      console.error('Reconciliation error:', err.message);
      res.status(500).json({ error: 'Failed to run reconciliation' });
    }
  });

  router.post('/api/plexxis/refresh', requireAuth, (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis integration not configured' });
    plexxis.clearCache();
    res.json({ success: true, message: 'Plexxis cache cleared' });
  });

  router.get('/api/plexxis/job-statuses', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
    try {
      const statuses = await plexxis.getJobStatuses();
      res.json(statuses);
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  router.get('/api/plexxis/jobs', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
    try {
      const jobs = await plexxis.getJobs();
      res.json(jobs);
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  router.get('/api/plexxis/cost-projections', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
    try {
      const projections = await plexxis.getAllCostProjections();
      res.json(projections);
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  router.get('/api/plexxis/cost-projections/:jobNumber', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
    try {
      const projections = await plexxis.getJobCostProjections(req.params.jobNumber);
      res.json(projections);
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  router.get('/api/plexxis/budget-vs-actual', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
    try {
      const bva = await plexxis.getAllBudgetVsActual();
      res.json(bva);
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  router.get('/api/plexxis/budget-vs-actual/:jobNumber', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
    try {
      const bva = await plexxis.getJobBudgetVsActual(req.params.jobNumber);
      res.json(bva);
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  router.get('/api/plexxis/underperformers', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
    try {
      const threshold = parseFloat(req.query.threshold) || 5;
      const jobs = await plexxis.getUnderperformers(threshold);
      res.json({ threshold_pct: threshold, count: jobs.length, jobs });
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  router.get('/api/plexxis/progress-billings/:jobNumber', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
    try {
      const billings = await plexxis.getJobProgressBillings(req.params.jobNumber);
      res.json(billings);
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  router.get('/api/plexxis/progress-billing-details/:jobNumber', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
    try {
      const details = await plexxis.getJobProgressBillingDetails(req.params.jobNumber);
      res.json(details);
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  router.get('/api/plexxis/job-subsections/:jobNumber', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
    try {
      const subsections = await plexxis.getJobSubsections(req.params.jobNumber);
      res.json(subsections);
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  router.get('/api/plexxis/pm-docs/:jobNumber', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
    try {
      const docs = await plexxis.getJobPMDocs(req.params.jobNumber);
      res.json(docs);
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  router.get('/api/plexxis/ar-invoices', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
    try {
      const invoices = await plexxis.getARInvoices(req.query.jobNumber || null);
      res.json(invoices);
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  router.get('/api/plexxis/divisions', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
    try {
      const divisions = await plexxis.getDivisions();
      res.json(divisions);
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  // ── Job Document Requirements (submittals, RFIs, permits) ──
  router.get('/api/plexxis/job-doc-requirements/:jobNumber', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
    try {
      const reqs = await plexxis.getJobDocumentRequirements(req.params.jobNumber);
      res.json(reqs);
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  // ── Create/Update Job Document Requirements ──
  router.post('/api/plexxis/job-doc-requirements', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
    try {
      const result = await plexxis.jobDocRequirementsUpsert(req.body);
      res.json(result);
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  // ── Upload Reference Document (base64, max 10MB) ──
  router.post('/api/plexxis/upload-reference-document', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
    try {
      const { job_id, job_number, file_data, reference_date, file_name, description, document_type, ref_doc_type_id, job_doc_id } = req.body;
      if (!file_data || !reference_date) {
        return res.status(400).json({ error: 'file_data and reference_date are required' });
      }
      if (!job_id && !job_number) {
        return res.status(400).json({ error: 'job_id or job_number is required' });
      }
      const result = await plexxis.jobReferenceDocumentUpload({
        job_id: job_id || undefined,
        job_number: job_number || undefined,
        file_data,
        reference_date,
        file_name: file_name || undefined,
        description: description || undefined,
        document_type: document_type || undefined,
        ref_doc_type_id: ref_doc_type_id || undefined,
        job_doc_id: job_doc_id || undefined,
      });
      res.json(result);
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  // ── Reference Document Types ──
  router.get('/api/plexxis/reference-doc-types', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
    try {
      const types = await plexxis.getReferenceDocumentTypes();
      res.json(types);
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  // ── Job Reference Documents (uploaded files) ──
  router.get('/api/plexxis/job-reference-docs/:jobNumber', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
    try {
      const docs = await plexxis.getJobReferenceDocuments(req.params.jobNumber);
      res.json(docs);
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  // ── Contracts (Change Orders) ──
  router.get('/api/plexxis/job-contracts/:jobNumber', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });
    try {
      const contracts = await plexxis.getJobContracts(req.params.jobNumber);
      res.json(contracts);
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  // ── Admin: Sync team_phones from Plexxis employees endpoint ──
  router.post('/api/admin/sync-team-phones', requireAuth, requireAdmin, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis integration not configured' });
    try {
      const employees = await plexxis.getEmployees();
      const items = Array.isArray(employees) ? employees : (employees?.items || []);
      const active = items.filter(e => {
        const flag = e.active_flag || e.is_active;
        return flag === 'Y' || flag === 1 || flag === true || flag === '1';
      });

      let synced = 0;
      const upsert = db.prepare(`
        INSERT INTO team_phones (username, display_name, phone, role, sms_enabled)
        VALUES (@username, @display_name, @phone, @role, @sms_enabled)
        ON CONFLICT(username) DO UPDATE SET
          display_name = @display_name,
          phone = @phone,
          role = @role
      `);

      const syncAll = db.transaction(() => {
        for (const emp of active) {
          const phone = emp.phone1 || emp.cell_phone || emp.company_cell_phone_number;
          if (!phone) continue;

          // Normalize phone to E.164 format
          let normalized = phone.replace(/[^0-9+]/g, '');
          if (normalized.length === 10) normalized = '+1' + normalized;
          else if (normalized.length === 11 && normalized.startsWith('1')) normalized = '+' + normalized;
          else if (!normalized.startsWith('+')) normalized = '+1' + normalized;

          const empType = (emp.employee_type || '').toLowerCase();
          let role = 'field';
          if (empType.includes('project manager')) role = 'pm';
          else if (empType.includes('admin') || empType.includes('office')) role = 'office';
          else if (empType.includes('estimat')) role = 'estimator';

          const username = (emp.employee_code || emp.code || '').toLowerCase();
          if (!username) continue;

          const displayName = [emp.first_name, emp.last_name].filter(Boolean).join(' ') || username;

          upsert.run({
            username,
            display_name: displayName,
            phone: normalized,
            role,
            sms_enabled: 1,
          });
          synced++;
        }
      });
      syncAll();

      console.log(`[Admin] sync-team-phones: ${synced} employees synced from Plexxis (${active.length} active)`);
      res.json({ synced, active_employees: active.length });
    } catch (err) {
      console.error('[Admin] sync-team-phones error:', err.message);
      res.status(500).json({ error: safeError(err, 'Failed to sync team phones') });
    }
  });

  // ── Job Financial Advisor — AI chat with Job Master context ──
  router.post('/api/plexxis/job-advisor/:jobNumber', requireAuth, async (req, res) => {
    const plexxis = getPlexxis();
    if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });

    let Anthropic;
    try { Anthropic = require('@anthropic-ai/sdk'); } catch (e) {
      return res.status(503).json({ error: 'AI not configured' });
    }
    if (!process.env.ANTHROPIC_API_KEY) return res.status(503).json({ error: 'ANTHROPIC_API_KEY not set' });

    const jobNumber = req.params.jobNumber;
    const { message, history } = req.body;
    if (!message || !message.trim()) return res.status(400).json({ error: 'Message required' });

    try {
      // Fetch Job Master data for context
      let jobMasterData = null;
      try {
        const jobMasterResp = await new Promise((resolve, reject) => {
          // Internal fetch of our own job-master endpoint data
          const fetchJobMaster = async () => {
            const boardJob = stmts.getJobByNumber ? stmts.getJobByNumber.get(jobNumber) : null;
            const [projections, bva, billingDetails, contracts, arInvoices] = await Promise.all([
              plexxis.getJobCostProjections(jobNumber).catch(() => []),
              plexxis.getJobBudgetVsActual(jobNumber).catch(() => []),
              plexxis.getJobProgressBillingDetails(jobNumber).catch(() => []),
              plexxis.getJobContracts(jobNumber).catch(() => []),
              plexxis.getARInvoices(jobNumber).catch(() => [])
            ]);
            const proj = projections[0] || {};
            const contractCommitted = contracts.reduce((s, c) => s + (c.committed_amount || 0), 0);
            const budgetRevised = bva.reduce((s, r) => s + (r.cost_budget_revised || r.cost_budget_original || 0), 0);
            const budgetOriginal = bva.reduce((s, r) => s + (r.cost_budget_original || 0), 0);
            const totalActualTotal = bva.reduce((s, r) => s + (r.cost_actual_total || 0), 0);
            const totalCommitted = bva.reduce((s, r) => s + (r.cost_actual_committed || 0), 0);
            const totalActualNet = totalActualTotal - totalCommitted;
            const latestDetails = billingDetails.filter(b => b.pb_detail_id === b.latest_rev_pb_detail_id);
            const grossBilled = latestDetails.reduce((s, b) => s + ((b.total_subcontract || 0) - (b.outstanding_amount || 0)), 0);
            const retainage = latestDetails.reduce((s, b) => s + (b.hold_back_outstanding || 0), 0);
            const totalARPaid = arInvoices.reduce((s, i) => s + (i.paid_amount || 0), 0);
            const byET = {};
            for (const r of bva) {
              const et = r.expense_type || 'Other';
              if (!byET[et]) byET[et] = { budget: 0, actual: 0, committed: 0 };
              byET[et].budget += r.cost_budget_revised || r.cost_budget_original || 0;
              byET[et].actual += (r.cost_actual_total || 0) - (r.cost_actual_committed || 0);
              byET[et].committed += r.cost_actual_committed || 0;
            }
            return {
              job_number: jobNumber,
              job_name: boardJob ? boardJob.name : (proj.job_name || ''),
              division: boardJob ? boardJob.division : '',
              pm: boardJob ? boardJob.pm : '',
              contract_value: contractCommitted || proj.original_contract || 0,
              original_contract: proj.original_contract || 0,
              approved_extras: proj.approved_change_orders || 0,
              budget_original: budgetOriginal,
              budget_revised: budgetRevised,
              actual_cost_net: totalActualNet,
              committed_cost: totalCommitted,
              actual_cost_total: totalActualTotal,
              gross_billed: grossBilled,
              retainage_ar: retainage,
              payments_received: totalARPaid,
              pct_billed: contractCommitted > 0 ? Math.round((grossBilled / contractCommitted) * 100) : 0,
              pct_complete_wip: budgetRevised > 0 ? Math.round((totalActualNet / budgetRevised) * 100) : 0,
              gross_margin: contractCommitted - budgetRevised,
              gross_margin_pct: contractCommitted > 0 ? Math.round(((contractCommitted - budgetRevised) / contractCommitted) * 100) : 0,
              over_under_billings: grossBilled - (contractCommitted * (budgetRevised > 0 ? totalActualNet / budgetRevised : 0)),
              by_expense_type: byET,
              job_start: boardJob ? boardJob.start_date : null,
              job_end: boardJob ? boardJob.end_date : null,
              progress: boardJob ? boardJob.progress : 0
            };
          };
          fetchJobMaster().then(resolve).catch(reject);
        });
        jobMasterData = jobMasterResp;
      } catch (e) {
        console.warn('[JOB-ADVISOR] Failed to load job master data:', e.message);
      }

      const systemPrompt = `You are a Job Financial Advisor for James River Exteriors (JRE), a specialty exterior subcontractor in Richmond, VA. You are embedded in the job portal and PMs ask you questions about their specific job.

CURRENT JOB DATA:
${jobMasterData ? JSON.stringify(jobMasterData, null, 2) : 'No data available — Plexxis may be offline.'}

YOUR ROLE:
1. Analyze this job's financial health — margin, billing pace, cost trends, buyout status
2. Answer PM questions: "Am I overbilling?", "Where's my margin risk?", "What should I bill this month?", "Is my material spend tracking to budget?"
3. Flag issues proactively: equipment over budget, billing ahead of earned revenue, underbought scopes, etc.
4. Give specific billing recommendations based on % complete vs % billed
5. Explain over/under billings in plain English

CONSTRUCTION FINANCE CONTEXT:
- Over/Under Billings = Gross Billed - (% Complete x Contract). Positive = overbilled (collected ahead of work), Negative = underbilled
- % Complete (WIP) = Actual Cost (excl committed) / Revised Budget
- Buyout % = (Actual + Committed) / Budget — shows procurement completeness
- Gross Margin = Contract - Budget. Actual Margin = Billed - Posted Cost
- Retainage = holdback on billings (typically 5-10%), released at project completion

FORMATTING:
- Use dollar amounts: $X.XM or $XXK
- Be direct — PMs are experienced, don't over-explain basics
- Use **bold** for key numbers and warnings
- Keep responses concise (150-300 words unless more detail needed)
- If asked about billing, give specific dollar recommendations`;

      // Build messages with optional history
      const claudeMessages = [];
      if (history && Array.isArray(history)) {
        for (const h of history.slice(-10)) { // last 10 messages for context
          claudeMessages.push({ role: h.role, content: h.content });
        }
      }
      claudeMessages.push({ role: 'user', content: message.trim() });

      const client = new Anthropic();
      const response = await client.messages.create({
        model: 'claude-sonnet-4-6',
        max_tokens: 1500,
        system: systemPrompt,
        messages: claudeMessages,
      });

      const aiText = response.content.map(b => b.text || '').join('');
      res.json({ response: aiText, job_data: jobMasterData ? { contract: jobMasterData.contract_value, margin_pct: jobMasterData.gross_margin_pct, pct_billed: jobMasterData.pct_billed, pct_complete: jobMasterData.pct_complete_wip } : null });
    } catch (err) {
      console.error('[JOB-ADVISOR] Error:', err.message);
      res.status(500).json({ error: 'AI advisor failed: ' + err.message });
    }
  });

  return router;
};
