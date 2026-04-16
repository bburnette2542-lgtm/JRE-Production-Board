const express = require('express');
const router = express.Router();
const multer = require('multer');
const XLSX = require('xlsx');
const pricingTemplates = require('../pricing-templates');
const { calculateEstimate } = require('../pricing-engine');

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } });

// ═══════════════════════════════════════════════════════════
// GENESIS STEPS CONSTANT
// ═══════════════════════════════════════════════════════════

const GENESIS_STEPS = [
  { num: 1,  name: 'Subcontract received from GC',            owner: 'PM' },
  { num: 2,  name: 'Legal review (if needed)',                owner: 'Michelle / Erin / Mike / Brian' },
  { num: 3,  name: 'Addendum drafted & sent to GC',           owner: 'Michelle' },
  { num: 4,  name: 'Subcontract executed (signed)',           owner: 'Mike / Brian' },
  { num: 5,  name: 'COI issued',                              owner: 'Michelle' },
  { num: 6,  name: 'W-9 / GC paperwork submitted',           owner: 'Michelle' },
  { num: 7,  name: 'Job set up in Plexxis',                   owner: 'Michelle / Brian' },
  { num: 8,  name: 'Submittal log started & submittals sent', owner: 'PM' },
  { num: 9,  name: 'Material orders placed',                  owner: 'PM' },
  { num: 10, name: 'Crew assigned',                           owner: 'PM' },
];

module.exports = function ({ db, stmts, safeError, requireAuth, getPlexxis, initGenesisSteps }) {

  // ═══════════════════════════════════════════════════════════
  // PHASE 3A: JOB GENESIS / ONBOARDING CHECKLIST
  // ═══════════════════════════════════════════════════════════

  // GET /api/genesis/:jobId — Fetch Genesis checklist for a job (auto-inits if any steps missing)
  router.get('/api/genesis/:jobId', requireAuth, (req, res) => {
    const jobId = parseInt(req.params.jobId);
    const job = stmts.getJobById.get(jobId);
    if (!job) return res.status(404).json({ error: 'Job not found' });

    let steps = stmts.getGenesisSteps.all(jobId);
    // Always run initGenesisStep — INSERT OR IGNORE means it only creates missing rows
    if (steps.length < GENESIS_STEPS.length) {
      initGenesisSteps(jobId);
      steps = stmts.getGenesisSteps.all(jobId);
    }

    const completed = steps.filter(s => s.completed).length;
    res.json({ job_id: jobId, steps, completed, total: steps.length, pct: Math.round((completed / steps.length) * 100) });
  });

  // PUT /api/genesis/:jobId/steps/:stepNum — Toggle a step complete / incomplete
  router.put('/api/genesis/:jobId/steps/:stepNum', requireAuth, (req, res) => {
    const jobId   = parseInt(req.params.jobId);
    const stepNum = parseInt(req.params.stepNum);
    const { completed, notes } = req.body;

    const step = stmts.getGenesisStep.get(jobId, stepNum);
    if (!step) return res.status(404).json({ error: 'Step not found' });

    stmts.updateGenesisStep.run({
      job_id:       jobId,
      step_num:     stepNum,
      completed:    completed ? 1 : 0,
      completed_by: completed ? req.user.display_name : null,
      completed_at: completed ? new Date().toISOString() : null,
      notes:        notes !== undefined ? notes : step.notes,
    });

    const updated = stmts.getGenesisStep.get(jobId, stepNum);
    const all     = stmts.getGenesisSteps.all(jobId);
    const done    = all.filter(s => s.completed).length;
    res.json({ step: updated, completed: done, total: all.length, pct: Math.round((done / all.length) * 100) });
  });

  // POST /api/genesis/:jobId/init — Manually initialize Genesis for an existing job
  router.post('/api/genesis/:jobId/init', requireAuth, (req, res) => {
    const jobId = parseInt(req.params.jobId);
    const job   = stmts.getJobById.get(jobId);
    if (!job) return res.status(404).json({ error: 'Job not found' });

    const existing = stmts.getGenesisSteps.all(jobId);
    if (existing.length) return res.json({ steps: existing, already_initialized: true });

    initGenesisSteps(jobId);
    res.json({ steps: stmts.getGenesisSteps.all(jobId), initialized: true });
  });

  // ══════════════════════════════════════════════════
  // GENESIS INTAKE — CONTRACT DOCUMENT + AI PARSE
  // ══════════════════════════════════════════════════

  // Helper: call Claude API to extract contract fields from PDF
  async function parseDocumentWithClaude(base64Data, mimeType, jobName) {
    if (!process.env.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY not set');

    const Anthropic = require('@anthropic-ai/sdk');
    const client = new Anthropic();

    const prompt = `You are reviewing a construction subcontract document for James River Exteriors.
Extract the following fields and return ONLY valid JSON (no markdown, no preamble):

{
  "contract_value": <number or null>,
  "gc_name": <string or null>,
  "gc_contact_name": <string or null>,
  "gc_contact_email": <string or null>,
  "location": <full project address as string or null>,
  "scope_notes": <2-3 sentence summary of scope or null>,
  "start_date": <ISO date YYYY-MM-DD or null>,
  "end_date": <ISO date YYYY-MM-DD or null>,
  "confidence": {
    "contract_value": <"high"|"medium"|"low">,
    "gc_name": <"high"|"medium"|"low">,
    "gc_contact_name": <"high"|"medium"|"low">,
    "gc_contact_email": <"high"|"medium"|"low">,
    "location": <"high"|"medium"|"low">,
    "start_date": <"high"|"medium"|"low">,
    "end_date": <"high"|"medium"|"low">
  }
}

Job context: ${jobName}`;

    const response = await client.messages.create({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 1000,
      messages: [{
        role: 'user',
        content: [
          { type: 'document', source: { type: 'base64', media_type: mimeType, data: base64Data } },
          { type: 'text', text: prompt },
        ],
      }],
    });

    const text = response.content.map(b => b.text || '').join('');
    const clean = text.replace(/```json|```/g, '').trim();
    return JSON.parse(clean);
  }

  // POST /api/genesis/:jobId/upload — Upload contract PDF, fire Claude parse in background
  router.post('/api/genesis/:jobId/upload', requireAuth, async (req, res) => {
    const jobId = parseInt(req.params.jobId);
    const job   = stmts.getJobById.get(jobId);
    if (!job) return res.status(404).json({ error: 'Job not found' });

    const { file_name, mime_type, file_data, file_size } = req.body;
    if (!file_data) return res.status(400).json({ error: 'file_data required' });

    const docId = stmts.createDocument.run({
      job_id:       jobId,
      doc_type:     'contract',
      file_name:    file_name || 'contract.pdf',
      file_data:    file_data,
      mime_type:    mime_type || 'application/pdf',
      file_size:    file_size || 0,
      uploaded_by:  req.user.display_name,
      parse_status: 'pending',
    }).lastInsertRowid;

    // Upsert intake record as 'parsing'
    stmts.upsertIntake.run({
      job_id: jobId, doc_id: docId,
      contract_value: null, gc_name: null, gc_contact_name: null,
      gc_contact_email: null, location: null, scope_notes: null,
      start_date: null, end_date: null, confidence: null, status: 'parsing',
    });

    res.json({ doc_id: docId, status: 'parsing' });

    // Background parse
    parseDocumentWithClaude(file_data, mime_type || 'application/pdf', job.name)
      .then(parsed => {
        stmts.updateDocumentParse.run({
          id: docId,
          parse_status: 'complete',
          parsed_data:  JSON.stringify(parsed),
          parse_error:  null,
        });
        stmts.upsertIntake.run({
          job_id:           jobId,
          doc_id:           docId,
          contract_value:   parsed.contract_value || null,
          gc_name:          parsed.gc_name || null,
          gc_contact_name:  parsed.gc_contact_name || null,
          gc_contact_email: parsed.gc_contact_email || null,
          location:         parsed.location || null,
          scope_notes:      parsed.scope_notes || null,
          start_date:       parsed.start_date || null,
          end_date:         parsed.end_date || null,
          confidence:       JSON.stringify(parsed.confidence || {}),
          status:           'review',
        });
      })
      .catch(err => {
        stmts.updateDocumentParse.run({ id: docId, parse_status: 'error', parsed_data: null, parse_error: err.message });
        stmts.upsertIntake.run({
          job_id: jobId, doc_id: docId,
          contract_value: null, gc_name: null, gc_contact_name: null,
          gc_contact_email: null, location: null, scope_notes: null,
          start_date: null, end_date: null, confidence: null, status: 'error',
        });
      });
  });

  // GET /api/genesis/:jobId/intake — Return intake record + document list
  router.get('/api/genesis/:jobId/intake', requireAuth, (req, res) => {
    const jobId = parseInt(req.params.jobId);
    const intake = stmts.getIntake.get(jobId) || null;
    const docs   = stmts.getDocumentsByJob.all(jobId);
    const worksheetItems = stmts.getWorksheetItems.all(jobId);
    const worksheetSummary = stmts.getWorksheetSummary.all(jobId);
    res.json({ intake, docs, worksheet_items: worksheetItems, worksheet_summary: worksheetSummary });
  });

  // PUT /api/genesis/:jobId/intake — Save manually edited intake fields
  router.put('/api/genesis/:jobId/intake', requireAuth, (req, res) => {
    const jobId = parseInt(req.params.jobId);
    const job   = stmts.getJobById.get(jobId);
    if (!job) return res.status(404).json({ error: 'Job not found' });

    const { contract_value, gc_name, gc_contact_name, gc_contact_email, location, scope_notes, start_date, end_date } = req.body;
    const existing = stmts.getIntake.get(jobId);

    stmts.upsertIntake.run({
      job_id:           jobId,
      doc_id:           existing ? existing.doc_id : null,
      contract_value:   contract_value || null,
      gc_name:          gc_name || null,
      gc_contact_name:  gc_contact_name || null,
      gc_contact_email: gc_contact_email || null,
      location:         location || null,
      scope_notes:      scope_notes || null,
      start_date:       start_date || null,
      end_date:         end_date || null,
      confidence:       existing ? existing.confidence : null,
      status:           'review',
    });

    res.json({ intake: stmts.getIntake.get(jobId) });
  });

  // DELETE /api/genesis/:jobId/document/:docId
  router.delete('/api/genesis/:jobId/document/:docId', requireAuth, (req, res) => {
    const docId = parseInt(req.params.docId);
    if (isNaN(docId)) return res.status(400).json({ error: 'Invalid document id' });
    stmts.deleteDocument.run(docId);
    res.json({ ok: true });
  });

  // ══════════════════════════════════════════════════
  // GENESIS PRICING MODULE — EXCEL PARSE + STORE
  // ══════════════════════════════════════════════════

  function parsePricingModuleExcel(base64Data, divisionHint) {
    const buf  = Buffer.from(base64Data, 'base64');
    const wb   = XLSX.read(buf, { type: 'buffer', cellDates: true });
    const items = [];
    let sort = 0;

    // ══════════════════════════════════════════════════════════
    // STANDARDIZED EXPORT PAGE — Fixed column layout (A:Line, B:Description,
    // C:Expense Type, D:Cost Code, E:Qty, F:Unit, G:Unit Cost, H:Extended,
    // I:Plexxis Item Code, J:Notes)
    // If an "Export" sheet exists, use it exclusively — skip legacy parsing.
    // ══════════════════════════════════════════════════════════
    const exportSheet = wb.Sheets['Export'];
    if (exportSheet) {
      const rows = XLSX.utils.sheet_to_json(exportSheet, { header: 1, defval: null });
      let projectInfo = {};
      let detectedDivision = null;

      // Read Project Info sheet if present (for GC metadata)
      const piSheet = wb.Sheets['Project Info'];
      if (piSheet) {
        const piRows = XLSX.utils.sheet_to_json(piSheet, { header: 1, defval: null });
        for (const row of piRows) {
          if (!row) continue;
          const lbl = String(row[1] || '').replace(':', '').trim();
          const val = row[2];
          if (lbl === 'Job Number')         projectInfo.job_number = val;
          if (lbl === 'Project Name')       projectInfo.project_name = val;
          if (lbl === 'General Contractor') projectInfo.gc_name = val;
          if (lbl === 'Attn')              projectInfo.gc_contact_name = val;
          if (lbl === 'Email')             projectInfo.gc_contact_email = val;
          if (lbl === 'Address')           projectInfo.address = val;
          if (lbl === 'City / State')      projectInfo.city_state = val;
        }
      }

      // Expense type mapping: supports both full names AND single-char codes (M/L/S/E)
      const EXPENSE_FULL = { 'Material': 'MAT', 'Labor': 'LAB', 'Sub-Contract': 'SUB', 'Equipment': 'Other Costs' };
      const EXPENSE_SHORT = { 'M': { name: 'Material', tab: 'MAT' }, 'L': { name: 'Labor', tab: 'LAB' }, 'S': { name: 'Sub-Contract', tab: 'SUB' }, 'E': { name: 'Equipment', tab: 'Other Costs' } };

      function resolveExpenseType(raw) {
        if (!raw) return { name: 'Material', tab: 'MAT' };
        const trimmed = raw.trim();
        if (EXPENSE_FULL[trimmed]) return { name: trimmed, tab: EXPENSE_FULL[trimmed] };
        const shortKey = trimmed.charAt(0).toUpperCase();
        if (EXPENSE_SHORT[shortKey]) return EXPENSE_SHORT[shortKey];
        return { name: 'Material', tab: 'MAT' };
      }

      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        if (!row) continue;

        // Skip header row (contains "Line", "Description", etc.)
        const colA = String(row[0] || '').trim();
        if (/^line$/i.test(colA) || /^#$/i.test(colA)) continue;
        // Skip empty/total rows
        if (!row[1] && !row[2]) continue;
        if (/^(TOTAL|GRAND TOTAL|SUBTOTAL)$/i.test(String(row[1] || '').trim())) continue;

        const description  = row[1] ? String(row[1]).trim() : '';
        const expenseRaw   = row[2] ? String(row[2]).trim() : '';
        const costCode     = row[3] ? String(row[3]).trim() : '';
        const qty          = row[4] != null ? Number(row[4]) : null;
        const unit         = row[5] ? String(row[5]).trim() : null;
        const unitCost     = row[6] != null ? Number(row[6]) : null;
        const extended     = row[7] != null ? Number(row[7]) : null;
        const plexxisCode  = row[8] ? String(row[8]).trim() : null;
        const itemDimension = row[9] ? String(row[9]).trim() : null;
        const costUom      = row[10] ? String(row[10]).trim() : null;
        const notes        = row[11] ? String(row[11]).trim() : null;

        // Must have description and either extended cost or qty * unitCost
        if (!description) continue;
        const extCost = (extended != null && !isNaN(extended) && extended !== 0) ? extended
          : ((qty || 0) * (unitCost || 0));
        if (!extCost || extCost === 0) continue;

        const expense = resolveExpenseType(expenseRaw);

        // Detect division from first valid cost code
        if (!detectedDivision && costCode) {
          detectedDivision = pricingTemplates.detectDivisionFromCostCodes(costCode, null);
        }

        // Resolve against material_catalog: try by plexxis code, then by name, then by alias
        let resolvedCode = plexxisCode;
        let resolvedDimension = itemDimension;
        let resolvedCostUom = costUom || unit || null;
        let resolvedCategory = null;

        if (plexxisCode) {
          try {
            const catItem = stmts.getMaterialCatalogByCode.get(plexxisCode);
            if (catItem) {
              resolvedDimension = resolvedDimension || catItem.item_dimension;
              resolvedCostUom = resolvedCostUom || catItem.cost_uom;
              resolvedCategory = catItem.category;
            }
          } catch (_) {}
        }

        if (!resolvedCode && description) {
          try {
            // Try exact catalog match
            const div = detectedDivision || divisionHint || '';
            const catItem = stmts.getMaterialCatalogByName.get(description, div);
            if (catItem) {
              resolvedCode = catItem.plexxis_item_code;
              resolvedDimension = resolvedDimension || catItem.item_dimension;
              resolvedCostUom = resolvedCostUom || catItem.cost_uom;
              resolvedCategory = catItem.category;
            } else {
              // Try alias lookup
              const alias = stmts.getAliasByExact.get(description, div);
              if (alias) {
                resolvedCode = alias.plexxis_item_code;
                const aliasItem = stmts.getMaterialCatalogByName.get(alias.canonical_name, alias.division || div);
                if (aliasItem) {
                  resolvedDimension = resolvedDimension || aliasItem.item_dimension;
                  resolvedCostUom = resolvedCostUom || aliasItem.cost_uom;
                  resolvedCategory = aliasItem.category;
                }
              }
            }
          } catch (_) {}
        }

        // Determine category from catalog or expense type
        let category = resolvedCategory ||
          (expense.name === 'Material' ? 'Materials' :
           expense.name === 'Equipment' ? 'Equipment' :
           expense.name === 'Labor' ? 'Labor' : 'Sub-Labor');
        if (/freight|delivery/i.test(description)) category = 'Freight';
        if (/misc\s*expense/i.test(description)) category = 'Misc Expense';

        items.push({
          source: 'Export',
          category,
          description,
          qty,
          unit,
          unit_cost: unitCost,
          extended_cost: extCost,
          cost_with_tax: extCost,
          cost_code: costCode || '00.00.00',
          tab: expense.tab,
          expense_type: expense.name,
          cost_uom: resolvedCostUom,
          labor_hours: null,
          plexxis_item_code: resolvedCode,
          item_dimension: resolvedDimension,
          subsection: null,
          sort_order: sort++,
          notes,
        });
      }

      console.log(`[Export Parser] Found ${items.length} items from standardized Export sheet`);

      // Extract cost codes from items for response
      const matItem = items.find(i => i.expense_type === 'Material');
      const eqpItem = items.find(i => i.expense_type === 'Equipment');
      const costCodesExport = {
        material:  matItem ? matItem.cost_code : '00.00.02',
        equipment: eqpItem ? eqpItem.cost_code : '00.00.00',
      };

      return {
        items,
        cost_codes: costCodesExport,
        project_info: projectInfo,
        detected_division: detectedDivision || divisionHint || null,
      };
    }

    // ══════════════════════════════════════════════════════════
    // LEGACY PARSER — Material Calc / Equipment Calc / Pricing Summary sheets
    // ══════════════════════════════════════════════════════════

    // ── Read cost codes from Quick Reference sheet (or derive from division) ──
    // If division is "Package Project", don't use it for cost code lookup — let QR sheet or auto-detection handle it
    const effectiveDivHint = (divisionHint && divisionHint !== 'Package Project') ? divisionHint : null;
    const divCodes = effectiveDivHint ? pricingTemplates.getCostCodes(effectiveDivHint) : null;
    const costCodes = {
      material:  divCodes ? divCodes.material  : '07.20.02',  // Default to EIFS (most common), overridden by QR sheet
      equipment: divCodes ? divCodes.equipment : '07.20.00',
    };
    let costCodesFromQR = false;
    const qrSheet = wb.Sheets['Quick Reference'];
    if (qrSheet) {
      const qrRows = XLSX.utils.sheet_to_json(qrSheet, { header: 1, defval: null });
      for (const row of qrRows) {
        if (!row) continue;
        const label = String(row[1] || '').trim();
        const val   = String(row[2] || '').trim();
        if (label === 'Material Cost Code' && val) { costCodes.material = val; costCodesFromQR = true; }
        if (label === 'Equipment Cost Code' && val) { costCodes.equipment = val; costCodesFromQR = true; }
      }
    }

    // ── Auto-detect division from cost codes and apply correct defaults ──
    const detectedDivision = costCodesFromQR
      ? pricingTemplates.detectDivisionFromCostCodes(costCodes.material, costCodes.equipment)
      : null;
    const division = divisionHint || detectedDivision;
    const freightCodeGlobal = (divCodes && divCodes.freight) || costCodes.material;

    // ── MATERIAL CALC sheet ──
    const matSheet = wb.Sheets['Material Calc'];
    if (matSheet) {
      const rows = XLSX.utils.sheet_to_json(matSheet, { header: 1, defval: null });
      let category = 'Materials';
      for (const row of rows) {
        if (!row || !row[1]) continue;
        const col1 = String(row[1]).trim();
        // Category headers (contain a number and a dot, e.g. "1. PANELS")
        if (/^\d+\./.test(col1) && !row[2]) { category = col1.replace(/^\d+\.\s*/, '').split('—')[0].trim(); continue; }
        // Subtotal/total rows — skip
        if (/SUBTOTAL|TOTAL|Sales Tax|Freight|EQUIPMENT/i.test(col1)) continue;
        // Data rows: col1=description, col2=qty, col3=unit, col4=unit$, col5=extended, col6=w/tax
        const qty      = row[2] != null ? Number(row[2]) : null;
        const unit     = row[3] ? String(row[3]).trim() : null;
        const unitCost = row[4] != null ? Number(row[4]) : null;
        const extended = row[5] != null ? Number(row[5]) : null;
        const withTax  = row[6] != null ? Number(row[6]) : null;
        if (extended == null || extended === 0 || isNaN(extended)) continue;
        items.push({
          source: 'Material Calc', category, description: col1,
          qty, unit, unit_cost: unitCost,
          extended_cost: extended, cost_with_tax: withTax,
          cost_code: costCodes.material, tab: 'MAT', expense_type: 'Material',
          cost_uom: unit || null, labor_hours: null,
          plexxis_item_code: null, item_dimension: null, subsection: null,
          sort_order: sort++,
        });
      }

      // Freight row — uses freight-specific cost code (e.g. 07.20.02 for EIFS)
      for (const row of rows) {
        if (!row) continue;
        const col1 = String(row[1] || '').trim();
        if (/^Freight/i.test(col1)) {
          const ext = row[5] != null ? Number(row[5]) : null;
          if (ext && ext > 0) {
            items.push({
              source: 'Material Calc', category: 'Freight', description: col1,
              qty: null, unit: 'LS', unit_cost: null,
              extended_cost: ext, cost_with_tax: ext,
              cost_code: freightCodeGlobal, tab: 'MAT', expense_type: 'Material',
              cost_uom: null, labor_hours: null,
              plexxis_item_code: null, item_dimension: null, subsection: null,
              sort_order: sort++,
            });
          }
          break;
        }
      }
    }

    // ── EQUIPMENT CALC sheet ──
    const eqSheet = wb.Sheets['Equipment Calc'];
    if (eqSheet) {
      const rows = XLSX.utils.sheet_to_json(eqSheet, { header: 1, defval: null });
      let inData = false;
      for (const row of rows) {
        if (!row) continue;
        const col1 = String(row[1] || '').trim();
        if (/RENTAL EQUIPMENT|CONSUMABLES/i.test(col1)) { inData = true; continue; }
        if (/^EQUIPMENT TOTAL$|^PLEXXIS BUDGET/i.test(col1)) break;
        if (!inData || !col1) continue;
        // col1=item, col2=qty, col3=unit, col4=unit_cost, col5=duration, col6=extended
        const qty      = row[2] != null ? Number(row[2]) : null;
        const unit     = row[3] ? String(row[3]).trim() : null;
        const unitCost = row[4] != null ? Number(row[4]) : null;
        const duration = row[5] != null ? Number(row[5]) : null;
        const extended = row[6] != null ? Number(row[6]) : null;
        if (!extended || extended === 0) continue;
        const description = duration && duration > 1 ? `${col1} × ${duration} mo` : col1;
        items.push({
          source: 'Equipment Calc', category: 'Equipment', description,
          qty, unit, unit_cost: unitCost,
          extended_cost: extended, cost_with_tax: extended,
          cost_code: costCodes.equipment, tab: 'Other Costs', expense_type: 'Equipment',
          cost_uom: unit || null, labor_hours: null,
          plexxis_item_code: null, item_dimension: null, subsection: null,
          sort_order: sort++,
        });
      }
    }

    // ── PRICING SUMMARY: Labor, Sub-Labor, Scaffolding, Freight ──
    // Find the Pricing Summary sheet — name varies by division (e.g. "EIFS Pricing Summary", "Pricing Summary")
    const psSheetName = wb.SheetNames.find(n => /pricing\s*summary/i.test(n));
    const psSheet = psSheetName ? wb.Sheets[psSheetName] : null;
    if (psSheet) {
      const rows = XLSX.utils.sheet_to_json(psSheet, { header: 1, defval: null });
      const subCode = (divCodes && divCodes.sub) || costCodes.material.replace(/\.\d{2}$/, '.04');
      const laborCode = (divCodes && divCodes.labor) || costCodes.material.replace(/\.\d{2}$/, '.01');
      const eqpCode = (divCodes && divCodes.equipment) || costCodes.material.replace(/\.\d{2}$/, '.00');

      // Auto-detect column layout: find the header row with "Category" and "Amount"
      let labelCol = -1, amtCol = -1;
      for (const row of rows) {
        if (!row) continue;
        for (let c = 0; c < row.length; c++) {
          const cell = String(row[c] || '').trim().toLowerCase();
          if (cell === 'category') labelCol = c;
          if (cell === 'amount') amtCol = c;
        }
        if (labelCol >= 0 && amtCol >= 0) break;
      }
      // Fallback: try label in col 0 + amount in col 1, or col 1 + col 2
      if (labelCol < 0 || amtCol < 0) {
        // Heuristic: scan for first row where col 0 or 1 is text and the next col is a number
        for (const row of rows) {
          if (!row) continue;
          for (let c = 0; c < Math.min(row.length - 1, 3); c++) {
            const maybeLabel = String(row[c] || '').trim();
            const maybeAmt = row[c + 1];
            if (maybeLabel && isNaN(Number(maybeLabel)) && maybeAmt != null && !isNaN(Number(maybeAmt)) && Number(maybeAmt) > 0) {
              if (/labor|sub|scaffold|freight|material|equipment/i.test(maybeLabel)) {
                labelCol = c; amtCol = c + 1; break;
              }
            }
          }
          if (labelCol >= 0) break;
        }
      }
      if (labelCol < 0) labelCol = 1;
      if (amtCol < 0) amtCol = 2;

      console.log(`Pricing Summary: detected sheet="${psSheetName}" labelCol=${labelCol} amtCol=${amtCol}`);

      // Only read rows from the DIRECT COSTS section (between "DIRECT COSTS" header and "SUBTOTAL" row)
      const psAmounts = {};
      let inDirectCosts = false;
      for (const row of rows) {
        if (!row) continue;
        const label = String(row[labelCol] || '').trim();
        // Start collecting after "DIRECT COSTS" header
        if (/^direct\s*costs?$/i.test(label)) { inDirectCosts = true; continue; }
        // Stop at SUBTOTAL row — everything after is markup/metrics/scenarios
        if (inDirectCosts && /^subtotal/i.test(label)) break;
        if (!inDirectCosts) continue;
        // Skip the "Category" / "Amount" header row
        if (/^category$/i.test(label)) continue;
        const amt = row[amtCol] != null ? Number(row[amtCol]) : 0;
        if (label && !isNaN(amt) && amt > 0) psAmounts[label] = amt;
      }

      console.log('Pricing Summary direct cost items:', Object.keys(psAmounts).join(', '));

      // Classify each direct cost line item
      // Skip: Materials (parsed from Material Calc), Labor Burden (GL/WC overhead)
      for (const [label, amt] of Object.entries(psAmounts)) {
        if (amt <= 0) continue;
        // Skip materials line (already parsed from Material Calc sheet)
        if (/material/i.test(label)) continue;
        // Skip Labor Burden (overhead — GL/WC cost, not a direct budget item)
        if (/labor\s*burden/i.test(label)) continue;
        // Skip DEFS Labor when $0 (already filtered by amt > 0, but be explicit)
        if (/^defs\s*labor$/i.test(label) && amt <= 0) continue;

        // Division labor → SUB (EIFS Labor, S&T Labor, Unit Masonry Sub Labor, etc.)
        if (/labor/i.test(label)) {
          items.push({
            source: 'Pricing Summary', category: 'Sub-Labor', description: label,
            qty: 1, unit: 'LS', unit_cost: amt,
            extended_cost: amt, cost_with_tax: amt,
            cost_code: subCode, tab: 'SUB', expense_type: 'Sub-Contract',
            cost_uom: null, labor_hours: null,
            plexxis_item_code: null, item_dimension: null, subsection: null,
            sort_order: sort++,
          });
        // Caulking Sub, Joint Sealant Sub → SUB with Joint Sealants cost code (07.92.04)
        } else if (/caulk|sealant/i.test(label)) {
          const caulkCode = pricingTemplates.getCostCodes('Joint Sealants');
          items.push({
            source: 'Pricing Summary', category: 'Sub-Labor', description: label,
            qty: 1, unit: 'LS', unit_cost: amt,
            extended_cost: amt, cost_with_tax: amt,
            cost_code: (caulkCode && caulkCode.sub) || '07.92.04', tab: 'SUB', expense_type: 'Sub-Contract',
            cost_uom: null, labor_hours: null,
            plexxis_item_code: null, item_dimension: null, subsection: null,
            sort_order: sort++,
          });
        } else if (/scaffold|equipment|boom|lift|rental|misc/i.test(label)) {
          // Equipment → EQP
          items.push({
            source: 'Pricing Summary', category: 'Equipment', description: label,
            qty: 1, unit: 'LS', unit_cost: amt,
            extended_cost: amt, cost_with_tax: amt,
            cost_code: eqpCode, tab: 'Other Costs', expense_type: 'Equipment',
            cost_uom: null, labor_hours: null,
            plexxis_item_code: null, item_dimension: null, subsection: null,
            sort_order: sort++,
          });
        } else if (/freight|delivery|shipping/i.test(label)) {
          // Freight → MAT with freight-specific cost code
          items.push({
            source: 'Pricing Summary', category: 'Freight', description: label,
            qty: 1, unit: 'LS', unit_cost: amt,
            extended_cost: amt, cost_with_tax: amt,
            cost_code: freightCodeGlobal, tab: 'MAT', expense_type: 'Material',
            cost_uom: null, labor_hours: null,
            plexxis_item_code: null, item_dimension: null, subsection: null,
            sort_order: sort++,
          });
        }
      }
    }

    // ── Read project info ──
    let projectInfo = {};
    const piSheet = wb.Sheets['Project Info'];
    if (piSheet) {
      const rows = XLSX.utils.sheet_to_json(piSheet, { header: 1, defval: null });
      for (const row of rows) {
        if (!row) continue;
        const lbl = String(row[1] || '').replace(':', '').trim();
        const val = row[2];
        if (lbl === 'Job Number')        projectInfo.job_number = val;
        if (lbl === 'Project Name')      projectInfo.project_name = val;
        if (lbl === 'General Contractor') projectInfo.gc_name = val;
        if (lbl === 'Attn')              projectInfo.gc_contact_name = val;
        if (lbl === 'Email')             projectInfo.gc_contact_email = val;
        if (lbl === 'Address')           projectInfo.address = val;
        if (lbl === 'City / State')      projectInfo.city_state = val;
      }
    }

    // ── Fallback: try generic sheet format (single sheet with rows of data) ──
    if (items.length === 0) {
      const sheetNames = wb.SheetNames.filter(n => !/Quick Reference|Project Info/i.test(n));
      for (const sn of sheetNames) {
        const sheet = wb.Sheets[sn];
        if (!sheet) continue;
        const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: null });
        // Look for header row with common column names
        let headerIdx = -1;
        let colMap = {};
        for (let i = 0; i < Math.min(rows.length, 15); i++) {
          const row = rows[i];
          if (!row) continue;
          const cells = row.map(c => String(c || '').toLowerCase().trim());
          const descCol = cells.findIndex(c => /description|item|material/i.test(c));
          const qtyCol = cells.findIndex(c => /qty|quantity|count/i.test(c));
          const costCol = cells.findIndex(c => /cost|amount|total|extended|price/i.test(c));
          if (descCol >= 0 && costCol >= 0) {
            headerIdx = i;
            colMap = {
              desc: descCol,
              qty: qtyCol >= 0 ? qtyCol : -1,
              unit: cells.findIndex(c => /unit|uom|measure/i.test(c)),
              unitCost: cells.findIndex(c => /unit.?cost|rate|unit.?price/i.test(c)),
              extended: costCol,
              tax: cells.findIndex(c => /tax|with.?tax/i.test(c)),
              code: cells.findIndex(c => /cost.?code|code/i.test(c)),
            };
            break;
          }
        }
        if (headerIdx < 0) continue;

        let category = sn;
        for (let i = headerIdx + 1; i < rows.length; i++) {
          const row = rows[i];
          if (!row) continue;
          const desc = row[colMap.desc] ? String(row[colMap.desc]).trim() : '';
          if (!desc) continue;
          if (/subtotal|total|grand total/i.test(desc)) continue;
          const extended = colMap.extended >= 0 && row[colMap.extended] != null ? Number(row[colMap.extended]) : null;
          if (!extended || extended === 0 || isNaN(extended)) continue;

          const codeVal = colMap.code >= 0 && row[colMap.code] ? String(row[colMap.code]).trim() : costCodes.material;

          items.push({
            source: sn,
            category,
            description: desc,
            qty: colMap.qty >= 0 && row[colMap.qty] != null ? Number(row[colMap.qty]) : null,
            unit: colMap.unit >= 0 && row[colMap.unit] ? String(row[colMap.unit]).trim() : null,
            unit_cost: colMap.unitCost >= 0 && row[colMap.unitCost] != null ? Number(row[colMap.unitCost]) : null,
            extended_cost: extended,
            cost_with_tax: colMap.tax >= 0 && row[colMap.tax] != null ? Number(row[colMap.tax]) : extended,
            cost_code: codeVal,
            tab: 'MAT',
            expense_type: 'Material',
            cost_uom: colMap.unit >= 0 && row[colMap.unit] ? String(row[colMap.unit]).trim() : null,
            labor_hours: null,
            plexxis_item_code: null, item_dimension: null, subsection: null,
            sort_order: sort++,
          });
        }
      }
    }

    return { items, cost_codes: costCodes, project_info: projectInfo, detected_division: detectedDivision || null };
  }

  // POST /api/genesis/:jobId/upload-pricing — Parse pricing module Excel, store line items
  // Supports worksheet_name for multi-worksheet package jobs
  router.post('/api/genesis/:jobId/upload-pricing', requireAuth, (req, res) => {
    const jobId = parseInt(req.params.jobId);
    const job   = stmts.getJobById.get(jobId);
    if (!job) return res.status(404).json({ error: 'Job not found' });

    const { file_data, file_name, worksheet_name } = req.body;
    if (!file_data) return res.status(400).json({ error: 'file_data required' });

    try {
      const { items, cost_codes, project_info, detected_division } = parsePricingModuleExcel(file_data, job.division);

      // If worksheet_name provided, only clear that worksheet; otherwise clear all
      if (worksheet_name) {
        stmts.deleteWorksheetItemsByName.run(jobId, worksheet_name);
        // Tag all items with the worksheet name
        for (var wi of items) { wi.worksheet_name = worksheet_name; }
      } else {
        stmts.deleteWorksheetItems.run(jobId);
      }

      // Insert all line items
      const insertMany = db.transaction((rows) => {
        for (const item of rows) {
          if (item.extended_cost == null || isNaN(item.extended_cost)) continue;
          if (!item.worksheet_name) item.worksheet_name = null;
          stmts.insertWorksheetItem.run({ job_id: jobId, ...item });
        }
      });
      insertMany(items);

      // Auto-fill intake gc fields if intake is empty
      const existing = stmts.getIntake.get(jobId);
      if (project_info.gc_name && (!existing || !existing.gc_name)) {
        stmts.upsertIntake.run({
          job_id:           jobId,
          doc_id:           existing ? existing.doc_id : null,
          contract_value:   existing ? existing.contract_value : null,
          gc_name:          project_info.gc_name,
          gc_contact_name:  project_info.gc_contact_name || (existing ? existing.gc_contact_name : null),
          gc_contact_email: project_info.gc_contact_email || (existing ? existing.gc_contact_email : null),
          location:         project_info.address ? `${project_info.address}, ${project_info.city_state || ''}`.trim() : (existing ? existing.location : null),
          scope_notes:      existing ? existing.scope_notes : null,
          start_date:       existing ? existing.start_date : null,
          end_date:         existing ? existing.end_date : null,
          confidence:       existing ? existing.confidence : null,
          status:           existing ? existing.status : 'review',
        });
      }

      const summary = stmts.getWorksheetSummary.all(jobId);
      res.json({ ok: true, item_count: items.length, summary, project_info, cost_codes, detected_division });
    } catch (err) {
      console.error('Pricing parse error:', err);
      res.status(500).json({ error: safeError(err) });
    }
  });

  // GET /api/genesis/:jobId/worksheet — Return worksheet items + summary
  // Optional ?worksheet_name=EIFS to filter by worksheet
  router.get('/api/genesis/:jobId/worksheet', requireAuth, (req, res) => {
    const jobId = parseInt(req.params.jobId);
    var wsName = req.query.worksheet_name;
    if (wsName) {
      res.json({
        items:   stmts.getWorksheetItemsByName.all(jobId, wsName),
        summary: stmts.getWorksheetSummaryByName.all(wsName, jobId, wsName),
        worksheet_name: wsName,
      });
    } else {
      res.json({
        items:   stmts.getWorksheetItems.all(jobId),
        summary: stmts.getWorksheetSummary.all(jobId),
      });
    }
  });

  // GET /api/genesis/:jobId/worksheets — List all named worksheets for a job
  router.get('/api/genesis/:jobId/worksheets', requireAuth, (req, res) => {
    const jobId = parseInt(req.params.jobId);
    try {
      var names = stmts.getWorksheetNames.all(jobId).map(function(r) { return r.worksheet_name; });
      var summaries = [];
      for (var n of names) {
        var items = stmts.getWorksheetItemsByName.all(jobId, n);
        var total = items.reduce(function(s, i) { return s + (i.extended_cost || 0); }, 0);
        summaries.push({ worksheet_name: n, line_count: items.length, total_cost: total });
      }
      // Also check if there are items with no worksheet_name (legacy/default)
      var unnamed = db.prepare("SELECT COUNT(*) as c, SUM(extended_cost) as total FROM job_worksheet_items WHERE job_id = ? AND (worksheet_name IS NULL OR worksheet_name = '')").get(jobId);
      if (unnamed && unnamed.c > 0) {
        summaries.unshift({ worksheet_name: null, line_count: unnamed.c, total_cost: unnamed.total || 0, is_default: true });
      }
      var combinedTotal = summaries.reduce(function(s, ws) { return s + (ws.total_cost || 0); }, 0);
      res.json({ worksheets: summaries, combined_total: combinedTotal });
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  // DELETE /api/genesis/:jobId/worksheets/:name — Delete a specific named worksheet
  router.delete('/api/genesis/:jobId/worksheets/:name', requireAuth, (req, res) => {
    const jobId = parseInt(req.params.jobId);
    try {
      stmts.deleteWorksheetItemsByName.run(jobId, req.params.name);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  // POST /api/genesis/:jobId/push-to-plexxis — Push budget lines to Plexxis
  router.post('/api/genesis/:jobId/push-to-plexxis', requireAuth, async (req, res) => {
    const jobId = parseInt(req.params.jobId);
    const job   = stmts.getJobById.get(jobId);
    if (!job) return res.status(404).json({ error: 'Job not found' });

    const plexxis = getPlexxis();

    const intake    = stmts.getIntake.get(jobId);
    const wsItems   = stmts.getWorksheetItems.all(jobId);
    const jobNumber = job.job_number;
    if (!jobNumber) return res.status(400).json({ error: 'Job has no Plexxis job number' });
    if (!plexxis)   return res.status(503).json({ error: 'Plexxis not configured' });

    try {
      const contractValue = intake ? (intake.contract_value || 0) : 0;
      const today = new Date().toISOString().split('T')[0];

      // 1. Ensure job exists in Plexxis — resolve customer code from gc_name
      const gcName = intake ? (intake.gc_name || null) : null;
      let customerCode = null;
      let cachedCustomerId = null;
      if (plexxis && gcName) {
        try {
          // Use getCustomers() which includes newly added customers (not just those with existing jobs)
          const customers = await plexxis.getCustomers();
          const norm = s => s.toLowerCase().replace(/[,.\-'"]/g, '').replace(/\s+/g, ' ').trim();
          const gcNorm = norm(gcName);
          const exact      = customers.find(c => norm(c.name) === gcNorm);
          const startsWith = customers.find(c => norm(c.name).startsWith(gcNorm) || gcNorm.startsWith(norm(c.name)));
          const includes   = customers.find(c => norm(c.name).includes(gcNorm) || gcNorm.includes(norm(c.name)));
          const match      = exact || startsWith || includes;
          if (match) {
            customerCode = match.code;
            cachedCustomerId = match.customer_id || null;
          }
        } catch (e) {
          console.warn('Customer lookup failed (non-fatal):', e.message);
        }
      }
      // customer_code is required by Plexxis for job insert — auto-create if not found
      if (!customerCode && gcName) {
        console.log('[Genesis] No customer match for "' + gcName + '" — auto-creating in Plexxis');
        try {
          const custCode = gcName.replace(/[^A-Za-z0-9]/g, '').substring(0, 20).toUpperCase();
          await plexxis.customersUpsert({ data: [{ code: custCode, name: gcName }] });
          customerCode = custCode;
          console.log('[Genesis] Auto-created customer:', custCode, '→', gcName);
        } catch (createErr) {
          console.error('[Genesis] Customer auto-create failed:', createErr.message);
        }
      }
      if (!customerCode) {
        // Check if job already exists in Plexxis — if so, skip customer requirement
        let jobExistsInPlexxis = false;
        try {
          const existingJob = await plexxis.getJobByNumber(jobNumber);
          if (existingJob) jobExistsInPlexxis = true;
        } catch (_) {}
        if (!jobExistsInPlexxis) {
          const gcLabel = intake ? ' for GC "' + (intake.gc_name || '') + '"' : '';
          throw new Error('Cannot push to Plexxis: no customer match found' + gcLabel + '. Please set the GC/Owner in Genesis intake.');
        }
        console.log('[Genesis] Job', jobNumber, 'already exists in Plexxis — skipping customer requirement');
      }
      // Use JRE as the default branch — validate against Plexxis branch list
      let branchCode = 'JRE';
      try {
        const branches = await plexxis.getBranches();
        const items = Array.isArray(branches) ? branches : (branches?.items || []);
        // Find JRE branch, fall back to first branch if JRE not found
        const jreBranch = items.find(b => (b.name || b.code || '').toUpperCase().includes('JRE'));
        branchCode = jreBranch ? (jreBranch.name || jreBranch.code) : (items[0]?.name || items[0]?.code || 'JRE');
      } catch (e) {
        console.warn('Branch lookup failed, using default JRE:', e.message);
      }
      // Resolve PM display name → Plexxis internal username
      let pmUsername = null;
      try {
        pmUsername = await plexxis.resolveEmployeeUsername(job.pm);
        if (pmUsername) console.log(`[Genesis] PM resolved: "${job.pm}" → "${pmUsername}"`);
        else console.warn(`[Genesis] Could not resolve PM "${job.pm}" — field will be omitted`);
      } catch (e) { console.warn('[Genesis] PM resolution failed:', e.message); }

      const jobUpsertPayload = {
        job_number:          jobNumber,
        job_name:            job.name,
        job_type:            'Commercial',
        branch_name:         branchCode,
        customer_code:       customerCode || undefined,
        project_manager:     pmUsername || undefined,  // Resolved from /employees; omitted if not found
        address1:            intake && intake.location ? intake.location.substring(0, 40) : null,
        start_date:          job.start_date || null,
        est_completion_date: job.end_date   || null,
        original_contract:   contractValue,
        original_estimate:   contractValue,
      };

      const jobUpsertResp = await plexxis.plexxisPost('/jobs_upsert', { data: [jobUpsertPayload] });
      console.log('[Genesis] jobs_upsert response:', JSON.stringify(jobUpsertResp));
      if (!plexxis.isUpsertSuccess(jobUpsertResp)) {
        throw new Error('jobs_upsert failed: ' + plexxis.extractUpsertError(jobUpsertResp));
      }

      // Verify job actually exists in Plexxis before proceeding
      const verifiedJob = await plexxis.getJobByNumber(jobNumber);
      if (!verifiedJob) {
        throw new Error('jobs_upsert returned success but job ' + jobNumber + ' not found in Plexxis');
      }
      console.log('[Genesis] Job verified in Plexxis, job_id:', verifiedJob.job_id);

      // 2. Create contract FIRST (Plexxis requires contract before budget attachment)
      //    Resolve job_id and customer_id, create contract, attach to job, then create budget
      let contractId = intake?.plexxis_contract_id ? parseInt(intake.plexxis_contract_id) : null;
      if (!contractId) {
        try {
          const customerId = cachedCustomerId || (customerCode ? await plexxis.resolveCustomerId(customerCode) : null);
          let plexxisJobId = null;
          try {
            const plexxisJob = await plexxis.getJobByNumber(jobNumber);
            if (plexxisJob) plexxisJobId = plexxisJob.job_id;
          } catch (e) { console.warn('[Genesis] job_id lookup failed:', e.message); }
          if (!plexxisJobId) throw new Error('Could not resolve Plexxis job_id for contract creation');

          let resolvedCustomerId = customerId;
          if (!resolvedCustomerId) {
            const gcName = intake?.gc_name || customerCode || job.name;
            const custCode = (customerCode || gcName.substring(0, 20)).toUpperCase().replace(/[^A-Z0-9]/g, '');
            console.log('[Genesis] Customer not found, auto-creating:', gcName, '(code:', custCode, ')');
            try {
              const custResp = await plexxis.customersUpsert({ data: [{ code: custCode, name: gcName }] });
              console.log('[Genesis] customersUpsert response:', JSON.stringify(custResp));
              // Try to extract customer_id directly from upsert response
              resolvedCustomerId = custResp?.customer_id || custResp?.id
                || custResp?.results?.[0]?.customer_id || custResp?.results?.[0]?.id
                || custResp?.items?.[0]?.customer_id || custResp?.items?.[0]?.id
                || null;
              // If not in response, try resolving by code
              if (!resolvedCustomerId) {
                resolvedCustomerId = await plexxis.resolveCustomerId(custCode);
              }
              // Last resort: try resolving by the original customer code used in job creation
              if (!resolvedCustomerId && customerCode && customerCode !== custCode) {
                resolvedCustomerId = await plexxis.resolveCustomerId(customerCode);
              }
              if (resolvedCustomerId) console.log('[Genesis] Customer resolved, customer_id:', resolvedCustomerId);
            } catch (createErr) { console.warn('[Genesis] Auto-create customer failed:', createErr.message); }
            if (!resolvedCustomerId) {
              // Non-fatal: skip contract creation, budget will still be created
              console.warn('[Genesis] Could not resolve customer_id for "' + gcName + '" — skipping contract creation');
              contractId = null;
            }
          }

          if (resolvedCustomerId) {
            const contractResp = await plexxis.contractUpsert({ data: [{
              job_id: plexxisJobId, customer_id: resolvedCustomerId,
              contract_name: `${jobNumber} - ${job.name}`,
              contract_type: 'FIXED_PRICE', contract_amount: contractValue, status: 'ACTIVE',
            }] });
          if (!plexxis.isUpsertSuccess(contractResp)) {
            throw new Error('contract_upsert failed: ' + plexxis.extractUpsertError(contractResp));
          }
          // Extract contractId from response — check results array (batch format)
          contractId = (contractResp.results && contractResp.results[0] ? contractResp.results[0].contract_id : null)
            || contractResp.contract_id || contractResp.id;
          if (!contractId) {
            throw new Error('contract_upsert succeeded but no contract_id in response: ' + JSON.stringify(contractResp).substring(0, 200));
          }
          console.log('[Genesis] Contract created:', contractId);

          // Attach contract to job — FATAL if this fails (orphaned contract is worse than no contract)
          const attachResp = await plexxis.jobAttachMainContract({ job_id: plexxisJobId, contract_id: contractId });
          if (attachResp && !plexxis.isUpsertSuccess(attachResp)) {
            console.error('[Genesis] jobAttachMainContract failed:', plexxis.extractUpsertError(attachResp));
            // Don't throw — contract exists, attachment can be retried
          } else {
            console.log('[Genesis] Main contract attached');
          }

          // Activate contract — non-fatal (contract exists and is attached)
          try { await plexxis.contractChangeStatus({ contract_id: contractId, status: 'ACTIVE' }); console.log('[Genesis] Contract activated'); } catch (e) { console.warn('[Genesis] Activate failed (non-fatal):', e.message); }
          } // end if (resolvedCustomerId)
        } catch (contractErr) {
          // Contract creation is non-fatal — budget push can proceed without contract
          console.warn('[Genesis] Contract creation failed (non-fatal):', contractErr.message);
        }
      } else {
        console.log('[Genesis] Reusing existing contract_id:', contractId);
      }

      // 3. Create budget header — reuse stored budget_id if already pushed; never create duplicates
      let budgetId = intake?.plexxis_budget_id ? parseInt(intake.plexxis_budget_id) : null;
      if (!budgetId) {
        const budgetData = await plexxis.plexxisPost('/budget_upsert', {
          budget_type:       'Contract Budget',
          job_number:        jobNumber,
          description:       job.name,
          reference_date:    today,
          original_estimate: contractValue,
        });
        if (!plexxis.isUpsertSuccess(budgetData)) {
          throw new Error('budget_upsert failed: ' + plexxis.extractUpsertError(budgetData));
        }
        budgetId = budgetData?.budget_id || budgetData?.items?.[0]?.budget_id || budgetData?.id;
        if (!budgetId) throw new Error(`Budget upsert returned no budget_id: ${JSON.stringify(budgetData)}`);
        console.log('[Genesis] New budget created:', budgetId);
      } else {
        console.log('[Genesis] Reusing existing budget_id:', budgetId);
      }

      // 3. Fetch active Plexxis inventory items and build lookup map
      // MAT tab requires item_code + dimension_code from Plexxis inventory.
      // We fetch all inventory items, then match worksheet lines by description (uppercase).
      // Confirmed via SQL: dimension_code === main_uom for all SIDING items (SQFT, LF, EA).
      // Items not found in inventory fall back to 'Other Costs' tab (lump sum, no item lookup).
      let itemLookup = {}; // key: CODE_UPPERCASE → { item_code, dimension_code, uom }
      try {
        const inventoryItems = await plexxis.getInventoryItems();
        for (const inv of (inventoryItems || [])) {
          // Field names from /inventory_items endpoint
          const code    = inv.code || inv.item_code || inv.CODE;
          const uom     = inv.main_uom || inv.uom || inv.MAIN_UOM || 'EA';
          const active  = inv.is_active !== undefined ? inv.is_active : inv.IS_ACTIVE;
          if (code && (active === 1 || active === true || active === '1')) {
            // dimension_code = main_uom (confirmed for all JRE siding items via SQL)
            itemLookup[code.toUpperCase()] = {
              item_code:      code,
              dimension_code: uom,
              uom:            uom,
            };
          }
        }
        console.log(`[Genesis] Item lookup built: ${Object.keys(itemLookup).length} active items`);
      } catch (e) {
        // Non-fatal — if item lookup fails, all MAT lines fall back to Other Costs
        console.warn('[Genesis] Item lookup failed (non-fatal), falling back to Other Costs:', e.message);
      }

      // Valid Plexxis tab values confirmed via live testing:
      //   MAT         → item_code + dimension_code + quantity + unit_cost + uom  (inventory match required)
      //   SUB         → quantity + unit_cost
      //   LAB         → quantity + unit_cost
      //   Other Costs → cost (lump sum only — no quantity/unit_cost)
      //   EQUIP       → Equipment tab (qty + unit_cost)

      // 4. Build detail lines array — uses stored Plexxis fields directly (1:1 mapping)
      let lines = [];
      if (wsItems.length > 0) {
        lines = wsItems.map(item => {
          const expType    = item.expense_type || '';
          const isMaterial = expType.toLowerCase() === 'material' ||
                             item.tab === 'MAT' || item.tab === 'Material';
          const isEquip    = expType.toLowerCase() === 'equipment' ||
                             item.tab === 'EQP' || item.tab === 'EGP' || item.tab === 'EQUIP' || item.tab === 'Equipment' || item.tab === 'Other Costs';
          const isSub      = expType.toLowerCase().includes('sub') ||
                             item.tab === 'SUB' || item.tab === 'Sub Trades';
          const isLab      = expType.toLowerCase() === 'labor' || expType.toLowerCase() === 'labour' ||
                             item.tab === 'LAB';

          const extCost = Number(item.extended_cost) > 0
            ? Number(item.extended_cost)
            : (Number(item.qty) || 1) * (Number(item.unit_cost) || 0);

          const base = {
            budget_id:    budgetId,
            cost_code:    item.cost_code,
            description:  item.description,
            expense_type: expType,
          };

          // Add subsection if stored on the item
          if (item.subsection) base.subsection = item.subsection;
          // Add detail_section from category (helps Plexxis organize budget lines)
          if (item.category) base.detail_section = item.category;

          if (isMaterial) {
            const line = {
              ...base,
              tab:       'MAT',
              quantity:  Number(item.qty) > 0 ? Number(item.qty) : 1,
              unit_cost: Number(item.unit_cost) > 0 ? Number(item.unit_cost) : extCost,
            };

            // Use stored Plexxis item code if available, otherwise try inventory lookup
            if (item.plexxis_item_code) {
              line.item_code      = item.plexxis_item_code;
              // Check inventory for the correct dimension_code; fall back to stored values
              const invMatch = itemLookup[item.plexxis_item_code.toUpperCase()];
              if (invMatch) {
                line.dimension_code = invMatch.dimension_code;
                line.uom            = invMatch.uom;
              } else {
                // Only use recognized Plexxis dimension codes
                const dim = item.item_dimension || item.cost_uom || item.unit || 'EA';
                const validDims = ['EA','SQFT','LF','SF','CY','GAL','TON','BAG','LS','MO','RL','QT','PAIL','HR','LB','FT'];
                line.dimension_code = validDims.includes(dim.toUpperCase()) ? dim.toUpperCase() : 'EA';
                line.uom            = item.cost_uom || item.unit || 'EA';
              }
            } else {
              // Fallback: try to match against Plexxis inventory by description
              const invMatch = itemLookup[item.description.toUpperCase()];
              if (invMatch) {
                line.item_code      = invMatch.item_code;
                line.dimension_code = invMatch.dimension_code;
                line.uom            = invMatch.uom;
              } else {
                line.uom = item.cost_uom || item.unit || 'EA';
              }
            }

            if (item.cost_uom) line.cost_uom = item.cost_uom;
            return line;
          }

          if (isEquip) {
            return {
              ...base,
              tab:          'Other Costs',
              expense_type: 'Equipment',
              cost:         extCost,  // Other Costs uses lump sum 'cost' field, not quantity/unit_cost
            };
          }

          if (isLab) {
            // In-house labor — activity_code required by Plexxis for LAB tab
            // Derive .01 (labor) activity_code from cost_code (e.g. 07.20.02 → 07.20.01)
            const activityCode = item.cost_code
              ? item.cost_code.replace(/\.\d{2}$/, '.01')
              : item.cost_code;
            const line = {
              ...base,
              tab:           'LAB',
              activity_code: activityCode,
              quantity:      Number(item.qty) > 0 ? Number(item.qty) : 1,
              unit_cost:     Number(item.unit_cost) > 0 ? Number(item.unit_cost) : extCost,
            };
            if (item.labor_hours) line.labor_hours = Number(item.labor_hours);
            return line;
          }

          if (isSub) {
            // SUB tab requires item_code — use stored Plexxis item code or safe default
            const line = {
              ...base,
              tab:       'SUB',
              quantity:  Number(item.qty) > 0 ? Number(item.qty) : 1,
              unit_cost: Number(item.unit_cost) > 0 ? Number(item.unit_cost) : extCost,
            };
            if (item.plexxis_item_code) {
              line.item_code = item.plexxis_item_code;
            } else {
              line.item_code = 'RESIDENTIAL REPAIR SUB (HR)';
            }
            return line;
          }

          // Unknown type — MAT fallback with quantity/unit_cost
          return { ...base, tab: 'MAT', quantity: 1, unit_cost: Math.round(extCost * 100) / 100, uom: item.cost_uom || item.unit || 'EA' };
        });
      } else {
        const cv   = contractValue;
        const codes = pricingTemplates.getCostCodes(job.division || 'EIFS/Stucco');
        lines = [
          { budget_id: budgetId, cost_code: codes.material,  description: 'Material',  tab: 'MAT',   expense_type: 'Material',     quantity: 1, unit_cost: Math.round(cv * 0.44) },
          { budget_id: budgetId, cost_code: codes.equipment, description: 'Equipment', tab: 'Other Costs', expense_type: 'Equipment',    quantity: 1, unit_cost: Math.round(cv * 0.05) },
          { budget_id: budgetId, cost_code: codes.labor,     description: 'S&T Labor', tab: 'SUB',   expense_type: 'Sub-Contract', quantity: 1, unit_cost: Math.round(cv * 0.32), item_code: 'RESIDENTIAL REPAIR SUB (HR)' },
        ];
      }

      // 5. Push all lines — with self-healing retry if stored budget_id is stale
      console.log('[Genesis] budget_details_upsert lines sample:', JSON.stringify(lines.slice(0, 2)));

      async function pushLines(bId, lineData) {
        return await plexxis.plexxisPost('/budget_details_upsert', { data: lineData.map(l => ({ ...l, budget_id: bId })) });
      }

      let detailsResp = await pushLines(budgetId, lines);
      console.log('[Genesis] budget_details_upsert response:', JSON.stringify(detailsResp));

      // Self-healing: if ALL lines fail with budget-related errors, the stored budget_id is stale.
      // Create a fresh budget and retry once.
      const allFailed = detailsResp?.successful === 0 && detailsResp?.errors > 0;
      const budgetError = allFailed && detailsResp?.results?.every(r =>
        r.error && (r.error.includes('Budget ID does not exist') || r.error.includes('Budget is locked'))
      );

      if (budgetError) {
        console.warn('[Genesis] Stale budget_id detected — creating fresh budget and retrying');
        const freshBudgetData = await plexxis.plexxisPost('/budget_upsert', {
          budget_type:       'Contract Budget',
          job_number:        jobNumber,
          description:       job.name,
          reference_date:    today,
          original_estimate: contractValue,
        });
        const freshBudgetId = freshBudgetData?.budget_id || freshBudgetData?.items?.[0]?.budget_id || freshBudgetData?.id;
        if (!freshBudgetId) throw new Error(`Fresh budget upsert returned no budget_id: ${JSON.stringify(freshBudgetData)}`);
        console.log('[Genesis] Fresh budget created:', freshBudgetId);
        budgetId = freshBudgetId;
        detailsResp = await pushLines(budgetId, lines);
        console.log('[Genesis] Retry budget_details_upsert response:', JSON.stringify(detailsResp));
      }

      // Contract already created above (step 2) — contractId is set

      stmts.markIntakePushed.run({ plexxis_budget_id: String(budgetId), plexxis_contract_id: contractId != null ? String(contractId) : null, pushed_by: req.user.display_name || 'system', job_id: String(jobId) });

      // Track Plexxis setup status on job
      const setupStatus = {
        job_created: true,
        budget_created: !!budgetId,
        budget_lines_pushed: lines.length,
        contract_created: !!contractId,
        contract_attached: !!contractId,
        last_push_at: new Date().toISOString(),
        pushed_by: req.user.display_name || 'system',
      };
      db.prepare("UPDATE jobs SET plexxis_setup_status = ?, updated_at = datetime('now') WHERE id = ?")
        .run(JSON.stringify(setupStatus), jobId);

      res.json({ ok: true, budget_id: budgetId, contract_id: contractId || null, lines_pushed: lines.length, mode: wsItems.length > 0 ? 'worksheet' : 'estimates' });
    } catch (err) {
      console.error('Push to Plexxis error:', err);
      // Always show the real error for push-to-plexxis — admins need to see what Plexxis rejected
      res.status(500).json({ error: err.message || 'Internal server error' });
    }
  });

  // POST /api/genesis/:jobId/reset-push-state — Clear stored budget_id so next push creates fresh
  router.post('/api/genesis/:jobId/reset-push-state', requireAuth, (req, res) => {
    const jobId = parseInt(req.params.jobId);
    if (!jobId) return res.status(400).json({ error: 'Invalid job id' });
    db.prepare(`UPDATE genesis_intake SET plexxis_budget_id = NULL, plexxis_contract_id = NULL, status = 'pending', pushed_at = NULL, pushed_by = NULL WHERE job_id = ?`).run(jobId);
    res.json({ ok: true, job_id: jobId, message: 'Push state cleared — next push will create a new Plexxis budget and contract' });
  });

  // ══════════════════════════════════════════════════════════════
  // PRICING TEMPLATES & INTERACTIVE BUILDER API
  // ══════════════════════════════════════════════════════════════

  // GET /api/pricing/templates — List all available templates
  router.get('/api/pricing/templates', requireAuth, (req, res) => {
    const templates = Object.entries(pricingTemplates.TEMPLATES).map(([key, tmpl]) => ({
      id: key,
      name: tmpl.name,
      description: tmpl.description,
      costCodes: pricingTemplates.getCostCodes(key),
      categoryCount: tmpl.categories.length,
      itemCount: tmpl.categories.reduce((sum, c) => sum + c.items.length, 0),
    }));
    res.json({ templates, divisions: Object.keys(pricingTemplates.DIVISION_COST_CODE_MAP) });
  });

  // GET /api/pricing/templates/:division — Get full template for a division
  router.get('/api/pricing/templates/:division', requireAuth, (req, res) => {
    const division = decodeURIComponent(req.params.division);
    const tmpl = pricingTemplates.getTemplate(division);
    if (!tmpl) return res.status(404).json({ error: 'No template found for division: ' + division });
    const codes = pricingTemplates.getCostCodes(division);
    res.json({ template: tmpl, costCodes: codes, defaultSplits: pricingTemplates.DEFAULT_SPLITS });
  });

  // POST /api/genesis/:jobId/builder-save — Save interactive builder lines to worksheet
  router.post('/api/genesis/:jobId/builder-save', requireAuth, (req, res) => {
    const jobId = parseInt(req.params.jobId);
    const job = stmts.getJobById.get(jobId);
    if (!job) return res.status(404).json({ error: 'Job not found' });

    const { lines, mode, division: requestDivision, worksheet_name } = req.body;
    if (!lines || !Array.isArray(lines)) return res.status(400).json({ error: 'lines array required' });

    try {
      // Determine the base division for cost code assignment
      let baseDivision = requestDivision || job.division;
      const isPackage = !baseDivision || baseDivision === 'Package Project';

      if (isPackage && !requestDivision) {
        // Try to detect from the first line that has a cost code
        const firstWithCode = lines.find(l => l.costCode && /^\d{2}\.\d{2}/.test(l.costCode));
        if (firstWithCode) {
          baseDivision = pricingTemplates.detectDivisionFromCostCodes(firstWithCode.costCode, null) || 'Siding & Trim';
        } else {
          baseDivision = 'Siding & Trim';
        }
      }

      // Description prefix → division mapping for Package Projects
      const DESC_DIVISION_MAP = {
        'MASONRY': 'Unit Masonry',
        'MF STONE': 'Stone',
        'SV STONE': 'Stone',
        'STONE': 'Stone',
        'EIFS': 'EIFS/Stucco',
        'STUCCO': 'Stucco',
        'SIDING': 'Siding & Trim',
        'SEALANT': 'Joint Sealants',
        'KNIGHTWALL': 'Knightwall',
        'PANELS': 'Panels',
      };

      function getCodesForLine(item) {
        // For Package Projects, ALWAYS detect division from description prefix
        // (existing cost codes may be wrong — e.g. 07.46 on masonry lines)
        if (item.description) {
          var desc = item.description.toUpperCase();
          for (var prefix in DESC_DIVISION_MAP) {
            if (desc.startsWith(prefix + ' ') || desc.startsWith(prefix + '\t') || desc.startsWith(prefix + '-') || desc === prefix) {
              return pricingTemplates.getCostCodes(DESC_DIVISION_MAP[prefix]);
            }
          }
        }
        // Non-package: use existing valid cost code to determine division
        if (!isPackage && item.costCode && /^\d{2}\.\d{2}\.\d{2}$/.test(item.costCode)) {
          return pricingTemplates.getCostCodes(
            pricingTemplates.detectDivisionFromCostCodes(item.costCode, null) || baseDivision
          );
        }
        return pricingTemplates.getCostCodes(baseDivision);
      }

      // Build worksheet items
      let sort = 0;
      if (mode !== 'replace') {
        // Get current max sort_order for append mode
        const existing = stmts.getWorksheetItems.all(jobId);
        sort = existing.length > 0 ? Math.max(...existing.map(i => i.sort_order || 0)) + 1 : 0;
      } else {
        stmts.deleteWorksheetItems.run(jobId);
      }

      const wsItems = lines
        .filter(item => {
          const ext = item.extendedCost || (Number(item.qty) || 0) * (Number(item.unitCost) || 0);
          return ext > 0;
        })
        .map(item => {
          const ext = item.extendedCost || (Number(item.qty) || 0) * (Number(item.unitCost) || 0);
          var lineCodes = getCodesForLine(item);
          var costCode;
          // Always assign cost code from detected division + expense type
          if (item.expenseType === 'Equipment') costCode = lineCodes.equipment;
          else if (item.expenseType === 'Sub-Contract') costCode = lineCodes.sub;
          else if (item.expenseType === 'Labor') costCode = lineCodes.labor || lineCodes.sub;
          else costCode = lineCodes.material;
          return {
            job_id: jobId,
            source: 'Builder',
            category: item.category || 'General',
            description: item.description || 'Unnamed Item',
            qty: Number(item.qty) || null,
            unit: item.unit || null,
            unit_cost: Number(item.unitCost) || null,
            extended_cost: ext,
            cost_with_tax: item.costWithTax || ext,
            cost_code: costCode,
            tab: pricingTemplates.toTab(item.expenseType || 'Material'),
            expense_type: item.expenseType || 'Material',
            cost_uom: item.costUom || item.unit || null,
            labor_hours: item.laborHours != null ? Number(item.laborHours) : null,
            plexxis_item_code: item.plexxisItemCode || null,
            item_dimension: item.itemDimension || null,
            subsection: item.subsection || null,
            sort_order: sort++,
            worksheet_name: worksheet_name || null,
          };
        });

      const insertMany = db.transaction((rows) => {
        for (const item of rows) stmts.insertWorksheetItem.run(item);
      });
      insertMany(wsItems);

      const allItems = stmts.getWorksheetItems.all(jobId);
      const summary = stmts.getWorksheetSummary.all(jobId);
      res.json({ ok: true, item_count: allItems.length, items: allItems, summary });
    } catch (err) {
      console.error('Builder save error:', err);
      res.status(500).json({ error: safeError(err) });
    }
  });

  // PUT /api/genesis/:jobId/worksheet/:itemId — Update a single worksheet line item
  router.put('/api/genesis/:jobId/worksheet/:itemId', requireAuth, (req, res) => {
    const jobId = parseInt(req.params.jobId);
    const itemId = parseInt(req.params.itemId);
    const { description, qty, unit, unit_cost, cost_code, tab, expense_type, category,
            cost_uom, labor_hours, plexxis_item_code, item_dimension, subsection } = req.body;

    try {
      const existing = db.prepare('SELECT * FROM job_worksheet_items WHERE id = ? AND job_id = ?').get(itemId, jobId);
      if (!existing) return res.status(404).json({ error: 'Item not found' });

      const newQty = qty !== undefined ? Number(qty) : existing.qty;
      const newUnitCost = unit_cost !== undefined ? Number(unit_cost) : existing.unit_cost;
      const extended = (newQty || 0) * (newUnitCost || 0) || existing.extended_cost;

      db.prepare(`UPDATE job_worksheet_items SET description=?, qty=?, unit=?, unit_cost=?, extended_cost=?, cost_with_tax=?, cost_code=?, tab=?, expense_type=?, category=?, cost_uom=?, labor_hours=?, plexxis_item_code=?, item_dimension=?, subsection=? WHERE id=? AND job_id=?`).run(
        description !== undefined ? description : existing.description,
        newQty, unit !== undefined ? unit : existing.unit, newUnitCost, extended, extended,
        cost_code || existing.cost_code, tab || existing.tab,
        expense_type || existing.expense_type, category !== undefined ? category : existing.category,
        cost_uom !== undefined ? cost_uom : existing.cost_uom,
        labor_hours !== undefined ? (labor_hours != null ? Number(labor_hours) : null) : existing.labor_hours,
        plexxis_item_code !== undefined ? plexxis_item_code : existing.plexxis_item_code,
        item_dimension !== undefined ? item_dimension : existing.item_dimension,
        subsection !== undefined ? subsection : existing.subsection,
        itemId, jobId
      );

      const items = stmts.getWorksheetItems.all(jobId);
      const summary = stmts.getWorksheetSummary.all(jobId);
      res.json({ ok: true, items, summary });
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  // DELETE /api/genesis/:jobId/worksheet/:itemId — Delete a single worksheet line item
  router.delete('/api/genesis/:jobId/worksheet/:itemId', requireAuth, (req, res) => {
    const jobId = parseInt(req.params.jobId);
    const itemId = parseInt(req.params.itemId);
    try {
      db.prepare('DELETE FROM job_worksheet_items WHERE id = ? AND job_id = ?').run(itemId, jobId);
      const items = stmts.getWorksheetItems.all(jobId);
      const summary = stmts.getWorksheetSummary.all(jobId);
      res.json({ ok: true, items, summary });
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  // POST /api/genesis/:jobId/worksheet/add — Add a single line item
  router.post('/api/genesis/:jobId/worksheet/add', requireAuth, (req, res) => {
    const jobId = parseInt(req.params.jobId);
    const job = stmts.getJobById.get(jobId);
    if (!job) return res.status(404).json({ error: 'Job not found' });

    const { description, qty, unit, unitCost, costCode, tab, expenseType, category,
            costUom, laborHours, plexxisItemCode, itemDimension, subsection } = req.body;
    if (!description) return res.status(400).json({ error: 'description required' });

    try {
      const codes = pricingTemplates.getCostCodes(job.division || 'Siding & Trim');
      const existing = stmts.getWorksheetItems.all(jobId);
      const sortOrder = existing.length > 0 ? Math.max(...existing.map(i => i.sort_order || 0)) + 1 : 0;
      const ext = (Number(qty) || 0) * (Number(unitCost) || 0);

      let code = costCode;
      if (!code) {
        if (expenseType === 'Equipment') code = codes.equipment;
        else if (expenseType === 'Sub-Contract') code = codes.sub;
        else if (expenseType === 'Labor') code = codes.labor;
        else code = codes.material;
      }

      stmts.insertWorksheetItem.run({
        job_id: jobId,
        source: 'Builder',
        category: category || 'General',
        description,
        qty: Number(qty) || null,
        unit: unit || null,
        unit_cost: Number(unitCost) || null,
        extended_cost: ext > 0 ? ext : 0,
        cost_with_tax: ext > 0 ? ext : 0,
        cost_code: code,
        tab: tab || 'MAT',
        expense_type: expenseType || 'Material',
        cost_uom: costUom || null,
        labor_hours: laborHours != null ? Number(laborHours) : null,
        plexxis_item_code: plexxisItemCode || null,
        item_dimension: itemDimension || null,
        subsection: subsection || null,
        sort_order: sortOrder,
        worksheet_name: worksheet_name || null,
      });

      const items = stmts.getWorksheetItems.all(jobId);
      const summary = stmts.getWorksheetSummary.all(jobId);
      res.json({ ok: true, items, summary });
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  // POST /api/genesis/:jobId/worksheet/recode — Bulk recode cost codes (e.g. 07.46→04.20)
  router.post('/api/genesis/:jobId/worksheet/recode', requireAuth, (req, res) => {
    const jobId = parseInt(req.params.jobId);
    const { from_base, to_division } = req.body;
    if (!from_base || !to_division) return res.status(400).json({ error: 'from_base and to_division required' });

    try {
      const codes = pricingTemplates.getCostCodes(to_division);
      if (!codes) return res.status(400).json({ error: 'Unknown division: ' + to_division });

      const items = stmts.getWorksheetItems.all(jobId);
      let updated = 0;
      const updateStmt = db.prepare('UPDATE job_worksheet_items SET cost_code=?, tab=? WHERE id=? AND job_id=?');

      const recode = db.transaction(function() {
        for (const item of items) {
          if (!item.cost_code || !item.cost_code.startsWith(from_base)) continue;
          const suffix = item.cost_code.substring(from_base.length);
          const newCode = codes.base + suffix;
          var tab = item.tab;
          if (suffix === '.02') tab = 'MAT';
          else if (suffix === '.04') tab = 'SUB';
          else if (suffix === '.01') tab = 'LAB';
          else if (suffix === '.00') tab = 'Other Costs';
          updateStmt.run(newCode, tab, item.id, jobId);
          updated++;
        }
      });
      recode();

      const allItems = stmts.getWorksheetItems.all(jobId);
      const summary = stmts.getWorksheetSummary.all(jobId);
      res.json({ ok: true, updated, items: allItems, summary });
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  // ══════════════════════════════════════════════════════════════
  // SCOPE PRODUCT CATALOG API
  // ══════════════════════════════════════════════════════════════

  // GET /api/scope-products — List all active products (optionally filtered by division)
  router.get('/api/scope-products', requireAuth, (req, res) => {
    try {
      const { division } = req.query;
      const products = division
        ? stmts.getScopeProducts.all(division)
        : stmts.getAllScopeProducts.all();
      res.json({ products });
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  // POST /api/scope-products — Add a new scope product
  router.post('/api/scope-products', requireAuth, (req, res) => {
    const { division, description, default_unit, default_unit_cost, plexxis_item_code, category, sort_order } = req.body;
    if (!division || !description) return res.status(400).json({ error: 'division and description required' });
    try {
      stmts.insertScopeProduct.run({
        division, description,
        default_unit: default_unit || 'EA',
        default_unit_cost: default_unit_cost != null ? Number(default_unit_cost) : null,
        plexxis_item_code: plexxis_item_code || null,
        category: category || null,
        sort_order: sort_order || 0,
      });
      const products = stmts.getScopeProducts.all(division);
      res.json({ ok: true, products });
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  // PUT /api/scope-products/:id — Update a scope product
  router.put('/api/scope-products/:id', requireAuth, (req, res) => {
    const id = parseInt(req.params.id);
    const { description, default_unit, default_unit_cost, plexxis_item_code, category, sort_order, active } = req.body;
    try {
      stmts.updateScopeProduct.run({
        id, description, default_unit: default_unit || 'EA',
        default_unit_cost: default_unit_cost != null ? Number(default_unit_cost) : null,
        plexxis_item_code: plexxis_item_code || null,
        category: category || null,
        sort_order: sort_order || 0,
        active: active != null ? (active ? 1 : 0) : 1,
      });
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  // DELETE /api/scope-products/:id — Soft-delete a scope product
  router.delete('/api/scope-products/:id', requireAuth, (req, res) => {
    const id = parseInt(req.params.id);
    try {
      stmts.deleteScopeProduct.run(id);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  // ══════════════════════════════════════════════════════════════
  // SCOPE FORM SAVE — Web-based scope form writes to worksheet
  // ══════════════════════════════════════════════════════════════

  // POST /api/genesis/:jobId/scope-save — Save web scope form lines to worksheet
  // Designed for portal-native scopes (Siding, AWB, Sealants, Waterproofing, Repairs)
  // Each scope is identified by division and writes lines with correct cost codes.
  // For Package Projects, multiple scopes append to the same job's worksheet.
  router.post('/api/genesis/:jobId/scope-save', requireAuth, (req, res) => {
    const jobId = parseInt(req.params.jobId);
    const job = stmts.getJobById.get(jobId);
    if (!job) return res.status(404).json({ error: 'Job not found' });

    const { division, lines, mode, worksheet_name } = req.body;
    // division: the scope division for cost code lookup (e.g. 'Siding & Trim')
    // lines: [{description, qty, unit, unitCost, expenseType, plexxisItemCode, notes}]
    // mode: 'replace' (clear all for this job) | 'replace-scope' (clear only this division) | 'append'
    if (!division) return res.status(400).json({ error: 'division required' });
    if (!lines || !Array.isArray(lines)) return res.status(400).json({ error: 'lines array required' });

    try {
      const codes = pricingTemplates.getCostCodes(division);
      const supportsLabor = pricingTemplates.hasJRELabor(division);

      if (mode === 'replace') {
        stmts.deleteWorksheetItems.run(jobId);
      } else if (mode === 'replace-scope') {
        // Delete only lines matching this scope's cost code base
        db.prepare('DELETE FROM job_worksheet_items WHERE job_id = ? AND cost_code LIKE ?')
          .run(jobId, codes.base + '.%');
      }

      // Get current max sort_order for append
      let sort = 0;
      const existing = stmts.getWorksheetItems.all(jobId);
      if (existing.length > 0) sort = Math.max(...existing.map(i => i.sort_order || 0)) + 1;

      const wsItems = [];
      for (const line of lines) {
        const qty = Number(line.qty) || 0;
        const unitCost = Number(line.unitCost) || 0;
        const ext = line.extendedCost || (qty * unitCost);
        if (!ext || ext === 0) continue;
        if (!line.description) continue;

        const expenseType = line.expenseType || 'Material';

        // Validate: Labor only allowed for divisions with JRE labor
        if (expenseType === 'Labor' && !supportsLabor) {
          continue; // Skip invalid labor lines for sub-only divisions
        }

        let costCode;
        if (line.costCode) {
          costCode = line.costCode;
        } else if (expenseType === 'Equipment') {
          costCode = codes.equipment;
        } else if (expenseType === 'Sub-Contract') {
          costCode = codes.sub;
        } else if (expenseType === 'Labor') {
          costCode = codes.labor;
        } else {
          costCode = codes.material;
        }

        const tab = pricingTemplates.toTab(expenseType);

        let category = line.category || 'General';
        if (/freight|delivery/i.test(line.description)) category = 'Freight';
        if (/misc\s*expense/i.test(line.description)) category = 'Misc Expense';

        wsItems.push({
          job_id: jobId,
          source: 'Scope Form',
          category,
          description: line.description,
          qty: qty || null,
          unit: line.unit || null,
          unit_cost: unitCost || null,
          extended_cost: ext,
          cost_with_tax: ext,
          cost_code: costCode,
          tab,
          expense_type: expenseType,
          cost_uom: line.unit || null,
          labor_hours: line.laborHours != null ? Number(line.laborHours) : null,
          plexxis_item_code: line.plexxisItemCode || null,
          item_dimension: null,
          subsection: null,
          sort_order: sort++,
          worksheet_name: worksheet_name || null,
        });
      }

      // Always add Freight + Misc Expense if not already present in lines
      const hasFreight = wsItems.some(i => /freight|delivery/i.test(i.description));
      const hasMisc = wsItems.some(i => /misc\s*expense/i.test(i.description));

      if (!hasFreight) {
        wsItems.push({
          job_id: jobId, source: 'Scope Form', category: 'Freight',
          description: 'Freight', qty: 1, unit: 'LS', unit_cost: 0,
          extended_cost: 0, cost_with_tax: 0,
          cost_code: codes.material, tab: 'MAT', expense_type: 'Material',
          cost_uom: null, labor_hours: null, plexxis_item_code: null,
          item_dimension: null, subsection: null, sort_order: sort++,
          worksheet_name: worksheet_name || null,
        });
      }
      if (!hasMisc) {
        wsItems.push({
          job_id: jobId, source: 'Scope Form', category: 'Misc Expense',
          description: 'Misc Expense', qty: 1, unit: 'LS', unit_cost: 0,
          extended_cost: 0, cost_with_tax: 0,
          cost_code: codes.material, tab: 'MAT', expense_type: 'Material',
          cost_uom: null, labor_hours: null, plexxis_item_code: null,
          item_dimension: null, subsection: null, sort_order: sort++,
          worksheet_name: worksheet_name || null,
        });
      }

      const insertMany = db.transaction((rows) => {
        for (const item of rows) stmts.insertWorksheetItem.run(item);
      });
      insertMany(wsItems);

      const allItems = stmts.getWorksheetItems.all(jobId);
      const summary = stmts.getWorksheetSummary.all(jobId);
      res.json({ ok: true, item_count: allItems.length, items: allItems, summary, scope_lines: wsItems.length });
    } catch (err) {
      console.error('Scope save error:', err);
      res.status(500).json({ error: safeError(err) });
    }
  });

  // ══════════════════════════════════════════════════════════════
  // WORKSHEET EXPORT — Download standardized worksheet as Excel
  // ══════════════════════════════════════════════════════════════

  // ══════════════════════════════════════════════════════════════
  // QUANTITY TRACKING — Budgeted vs Ordered vs Remaining
  // ══════════════════════════════════════════════════════════════

  // GET /api/jobs/:jobId/quantity-tracking — Aggregate budgeted (worksheet) vs ordered (POs)
  router.get('/api/jobs/:jobId/quantity-tracking', requireAuth, (req, res) => {
    const jobId = parseInt(req.params.jobId);
    try {
      // 1. Get budgeted quantities from worksheet (material lines only)
      const wsItems = db.prepare(
        "SELECT id, description, cost_code, qty, unit, unit_cost, extended_cost, plexxis_item_code FROM job_worksheet_items WHERE job_id = ? AND expense_type = 'Material' ORDER BY sort_order, id"
      ).all(jobId);

      // 2. Get ordered quantities from PO items (join with PO header for vendor/status)
      const poItems = db.prepare(
        "SELECT tpi.*, tpo.vendor_name, tpo.status as po_status, tpo.id as po_id FROM temp_po_items tpi JOIN temp_purchase_orders tpo ON tpi.temp_po_id = tpo.id WHERE tpo.job_id = ? AND tpo.status != 'cancelled'"
      ).all(jobId);

      // 3. Build tracking map: group by worksheet item
      // Track which PO items have been claimed so they aren't double-counted
      var claimedPOItems = {};
      var tracking = [];
      for (const ws of wsItems) {
        // Find PO items linked to this worksheet item — strict matching to avoid inflated totals
        var linkedPOs = poItems.filter(function(pi) {
          // Skip if already claimed by another worksheet item
          if (claimedPOItems[pi.id]) return false;
          // Primary: direct link via worksheet_item_id
          if (pi.worksheet_item_id && pi.worksheet_item_id === ws.id) return true;
          // Secondary: match by plexxis_item_code if both have one
          if (ws.plexxis_item_code && pi.cost_code === ws.plexxis_item_code) return true;
          // Tertiary: exact description match (case-insensitive)
          var wsDesc = (ws.description || '').toLowerCase().trim();
          var poDesc = (pi.description || '').toLowerCase().trim();
          if (wsDesc && poDesc && wsDesc === poDesc) return true;
          // Quaternary: cost_code match + strong description overlap
          // CRITICAL: numbers/sizes (3", 2.5", 1.5", 50lb, etc.) must match exactly
          if (pi.cost_code && pi.cost_code === ws.cost_code && wsDesc && poDesc) {
            // Extract numbers/sizes from both descriptions
            var wsNums = (wsDesc.match(/[\d]+\.?[\d]*["\'\s]*(ea|lb|mm|in|ft|oz)?/gi) || []).map(function(n) { return n.trim().toLowerCase(); });
            var poNums = (poDesc.match(/[\d]+\.?[\d]*["\'\s]*(ea|lb|mm|in|ft|oz)?/gi) || []).map(function(n) { return n.trim().toLowerCase(); });
            // If either has numbers/sizes, they must ALL match
            if (wsNums.length > 0 || poNums.length > 0) {
              if (wsNums.length !== poNums.length) return false;
              var numsMatch = wsNums.every(function(n) { return poNums.indexOf(n) >= 0; });
              if (!numsMatch) return false;
            }
            // Then check word overlap (non-numeric words) — require ALL words to match
            var wsWords = wsDesc.replace(/[\d]+\.?[\d]*["\'\s]*(ea|lb|mm|in|ft|oz)?/gi, '').split(/[\s\-\u2013,\/()]+/).filter(function(w) { return w.length > 2; });
            if (wsWords.length === 0) return false;
            var matchCount = wsWords.filter(function(w) { return poDesc.indexOf(w) >= 0; }).length;
            // Require ALL significant words to match — "standard mesh" must not match "corner mesh"
            return matchCount === wsWords.length;
          }
          return false;
        });
        // Mark matched PO items as claimed
        linkedPOs.forEach(function(pi) { claimedPOItems[pi.id] = true; });

        var orderedQty = linkedPOs.reduce(function(sum, pi) { return sum + (pi.qty || 0); }, 0);
        var orderedCost = linkedPOs.reduce(function(sum, pi) { return sum + (pi.extended_cost || 0); }, 0);
        var budgetedQty = ws.qty || 0;
        var remainingQty = budgetedQty - orderedQty;

        tracking.push({
          worksheet_item_id: ws.id,
          description: ws.description,
          cost_code: ws.cost_code,
          unit: ws.unit,
          plexxis_item_code: ws.plexxis_item_code,
          budgeted_qty: budgetedQty,
          budgeted_cost: ws.extended_cost || 0,
          ordered_qty: orderedQty,
          ordered_cost: orderedCost,
          remaining_qty: remainingQty,
          pct_bought_out: budgetedQty > 0 ? Math.round(orderedQty / budgetedQty * 100) : 0,
          po_refs: linkedPOs.map(function(pi) {
            return { po_id: pi.po_id, vendor: pi.vendor_name, qty: pi.qty, status: pi.po_status, description: pi.description };
          }),
        });
      }

      // Summary
      var totalBudgeted = tracking.reduce(function(s, t) { return s + t.budgeted_cost; }, 0);
      var totalOrdered = tracking.reduce(function(s, t) { return s + t.ordered_cost; }, 0);
      var fullyBoughtOut = tracking.filter(function(t) { return t.pct_bought_out >= 100; }).length;

      res.json({
        items: tracking,
        summary: {
          total_items: tracking.length,
          total_budgeted: totalBudgeted,
          total_ordered: totalOrdered,
          total_remaining: totalBudgeted - totalOrdered,
          fully_bought_out: fullyBoughtOut,
          pct_bought_out: totalBudgeted > 0 ? Math.round(totalOrdered / totalBudgeted * 100) : 0,
        },
      });
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  // GET /api/genesis/:jobId/worksheet/export — Export worksheet as .xlsx in standard Export format
  router.get('/api/genesis/:jobId/worksheet/export', requireAuth, (req, res) => {
    const jobId = parseInt(req.params.jobId);
    const job = stmts.getJobById.get(jobId);
    if (!job) return res.status(404).json({ error: 'Job not found' });

    try {
      const items = stmts.getWorksheetItems.all(jobId);
      if (items.length === 0) return res.status(404).json({ error: 'No worksheet items to export' });

      // Build Export sheet with standardized columns
      const exportData = [
        ['Line', 'Description', 'Expense Type', 'Cost Code', 'Qty', 'Unit', 'Unit Cost', 'Extended Cost', 'Plexxis Item Code', 'Notes'],
      ];
      items.forEach((item, idx) => {
        exportData.push([
          idx + 1,
          item.description || '',
          item.expense_type || 'Material',
          item.cost_code || '',
          item.qty || '',
          item.unit || '',
          item.unit_cost || '',
          item.extended_cost || 0,
          item.plexxis_item_code || '',
          item.notes || '',
        ]);
      });

      // Add summary totals
      exportData.push([]);
      exportData.push(['', 'TOTAL', '', '', '', '', '', items.reduce((s, i) => s + (i.extended_cost || 0), 0), '', '']);

      const exportWS = XLSX.utils.aoa_to_sheet(exportData);

      // Set column widths
      exportWS['!cols'] = [
        { wch: 6 }, { wch: 35 }, { wch: 14 }, { wch: 12 },
        { wch: 8 }, { wch: 8 }, { wch: 12 }, { wch: 14 },
        { wch: 18 }, { wch: 20 },
      ];

      const exportWB = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(exportWB, exportWS, 'Export');

      const buf = XLSX.write(exportWB, { type: 'buffer', bookType: 'xlsx' });
      const safeName = (job.name || 'worksheet').replace(/[^a-zA-Z0-9_-]/g, '_');
      res.setHeader('Content-Disposition', `attachment; filename="${safeName}_worksheet.xlsx"`);
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.send(buf);
    } catch (err) {
      console.error('Worksheet export error:', err);
      res.status(500).json({ error: safeError(err) });
    }
  });

  // GET /api/pricing/divisions — List all divisions with labor rules
  router.get('/api/pricing/divisions', requireAuth, (req, res) => {
    const divisions = Object.entries(pricingTemplates.DIVISION_COST_CODE_MAP).map(([name, codes]) => ({
      name,
      costCodes: codes,
      hasJRELabor: pricingTemplates.hasJRELabor(name),
      hasTemplate: !!pricingTemplates.getTemplate(name),
    }));
    res.json({ divisions });
  });

  // GET /api/pricing/overview — All jobs with worksheet data (for standalone Pricing view)
  router.get('/api/pricing/overview', requireAuth, (req, res) => {
    try {
      const overview = stmts.getWorksheetOverview.all();
      res.json({ jobs: overview });
    } catch (err) {
      res.status(500).json({ error: safeError(err) });
    }
  });

  // ══════════════════════════════════════════════════
  // PRICING ENGINE — CALCULATE ESTIMATE FROM TAKEOFF
  // ══════════════════════════════════════════════════

  // POST /api/pricing/calculate — Accept takeoff input, return Plexxis budget lines
  router.post('/api/pricing/calculate', requireAuth, (req, res) => {
    const { division, job_id, takeoff } = req.body;
    if (!division) return res.status(400).json({ error: 'division required (eifs, masonry, siding)' });
    if (!takeoff || typeof takeoff !== 'object') return res.status(400).json({ error: 'takeoff object required' });

    try {
      const lines = calculateEstimate({ division, job_id: job_id || null, takeoff });
      res.json({ ok: true, division, lines });
    } catch (err) {
      console.error('Pricing calculate error:', err);
      res.status(500).json({ error: safeError(err) });
    }
  });

  // ══════════════════════════════════════════════════════════════
  // JOB CONTACTS — Per-job contact directory with auto-seed
  // ══════════════════════════════════════════════════════════════

  router.get('/api/jobs/:jobId/contacts', requireAuth, async (req, res) => {
    const jobId = parseInt(req.params.jobId);
    try {
      let contacts = stmts.getContactsByJob.all(jobId);

      // Auto-seed from genesis intake if no contacts exist
      if (contacts.length === 0) {
        const intake = stmts.getIntake.get(jobId);
        if (intake && intake.gc_name) {
          stmts.insertContact.run({ job_id: jobId, role: 'gc_pm', name: intake.gc_contact_name || intake.gc_name, phone: null, email: intake.gc_contact_email || null, company: intake.gc_name, notes: null, source: 'genesis' });
        }
        // Try Plexxis contacts
        const job = stmts.getJobById.get(jobId);
        const plexxis = getPlexxis();
        if (plexxis && job && job.job_number) {
          try {
            const pContacts = await plexxis.getJobContacts(job.job_number);
            if (Array.isArray(pContacts)) {
              for (const pc of pContacts) {
                var name = pc.contact_name || ((pc.first_name || '') + ' ' + (pc.last_name || '')).trim();
                if (!name) continue;
                stmts.insertContact.run({ job_id: jobId, role: (pc.contact_role || 'other').toLowerCase().replace(/\s+/g, '_'), name: name, phone: pc.company_cell_phone_number || pc.phone1 || null, email: pc.email || null, company: pc.company || null, notes: null, source: 'plexxis' });
              }
            }
          } catch (e) { console.warn('[Contacts] Plexxis fetch failed:', e.message); }
        }
        contacts = stmts.getContactsByJob.all(jobId);
      }

      res.json({ contacts });
    } catch (err) { res.status(500).json({ error: safeError(err) }); }
  });

  router.post('/api/jobs/:jobId/contacts', requireAuth, (req, res) => {
    const jobId = parseInt(req.params.jobId);
    const { role, name, phone, email, company, notes } = req.body;
    if (!name && !email) return res.status(400).json({ error: 'Name or email required' });
    try {
      stmts.insertContact.run({ job_id: jobId, role: role || 'other', name: name || null, phone: phone || null, email: email || null, company: company || null, notes: notes || null, source: 'manual' });
      res.json({ contacts: stmts.getContactsByJob.all(jobId) });
    } catch (err) { res.status(500).json({ error: safeError(err) }); }
  });

  router.put('/api/jobs/:jobId/contacts/:id', requireAuth, (req, res) => {
    const { role, name, phone, email, company, notes } = req.body;
    try {
      stmts.updateContact.run({ id: parseInt(req.params.id), role: role || 'other', name: name || null, phone: phone || null, email: email || null, company: company || null, notes: notes || null });
      res.json({ contacts: stmts.getContactsByJob.all(parseInt(req.params.jobId)) });
    } catch (err) { res.status(500).json({ error: safeError(err) }); }
  });

  router.delete('/api/jobs/:jobId/contacts/:id', requireAuth, (req, res) => {
    try {
      stmts.deleteContact.run(parseInt(req.params.id));
      res.json({ ok: true });
    } catch (err) { res.status(500).json({ error: safeError(err) }); }
  });

  // ══════════════════════════════════════════════════════════════
  // COI REQUESTS — Certificate of Insurance automation
  // ══════════════════════════════════════════════════════════════

  const STORAGE_LOCATIONS = {
    'Sky Building Supply': '7811 Iron Bridge Road, Richmond, VA 23237',
    'JRE Yard': '8031 White Bark Terrace, Richmond, VA 23237',
    'Job Site': null, // uses job address
  };

  router.get('/api/jobs/:jobId/coi-requests', requireAuth, (req, res) => {
    try { res.json({ requests: stmts.getCOIsByJob.all(parseInt(req.params.jobId)) }); }
    catch (err) { res.status(500).json({ error: safeError(err) }); }
  });

  router.post('/api/jobs/:jobId/request-coi', requireAuth, async (req, res) => {
    const jobId = parseInt(req.params.jobId);
    const job = stmts.getJobById.get(jobId);
    if (!job) return res.status(404).json({ error: 'Job not found' });

    const { material_type, amount, storage_location, notes } = req.body;
    const intake = stmts.getIntake.get(jobId);
    const address = STORAGE_LOCATIONS[storage_location] || (intake ? intake.location : '') || '';

    try {
      // Insert COI request
      const result = stmts.insertCOI.run({
        job_id: jobId, material_type: material_type || job.division,
        amount: amount || 0, storage_location: storage_location || 'Sky Building Supply',
        storage_address: address, status: 'requested',
        requested_by: req.user.display_name, email_sent: 0, notes: notes || null,
      });

      // Send email via Mailgun
      let emailSent = false;
      if (process.env.MAILGUN_API_KEY && process.env.MAILGUN_DOMAIN) {
        const recipients = process.env.COI_RECIPIENTS || 'terrie@jamesriverexteriors.com,regina@jamesriverexteriors.com';
        const body = (material_type || job.division) + ' Material - $' + Number(amount || 0).toLocaleString() + '\n\n' +
          'Stored @:      ' + (storage_location || 'Sky Building Supply') + '\n' +
          '               ' + address + '\n\n' +
          'Job: ' + job.name + (job.job_number ? ' (' + job.job_number + ')' : '') + '\n' +
          'Requested by: ' + req.user.display_name;

        try {
          const FormData = require('form-data');
          const formData = new FormData();
          formData.append('from', 'JRE Production Portal <portal@' + process.env.MAILGUN_DOMAIN + '>');
          formData.append('to', recipients);
          formData.append('subject', 'COI - ' + job.name);
          formData.append('text', body);
          const resp = await fetch('https://api.mailgun.net/v3/' + process.env.MAILGUN_DOMAIN + '/messages', {
            method: 'POST',
            headers: { 'Authorization': 'Basic ' + Buffer.from('api:' + process.env.MAILGUN_API_KEY).toString('base64') },
            body: formData,
          });
          emailSent = resp.ok;
          if (!resp.ok) console.warn('[COI] Mailgun send failed:', resp.status);
        } catch (e) { console.warn('[COI] Email send failed:', e.message); }

        if (emailSent) {
          db.prepare('UPDATE coi_requests SET email_sent = 1 WHERE id = ?').run(result.lastInsertRowid);
        }
      }

      res.json({ ok: true, coi_request_id: Number(result.lastInsertRowid), email_sent: emailSent });
    } catch (err) { res.status(500).json({ error: safeError(err) }); }
  });

  router.patch('/api/jobs/:jobId/coi-requests/:id', requireAuth, (req, res) => {
    const { status } = req.body;
    try {
      stmts.updateCOIStatus.run({ id: parseInt(req.params.id), status: status || 'received', received_at: status === 'received' ? new Date().toISOString() : null });
      res.json({ requests: stmts.getCOIsByJob.all(parseInt(req.params.jobId)) });
    } catch (err) { res.status(500).json({ error: safeError(err) }); }
  });

  // ══════════════════════════════════════════════════════════════
  // DOCUMENT VAULT — Per-job document storage
  // ══════════════════════════════════════════════════════════════

  router.get('/api/jobs/:jobId/documents', requireAuth, (req, res) => {
    try {
      const docs = stmts.getDocumentsByJob.all(parseInt(req.params.jobId));
      res.json({ documents: docs });
    } catch (err) { res.status(500).json({ error: safeError(err) }); }
  });

  router.post('/api/jobs/:jobId/documents/upload', requireAuth, (req, res) => {
    const jobId = parseInt(req.params.jobId);
    const { file_data, file_name, doc_type, notes } = req.body;
    if (!file_data || !file_name) return res.status(400).json({ error: 'file_data and file_name required' });
    try {
      const buf = Buffer.from(file_data, 'base64');
      const ext = file_name.split('.').pop().toLowerCase();
      const mimeMap = { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };
      stmts.createDocument.run({
        job_id: jobId, doc_type: doc_type || 'other', file_name: file_name,
        file_data: file_data, mime_type: mimeMap[ext] || 'application/octet-stream',
        file_size: buf.length, uploaded_by: req.user.display_name, parse_status: 'complete',
      });
      res.json({ ok: true, documents: stmts.getDocumentsByJob.all(jobId) });
    } catch (err) { res.status(500).json({ error: safeError(err) }); }
  });

  router.get('/api/jobs/:jobId/documents/:docId/download', requireAuth, (req, res) => {
    try {
      const doc = stmts.getDocumentById.get(parseInt(req.params.docId));
      if (!doc || !doc.file_data) return res.status(404).json({ error: 'Document not found' });
      const buf = Buffer.from(doc.file_data, 'base64');
      res.setHeader('Content-Type', doc.mime_type || 'application/octet-stream');
      res.setHeader('Content-Disposition', 'attachment; filename="' + (doc.file_name || 'document') + '"');
      res.send(buf);
    } catch (err) { res.status(500).json({ error: safeError(err) }); }
  });

  router.delete('/api/jobs/:jobId/documents/:docId', requireAuth, (req, res) => {
    try {
      stmts.deleteDocument.run(parseInt(req.params.docId));
      res.json({ ok: true });
    } catch (err) { res.status(500).json({ error: safeError(err) }); }
  });

  return router;
};

module.exports.GENESIS_STEPS = GENESIS_STEPS;
