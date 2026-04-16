const express = require('express');
const router = express.Router();

function isMaterialSovLine(line) {
  const desc = (line.description || '').toLowerCase();
  const type = (line.contract_type || '').toLowerCase();
  if (desc.includes('labor'))           return false;
  if (desc.includes('mobilization'))    return false;
  if (desc.includes('preconstruction')) return false;
  if (desc.includes('material'))        return true;
  if (type === 'change order')          return true;
  return false;
}

module.exports = function({ db, stmts, safeError, requireAuth, getPlexxis }) {

// ── MATERIAL INTELLIGENCE ──
// Overview: all active cost projections
router.get('/api/plexxis/intel/overview', requireAuth, async (req, res) => {
  const plexxis = getPlexxis();
  if (!plexxis) return res.status(503).json({ error: 'Plexxis integration not configured' });
  try {
    const [allBVA, projections] = await Promise.all([
  plexxis.getAllBudgetVsActual(),
  plexxis.getAllCostProjections()
]);

// Use board's active jobs as the filter — Plexxis status is unreliable for commercial jobs
const boardActiveJobs = stmts.getAllJobsFlat.all()
  .filter(j => j.status !== 'done' && j.job_number);
const activeJobNumbers = new Set(boardActiveJobs.map(j => j.job_number));

    // Projection lookup for enrichment (job_name, estimator, job_group)
    const projMap = {};
    for (const p of projections) projMap[p.job_number] = p;

    // Material line identification
    function isMaterial(row) {
      const et = (row.expense_type || '').toLowerCase();
      const cc = (row.cost_code || '');
      return et.includes('material') || cc.endsWith('.02');
    }

    const byJob = {};
    for (const row of allBVA) {
      const jn = row.job_number;
      if (!jn) continue;
      if (!byJob[jn]) {
        byJob[jn] = {
          job_number:         jn,
          material_budget:    0,
          material_posted:    0,
          material_committed: 0,
        };
      }
      if (isMaterial(row)) {
        byJob[jn].material_budget    += row.cost_budget_revised || row.cost_budget_original || 0;
        byJob[jn].material_posted    += row.cost_actual_posted  || 0;
        byJob[jn].material_committed += row.cost_actual_committed || 0;
      }
    }

    const jobs = [];
    for (const [jn, j] of Object.entries(byJob)) {
      if (!activeJobNumbers.has(jn)) continue;
      if (j.material_budget <= 0) continue;

      const proj = projMap[jn] || {};
      const pct_used          = j.material_budget > 0 ? Math.round((j.material_posted / j.material_budget) * 100) : 0;
      const pct_with_committed = j.material_budget > 0 ? Math.round(((j.material_posted + j.material_committed) / j.material_budget) * 100) : 0;
      const variance          = j.material_budget - j.material_posted - j.material_committed;

      let status = 'ok';
      if (pct_with_committed > 100) status = 'overrun';
      else if (pct_with_committed > 90) status = 'warning';

      jobs.push({
        job_number:                    jn,
        job_name:                      proj.job_name    || jn,
        pm:                            proj.estimator   || '',
        division:                      proj.job_group   || '',
        material_budget:               j.material_budget,
        material_posted:               j.material_posted,
        material_committed:            j.material_committed,
        material_variance_with_committed: variance,
        material_pct_used:             pct_used,
        material_pct_with_committed:   pct_with_committed,
        status
      });
    }

    // Sort: overruns first, then warnings, then by job_number
    const statusOrder = { overrun: 0, warning: 1, ok: 2 };
    jobs.sort((a, b) => (statusOrder[a.status] - statusOrder[b.status]) || a.job_number.localeCompare(b.job_number));

    const overruns = jobs.filter(j => j.status === 'overrun').length;
    const warnings = jobs.filter(j => j.status === 'warning').length;

    res.json({
      total_jobs:               jobs.length,
      overruns,
      warnings,
      total_material_budget:    jobs.reduce((s, j) => s + j.material_budget,    0),
      total_material_posted:    jobs.reduce((s, j) => s + j.material_posted,    0),
      total_material_committed: jobs.reduce((s, j) => s + j.material_committed, 0),
      jobs
    });
  } catch (err) {
    console.error('Intel overview error:', err.message);
    res.status(500).json({ error: 'Failed to fetch material intelligence data' });
  }
});

// Per-job: budget vs actual detail broken out by cost code / expense type
router.get('/api/plexxis/intel/job/:jobNumber', requireAuth, async (req, res) => {
  const plexxis = getPlexxis();
  if (!plexxis) return res.status(503).json({ error: 'Plexxis integration not configured' });
  try {
    const jobNumber = req.params.jobNumber;
    const [bvaRows, projections] = await Promise.all([
      plexxis.getJobBudgetVsActual(jobNumber),
      plexxis.getJobCostProjections(jobNumber)
    ]);

    const proj = projections[0] || {};

    function isMaterial(row) {
      const et = (row.expense_type || '').toLowerCase();
      const cc = (row.cost_code || '');
      return et.includes('material') || cc.endsWith('.02');
    }

    const lines = bvaRows.map(row => {
      const budget_revised    = row.cost_budget_revised || row.cost_budget_original || 0;
      const actual_total      = row.cost_actual_total   || 0;
      const actual_committed  = row.cost_actual_committed || 0;
      const variance          = budget_revised - actual_total - actual_committed;
      return {
        cost_code:        row.cost_code      || '',
        division:         row.division       || '',
        expense_type:     row.expense_type   || '',
        budget_revised,
        actual_total,
        actual_committed,
        variance,
        is_material:      isMaterial(row)
      };
    });

    const totals = {
      budget_revised:   lines.reduce((s, l) => s + l.budget_revised,   0),
      actual_total:     lines.reduce((s, l) => s + l.actual_total,     0),
      actual_committed: lines.reduce((s, l) => s + l.actual_committed, 0),
      variance:         lines.reduce((s, l) => s + l.variance,         0),
    };

    res.json({
      bva: {
        job_name: proj.job_name || jobNumber,
        lines,
        totals
      }
    });
  } catch (err) {
    console.error('Intel job error:', err.message);
    res.status(500).json({ error: 'Failed to fetch job intel' });
  }
});

// ─────────────────────────────────────────────────────────────
// BILLING ENGINE — SOV LINE MODEL
//
// Source of truth: Plexxis /progress_billing_details
// Each SOV line has:
//   total_subcontract  — Scheduled Value (G703 Col C)
//   total_approved     — Billed to Date cumulative (G703 Col G)
//   outstanding_amount — Balance remaining, pre-calculated by Plexxis
//
// Formula:  billable = outstanding_amount × aggressiveness%
//
// Cost to Release = BVA material actual_posted + actual_committed
//   What Sky actually paid / committed at vendors for this job's material.
//   Source: /job_budget_vs_actual, lines where expense_type includes "material"
//
// Margin = billable − cost_to_release
//
// Material SOV line filter (isMaterialSovLine):
//   INCLUDE: description contains "material" (case-insensitive)
//   INCLUDE: contract_type === "Change Order"
//   EXCLUDE: description contains "labor", "mobilization", "preconstruction"
// ─────────────────────────────────────────────────────────────

// Create new billing cycle
router.post('/api/billing/cycles', requireAuth, async (req, res) => {
  const plexxis = getPlexxis();
  try {
    const { cycle_month, cycle_year, aggressiveness = 100, notes } = req.body;
    if (!cycle_month || !cycle_year) return res.status(400).json({ error: 'cycle_month and cycle_year required' });

    const existing = stmts.getBillingCycleByMonth.get(cycle_month, cycle_year);
    if (existing) return res.status(409).json({ error: 'A cycle already exists for this month', cycle: existing });

    const target_date = `${cycle_year}-${String(cycle_month).padStart(2,'0')}-19`;
    const aggPct = Math.min(100, Math.max(0, Number(aggressiveness))) / 100;

    // TWO sources of eligible jobs:
    // 1. Jobs with confirmed optimizer for this cycle month → always included
    // 2. Original billable-jobs filter (material_status + status) as unconfirmed fallback
    const confirmedRows = stmts.getOptimizerConfirmationsByCycle.all(cycle_month, cycle_year);
    const confirmedJobIds = new Set(confirmedRows.map(c => c.job_id));

    // Fetch confirmed jobs directly
    const confirmedJobs = confirmedJobIds.size > 0
      ? Array.from(confirmedJobIds).map(id => stmts.getJobById.get(id)).filter(Boolean)
      : [];

    // Fallback: original billable jobs query (unconfirmed)
    const fallbackJobs = stmts.getBillableJobs.all().filter(j => !confirmedJobIds.has(j.id));

    const allEligibleJobs = [...confirmedJobs, ...fallbackJobs];
    console.log(`Billing: ${confirmedJobs.length} confirmed + ${fallbackJobs.length} unconfirmed = ${allEligibleJobs.length} eligible`);

    // Deduplicate by job_number|division.
    // Key includes division so Package Project children (each a different trade on the same
    // job_number) each get their own billing item. Without the division suffix, only the first
    // qualifying child would be kept and the rest silently dropped (e.g. VA Home Masonry lost).
    // Simple standalone jobs have a unique job_number so the key is effectively just job_number.
    const jobsByKey = new Map();
    for (const job of allEligibleJobs) {
      if (!job.job_number) {
        // No job_number → include as-is (board-only job, won't call Plexxis)
        jobsByKey.set(`__id_${job.id}`, job);
        continue;
      }
      const key = `${job.job_number}|${job.division}`;
      if (!jobsByKey.has(key)) {
        jobsByKey.set(key, job);
      }
    }
    const eligibleJobs = Array.from(jobsByKey.values());
    if (allEligibleJobs.length !== eligibleJobs.length) {
      console.log(`Billing: deduped ${allEligibleJobs.length} eligible rows → ${eligibleJobs.length} unique job+trade combos (${allEligibleJobs.length - eligibleJobs.length} true duplicates removed)`);
    }

    const cycleResult = stmts.createBillingCycle.run({
      cycle_month, cycle_year, target_date,
      aggressiveness: Math.round(aggPct * 100),
      status: 'draft',
      generated_by: req.user.id
    });
    const cycleId = cycleResult.lastInsertRowid;

    const BATCH = 8;
    let totalBillable = 0, totalCost = 0, totalMargin = 0;
    const items = [];

    for (let i = 0; i < eligibleJobs.length; i += BATCH) {
      const batch = eligibleJobs.slice(i, i + BATCH);
      await Promise.all(batch.map(async (job) => {
        let materialLines = [];
        let totalOutstanding = 0;
        let costToRelease = 0;
        let neverBilled = false;
        let usedConfirmed = false;

        // PM confirmation trumps live Plexxis data — if the PM confirmed the
        // Billing Optimizer for this cycle month, use their locked-in totals.
        const confirmed = stmts.getOptimizerConfirmation.get(job.id, cycle_month, cycle_year);
        if (confirmed) {
          totalOutstanding = confirmed.total_available || 0;
          costToRelease = confirmed.total_cost || 0;
          usedConfirmed = true;
          try {
            const snap = confirmed.snapshot_json ? JSON.parse(confirmed.snapshot_json) : null;
            if (snap && Array.isArray(snap.lines)) {
              materialLines = snap.lines.map(l => ({
                description: l.description,
                contract_type: 'Material',
                outstanding_amount: l.available || 0,
              }));
            }
          } catch (e) { /* snapshot parse best-effort */ }
        }

        if (!usedConfirmed && job.job_number && plexxis) {
          try {
            // SOV lines → billable amount
            // CRITICAL: filter to latest revision only. /progress_billing_details returns one row
            // per billing application per SOV line. Jobs billed multiple times (e.g. Seminole) will
            // have duplicate lines — summing all of them inflates outstanding amounts by Nx.
            const details = await plexxis.getJobProgressBillingDetails(job.job_number);

            if (details.length > 0) {
              // Normal path: job has at least one billing application — deduplicate to latest revision
              const latestDetails = details.filter(d => d.pb_detail_id === d.latest_rev_pb_detail_id);
              materialLines = latestDetails.filter(isMaterialSovLine);
              totalOutstanding = materialLines.reduce((s, l) => s + (l.outstanding_amount || 0), 0);
            } else {
              // Never-billed fallback: /progress_billing_details returns zero rows when no billing
              // application has ever been created for this job in Plexxis.
              // Fall back to /contracts scheduled values — since nothing has been billed yet,
              // outstanding = full contract_value.
              neverBilled = true;
              const contracts = await plexxis.getJobContracts(job.job_number);
              const contractLines = contracts.map(c => ({
                description:        c.description         || c.contract_description || c.subsection_name || '',
                contract_type:      c.contract_type       || c.contract_style       || '',
                outstanding_amount: c.contract_value      || c.total_subcontract    || 0,
              }));
              materialLines = contractLines.filter(isMaterialSovLine);
              totalOutstanding = materialLines.reduce((s, l) => s + (l.outstanding_amount || 0), 0);
              if (totalOutstanding > 0) {
                console.log(`Billing: never-billed fallback OK for ${job.job_number} — ${materialLines.length} contract line(s), $${Math.round(totalOutstanding).toLocaleString()} billable`);
              } else {
                console.log(`Billing: never-billed fallback for ${job.job_number} — no material contract lines matched (${contracts.length} total contracts)`);
              }
            }
          } catch (e) {
            console.warn(`Billing: skipped SOV fetch for ${job.job_number}: ${e.message}`);
          }

          try {
            // BVA material lines → cost to release (what Sky paid/committed at vendors)
            // Trade-scoped: only includes cost codes matching this job's division
            // (e.g. Cedarfield EIFS billing sees 07.20/09.24 lines only, not Windows/other trades)
            // Package Project and other unmapped divisions fall back to all material lines.
            costToRelease = await plexxis.getTradeMatCost(job.job_number, job.division);
          } catch (e) {
            console.warn(`Billing: skipped BVA fetch for ${job.job_number}: ${e.message}`);
          }
        }

        if (totalOutstanding <= 0) return;

        const billableAmount = totalOutstanding * aggPct;
        const costAmount     = costToRelease    * aggPct;
        const marginAmount   = billableAmount   - costAmount;
        const marginPct      = billableAmount > 0 ? (marginAmount / billableAmount) * 100 : 0;

        items.push({ job, materialLines, totalOutstanding, costToRelease, billableAmount, costAmount, marginAmount, marginPct, neverBilled, usedConfirmed });
        totalBillable += billableAmount;
        totalCost     += costAmount;
        totalMargin   += marginAmount;
      }));
    }

    // Insert job-level items and their SOV lines
    for (const { job, materialLines, totalOutstanding, costToRelease, billableAmount, costAmount, marginAmount, marginPct, neverBilled, usedConfirmed } of items) {
      const noteParts = [];
      if (usedConfirmed) noteParts.push('\u2713 PM-confirmed optimizer snapshot');
      if (neverBilled) noteParts.push('\u26a0\ufe0f No prior pay app in Plexxis \u2014 amounts from contract scheduled values');
      const itemResult = stmts.createBillingItem.run({
        cycle_id:        cycleId,
        job_id:          job.id,
        job_name:        job.name,
        job_number:      job.job_number || null,
        division:        job.division,
        pm:              job.pm,
        material_status: job.material_status,
        contract_value:  totalOutstanding,  // SOV outstanding — the billable base (stored at 100% for recalc)
        material_cost:   costToRelease,     // BVA actual+committed material cost (stored at 100% for recalc)
        billable_amount: billableAmount,
        margin_amount:   marginAmount,
        margin_pct:      marginPct,
        item_status:     'pending',
        notes:           noteParts.length ? noteParts.join(' \u00b7 ') : null
      });
      const itemId = itemResult.lastInsertRowid;

      // SOV line detail — skipped for never-billed jobs (no pb_detail_id available from contracts)
      if (!neverBilled && stmts.createBillingSovLine) {
        try {
          for (const line of materialLines) {
            stmts.createBillingSovLine.run({
              cycle_id:           cycleId,
              item_id:            itemId,
              job_id:             job.id,
              job_number:         job.job_number || null,
              pb_detail_id:       line.pb_detail_id       || null,
              seq:                line.seq                 || null,
              group_name:         line.group_name          || null,
              description:        line.description         || null,
              contract_ref:       line.contract_ref        || null,
              contract_type:      line.contract_type       || null,
              total_subcontract:  line.total_subcontract   || 0,
              total_approved:     line.total_approved      || 0,
              outstanding_amount: line.outstanding_amount  || 0,
              billable_amount:    (line.outstanding_amount || 0) * aggPct,
            });
          }
        } catch (sovErr) {
          console.warn(`SOV line insert skipped for ${job.job_number}: ${sovErr.message}`);
        }
      }
    }

    stmts.updateBillingCycle.run({
      id:             cycleId,
      status:         'draft',
      total_billable: totalBillable,
      total_cost:     totalCost,
      total_margin:   totalMargin,
      items_count:    items.length,
      aggressiveness: Math.round(aggPct * 100),
      notes:          notes || null
    });

    const cycle     = stmts.getBillingCycle.get(cycleId);
    const lineItems = stmts.getBillingItemsByCycle.all(cycleId);
    res.json({ cycle, items: lineItems });
  } catch (err) {
    console.error('Create billing cycle error:', err.message);
    res.status(500).json({ error: safeError(err) });
  }
});

// List all billing cycles
router.get('/api/billing/cycles', requireAuth, (req, res) => {
  try {
    const cycles = stmts.getAllBillingCycles.all();
    res.json(cycles);
  } catch (err) {
    res.status(500).json({ error: safeError(err) });
  }
});

// Get single cycle with line items
router.get('/api/billing/cycles/:id', requireAuth, (req, res) => {
  try {
    const cycle = stmts.getBillingCycle.get(Number(req.params.id));
    if (!cycle) return res.status(404).json({ error: 'Cycle not found' });
    const items = stmts.getBillingItemsByCycle.all(cycle.id);
    res.json({ cycle, items });
  } catch (err) {
    res.status(500).json({ error: safeError(err) });
  }
});

// Update cycle aggressiveness / notes — recalculates billable amounts from stored SOV outstanding_amount
router.put('/api/billing/cycles/:id', requireAuth, (req, res) => {
  try {
    const cycle = stmts.getBillingCycle.get(Number(req.params.id));
    if (!cycle) return res.status(404).json({ error: 'Cycle not found' });
    if (cycle.status === 'submitted') return res.status(400).json({ error: 'Cannot edit a submitted cycle' });

    const { aggressiveness, notes, status } = req.body;
    const aggPct = Math.min(100, Math.max(0, Number(aggressiveness ?? cycle.aggressiveness))) / 100;

    const items = stmts.getBillingItemsByCycle.all(cycle.id);
    let totalBillable = 0, totalCost = 0, totalMargin = 0;

    for (const item of items) {
      const sovLines = stmts.getBillingSovLinesByItem.all(item.id);
      let itemBillable = 0;

      if (sovLines.length > 0) {
        // SOV-based recalc: outstanding_amount is the immutable snapshot from cycle creation
        for (const line of sovLines) {
          const lineBillable = (line.outstanding_amount || 0) * aggPct;
          stmts.updateBillingSovLine.run({ id: line.id, billable_amount: lineBillable });
          itemBillable += lineBillable;
        }
      } else {
        // Fallback for pre-rebuild cycles: contract_value stored the full outstanding base
        itemBillable = item.contract_value * aggPct;
      }

      stmts.updateBillingItem.run({
        id:               item.id,
        has_photos:       item.has_photos,
        has_bill_of_sale: item.has_bill_of_sale,
        has_coi:          item.has_coi,
        doc_complete:     item.doc_complete,
        item_status:      item.item_status,
        notes:            item.notes,
        billable_amount:  itemBillable,
        margin_amount:    itemBillable - (item.material_cost * aggPct),
        margin_pct:       itemBillable > 0 ? ((itemBillable - (item.material_cost * aggPct)) / itemBillable) * 100 : 0
      });

      totalBillable += itemBillable;
      totalCost     += item.material_cost * aggPct;
      totalMargin   += itemBillable - (item.material_cost * aggPct);
    }

    stmts.updateBillingCycle.run({
      id:             cycle.id,
      status:         status || cycle.status,
      total_billable: totalBillable,
      total_cost:     totalCost,
      total_margin:   totalMargin,
      items_count:    items.length,
      aggressiveness: Math.round(aggPct * 100),
      notes:          notes !== undefined ? notes : cycle.notes
    });

    const updated      = stmts.getBillingCycle.get(cycle.id);
    const updatedItems = stmts.getBillingItemsByCycle.all(cycle.id);
    res.json({ cycle: updated, items: updatedItems });
  } catch (err) {
    res.status(500).json({ error: safeError(err) });
  }
});

// Submit cycle (lock it)
router.post('/api/billing/cycles/:id/submit', requireAuth, (req, res) => {
  try {
    const cycle = stmts.getBillingCycle.get(Number(req.params.id));
    if (!cycle) return res.status(404).json({ error: 'Cycle not found' });
    stmts.submitBillingCycle.run(req.user.id, cycle.id);

    // Auto-advance jobs to 'billed' if all 3 docs are complete and item is not excluded
    const items = stmts.getBillingItemsByCycle.all(cycle.id);
    const advanceStmt = db.prepare(`UPDATE jobs SET material_status='billed', updated_at=datetime('now') WHERE id=?`);
    let advancedCount = 0;
    for (const item of items) {
      if (item.doc_complete && item.item_status !== 'excluded') {
        advanceStmt.run(item.job_id);
        advancedCount++;
      }
    }
    console.log(`Billing cycle ${cycle.id} submitted — ${advancedCount} jobs advanced to 'billed'`);
    res.json({ success: true, cycle: stmts.getBillingCycle.get(cycle.id), advanced_count: advancedCount });
  } catch (err) {
    res.status(500).json({ error: safeError(err) });
  }
});

// Delete cycle (draft only)
router.delete('/api/billing/cycles/:id', requireAuth, (req, res) => {
  try {
    const cycle = stmts.getBillingCycle.get(Number(req.params.id));
    if (!cycle) return res.status(404).json({ error: 'Cycle not found' });
    if (cycle.status === 'submitted') return res.status(400).json({ error: 'Cannot delete a submitted cycle' });
    stmts.deleteBillingCycle.run(cycle.id);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: safeError(err) });
  }
});

// Update individual billing line item (docs, override amount, status, notes)
router.put('/api/billing/items/:id', requireAuth, (req, res) => {
  try {
    const item = stmts.getBillingItem.get(Number(req.params.id));
    if (!item) return res.status(404).json({ error: 'Item not found' });
    const { has_photos, has_bill_of_sale, has_coi, item_status, notes, billable_amount } = req.body;

    const newPhotos = has_photos       !== undefined ? has_photos       : item.has_photos;
    const newBos    = has_bill_of_sale !== undefined ? has_bill_of_sale : item.has_bill_of_sale;
    const newCoi    = has_coi          !== undefined ? has_coi          : item.has_coi;
    const autoDocComplete = (newPhotos && newBos && newCoi) ? 1 : 0;

    const newBillable = billable_amount !== undefined ? billable_amount : item.billable_amount;
    const cycle = stmts.getBillingCycle.get(item.cycle_id);
    const aggPct = cycle ? (cycle.aggressiveness / 100) : 1;
    const newCost = item.material_cost * aggPct;
    const newMargin = newBillable - newCost;
    const newMarginPct = newBillable > 0 ? (newMargin / newBillable) * 100 : 0;

    stmts.updateBillingItem.run({
      id:               item.id,
      has_photos:       newPhotos,
      has_bill_of_sale: newBos,
      has_coi:          newCoi,
      doc_complete:     autoDocComplete,
      item_status:      item_status !== undefined ? item_status : item.item_status,
      notes:            notes       !== undefined ? notes       : item.notes,
      billable_amount:  newBillable,
      margin_amount:    newMargin,
      margin_pct:       newMarginPct
    });
    res.json({ success: true, item: stmts.getBillingItem.get(item.id) });
  } catch (err) {
    res.status(500).json({ error: safeError(err) });
  }
});

// Get SOV line detail for a billing item (drill-down view)
router.get('/api/billing/items/:id/sov-lines', requireAuth, (req, res) => {
  try {
    const item = stmts.getBillingItem.get(Number(req.params.id));
    if (!item) return res.status(404).json({ error: 'Item not found' });
    const lines = stmts.getBillingSovLinesByItem.all(item.id);
    res.json({ item_id: item.id, job_name: item.job_name, job_number: item.job_number, lines });
  } catch (err) {
    res.status(500).json({ error: safeError(err) });
  }
});

// ── SKY ORDERING QUEUE ──
// Jobs at approved → received stages — Erin's daily ordering view
// Sky Ordering Queue — PO-centric view of material flowing through Sky
// Statuses: needs_order → ordered → received → delivered
router.get('/api/sky/queue', requireAuth, (req, res) => {
  try {
    // Get all POs that are in the Sky pipeline (approved or sent, routed through Sky)
    const pos = db.prepare(`
      SELECT tpo.id, tpo.job_id, tpo.vendor_name, tpo.manufacturer, tpo.total, tpo.status,
             tpo.sky_status, tpo.target_delivery_date, tpo.created_at, tpo.approved_at,
             tpo.sky_ordered_at, tpo.sky_received_at, tpo.sky_delivered_at,
             tpo.is_sky_routed, tpo.material_confirmed_by,
             j.name as job_name, j.job_number, j.division, j.pm, j.location,
             j.start_date,
             CAST((julianday(j.start_date) - julianday('now')) AS INTEGER) as days_to_start,
             COUNT(tpi.id) as item_count,
             GROUP_CONCAT(tpi.description, '||') as item_descriptions
      FROM temp_purchase_orders tpo
      JOIN jobs j ON tpo.job_id = j.id
      LEFT JOIN temp_po_items tpi ON tpi.temp_po_id = tpo.id
      WHERE tpo.status IN ('approved','sent','ordered')
        AND j.status IN ('active','pending','delayed','demobilizing')
      GROUP BY tpo.id
      ORDER BY
        CASE tpo.sky_status
          WHEN 'needs_order' THEN 1
          WHEN 'ordered' THEN 2
          WHEN 'received' THEN 3
          WHEN 'delivered' THEN 4
          ELSE 0
        END,
        j.start_date ASC
    `).all();

    // Auto-assign sky_status for POs that don't have one yet
    for (const po of pos) {
      if (!po.sky_status) {
        po.sky_status = 'needs_order';
      }
      // Parse item descriptions
      po.items_preview = (po.item_descriptions || '').split('||').filter(function(d) { return d && d !== 'null'; }).slice(0, 6);
      delete po.item_descriptions;
    }

    res.json({
      pos: pos,
      summary: {
        total: pos.length,
        needs_order: pos.filter(function(p) { return !p.sky_status || p.sky_status === 'needs_order'; }).length,
        ordered: pos.filter(function(p) { return p.sky_status === 'ordered'; }).length,
        received: pos.filter(function(p) { return p.sky_status === 'received'; }).length,
        delivered: pos.filter(function(p) { return p.sky_status === 'delivered'; }).length,
      }
    });
  } catch (e) {
    res.status(500).json({ error: safeError(e) });
  }
});

// PATCH /api/sky/queue/:poId/status — Update Sky pipeline status for a PO
router.patch('/api/sky/queue/:poId/status', requireAuth, (req, res) => {
  try {
    const poId = parseInt(req.params.poId);
    const { sky_status } = req.body;
    const valid = ['needs_order', 'ordered', 'received', 'delivered'];
    if (!valid.includes(sky_status)) return res.status(400).json({ error: 'Invalid sky_status. Must be: ' + valid.join(', ') });

    const po = db.prepare('SELECT * FROM temp_purchase_orders WHERE id = ?').get(poId);
    if (!po) return res.status(404).json({ error: 'PO not found' });

    // Set timestamp for the transition
    const now = new Date().toISOString();
    const updates = { sky_status };
    if (sky_status === 'ordered') updates.sky_ordered_at = now;
    if (sky_status === 'received') updates.sky_received_at = now;
    if (sky_status === 'delivered') updates.sky_delivered_at = now;

    const sets = Object.keys(updates).map(function(k) { return k + ' = ?'; }).join(', ');
    const vals = Object.values(updates);
    vals.push(poId);
    db.prepare('UPDATE temp_purchase_orders SET ' + sets + ", updated_at = datetime('now') WHERE id = ?").run(...vals);

    // Auto-create delivery record when marked as delivered
    if (sky_status === 'delivered') {
      try {
        const items = db.prepare('SELECT description, qty, unit FROM temp_po_items WHERE temp_po_id = ?').all(poId);
        const itemSummary = items.map(function(i) { return i.description; }).join(', ');
        const job = stmts.getJobById.get(po.job_id);
        stmts.insertDelivery.run({
          job_id: po.job_id,
          delivery_type: 'one_time',
          description: 'Sky Delivery — ' + (po.vendor_name || 'PO #' + poId),
          vendor: 'Sky Building Supply',
          po_reference: 'PO-' + poId,
          material_items: itemSummary.substring(0, 500),
          delivery_date: new Date().toISOString().split('T')[0],
          delivery_time: null,
          recurrence_day: null,
          recurrence_end_date: null,
          laydown_zone: null,
          status: 'delivered',
          notes: items.length + ' items from ' + (po.vendor_name || 'Sky'),
          created_by: req.user.display_name || 'Sky',
        });
      } catch (e) { console.error('[Sky Queue] Auto-delivery creation failed:', e.message); }
    }

    // Remove delivery record if reverting from delivered
    if (sky_status !== 'delivered' && po.sky_status === 'delivered') {
      try {
        db.prepare("DELETE FROM deliveries WHERE job_id = ? AND po_reference = ?").run(po.job_id, 'PO-' + poId);
      } catch (e) { /* ignore */ }
    }

    res.json({ ok: true, po_id: poId, sky_status });
  } catch (e) {
    res.status(500).json({ error: safeError(e) });
  }
});

// ═══════════════════════════════════════════
// BILLING ACTION QUEUE — Request / Approve / Dismiss
// ═══════════════════════════════════════════

// POST /api/billing/requests — Create billing request (any authenticated user)
router.post('/api/billing/requests', requireAuth, (req, res) => {
  try {
    const { job_id, amount_type, amount_value, notes } = req.body;
    if (!job_id) return res.status(400).json({ error: 'job_id required' });
    const job = stmts.getJobById.get(parseInt(job_id));
    if (!job) return res.status(404).json({ error: 'Job not found' });

    const result = stmts.insertBillingRequest.run({
      job_id: job.id, job_number: job.job_number || '', job_name: job.name,
      requested_by: req.user.display_name || req.user.username,
      via: 'board', amount_type: amount_type || 'percent',
      amount_value: amount_value || 100, notes: notes || null,
    });

    console.log('[BILLING] Request created:', result.lastInsertRowid, 'job:', job.job_number, 'by:', req.user.username);

    // Broadcast via SSE if available
    try {
      const comms = require('./comms');
      if (comms.broadcastToAll) comms.broadcastToAll('billing_request', { id: result.lastInsertRowid, job_number: job.job_number, requested_by: req.user.display_name });
    } catch(e) { /* comms not loaded yet */ }

    res.json({ success: true, id: result.lastInsertRowid });
  } catch (e) {
    console.error('[BILLING] Request error:', e);
    res.status(500).json({ error: safeError(e) });
  }
});

// GET /api/billing/requests — List requests (admin/office only)
router.get('/api/billing/requests', requireAuth, (req, res) => {
  try {
    if (!['admin','office'].includes(req.user.role)) return res.status(403).json({ error: 'Admin or office role required' });
    const filter = req.query.filter;
    const requests = filter === 'all' ? stmts.getAllBillingRequests.all() : stmts.getPendingBillingRequests.all();
    const pendingCount = stmts.getPendingBillingCount.get('pending');
    res.json({ requests, pending_count: pendingCount ? pendingCount.count : 0 });
  } catch (e) {
    res.status(500).json({ error: safeError(e) });
  }
});

// GET /api/billing/requests/count — Pending count for badge
router.get('/api/billing/requests/count', requireAuth, (req, res) => {
  try {
    const row = stmts.getPendingBillingCount.get('pending');
    res.json({ count: row ? row.count : 0 });
  } catch (e) {
    res.json({ count: 0 });
  }
});

// POST /api/billing/requests/:id/approve — Approve + create billing item
router.post('/api/billing/requests/:id/approve', requireAuth, (req, res) => {
  try {
    if (!['admin','office'].includes(req.user.role)) return res.status(403).json({ error: 'Admin or office role required' });
    const br = stmts.getBillingRequestById.get(parseInt(req.params.id));
    if (!br) return res.status(404).json({ error: 'Request not found' });
    if (br.status !== 'pending') return res.status(400).json({ error: 'Request already ' + br.status });

    stmts.approveBillingRequest.run(req.user.username, br.id);

    console.log('[BILLING] Approved request:', br.id, 'job:', br.job_number, 'by:', req.user.username, 'at:', br.amount_value + '%');

    // Broadcast approval
    try {
      const comms = require('./comms');
      if (comms.broadcastToAll) comms.broadcastToAll('billing_approved', { id: br.id, job_number: br.job_number });
    } catch(e) { /* comms not loaded yet */ }

    res.json({ success: true });
  } catch (e) {
    console.error('[BILLING] Approve error:', e);
    res.status(500).json({ error: safeError(e) });
  }
});

// POST /api/billing/requests/:id/dismiss — Dismiss request
router.post('/api/billing/requests/:id/dismiss', requireAuth, (req, res) => {
  try {
    if (!['admin','office'].includes(req.user.role)) return res.status(403).json({ error: 'Admin or office role required' });
    const br = stmts.getBillingRequestById.get(parseInt(req.params.id));
    if (!br) return res.status(404).json({ error: 'Request not found' });
    if (br.status !== 'pending') return res.status(400).json({ error: 'Request already ' + br.status });

    stmts.dismissBillingRequest.run(req.user.username, br.id);
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: safeError(e) });
  }
});

// ══════════════════════════════════════════════════════════════
// MATERIAL PULL-FORWARD OPTIMIZER
// ══════════════════════════════════════════════════════════════

// GET /api/billing/pull-forward?month=4&year=2026
router.get('/api/billing/pull-forward', requireAuth, (req, res) => {
  const month = parseInt(req.query.month) || (new Date().getMonth() + 1);
  const year = parseInt(req.query.year) || new Date().getFullYear();

  try {
    // Get all active jobs with worksheet data
    const activeJobs = db.prepare(
      "SELECT j.id, j.name, j.job_number, j.division, j.pm, j.status, j.contract_value, " +
      "gi.contract_value as intake_cv, gi.gc_name " +
      "FROM jobs j LEFT JOIN genesis_intake gi ON gi.job_id = j.id " +
      "WHERE j.status IN ('active', 'pending') AND j.parent_id IS NULL"
    ).all();

    const opportunities = [];

    for (var i = 0; i < activeJobs.length; i++) {
      var job = activeJobs[i];
      // Get material budget from worksheet
      var wsItems = db.prepare(
        "SELECT SUM(extended_cost) as total_mat, COUNT(*) as mat_lines FROM job_worksheet_items WHERE job_id = ? AND expense_type = 'Material'"
      ).get(job.id);

      var matBudget = (wsItems && wsItems.total_mat) || 0;
      if (matBudget <= 0) continue;

      // Get open PO totals
      var openPOs = db.prepare(
        "SELECT SUM(tpo.total) as po_total, COUNT(*) as po_count FROM temp_purchase_orders tpo WHERE tpo.job_id = ? AND tpo.status NOT IN ('cancelled', 'closed')"
      ).get(job.id);

      var poTotal = (openPOs && openPOs.po_total) || 0;

      // Get contract value for margin calc
      var cv = job.contract_value || (job.intake_cv || 0);
      var margin = cv > 0 ? ((cv - matBudget) / cv * 100) : 0;
      var netCash = cv > 0 ? (poTotal * margin / 100) : 0;

      // Get COI status
      var coiReq = db.prepare("SELECT * FROM coi_requests WHERE job_id = ? ORDER BY requested_at DESC LIMIT 1").get(job.id);
      var coiStatus = coiReq ? coiReq.status : 'none';

      // Get billing item status (from most recent cycle)
      var billingItem = db.prepare(
        "SELECT bi.has_photos, bi.has_bill_of_sale, bi.has_coi, bi.item_status, bi.billable_amount " +
        "FROM billing_items bi JOIN billing_cycles bc ON bi.cycle_id = bc.id " +
        "WHERE bi.job_id = ? ORDER BY bc.cycle_year DESC, bc.cycle_month DESC LIMIT 1"
      ).get(job.id);

      opportunities.push({
        job_id: job.id,
        job_name: job.name,
        job_number: job.job_number,
        division: job.division,
        pm: job.pm,
        material_budget: matBudget,
        po_total: poTotal,
        contract_value: cv,
        margin_pct: Math.round(margin * 10) / 10,
        net_cash: Math.round(netCash),
        coi_status: coiStatus,
        has_photos: billingItem ? billingItem.has_photos : 0,
        has_bos: billingItem ? billingItem.has_bill_of_sale : 0,
        has_coi: billingItem ? billingItem.has_coi : 0,
        billing_status: billingItem ? billingItem.item_status : 'none',
        billable_amount: billingItem ? billingItem.billable_amount : 0,
      });
    }

    // Sort by net cash impact (highest first)
    opportunities.sort(function(a, b) { return b.net_cash - a.net_cash; });

    res.json({
      month: month, year: year,
      opportunities: opportunities,
      summary: {
        total_jobs: opportunities.length,
        total_material: opportunities.reduce(function(s, o) { return s + o.material_budget; }, 0),
        total_po: opportunities.reduce(function(s, o) { return s + o.po_total; }, 0),
        total_net_cash: opportunities.reduce(function(s, o) { return s + o.net_cash; }, 0),
      },
    });
  } catch (err) {
    res.status(500).json({ error: safeError(err) });
  }
});

return router;
};
