const express = require('express');
const router = express.Router();

module.exports = function ({ db, stmts, safeError, requireAuth, requireAdmin }) {

  // ═══════════════════════════════════════════════════════════
  // CATALOG RECONCILIATION — Match worksheet lines to material catalog
  // ═══════════════════════════════════════════════════════════

  // GET /api/catalog-reconcile/eligible-jobs — Jobs that can be reconciled
  router.get('/api/catalog-reconcile/eligible-jobs', requireAuth, (req, res) => {
    try {
      var maxPct = parseInt(req.query.max_pct) || 50;
      var jobs = db.prepare(`
        SELECT j.id, j.name, j.job_number, j.division, j.pm, j.status, j.progress,
               COUNT(w.id) as line_count, SUM(w.extended_cost) as total_budget
        FROM jobs j
        JOIN job_worksheet_items w ON w.job_id = j.id
        WHERE j.parent_id IS NULL
          AND j.status IN ('active','pending')
          AND (j.progress IS NULL OR j.progress <= ?)
        GROUP BY j.id
        ORDER BY j.name
      `).all(maxPct);
      res.json(jobs);
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  // GET /api/catalog-reconcile/:jobId — Analyze worksheet vs catalog, return proposed matches
  router.get('/api/catalog-reconcile/:jobId', requireAuth, (req, res) => {
    try {
      var jobId = parseInt(req.params.jobId);
      var wsItems = stmts.getWorksheetItems.all(jobId);
      var catalog = stmts.getMaterialCatalog.all();
      var aliases = db.prepare('SELECT * FROM material_aliases').all();

      // Build lookup structures
      var catalogByCode = {};
      var catalogByName = {};
      for (var c of catalog) {
        if (c.plexxis_item_code) catalogByCode[c.plexxis_item_code] = c;
        catalogByName[(c.canonical_name || '').toLowerCase().trim()] = c;
      }
      var aliasByName = {};
      for (var a of aliases) {
        aliasByName[(a.alias || '').toLowerCase().trim()] = a;
      }

      var proposals = [];
      var matchCount = 0;
      var noMatchCount = 0;

      for (var ws of wsItems) {
        var desc = (ws.description || '').trim();
        var descLower = desc.toLowerCase();
        var match = null;
        var confidence = 0;
        var matchMethod = '';

        // 1. Exact plexxis_item_code match
        if (ws.plexxis_item_code && catalogByCode[ws.plexxis_item_code]) {
          match = catalogByCode[ws.plexxis_item_code];
          confidence = 100;
          matchMethod = 'item_code';
        }

        // 2. Exact canonical name match
        if (!match && catalogByName[descLower]) {
          match = catalogByName[descLower];
          confidence = 100;
          matchMethod = 'exact_name';
        }

        // 3. Alias match
        if (!match && aliasByName[descLower]) {
          var aliasEntry = aliasByName[descLower];
          var canonical = catalogByName[(aliasEntry.canonical_name || '').toLowerCase().trim()];
          if (canonical) {
            match = canonical;
            confidence = 95;
            matchMethod = 'alias';
          }
        }

        // 4. Fuzzy match — strip common prefixes and compare
        if (!match) {
          var cleaned = descLower
            .replace(/^(sv|fc1|fc2|fc2a|fc3)\s*[-–—]\s*/i, '')
            .replace(/\s+/g, ' ').trim();

          var bestScore = 0;
          var bestMatch = null;

          for (var ci = 0; ci < catalog.length; ci++) {
            var cat = catalog[ci];
            var catName = (cat.canonical_name || '').toLowerCase().trim();
            var catCleaned = catName
              .replace(/^(sv|fc1|fc2|fc2a|fc3)\s*[-–—]\s*/i, '')
              .replace(/\s+/g, ' ').trim();

            // Check if cost codes match (same division)
            var sameDiv = ws.cost_code && cat.cost_code && ws.cost_code.substring(0, 5) === cat.cost_code.substring(0, 5);

            // Word overlap scoring
            var wsWords = cleaned.split(/[\s\-–,\/()]+/).filter(function(w) { return w.length > 2; });
            var catWords = catCleaned.split(/[\s\-–,\/()]+/).filter(function(w) { return w.length > 2; });
            if (wsWords.length === 0 || catWords.length === 0) continue;

            var matchedWords = wsWords.filter(function(w) { return catWords.some(function(cw) { return cw.indexOf(w) >= 0 || w.indexOf(cw) >= 0; }); });
            var wordScore = matchedWords.length / Math.max(wsWords.length, catWords.length);

            // Substring match bonus
            var substringBonus = 0;
            if (catCleaned.indexOf(cleaned) >= 0 || cleaned.indexOf(catCleaned) >= 0) substringBonus = 0.3;

            var totalScore = wordScore + substringBonus + (sameDiv ? 0.15 : 0);

            if (totalScore > bestScore && totalScore >= 0.5) {
              bestScore = totalScore;
              bestMatch = cat;
            }
          }

          if (bestMatch && bestScore >= 0.5) {
            match = bestMatch;
            confidence = Math.min(90, Math.round(bestScore * 100));
            matchMethod = 'fuzzy';
          }
        }

        // Build proposal
        var needsUpdate = false;
        var changes = {};
        if (match) {
          if (desc !== match.canonical_name) {
            changes.description = { from: desc, to: match.canonical_name };
            needsUpdate = true;
          }
          if (ws.cost_code !== match.cost_code) {
            changes.cost_code = { from: ws.cost_code, to: match.cost_code };
            needsUpdate = true;
          }
          if (match.plexxis_item_code && ws.plexxis_item_code !== match.plexxis_item_code) {
            changes.plexxis_item_code = { from: ws.plexxis_item_code, to: match.plexxis_item_code };
            needsUpdate = true;
          }
          if (match.uom && ws.unit !== match.uom) {
            changes.unit = { from: ws.unit, to: match.uom };
            needsUpdate = true;
          }
          matchCount++;
        } else {
          noMatchCount++;
        }

        proposals.push({
          worksheet_item_id: ws.id,
          current: {
            description: desc,
            cost_code: ws.cost_code,
            plexxis_item_code: ws.plexxis_item_code,
            unit: ws.unit,
            expense_type: ws.expense_type,
            qty: ws.qty,
            unit_cost: ws.unit_cost,
            extended_cost: ws.extended_cost,
          },
          match: match ? {
            catalog_id: match.id,
            canonical_name: match.canonical_name,
            cost_code: match.cost_code,
            plexxis_item_code: match.plexxis_item_code,
            uom: match.uom,
            division: match.division,
          } : null,
          confidence: confidence,
          match_method: matchMethod,
          needs_update: needsUpdate,
          changes: changes,
        });
      }

      // Sort: needs_update first, then by confidence desc
      proposals.sort(function(a, b) {
        if (a.needs_update && !b.needs_update) return -1;
        if (!a.needs_update && b.needs_update) return 1;
        return b.confidence - a.confidence;
      });

      res.json({
        job_id: jobId,
        total_lines: wsItems.length,
        matched: matchCount,
        unmatched: noMatchCount,
        needs_update: proposals.filter(function(p) { return p.needs_update; }).length,
        already_correct: proposals.filter(function(p) { return p.match && !p.needs_update; }).length,
        proposals: proposals,
      });
    } catch (e) {
      console.error('[Catalog Reconcile] Error:', e.message);
      res.status(500).json({ error: safeError(e) });
    }
  });

  // POST /api/catalog-reconcile/:jobId/apply — Apply approved matches
  router.post('/api/catalog-reconcile/:jobId/apply', requireAuth, (req, res) => {
    try {
      var jobId = parseInt(req.params.jobId);
      var approvals = req.body.approvals; // [{ worksheet_item_id, catalog_id, changes: {description, cost_code, plexxis_item_code, unit} }]
      if (!approvals || !Array.isArray(approvals) || approvals.length === 0) {
        return res.status(400).json({ error: 'approvals array required' });
      }

      var updateStmt = db.prepare(`
        UPDATE job_worksheet_items SET
          description = COALESCE(?, description),
          cost_code = COALESCE(?, cost_code),
          plexxis_item_code = COALESCE(?, plexxis_item_code),
          unit = COALESCE(?, unit)
        WHERE id = ? AND job_id = ?
      `);

      var applied = 0;
      var applyAll = db.transaction(function(items) {
        for (var item of items) {
          var ch = item.changes || {};
          updateStmt.run(
            ch.description ? ch.description.to : null,
            ch.cost_code ? ch.cost_code.to : null,
            ch.plexxis_item_code ? ch.plexxis_item_code.to : null,
            ch.unit ? ch.unit.to : null,
            item.worksheet_item_id,
            jobId
          );
          applied++;
        }
      });
      applyAll(approvals);

      res.json({ ok: true, applied: applied, job_id: jobId });
    } catch (e) {
      console.error('[Catalog Reconcile] Apply error:', e.message);
      res.status(500).json({ error: safeError(e) });
    }
  });

  return router;
};
