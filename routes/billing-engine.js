const express = require('express');
const router = express.Router();

module.exports = function ({ db, stmts, safeError, requireAuth, requireAdmin, getPlexxis }) {

  // ═══════════════════════════════════════════════════════════
  // F1/F2: SOV-TO-COST-CODE MAPPING
  // ═══════════════════════════════════════════════════════════

  router.get('/api/billing-engine/:jobId/sov-map', requireAuth, (req, res) => {
    try {
      var jobId = parseInt(req.params.jobId);
      var mappings = stmts.getSovCostCodeMap.all(jobId);

      // Available cost codes from worksheet items AND temp PO items
      var prefixSet = {};
      var wsItems = [];
      try { wsItems = stmts.getWorksheetItems.all(jobId); } catch(e) {}
      for (var w of wsItems) {
        if (w.cost_code) {
          var prefix = w.cost_code.substring(0, 5);
          if (!prefixSet[prefix]) prefixSet[prefix] = { prefix: prefix, count: 0, sample_descriptions: [] };
          prefixSet[prefix].count++;
          if (prefixSet[prefix].sample_descriptions.length < 3) prefixSet[prefix].sample_descriptions.push(w.description);
        }
      }
      // Also pull from temp PO items
      var poItems = [];
      try { poItems = db.prepare('SELECT tpi.cost_code, tpi.description FROM temp_po_items tpi JOIN temp_purchase_orders tpo ON tpi.temp_po_id = tpo.id WHERE tpo.job_id = ? AND tpi.cost_code IS NOT NULL').all(jobId); } catch(e) {}
      for (var p of poItems) {
        if (p.cost_code) {
          var prefix2 = p.cost_code.substring(0, 5);
          if (!prefixSet[prefix2]) prefixSet[prefix2] = { prefix: prefix2, count: 0, sample_descriptions: [] };
          prefixSet[prefix2].count++;
          if (prefixSet[prefix2].sample_descriptions.length < 3) prefixSet[prefix2].sample_descriptions.push(p.description);
        }
      }

      res.json({ mappings: mappings, available_cost_codes: Object.values(prefixSet) });
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  router.post('/api/billing-engine/:jobId/sov-map', requireAuth, (req, res) => {
    try {
      var jobId = parseInt(req.params.jobId);
      var b = req.body;
      if (!b.sov_line_id || !b.cost_code_prefix) return res.status(400).json({ error: 'sov_line_id and cost_code_prefix required' });
      stmts.insertSovCostCodeMap.run({ job_id: jobId, sov_line_id: b.sov_line_id, cost_code_prefix: b.cost_code_prefix });
      res.json({ ok: true, mappings: stmts.getSovCostCodeMap.all(jobId) });
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  router.delete('/api/billing-engine/:jobId/sov-map/:id', requireAuth, (req, res) => {
    try {
      stmts.deleteSovCostCodeMap.run(parseInt(req.params.id));
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  router.put('/api/billing-engine/:jobId/sov-map/:sovLineId', requireAuth, (req, res) => {
    try {
      var jobId = parseInt(req.params.jobId);
      var sovLineId = parseInt(req.params.sovLineId);
      var prefixes = req.body.cost_code_prefixes || [];

      stmts.deleteSovCostCodeMapByLine.run(jobId, sovLineId);
      for (var p of prefixes) {
        stmts.insertSovCostCodeMap.run({ job_id: jobId, sov_line_id: sovLineId, cost_code_prefix: p });
      }
      res.json({ ok: true, mappings: stmts.getSovCostCodeMapByLine.all(jobId, sovLineId) });
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  // ═══════════════════════════════════════════════════════════
  // F1.5: AUTO-SYNC SOV LINES + COST CODES FROM PLEXXIS
  // ═══════════════════════════════════════════════════════════

  router.post('/api/billing-engine/:jobId/sync-from-plexxis', requireAuth, async (req, res) => {
    try {
      var jobId = parseInt(req.params.jobId);
      var job = stmts.getJobById.get(jobId);
      if (!job || !job.job_number) return res.status(400).json({ error: 'Job has no Plexxis number' });

      var plexxis = getPlexxis();
      if (!plexxis) return res.status(503).json({ error: 'Plexxis not configured' });

      // 1. Fetch progress billing details (SOV lines)
      var pbDetails = [];
      try { pbDetails = await plexxis.getJobProgressBillingDetails(job.job_number); } catch(e) {}
      var sovLines = (pbDetails || []).filter(function(d) {
        return !d.latest_rev_pb_detail_id || String(d.pb_detail_id) === String(d.latest_rev_pb_detail_id);
      });

      if (sovLines.length === 0) return res.json({ error: 'No SOV lines in Plexxis', synced: 0 });

      // 2. Fetch contract details (has cost codes)
      var contractDetails = [];
      try { contractDetails = await plexxis.getJobContractDetails(job.job_number); } catch(e) {}

      // 3. Clear existing sov_config_lines for this job and recreate from Plexxis
      stmts.deleteSovConfigLinesByJob.run(jobId);

      var created = 0;
      var mapped = 0;
      for (var i = 0; i < sovLines.length; i++) {
        var sl = sovLines[i];
        var r = stmts.insertSovConfigLine.run({
          job_id: jobId,
          line_number: sl.seq || (i + 1),
          description: sl.description || 'Line ' + (i + 1),
          code: sl.code || null,
          group_name: sl.group_name || null,
          contract_amount: sl.total_subcontract || 0,
          actual_cost_ref: (sl.total_subcontract || 0) - (sl.outstanding_amount || 0),
          margin_pct: null,
          notes: null,
          created_by: 'Plexxis Sync',
        });
        var newLineId = r.lastInsertRowid;
        created++;

        // 4. Auto-map cost code — material lines only
        var slDesc = (sl.description || '').toLowerCase().trim();
        var isMaterialLine = slDesc.indexOf('material') >= 0;
        var mappedThis = false;

        // 4a. Try contract_details description match first
        if (isMaterialLine) {
          for (var cd of contractDetails) {
            var cdDesc = (cd.description || '').toLowerCase().trim();
            if (cdDesc === slDesc || cdDesc.indexOf(slDesc) >= 0 || slDesc.indexOf(cdDesc) >= 0) {
              if (cd.cost_code) {
                var prefix = cd.cost_code.substring(0, 5);
                try {
                  stmts.insertSovCostCodeMap.run({ job_id: jobId, sov_line_id: newLineId, cost_code_prefix: prefix });
                  mapped++;
                  mappedThis = true;
                } catch(e) { /* duplicate OK */ }
              }
              break;
            }
          }
        }

        // 4b. Fallback: detect division from description keywords
        if (isMaterialLine && !mappedThis) {
          var divMap = {
            'eifs': '07.20', 'stone veneer': '04.72', 'manufactured stone': '04.72',
            'natural stone': '04.40', 'cast stone': '04.70',
            'siding': '07.46', 'stucco': '07.24',
            'masonry': '04.20', 'cmu': '04.20', 'unit masonry': '04.20',
            'sealant': '07.92', 'joint sealant': '07.92',
            'waterproofing': '07.10', 'wrb': '07.26',
            'sheet metal': '07.60', 'flashing': '07.60',
            'exterior trim': '06.60', 'trim': '06.60',
            'rough carpentry': '06.10', 'column cover': '06.40',
          };
          for (var kw in divMap) {
            if (slDesc.indexOf(kw) >= 0) {
              try {
                stmts.insertSovCostCodeMap.run({ job_id: jobId, sov_line_id: newLineId, cost_code_prefix: divMap[kw] });
                mapped++;
                mappedThis = true;
              } catch(e) { /* duplicate OK */ }
              break;
            }
          }
        }
      }

      res.json({ ok: true, synced: created, mapped: mapped });
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  // ═══════════════════════════════════════════════════════════
  // F3: PULL-FORWARD OPTIMIZER
  // ═══════════════════════════════════════════════════════════

  router.get('/api/billing-engine/:jobId/optimizer', requireAuth, async (req, res) => {
    try {
      var jobId = parseInt(req.params.jobId);
      var job = stmts.getJobById.get(jobId);
      var sovLines = stmts.getSovConfigLines.all(jobId);
      var allMappings = stmts.getSovCostCodeMap.all(jobId);
      var wsItems = stmts.getWorksheetItems.all(jobId);

      // Auto-detect mappings by division if none exist
      if (allMappings.length === 0 && sovLines.length > 0) {
        // Division-to-cost-code mapping from Plexxis DataVerse reference
        var divisionCodeMap = {
          'eifs': '07.20', 'stone': '04.72', 'manufactured stone': '04.72', 'natural stone': '04.40',
          'siding': '07.46', 'stucco': '07.24', 'masonry': '04.20', 'unit masonry': '04.20',
          'cast stone': '04.70', 'sealant': '07.92', 'joint sealant': '07.92',
          'waterproofing': '07.10', 'wrb': '07.26', 'sheet metal': '07.60', 'flashing': '07.60',
          'exterior trim': '06.60', 'trim': '06.60', 'rough carpentry': '06.10',
          'column cover': '06.40',
        };
        for (var sl of sovLines) {
          var desc = (sl.description || '').toLowerCase();
          for (var div in divisionCodeMap) {
            if (desc.indexOf(div) >= 0) {
              try {
                stmts.insertSovCostCodeMap.run({ job_id: jobId, sov_line_id: sl.id, cost_code_prefix: divisionCodeMap[div] });
              } catch (e) { /* duplicate OK */ }
              break;
            }
          }
          // Also check the SOV line's code field
          if (sl.code) {
            var prefix = sl.code.substring(0, 5);
            try {
              stmts.insertSovCostCodeMap.run({ job_id: jobId, sov_line_id: sl.id, cost_code_prefix: prefix });
            } catch (e) { /* duplicate OK */ }
          }
        }
        allMappings = stmts.getSovCostCodeMap.all(jobId);
      }

      // Pull live Plexxis data if available
      var plexxis = getPlexxis();
      var plexxisSovData = null;
      var plexxisBvaData = null;
      if (plexxis && job && job.job_number) {
        try {
          var sovDetails = await plexxis.getJobProgressBillingDetails(job.job_number);
          // Dedup: only latest revision
          plexxisSovData = (sovDetails || []).filter(function(d) {
            return !d.latest_rev_pb_detail_id || String(d.pb_detail_id) === String(d.latest_rev_pb_detail_id);
          });
        } catch (e) { console.warn('[Optimizer] SOV fetch failed:', e.message); }
        try {
          plexxisBvaData = await plexxis.getJobBudgetVsActual(job.job_number);
        } catch (e) { console.warn('[Optimizer] BVA fetch failed:', e.message); }
      }

      // Gate checks
      var photoCount = 0;
      try { photoCount = stmts.getMaterialPhotoCountByJob.get(jobId).count || 0; } catch (e) { /* 0 */ }

      var coiActive = false;
      try {
        var cois = stmts.getCOIsByJob.all(jobId);
        coiActive = cois.some(function(c) { return c.status === 'received' || c.status === 'active'; });
      } catch (e) { /* false */ }

      var submittalApproved = false;
      try {
        var subs = stmts.getSubmittalsByJob.all(jobId);
        submittalApproved = subs.some(function(s) { return s.status === 'approved'; });
      } catch (e) { /* false */ }

      var hasMaterialAtSky = false;
      try {
        var skyInv = stmts.getSkyInventoryByJob.all(jobId);
        hasMaterialAtSky = skyInv.length > 0;
      } catch (e) { /* false */ }

      // Manufacturer lead times for order-by calculation
      var manufacturers = stmts.getManufacturers.all();
      var maxLeadTime = manufacturers.length > 0 ? Math.max.apply(null, manufacturers.map(function(m) { return m.lead_time_days || 7; })) : 14;

      var now = new Date();
      var billingCutoff = new Date(now.getFullYear(), now.getMonth(), 20);
      if (now > billingCutoff) billingCutoff = new Date(now.getFullYear(), now.getMonth() + 1, 20);
      var orderByDate = new Date(billingCutoff);
      orderByDate.setDate(orderByDate.getDate() - maxLeadTime);
      var canMakeBilling = now <= orderByDate;
      var targetMonth = billingCutoff.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });

      // ── Pre-compute cost bucket per unique prefix (avoid multiplying
      //    the same bucket across every SOV line mapped to it) ──
      // Prefer the uploaded portal budget (job_worksheet_items) for material
      // cost — that's the estimator's number. Fall back to Plexxis BVA only
      // when no worksheet is loaded.
      var hasWorksheet = (wsItems && wsItems.length > 0);
      var uniquePrefixes = {};
      for (var mm of allMappings) uniquePrefixes[mm.cost_code_prefix] = true;
      var costByPrefix = {}, budgetByPrefix = {}, postedByPrefix = {}, committedByPrefix = {};
      for (var pfx in uniquePrefixes) {
        var pCost = 0, pBudget = 0, pPosted = 0, pCommitted = 0;
        if (hasWorksheet) {
          // Local worksheet: filter to material lines only
          for (var ws of wsItems) {
            if (!ws.cost_code) continue;
            if (ws.cost_code.indexOf(pfx) !== 0) continue;
            var wsIsMat = (ws.expense_type || '').toLowerCase().indexOf('material') >= 0 ||
                          (ws.cost_code || '').endsWith('.02') ||
                          (ws.tab || '').toUpperCase() === 'MAT';
            if (!wsIsMat) continue;
            var wsCost = (ws.cost_with_tax != null ? ws.cost_with_tax : ws.extended_cost) || 0;
            pCost += wsCost;
            pBudget += wsCost;
          }
        } else if (plexxisBvaData) {
          for (var bva of plexxisBvaData) {
            if (!bva.cost_code || bva.is_burden) continue;
            var isMat = (bva.expense_type || '').toLowerCase().indexOf('material') >= 0 || (bva.cost_code || '').endsWith('.02');
            if (!isMat) continue;
            if (bva.cost_code.indexOf(pfx) === 0) {
              pBudget += (bva.cost_budget_revised || bva.cost_budget_original || 0);
              pPosted += (bva.cost_actual_posted || 0);
              pCommitted += (bva.cost_actual_committed || 0);
            }
          }
          pCost = pPosted + pCommitted;
        }
        costByPrefix[pfx] = pCost;
        budgetByPrefix[pfx] = pBudget;
        postedByPrefix[pfx] = pPosted;
        committedByPrefix[pfx] = pCommitted;
      }

      // ── Pass 1: compute scheduled/previousBilled per SOV line and
      //    accumulate scheduled totals per prefix (for pro-rating) ──
      var perLine = {};
      var prefixScheduledTotal = {};
      for (var sov of sovLines) {
        var lineMappings = allMappings.filter(function(m) { return m.sov_line_id === sov.id; });
        var prefixes = lineMappings.map(function(m) { return m.cost_code_prefix; });
        var scheduled = sov.contract_amount || 0;
        var previousBilled = 0;
        if (plexxisSovData && prefixes.length > 0) {
          var sovDesc = (sov.description || '').toLowerCase();
          for (var pd of plexxisSovData) {
            var pdDesc = (pd.description || '').toLowerCase();
            if (pdDesc.indexOf(sovDesc) >= 0 || sovDesc.indexOf(pdDesc) >= 0 || (sov.code && pd.contract_ref === sov.code)) {
              scheduled = pd.total_subcontract || scheduled;
              previousBilled = (pd.total_subcontract || 0) - (pd.outstanding_amount || 0);
              break;
            }
          }
        } else {
          previousBilled = sov.actual_cost_ref || 0;
        }
        perLine[sov.id] = { scheduled: scheduled, previousBilled: previousBilled, prefixes: prefixes };
        for (var p of prefixes) {
          prefixScheduledTotal[p] = (prefixScheduledTotal[p] || 0) + scheduled;
        }
      }

      // ── Pass 2: build per-line output with pro-rated costs ──
      // Only material lines — labor can't be stored or pre-billed
      var lines = [];
      var totalAvailable = 0, totalCost = 0, totalSpread = 0, readyCount = 0;

      for (var sov of sovLines) {
        var sovDescLc = (sov.description || '').toLowerCase();
        var isLabor = sovDescLc.indexOf('labor') >= 0;
        if (isLabor) continue;

        var info = perLine[sov.id];
        var scheduled = info.scheduled;
        var previousBilled = info.previousBilled;
        var prefixes = info.prefixes;
        var available = scheduled - previousBilled;

        // Manual cost override takes priority (admin-entered).
        // Then pro-rate each mapped prefix's cost from the uploaded budget.
        var costToBringIn = 0, budgetRevised = 0, actualPosted = 0, actualCommitted = 0;
        var isManualCost = false;
        if (sov.manual_cost != null && sov.manual_cost > 0) {
          costToBringIn = sov.manual_cost;
          isManualCost = true;
        } else {
          for (var pfx2 of prefixes) {
            var pTotal = prefixScheduledTotal[pfx2] || 0;
            var share = pTotal > 0 ? (scheduled / pTotal) : 0;
            costToBringIn += (costByPrefix[pfx2] || 0) * share;
            budgetRevised += (budgetByPrefix[pfx2] || 0) * share;
            actualPosted += (postedByPrefix[pfx2] || 0) * share;
            actualCommitted += (committedByPrefix[pfx2] || 0) * share;
          }
        }

        var spread = available - costToBringIn;

        // Readiness
        var allGates = hasMaterialAtSky && photoCount > 0 && coiActive && submittalApproved;
        var recommendation;
        if (allGates && spread > 0) {
          recommendation = 'Ready to bill';
          readyCount++;
        } else if (!hasMaterialAtSky && canMakeBilling) {
          recommendation = 'Order by ' + orderByDate.toLocaleDateString('en-US') + ' to make ' + targetMonth + ' billing';
        } else if (!hasMaterialAtSky) {
          var nextCutoff = new Date(billingCutoff);
          nextCutoff.setMonth(nextCutoff.getMonth() + 1);
          recommendation = 'Target ' + nextCutoff.toLocaleDateString('en-US', { month: 'long', year: 'numeric' }) + ' billing cycle';
        } else if (spread <= 0) {
          recommendation = 'Spread is negative — review costs';
        } else {
          var missing = [];
          if (photoCount === 0) missing.push('photos');
          if (!coiActive) missing.push('COI');
          if (!submittalApproved) missing.push('submittal');
          recommendation = 'Missing: ' + missing.join(', ');
        }

        totalAvailable += available;
        totalCost += costToBringIn;
        totalSpread += spread;

        lines.push({
          sov_line_id: sov.id,
          description: sov.description,
          code: sov.code,
          scheduled: scheduled,
          previous_billed: previousBilled,
          available: available,
          cost_to_bring_in: costToBringIn,
          spread: spread,
          budget_revised: budgetRevised,
          actual_posted: actualPosted,
          actual_committed: actualCommitted,
          data_source: isManualCost ? 'manual' : (hasWorksheet ? 'local' : (plexxisBvaData ? 'plexxis' : 'none')),
          is_manual_cost: isManualCost,
          mapped_prefixes: prefixes,
          gates: {
            has_material: hasMaterialAtSky,
            has_photos: photoCount > 0,
            has_coi: coiActive,
            has_submittal: submittalApproved,
            all_pass: allGates,
          },
          recommendation: recommendation,
        });
      }

      res.json({
        lines: lines,
        summary: {
          total_available: totalAvailable,
          total_cost: totalCost,
          total_spread: totalSpread,
          ready_count: readyCount,
          not_ready_count: lines.length - readyCount,
          billing_cutoff: billingCutoff.toISOString().split('T')[0],
          target_month: targetMonth,
        },
      });
    } catch (e) {
      console.error('[Billing Optimizer] Error:', e.message);
      res.status(500).json({ error: safeError(e) });
    }
  });

  // ═══════════════════════════════════════════════════════════
  // PM CONFIRMATION — Lock in Optimizer snapshot for a cycle month
  // Source of truth for the Billing Generator
  // ═══════════════════════════════════════════════════════════

  function cycleKey(body) {
    var now = new Date();
    var m = parseInt(body && body.cycle_month) || (now.getDate() <= 20 ? now.getMonth() + 1 : now.getMonth() + 2);
    var y = parseInt(body && body.cycle_year) || now.getFullYear();
    if (m > 12) { m -= 12; y++; }
    return { cycle_month: m, cycle_year: y };
  }

  router.post('/api/billing-engine/:jobId/confirm', requireAuth, (req, res) => {
    try {
      var jobId = parseInt(req.params.jobId);
      var job = stmts.getJobById.get(jobId);
      if (!job) return res.status(404).json({ error: 'Job not found' });
      var ck = cycleKey(req.body);
      var snap = req.body.snapshot || {};
      var isAdmin = req.user.role === 'admin';
      var override = !!req.body.admin_override && isAdmin;
      if (req.body.admin_override && !isAdmin) return res.status(403).json({ error: 'Admin override requires admin role' });

      stmts.upsertOptimizerConfirmation.run({
        job_id: jobId,
        cycle_month: ck.cycle_month,
        cycle_year: ck.cycle_year,
        total_available: snap.total_available || 0,
        total_cost: snap.total_cost || 0,
        total_spread: snap.total_spread || 0,
        line_count: snap.line_count || 0,
        confirmed_by: req.user.display_name || req.user.username,
        admin_override: override ? 1 : 0,
        override_reason: override ? (req.body.override_reason || null) : null,
        snapshot_json: JSON.stringify(snap),
      });
      res.json({ ok: true, confirmation: stmts.getOptimizerConfirmation.get(jobId, ck.cycle_month, ck.cycle_year) });
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  router.delete('/api/billing-engine/:jobId/confirm', requireAuth, (req, res) => {
    try {
      var jobId = parseInt(req.params.jobId);
      var ck = cycleKey(req.query);
      stmts.deleteOptimizerConfirmation.run(jobId, ck.cycle_month, ck.cycle_year);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  router.get('/api/billing-engine/:jobId/confirm', requireAuth, (req, res) => {
    try {
      var jobId = parseInt(req.params.jobId);
      var ck = cycleKey(req.query);
      var c = stmts.getOptimizerConfirmation.get(jobId, ck.cycle_month, ck.cycle_year);
      res.json({ confirmation: c || null });
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  // ═══════════════════════════════════════════════════════════
  // ADMIN: Manually set Cost to Bring In per SOV line
  // For in-progress jobs where no budget is uploaded yet
  // ═══════════════════════════════════════════════════════════

  router.post('/api/billing-engine/:jobId/manual-cost', requireAuth, (req, res) => {
    try {
      var jobId = parseInt(req.params.jobId);
      var costs = req.body.costs; // array of { sov_line_id, cost }
      if (!Array.isArray(costs)) return res.status(400).json({ error: 'costs array required' });

      var updated = 0;
      for (var c of costs) {
        if (c.sov_line_id && c.cost != null) {
          db.prepare('UPDATE sov_config_lines SET manual_cost = ? WHERE id = ? AND job_id = ?').run(c.cost, c.sov_line_id, jobId);
          updated++;
        }
      }
      res.json({ ok: true, updated: updated });
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  // ═══════════════════════════════════════════════════════════
  // F4: GATE CHECK DASHBOARD
  // ═══════════════════════════════════════════════════════════

  router.get('/api/billing-engine/:jobId/gate-check', requireAuth, (req, res) => {
    try {
      var jobId = parseInt(req.params.jobId);
      var sovLines = stmts.getSovConfigLines.all(jobId);

      // Receipt status from PO receipts
      var receiptStatus = 'none';
      try {
        var receipts = stmts.getPOReceiptsByJob.all(jobId);
        if (receipts.length > 0) {
          var pos = stmts.getTempPOsByJob.all(jobId);
          var totalOrdered = 0, totalReceived = 0;
          for (var po of pos) {
            var items = stmts.getTempPOItems.all(po.id);
            var received = stmts.getReceivedQtyByPOItem.all(po.id);
            var recMap = {};
            for (var r of received) recMap[r.temp_po_item_id] = r.total_received || 0;
            for (var item of items) {
              totalOrdered += (item.qty || 0);
              totalReceived += (recMap[item.id] || 0);
            }
          }
          if (totalReceived >= totalOrdered && totalOrdered > 0) receiptStatus = 'complete';
          else if (totalReceived > 0) receiptStatus = 'partial';
        }
      } catch (e) { /* none */ }

      // Photo status
      var photoStatus = 'none';
      try {
        var photos = stmts.getMaterialPhotoCountByJob.get(jobId);
        if (photos && photos.count > 0) photoStatus = 'complete';
      } catch (e) { /* none */ }

      // COI status
      var coiStatus = 'none';
      try {
        var cois = stmts.getCOIsByJob.all(jobId);
        for (var coi of cois) {
          if (coi.status === 'received' || coi.status === 'active') {
            // Check if expiring within 30 days
            if (coi.expiration_date) {
              var expDate = new Date(coi.expiration_date);
              var daysLeft = Math.ceil((expDate - new Date()) / (1000 * 60 * 60 * 24));
              coiStatus = daysLeft <= 30 ? 'expiring' : 'active';
            } else {
              coiStatus = 'active';
            }
            break;
          }
          if (coi.status === 'pending') coiStatus = 'pending';
        }
      } catch (e) { /* none */ }

      // Submittal status
      var submittalStatus = 'none';
      try {
        var subs = stmts.getSubmittalsByJob.all(jobId);
        for (var sub of subs) {
          if (sub.status === 'approved') { submittalStatus = 'approved'; break; }
          if (sub.status === 'submitted' || sub.status === 'pending') submittalStatus = 'pending';
        }
      } catch (e) { /* none */ }

      var lines = sovLines.map(function(sov) {
        var allPass = receiptStatus === 'complete' && photoStatus === 'complete' && coiStatus === 'active' && submittalStatus === 'approved';
        return {
          sov_line_id: sov.id,
          description: sov.description,
          code: sov.code,
          receipt_status: receiptStatus,
          photo_status: photoStatus,
          coi_status: coiStatus,
          submittal_status: submittalStatus,
          all_gates_pass: allPass,
        };
      });

      res.json({ lines: lines });
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  // ═══════════════════════════════════════════════════════════
  // F5: PULL TRIGGER — One-click billing automation
  // ═══════════════════════════════════════════════════════════

  router.post('/api/billing-engine/:jobId/pull-trigger', requireAuth, (req, res) => {
    try {
      var jobId = parseInt(req.params.jobId);
      var sovLineId = req.body.sov_line_id;
      var job = stmts.getJobById.get(jobId);
      if (!job) return res.status(404).json({ error: 'Job not found' });

      var actions = [];
      var poCreated = false;
      var coiRequested = false;
      var billingTargetSet = false;

      // 1. Check if PO exists — if not, create draft from mapped worksheet items
      var existingPOs = stmts.getTempPOsByJob.all(jobId);
      if (existingPOs.length === 0) {
        var wsItems = stmts.getWorksheetItems.all(jobId).filter(function(w) { return w.expense_type === 'Material'; });
        if (wsItems.length > 0) {
          var total = wsItems.reduce(function(s, w) { return s + (w.extended_cost || 0); }, 0);
          var deadline = new Date();
          deadline.setDate(deadline.getDate() + 2);
          var poResult = db.prepare("INSERT INTO temp_purchase_orders (job_id, vendor_name, status, total, confirm_deadline, created_by) VALUES (?,?,?,?,?,?)")
            .run(jobId, 'Sky Building Supply', 'draft', total, deadline.toISOString(), req.user.display_name);

          for (var ws of wsItems) {
            db.prepare("INSERT INTO temp_po_items (temp_po_id, worksheet_item_id, description, qty, unit, unit_cost, extended_cost, cost_code) VALUES (?,?,?,?,?,?,?,?)")
              .run(poResult.lastInsertRowid, ws.id, ws.description, ws.qty, ws.unit, ws.unit_cost, ws.extended_cost, ws.cost_code);
          }
          poCreated = true;
          actions.push('Created draft PO with ' + wsItems.length + ' material items ($' + Math.round(total).toLocaleString() + ')');
        }
      } else {
        actions.push('PO already exists (' + existingPOs.length + ' PO(s))');
      }

      // 2. Create COI request if none active
      var existingCOIs = stmts.getCOIsByJob.all(jobId);
      var hasActiveCOI = existingCOIs.some(function(c) { return c.status === 'received' || c.status === 'active'; });
      if (!hasActiveCOI) {
        stmts.insertCOI.run({
          job_id: jobId,
          material_type: 'General material',
          amount: 0,
          storage_location: 'Sky Building Supply',
          storage_address: null,
          status: 'pending',
          requested_by: req.user.display_name,
          email_sent: 0,
          notes: 'Auto-generated by Pull Trigger',
        });
        coiRequested = true;
        actions.push('COI request created');
      } else {
        actions.push('Active COI already exists');
      }

      // 3. Create billing target for this month
      var now = new Date();
      var targetMonth = now.getDate() <= 20 ? now.getMonth() + 1 : now.getMonth() + 2;
      var targetYear = now.getFullYear();
      if (targetMonth > 12) { targetMonth -= 12; targetYear++; }

      stmts.insertBillingTarget.run({
        job_id: jobId,
        sov_line_id: sovLineId || null,
        target_month: targetMonth,
        target_year: targetYear,
        target_amount: 0,
        status: 'pending',
        triggered_by: req.user.display_name,
        triggered_at: new Date().toISOString(),
      });
      billingTargetSet = true;
      var monthName = new Date(targetYear, targetMonth - 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
      actions.push('Billing target set for ' + monthName);

      // 4. Notify PM
      stmts.insertNotification.run({
        user_id: (job.pm || '').toLowerCase().split(' ')[0] || 'all',
        type: 'pull_trigger',
        title: 'Pull Trigger activated — ' + job.name,
        message: 'Targeting ' + monthName + ' billing. Actions: ' + actions.join('; '),
        job_id: jobId,
        reference_id: null,
        reference_type: 'billing',
      });

      res.json({
        success: true,
        actions_taken: actions,
        po_created: poCreated,
        coi_requested: coiRequested,
        billing_target_set: billingTargetSet,
      });
    } catch (e) {
      console.error('[Pull Trigger] Error:', e.message);
      res.status(500).json({ error: safeError(e) });
    }
  });

  // ═══════════════════════════════════════════════════════════
  // F6: PAY APP PDF GENERATION (AIA G702/G703)
  // ═══════════════════════════════════════════════════════════

  router.get('/api/billing-engine/:jobId/pay-app/:draftId/pdf', requireAuth, (req, res) => {
    try {
      var PDFDocument = require('pdfkit');
      var jobId = parseInt(req.params.jobId);
      var draftId = parseInt(req.params.draftId);

      var draft = stmts.getBillingDraftById.get(draftId);
      if (!draft) return res.status(404).json({ error: 'Billing draft not found' });

      var job = stmts.getJobById.get(jobId);
      var intake = null;
      try { intake = stmts.getIntake.get(jobId); } catch (e) { /* null */ }
      var lines = stmts.getBillingDraftLines.all(draftId);

      var doc = new PDFDocument({ size: 'LETTER', layout: 'landscape', margin: 40 });
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', 'inline; filename="PayApp-' + (job ? job.job_number : 'DRAFT') + '-' + draftId + '.pdf"');
      doc.pipe(res);

      // ══ G702 — APPLICATION AND CERTIFICATE FOR PAYMENT ══
      doc.fontSize(12).font('Helvetica-Bold').text('APPLICATION AND CERTIFICATE FOR PAYMENT', { align: 'center' });
      doc.fontSize(8).font('Helvetica').text('AIA Document G702', { align: 'center' });
      doc.moveDown(0.5);

      var ly = 80;
      doc.fontSize(9).font('Helvetica-Bold');
      doc.text('TO OWNER:', 40, ly);
      doc.font('Helvetica').text(intake ? (intake.gc_name || 'N/A') : 'N/A', 120, ly);
      ly += 14;
      doc.font('Helvetica-Bold').text('FROM CONTRACTOR:', 40, ly);
      doc.font('Helvetica').text('James River Exteriors', 120, ly);
      ly += 14;
      doc.font('Helvetica-Bold').text('PROJECT:', 40, ly);
      doc.font('Helvetica').text(job ? job.name : 'N/A', 120, ly);
      ly += 14;
      doc.font('Helvetica-Bold').text('JOB #:', 40, ly);
      doc.font('Helvetica').text(job ? (job.job_number || 'N/A') : 'N/A', 120, ly);

      // Right side
      var rx = 450;
      ly = 80;
      doc.font('Helvetica-Bold').text('APPLICATION NO:', rx, ly);
      doc.font('Helvetica').text(String(draft.revision_number || 1), rx + 100, ly);
      ly += 14;
      doc.font('Helvetica-Bold').text('PERIOD TO:', rx, ly);
      var periodEnd = draft.cycle_year + '-' + String(draft.cycle_month).padStart(2, '0') + '-20';
      doc.font('Helvetica').text(periodEnd, rx + 100, ly);

      // Summary calculations
      var totalScheduled = 0, totalPrevious = 0, totalThisPeriod = 0, totalStored = 0;
      for (var line of lines) {
        totalScheduled += (line.scheduled_value || 0);
        totalPrevious += (line.previous_billed || 0);
        totalThisPeriod += (line.current_amount || 0);
        totalStored += (line.stored_materials || 0);
      }
      var totalCompleted = totalPrevious + totalThisPeriod + totalStored;
      var retainagePct = 0.10;
      var retainage = totalCompleted * retainagePct;
      var totalEarned = totalCompleted - retainage;
      var previousPayments = totalPrevious * (1 - retainagePct);
      var currentDue = totalEarned - previousPayments;

      ly = 140;
      doc.moveTo(40, ly).lineTo(752, ly).strokeColor('#003366').lineWidth(1).stroke();
      ly += 8;

      var summaryItems = [
        ['1. ORIGINAL CONTRACT SUM', '$' + Math.round(totalScheduled).toLocaleString()],
        ['2. NET CHANGE BY CHANGE ORDERS', '$0'],
        ['3. CONTRACT SUM TO DATE (1+2)', '$' + Math.round(totalScheduled).toLocaleString()],
        ['4. TOTAL COMPLETED & STORED TO DATE', '$' + Math.round(totalCompleted).toLocaleString()],
        ['5. RETAINAGE (10%)', '$' + Math.round(retainage).toLocaleString()],
        ['6. TOTAL EARNED LESS RETAINAGE (4-5)', '$' + Math.round(totalEarned).toLocaleString()],
        ['7. LESS PREVIOUS CERTIFICATES FOR PAYMENT', '$' + Math.round(previousPayments).toLocaleString()],
        ['8. CURRENT PAYMENT DUE', '$' + Math.round(currentDue).toLocaleString()],
      ];

      doc.fontSize(9);
      for (var si of summaryItems) {
        doc.font('Helvetica').text(si[0], 60, ly, { width: 350 });
        doc.font('Helvetica-Bold').text(si[1], 420, ly, { width: 120, align: 'right' });
        ly += 14;
      }

      // ══ G703 — CONTINUATION SHEET ══
      doc.addPage({ layout: 'landscape' });
      doc.fontSize(12).font('Helvetica-Bold').text('CONTINUATION SHEET', { align: 'center' });
      doc.fontSize(8).font('Helvetica').text('AIA Document G703', { align: 'center' });
      doc.moveDown(0.5);

      // Table header
      var cols = [
        { label: '#', width: 25, x: 40 },
        { label: 'DESCRIPTION OF WORK', width: 180, x: 65 },
        { label: 'SCHEDULED\nVALUE', width: 75, x: 245 },
        { label: 'FROM\nPREVIOUS', width: 75, x: 320 },
        { label: 'THIS\nPERIOD %', width: 50, x: 395 },
        { label: 'THIS\nPERIOD $', width: 70, x: 445 },
        { label: 'MATERIALS\nSTORED', width: 65, x: 515 },
        { label: 'TOTAL\nCOMPLETED', width: 70, x: 580 },
        { label: '%', width: 30, x: 650 },
        { label: 'BALANCE\nTO FINISH', width: 72, x: 680 },
      ];

      var tableTop = 75;
      doc.fontSize(7).font('Helvetica-Bold').fillColor('#003366');
      for (var c of cols) {
        doc.text(c.label, c.x, tableTop, { width: c.width, align: 'center' });
      }
      doc.moveTo(40, tableTop + 22).lineTo(752, tableTop + 22).strokeColor('#333').lineWidth(0.5).stroke();

      var y = tableTop + 28;
      doc.fillColor('#000000').font('Helvetica').fontSize(8);

      lines.forEach(function(line, idx) {
        if (y > 540) { doc.addPage({ layout: 'landscape' }); y = 50; }
        var completed = (line.previous_billed || 0) + (line.current_amount || 0) + (line.stored_materials || 0);
        var pct = (line.scheduled_value || 0) > 0 ? Math.round(completed / line.scheduled_value * 100) : 0;
        var balance = (line.scheduled_value || 0) - completed;

        doc.text(String(idx + 1), cols[0].x, y, { width: cols[0].width, align: 'center' });
        doc.text(line.description || '', cols[1].x, y, { width: cols[1].width });
        doc.text('$' + Math.round(line.scheduled_value || 0).toLocaleString(), cols[2].x, y, { width: cols[2].width, align: 'right' });
        doc.text('$' + Math.round(line.previous_billed || 0).toLocaleString(), cols[3].x, y, { width: cols[3].width, align: 'right' });
        doc.text((line.current_pct || 0) + '%', cols[4].x, y, { width: cols[4].width, align: 'center' });
        doc.text('$' + Math.round(line.current_amount || 0).toLocaleString(), cols[5].x, y, { width: cols[5].width, align: 'right' });
        doc.text('$' + Math.round(line.stored_materials || 0).toLocaleString(), cols[6].x, y, { width: cols[6].width, align: 'right' });
        doc.text('$' + Math.round(completed).toLocaleString(), cols[7].x, y, { width: cols[7].width, align: 'right' });
        doc.text(pct + '%', cols[8].x, y, { width: cols[8].width, align: 'center' });
        doc.text('$' + Math.round(balance).toLocaleString(), cols[9].x, y, { width: cols[9].width, align: 'right' });
        y += 14;
      });

      // Totals row
      doc.moveTo(40, y).lineTo(752, y).strokeColor('#003366').lineWidth(0.5).stroke();
      y += 4;
      doc.font('Helvetica-Bold');
      doc.text('TOTALS', cols[1].x, y, { width: cols[1].width });
      doc.text('$' + Math.round(totalScheduled).toLocaleString(), cols[2].x, y, { width: cols[2].width, align: 'right' });
      doc.text('$' + Math.round(totalPrevious).toLocaleString(), cols[3].x, y, { width: cols[3].width, align: 'right' });
      doc.text('$' + Math.round(totalThisPeriod).toLocaleString(), cols[5].x, y, { width: cols[5].width, align: 'right' });
      doc.text('$' + Math.round(totalStored).toLocaleString(), cols[6].x, y, { width: cols[6].width, align: 'right' });
      doc.text('$' + Math.round(totalCompleted).toLocaleString(), cols[7].x, y, { width: cols[7].width, align: 'right' });
      var totalPct = totalScheduled > 0 ? Math.round(totalCompleted / totalScheduled * 100) : 0;
      doc.text(totalPct + '%', cols[8].x, y, { width: cols[8].width, align: 'center' });
      doc.text('$' + Math.round(totalScheduled - totalCompleted).toLocaleString(), cols[9].x, y, { width: cols[9].width, align: 'right' });

      // Footer
      y += 30;
      doc.font('Helvetica').fontSize(7).fillColor('#999999');
      doc.text('Generated by JRE Production Portal on ' + new Date().toLocaleDateString('en-US'), 40, y);

      doc.end();
    } catch (e) {
      if (!res.headersSent) res.status(500).json({ error: safeError(e) });
    }
  });

  // ═══════════════════════════════════════════════════════════
  // FIX 8: BILLING DRAFT REVISION
  // ═══════════════════════════════════════════════════════════

  router.post('/api/billing-engine/:jobId/drafts/:draftId/revise', requireAuth, (req, res) => {
    try {
      var jobId = parseInt(req.params.jobId);
      var draftId = parseInt(req.params.draftId);

      var original = stmts.getBillingDraftById.get(draftId);
      if (!original) return res.status(404).json({ error: 'Draft not found' });

      var originalLines = stmts.getBillingDraftLines.all(draftId);

      // Determine revision number
      var revNum = (original.revision_number || 1) + 1;

      // Create new draft as revision
      var result = stmts.createBillingDraft.run({
        job_id: jobId,
        job_number: original.job_number,
        cycle_month: original.cycle_month,
        cycle_year: original.cycle_year,
        status: 'draft',
        notes: 'Revision ' + revNum + ' of draft #' + draftId,
        submitted_by: req.user.id,
      });
      var newDraftId = result.lastInsertRowid;

      // Set revision fields
      db.prepare("UPDATE billing_drafts SET revision_number = ?, parent_draft_id = ? WHERE id = ?")
        .run(revNum, draftId, newDraftId);

      // Copy lines
      for (var line of originalLines) {
        stmts.insertBillingDraftLine.run({
          draft_id: newDraftId,
          sov_line_ref: line.sov_line_ref,
          description: line.description,
          scheduled_value: line.scheduled_value,
          previous_billed: line.previous_billed,
          current_pct: line.current_pct,
          current_amount: line.current_amount,
          stored_materials: line.stored_materials,
          total_completed: line.total_completed,
          balance_to_finish: line.balance_to_finish,
          sort_order: line.sort_order,
        });
      }

      var newDraft = stmts.getBillingDraftById.get(newDraftId);
      var newLines = stmts.getBillingDraftLines.all(newDraftId);
      res.json({ draft: newDraft, lines: newLines, revision_number: revNum });
    } catch (e) {
      console.error('[Billing Revision] Error:', e.message);
      res.status(500).json({ error: safeError(e) });
    }
  });

  // ═══════════════════════════════════════════════════════════
  // BILLING TARGETS
  // ═══════════════════════════════════════════════════════════

  router.get('/api/billing-engine/:jobId/targets', requireAuth, (req, res) => {
    try {
      res.json(stmts.getBillingTargetsByJob.all(parseInt(req.params.jobId)));
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  return router;
};
