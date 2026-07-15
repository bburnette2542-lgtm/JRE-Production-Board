const express = require('express');
const router = express.Router();
const multer = require('multer');
const mailgunUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } });

module.exports = function ({ db, stmts, requireAuth, broadcastToJob, getPlexxis }) {

  // ── AI PROCESSING PIPELINE ──
  async function processInboundEmail(emailId) {
    const email = stmts.getInboundEmail.get(emailId);
    if (!email) return;

    const activeJobs = db.prepare(`
      SELECT id, job_number, name, division, pm, location
      FROM jobs WHERE status IN ('active','pending')
    `).all();

    const jobList = activeJobs.map(j =>
      `${j.job_number || 'N/A'} | ${j.name} | ${j.division} | PM: ${j.pm} | ${j.location || ''}`
    ).join('\n');

    const Anthropic = require('@anthropic-ai/sdk');
    const anthropic = new Anthropic();

    const response = await anthropic.messages.create({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 2000,
      messages: [{
        role: 'user',
        content: `You are an assistant for Brian Burnette, owner of James River Exteriors (JRE), a specialty exterior subcontractor in Richmond, VA. JRE scopes: EIFS/Stucco, Siding & Trim, Unit Masonry, Stone, Air & Water Barrier, Joint Sealants, Waterproofing, Coatings.

Brian received this email:

<email>
From: ${email.from_addr}
Subject: ${email.subject}
Body:
${email.body_text || '(no body)'}
</email>

Active JRE jobs:
<jobs>
${jobList}
</jobs>

Analyze this email and return a JSON object with these fields:

{
  "job_number": "best matching job number from the list, or null if no match",
  "action_needed": true or false,
  "urgency": "high" or "medium" or "low",
  "headline": "One-line plain English summary (max 15 words). Be specific — what exactly is being asked.",
  "body": "2-3 sentences explaining what this means for JRE and what Brian should do.",
  "specific_ask": "Exactly what is being asked of JRE (e.g., 'Resubmit shop drawings with load calcs by Friday', 'Provide 3-week lookahead for masonry'). Null if no ask.",
  "who_is_asking": "Person's name and role/company (e.g., 'Mike Rodriguez, PM at Whiting-Turner'). Null if unclear.",
  "deadline": "Explicit deadline if mentioned (date/time string), or implied urgency phrase ('end of day', 'ASAP', 'before next OAC'). Null if none.",
  "jre_action_required": "What specifically JRE needs to do (e.g., 'Submit updated RFI response', 'Send PM to Thursday site meeting', 'Resubmit EIFS samples'). Null if no action.",
  "response_type": "email_reply" or "document_submission" or "site_meeting" or "phone_call" or "none",
  "people": ["Names and companies of people involved"],
  "tags": ["2-3 short category tags"],
  "source_type": "procore_submittal" or "procore_rfi" or "procore_co" or "procore_daily_log" or "procore_schedule" or "gc_email" or "supplier_email" or "safety" or "billing" or "other",
  "billing_request": true or false,
  "billing_pct": 100
}

URGENCY RULES (be aggressive with flagging):
- HIGH: explicit deadline within 48 hours, words like "immediately"/"ASAP"/"critical"/"urgent", RFIs with deadlines, safety issues, stop-work notices, pre-con meetings within 48hrs, rejected submittals that block work
- MEDIUM: deadline within a week, schedule update requests, submittal resubmissions, material delivery coordination, GC requesting lookaheads, OAC meeting prep
- LOW: FYIs, meeting minutes, newsletters, daily logs with no issues, general updates, vendor marketing

HEADLINE RULES:
- Write like a text message, not a corporate memo
- Be SPECIFIC about what's being asked: "GC wants updated masonry lookahead by Friday" not "Schedule Update Request"
- Include the project name or job number if known
- If it's an RFI or submittal, include the number

"billing_request" = true ONLY if the sender is explicitly asking to bill/invoice a job
"action_needed" = true if Brian or his team must DO something (reply, submit, attend, provide)
Match to a job using project names, job numbers, addresses, GC names, or context clues.
If the email is from Procore, detect the event type from the subject/body.

Return ONLY JSON. No markdown.`
      }],
    });

    const text = response.content[0].text;
    console.log('[EMAIL-INTEL] Claude response for email', emailId, ':', text.substring(0, 200));

    const jsonMatch = text.match(/\{[\s\S]*\}/);
    if (!jsonMatch) {
      console.error('[EMAIL-INTEL] No JSON found in Claude response for email', emailId);
      stmts.updateEmailProcessed.run({ id: emailId, status: 'error', matched_job_number: null, ai_summary: null, action_needed: 0, urgency: 'low' });
      return;
    }

    const summary = JSON.parse(jsonMatch[0]);
    console.log('[EMAIL-INTEL] Parsed summary for email', emailId, '— job:', summary.job_number, 'urgency:', summary.urgency, 'action:', summary.action_needed);

    stmts.updateEmailProcessed.run({
      id: emailId,
      status: 'processed',
      matched_job_number: summary.job_number || null,
      ai_summary: JSON.stringify(summary),
      action_needed: summary.action_needed ? 1 : 0,
      urgency: summary.urgency || 'low',
    });

    // Post to job thread if matched
    if (summary.job_number) {
      const job = activeJobs.find(j => j.job_number === summary.job_number);
      console.log('[EMAIL-INTEL] Job match for email', emailId, '— job_number:', summary.job_number, 'found:', !!job);
      if (job) {
        const msgResult = stmts.insertMessage.run({
          job_id: job.id, username: 'ai-intel',
          message: summary.headline,
          via: 'email-intel', mentions: '[]',
          image_url: null, image_caption: null,
          metadata: JSON.stringify({
            email_id: emailId,
            summary: summary,
            from: email.from_addr,
            subject: email.subject,
          }),
        });

        // Increment unread for all team members
        const allUsers = stmts.getAllDistinctCommsUsers.all();
        const incUnread = stmts.incrementUnread;
        for (const u of allUsers) incUnread.run(job.id, u.username);

        if (broadcastToJob) broadcastToJob(job.id, 'new_message', { message_id: msgResult.lastInsertRowid, via: 'email-intel' });

        // Auto-create billing request if AI detected billing intent
        if (summary.billing_request && job) {
          try {
            stmts.insertBillingRequest.run({
              job_id: job.id, job_number: job.job_number, job_name: job.name,
              requested_by: email.from_addr, via: 'email',
              amount_type: 'percent', amount_value: summary.billing_pct || 100,
              notes: email.subject,
            });
            console.log('[EMAIL-INTEL] Auto-created billing request for', job.job_number, 'from email:', email.from_addr);
          } catch (brErr) {
            console.error('[EMAIL-INTEL] Failed to create billing request:', brErr);
          }
        }
      }
    }
  }

  // ── AI INVOICE CLASSIFICATION ──
  async function classifyAndExtractInvoice(emailId, pdfAttachments) {
    if (!pdfAttachments || pdfAttachments.length === 0) return null;
    const email = stmts.getInboundEmail.get(emailId);
    if (!email) return null;

    const Anthropic = require('@anthropic-ai/sdk');
    const anthropic = new Anthropic();

    // Build content blocks: send PDFs as native documents (handles scanned/image PDFs)
    const contentBlocks = [];

    contentBlocks.push({
      type: 'text',
      text: `You are an accounts payable assistant for James River Exteriors (JRE), a construction subcontractor.

An email arrived at the accounting inbox with PDF attachments.

Email from: ${email.from_addr}
Subject: ${email.subject}
Body: ${(email.body_text || '').substring(0, 500)}

The following PDF attachments are included. Analyze EACH one to determine if it is a vendor INVOICE.`
    });

    // Attach each PDF as a document block (Claude reads scanned PDFs natively)
    for (const att of pdfAttachments) {
      if (att.buffer) {
        contentBlocks.push({
          type: 'document',
          source: {
            type: 'base64',
            media_type: 'application/pdf',
            data: att.buffer.toString('base64')
          },
          title: att.filename
        });
      } else if (att.text) {
        // Fallback: text-only (no buffer available)
        contentBlocks.push({
          type: 'text',
          text: `--- FILE: ${att.filename} ---\n${att.text.substring(0, 4000)}`
        });
      }
    }

    contentBlocks.push({
      type: 'text',
      text: `For each attachment above, determine: is this a vendor INVOICE?

This is a CONSTRUCTION SUBCONTRACTOR accounting inbox for James River Exteriors (JRE). Invoices from suppliers (Sky Building Supply, White Cap, ABC Supply, etc.) typically have these fields — extract ALL of them:

CRITICAL CONTEXT — JRE JOB NUMBERING:
JRE job numbers follow the format XXX-XXX (e.g., 326-001, 421-019, 626-030).
Structure: [Scope digit][Year 2 digits]-[Sequential 3 digits]
- First digit = division/scope: 1=Residential, 2=Commercial Repairs, 3=Siding, 4=EIFS/Stucco, 5=Stone/Masonry, 6=Unit Masonry, 7=Waterproofing/Joint Sealants
- Digits 2-3 = year (25=2025, 26=2026)
- Digits 4-6 = sequential job number

IMPORTANT: Vendors often print the JRE job number WITHOUT the dash. For example:
- "125011" on a vendor invoice = JRE job "125-011"
- "626030" = JRE job "626-030"
- "Customer PO: 325013" = JRE job "325-013"
If you see a 6-digit number in the Customer PO, PO Number, Order #, or Job # field, it is VERY LIKELY a JRE job number. Extract it WITH the dash inserted (XXX-XXX format).

Also check "Ship To" address for project names (e.g., "BRUSTERS BELL CREEK", "RIVER MILL", "MOUNT HERMON") — these are job names.

REQUIRED FIELDS TO EXTRACT:
1. VENDOR NAME — the company sending the invoice (top of document, letterhead)
2. INVOICE NUMBER — labeled "Invoice #", "Invoice Number", "Inv #", etc.
3. INVOICE DATE — labeled "Invoice Date", "Date", etc.
4. TOTAL AMOUNT — labeled "Total", "Amount Due", "Invoice Total", "Balance Due" — use the FINAL total, not subtotals
5. CUSTOMER PO NUMBER — Look for "Customer PO", "PO Number", "PO#", "Purchase Order", "P.O.", "Order #", "Your Order". If it's a 6-digit number, it's likely a JRE job number — still extract it as-is into po_reference.
6. JOB NUMBER/NAME — Look for "Job", "Job #", "Job Number", "Job Name", "Project", "Ship To" project name, "Account Job No.", "Acct Job No.", "Customer Job No.". If you find a 6-digit number, INSERT THE DASH to make it XXX-XXX format. Also extract the project name. Format: "325-013 Brusters Bell Creek" (number + name).
7. DUE DATE — "Due Date", "Payment Due", "Terms" (e.g., "NET 30" means 30 days from invoice date)

NOT invoices: payment confirmations, statements, credit memos, quotes, proposals, purchase orders, delivery tickets, packing slips, W-9s, certificates of insurance, lien waivers, spam.

Return a JSON object:
{
  "invoices": [
    {
      "filename": "the attachment filename",
      "is_invoice": true,
      "vendor_name": "Company name as shown on invoice",
      "invoice_number": "Invoice # exactly as printed",
      "invoice_date": "YYYY-MM-DD format",
      "amount": 12345.67,
      "due_date": "YYYY-MM-DD or null if not shown",
      "po_reference": "Customer PO number exactly as printed, or null",
      "job_reference": "Job number AND name if found (e.g. '626-030 Mount Hermon'), or null",
      "memo": "Brief 1-line description of what was purchased",
      "confidence": 0.95
    }
  ],
  "non_invoices": [
    {
      "filename": "file.pdf",
      "document_type": "payment confirmation",
      "reason": "This is a payment receipt, not an invoice",
      "job_reference": "JRE job number and/or project name if identifiable from the document (e.g. '325-013 Brusters Bell Creek', 'Lot 30 Maple Lake Road'), or null"
    }
  ]
}

Rules:
- Only mark is_invoice: true if you are 70%+ confident
- Extract amounts as plain numbers (no $ or commas)
- Parse dates into YYYY-MM-DD format
- If multiple invoices in one PDF, create separate entries
- CRITICAL: Do NOT return null for po_reference or job_reference if the info IS on the invoice. Read the ENTIRE document carefully.
- Return ONLY valid JSON. No markdown fences.`
    });

    const response = await anthropic.messages.create({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 2000,
      messages: [{ role: 'user', content: contentBlocks }]
    });

    const text = response.content[0].text;
    console.log('[EMAIL-INTEL] AI extraction raw response:', text.substring(0, 500));
    const jsonMatch = text.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return null;
    try {
      const parsed = JSON.parse(jsonMatch[0]);
      if (parsed.invoices) {
        for (const inv of parsed.invoices) {
          console.log('[EMAIL-INTEL] Extracted:', inv.vendor_name, '| Inv#:', inv.invoice_number, '| $' + inv.amount, '| PO:', inv.po_reference, '| Job:', inv.job_reference);
        }
      }
      return parsed;
    } catch (_) { return null; }
  }

  // ── AUTO-CREATE INVOICE FROM EMAIL ──
  async function createInvoiceFromEmail(emailId, invoiceData, bufferMap) {
    // Dedup: check email_id+invoice# AND vendor+invoice#+amount (catches resends)
    const existing = stmts.getVendorInvoiceByEmailId.get(emailId, invoiceData.invoice_number || '');
    if (existing) {
      console.log('[EMAIL-INTEL] Invoice already exists for email', emailId, '— skipping');
      return existing.id;
    }
    if (invoiceData.invoice_number) {
      const dupe = db.prepare("SELECT id FROM vendor_invoices WHERE invoice_number = ? AND LOWER(vendor_name) = LOWER(?) AND amount = ?")
        .get(invoiceData.invoice_number, invoiceData.vendor_name || '', invoiceData.amount || 0);
      if (dupe) {
        console.log('[EMAIL-INTEL] Duplicate invoice detected:', invoiceData.invoice_number, invoiceData.vendor_name, '— skipping');
        return dupe.id;
      }
    }

    const plexxis = getPlexxis ? getPlexxis() : null;

    // Resolve vendor code — fuzzy match handles name variations
    let vendor_code = null;
    if (plexxis && invoiceData.vendor_name) {
      try {
        const local = db.prepare('SELECT plexxis_vendor_code FROM vendor_profiles WHERE LOWER(name) = LOWER(?) AND plexxis_vendor_code IS NOT NULL').get(invoiceData.vendor_name);
        if (local) {
          vendor_code = local.plexxis_vendor_code;
        } else {
          const vendors = await plexxis.getVendors();
          const normalize = (s) => (s || '').toLowerCase()
            .replace(/[,.\-\/\\()]+/g, ' ')
            .replace(/\b(inc|llc|llp|lp|l\.p|ltd|co|corp|company|group|enterprises|services|supply)\b/g, '')
            .replace(/\s+/g, ' ').trim();
          const invNorm = normalize(invoiceData.vendor_name);
          const invWords = invNorm.split(' ').filter(w => w.length > 1);

          let bestMatch = null, bestScore = 0;
          for (const v of vendors) {
            if (!v.name) continue;
            const vNorm = normalize(v.name);
            // Exact normalized match
            if (vNorm === invNorm) { bestMatch = v; bestScore = 100; break; }
            // One contains the other
            if (vNorm.includes(invNorm) || invNorm.includes(vNorm)) {
              if (90 > bestScore) { bestMatch = v; bestScore = 90; continue; }
            }
            // Word overlap — "White Cap" matches "HDS White Cap"
            const vWords = vNorm.split(' ').filter(w => w.length > 1);
            const shared = invWords.filter(w => vWords.includes(w)).length;
            const overlapPct = Math.max(
              invWords.length > 0 ? (shared / invWords.length) * 100 : 0,
              vWords.length > 0 ? (shared / vWords.length) * 100 : 0
            );
            if (overlapPct >= 50 && shared >= 2 && overlapPct > bestScore) {
              bestMatch = v; bestScore = overlapPct;
            }
          }
          if (bestMatch && bestScore >= 50) {
            vendor_code = bestMatch.code;
            console.log('[EMAIL-INTEL] Fuzzy vendor match:', invoiceData.vendor_name, '→', bestMatch.name, '(' + bestMatch.code + ') score:', bestScore);
          }
        }
      } catch (_) {}
    }

    // Resolve AI-extracted job reference to actual JRE job number
    let resolvedJobNumber = invoiceData.job_reference || null;
    let resolvedJobName = null;
    const activeJobs = db.prepare("SELECT job_number, name FROM jobs WHERE status IN ('active','pending')").all();

    // Helper: try to find JRE job from a number (with or without dash)
    function tryResolveJobNum(raw) {
      if (!raw) return null;
      const clean = raw.replace(/[^0-9]/g, '');
      // Try as-is with dash: "125011" → "125-011"
      if (clean.length === 6) {
        const withDash = clean.substring(0, 3) + '-' + clean.substring(3);
        const match = activeJobs.find(j => j.job_number === withDash);
        if (match) return match;
      }
      // Try exact match on job_number
      const exact = activeJobs.find(j => j.job_number === raw || j.job_number === clean);
      if (exact) return exact;
      // Try if raw contains a job number pattern
      const jreMatch = raw.match(/(\d{3}-\d{3})/);
      if (jreMatch) {
        const found = activeJobs.find(j => j.job_number === jreMatch[1]);
        if (found) return found;
      }
      return null;
    }

    // Helper: fuzzy match by project name
    function tryResolveJobName(text) {
      if (!text || text.length < 3) return null;
      const namePart = text.replace(/^\d+\s*/, '').trim().toLowerCase();
      if (namePart.length < 3) return null;
      const nameWords = namePart.split(/\s+/).filter(w => w.length > 2);
      let bestJob = null, bestScore = 0;
      for (const j of activeJobs) {
        const jName = (j.name || '').toLowerCase();
        if (jName.includes(namePart) || namePart.includes(jName)) return j;
        const jWords = jName.split(/\s+/).filter(w => w.length > 2);
        const shared = nameWords.filter(w => jWords.some(jw => jw.includes(w) || w.includes(jw))).length;
        const overlap = nameWords.length > 0 ? (shared / nameWords.length) * 100 : 0;
        if (overlap > bestScore && shared >= 2) { bestJob = j; bestScore = overlap; }
      }
      return (bestJob && bestScore >= 60) ? bestJob : null;
    }

    if (resolvedJobNumber) {
      const jreJobPattern = /^\d{3}-\d{3}/;
      const numPart = resolvedJobNumber.replace(/\s+.*/, '').trim();
      if (jreJobPattern.test(numPart)) {
        // Already a JRE job number — verify it exists
        const verified = activeJobs.find(j => j.job_number === numPart);
        if (verified) { resolvedJobNumber = verified.job_number; resolvedJobName = verified.name; }
      } else {
        // Try the job_reference as a number (with dash insertion)
        let found = tryResolveJobNum(numPart);
        // Try the PO reference as a job number (e.g. "125011" → "125-011")
        if (!found && invoiceData.po_reference) found = tryResolveJobNum(invoiceData.po_reference);
        // Try matching by project name
        if (!found) found = tryResolveJobName(resolvedJobNumber);
        if (found) {
          console.log('[EMAIL-INTEL] Job resolved:', resolvedJobNumber, '→', found.job_number, found.name);
          resolvedJobNumber = found.job_number;
          resolvedJobName = found.name;
        } else {
          console.warn('[EMAIL-INTEL] Could not resolve job:', resolvedJobNumber, '(PO:', invoiceData.po_reference + ')');
        }
      }
    } else if (invoiceData.po_reference) {
      // No job reference but PO might be a job number (e.g. "125011" → "125-011")
      const found = tryResolveJobNum(invoiceData.po_reference);
      if (found) {
        console.log('[EMAIL-INTEL] Job resolved from PO ref:', invoiceData.po_reference, '→', found.job_number, found.name);
        resolvedJobNumber = found.job_number;
        resolvedJobName = found.name;
      }
    }

    const result = stmts.insertVendorInvoice.run({
      vendor_name: invoiceData.vendor_name || 'Unknown',
      vendor_code,
      invoice_number: invoiceData.invoice_number || null,
      invoice_date: invoiceData.invoice_date || new Date().toISOString().split('T')[0],
      amount: invoiceData.amount || 0,
      due_date: invoiceData.due_date || null,
      memo: invoiceData.memo ? invoiceData.memo.substring(0, 100) : null,
      job_number: resolvedJobNumber,
      job_name: resolvedJobName, po_id: null,
      po_reference: invoiceData.po_reference || null,
      status: 'pending', match_confidence: null, match_details: null,
      file_name: invoiceData.filename || null,
      file_data: (bufferMap && invoiceData.filename && bufferMap[invoiceData.filename]) ? bufferMap[invoiceData.filename].toString('base64') : null,
      notes: 'Auto-ingested from email',
      created_by: null, source: 'email', email_id: emailId
    });

    const invoiceId = result.lastInsertRowid;
    console.log('[EMAIL-INTEL] Created vendor invoice', invoiceId, 'from email', emailId, ':', invoiceData.vendor_name, '$' + invoiceData.amount);

    // Auto-trigger PO matching
    if (vendor_code && plexxis) {
      try {
        const invoice = stmts.getVendorInvoiceById.get(invoiceId);
        const allPOs = await plexxis.getPOs();
        const openPOs = allPOs.filter(p => p.void_flag !== 'Y' && p.order_status !== 'VOID');
        const matches = [];

        for (const po of openPOs) {
          const vendorMatch = invoice.vendor_code && po.vendor_code &&
            invoice.vendor_code.toUpperCase() === po.vendor_code.toUpperCase();
          if (!vendorMatch) continue;

          let confidence = 0, reason = '';
          const invPO = (invoice.po_reference || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
          const plxPO = (po.po_reference || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
          const plxCustPO = (po.customer_po || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
          const invJob = (invoice.job_number || '').replace(/\s+.*/, '').toUpperCase(); // just the number part
          const poJob = (po.job_number || '').toUpperCase();

          // PO reference match (direct or customer_po field)
          const poRefMatch = invPO && (
            (plxPO && (plxPO.includes(invPO) || invPO.includes(plxPO))) ||
            (plxCustPO && (plxCustPO.includes(invPO) || invPO.includes(plxCustPO)))
          );
          // Job number match from AI extraction
          const jobMatch = invJob && poJob && (poJob.includes(invJob) || invJob.includes(poJob));

          if (poRefMatch) {
            confidence = 98; reason = 'PO reference match + vendor';
          } else if (jobMatch && po.sub_total && invoice.amount) {
            const diff = Math.abs(invoice.amount - po.sub_total);
            const pct = po.sub_total > 0 ? (diff / po.sub_total) * 100 : 100;
            if (pct <= 5) { confidence = 95; reason = 'Job number + vendor + amount within 5%'; }
            else if (pct <= 15) { confidence = 85; reason = 'Job number + vendor + amount within 15%'; }
            else { confidence = 70; reason = 'Job number + vendor match'; }
          } else if (jobMatch) {
            confidence = 75; reason = 'Job number + vendor match';
          } else if (po.sub_total && invoice.amount) {
            const diff = Math.abs(invoice.amount - po.sub_total);
            const pct = po.sub_total > 0 ? (diff / po.sub_total) * 100 : 100;
            if (pct <= 2) { confidence = 80; reason = 'Vendor + amount within 2%'; }
            else if (pct <= 5) { confidence = 70; reason = 'Vendor + amount within 5%'; }
            else if (pct <= 10) { confidence = 55; reason = 'Vendor + amount within 10%'; }
            else { confidence = 30; reason = 'Vendor match only'; }
          } else {
            confidence = 30; reason = 'Vendor match only';
          }

          matches.push({
            po_id: po.po_id, po_reference: po.po_reference,
            vendor_code: po.vendor_code, vendor_name: po.vendor_name,
            job_number: po.job_number, job_name: po.job_name,
            po_amount: po.sub_total, invoice_amount: invoice.amount,
            delta: invoice.amount - (po.sub_total || 0),
            delta_pct: po.sub_total ? (((invoice.amount - po.sub_total) / po.sub_total) * 100).toFixed(1) : null,
            confidence, reason
          });
        }
        matches.sort((a, b) => b.confidence - a.confidence);
        const topMatches = matches.slice(0, 10);

        if (topMatches.length > 0 && topMatches[0].confidence >= 60) {
          const best = topMatches[0];
          // Preserve AI-extracted job/PO if PO match is only vendor+amount based (no PO ref or job match)
          const aiJob = invoice.job_number;  // from AI extraction
          const aiPO = invoice.po_reference; // from AI extraction
          const useMatchJob = best.confidence >= 90 || !aiJob; // only override AI job if high-confidence match
          const useMatchPO = best.confidence >= 90 || !aiPO;
          stmts.updateVendorInvoiceMatch.run({
            id: invoiceId, vendor_code,
            po_id: best.po_id,
            po_reference: useMatchPO ? best.po_reference : aiPO,
            job_number: useMatchJob ? best.job_number : aiJob,
            job_name: useMatchJob ? best.job_name : invoice.job_name,
            match_confidence: best.confidence,
            match_details: JSON.stringify(topMatches)
          });
          console.log('[EMAIL-INTEL] Auto-matched invoice', invoiceId, 'to PO', best.po_reference, 'at', best.confidence + '% (AI job:', aiJob, '| AI PO:', aiPO, '| used match:', useMatchJob, ')');
        } else if (topMatches.length > 0) {
          db.prepare("UPDATE vendor_invoices SET vendor_code=?, match_details=?, updated_at=datetime('now') WHERE id=?")
            .run(vendor_code, JSON.stringify(topMatches), invoiceId);
        }
      } catch (matchErr) {
        console.warn('[EMAIL-INTEL] Auto-match failed for invoice', invoiceId, ':', matchErr.message);
      }
    }

    // BULLETPROOF: Always restore resolved job/PO — auto-match must not overwrite
    if (resolvedJobNumber || invoiceData.po_reference) {
      db.prepare("UPDATE vendor_invoices SET job_number=COALESCE(?,job_number), job_name=COALESCE(?,job_name), po_reference=COALESCE(?,po_reference), updated_at=datetime('now') WHERE id=?")
        .run(resolvedJobNumber || null, resolvedJobName || null, invoiceData.po_reference || null, invoiceId);
      console.log('[EMAIL-INTEL] Restored — job:', resolvedJobNumber, resolvedJobName || '', '| PO:', invoiceData.po_reference);
    }

    return invoiceId;
  }

  // ── FILE NON-INVOICE ATTACHMENT TO JOB DOCUMENT VAULT ──
  // Proposals, quotes, submittals etc. that arrive at the intake address get saved
  // to the matched job's Document Vault instead of being discarded.
  function fileNonInvoiceAttachment(emailId, nonInvoice, bufferMap) {
    const buffer = bufferMap[nonInvoice.filename];
    if (!buffer) return false;

    const email = stmts.getInboundEmail.get(emailId);
    const activeJobs = db.prepare("SELECT id, job_number, name FROM jobs WHERE status IN ('active','pending')").all();

    // Resolve target job: general email AI match first, then the classifier's job_reference
    let job = null;
    if (email && email.matched_job_number) {
      job = activeJobs.find(j => j.job_number === email.matched_job_number) || null;
    }
    if (!job && nonInvoice.job_reference) {
      const ref = String(nonInvoice.job_reference);
      const dashMatch = ref.match(/(\d{3})-?(\d{3})/);
      if (dashMatch) {
        const withDash = dashMatch[1] + '-' + dashMatch[2];
        job = activeJobs.find(j => j.job_number === withDash) || null;
      }
      if (!job) {
        const refWords = ref.toLowerCase().replace(/\d{3}-?\d{3}/, '').split(/[^a-z0-9]+/).filter(w => w.length > 2);
        let best = null, bestScore = 0;
        for (const j of activeJobs) {
          const jWords = (j.name || '').toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length > 2);
          if (!jWords.length || !refWords.length) continue;
          const shared = refWords.filter(w => jWords.some(jw => jw.includes(w) || w.includes(jw))).length;
          const score = (shared / Math.min(refWords.length, jWords.length)) * 100;
          if (score > bestScore && shared >= 2) { best = j; bestScore = score; }
        }
        if (best && bestScore >= 60) job = best;
      }
    }
    if (!job) {
      console.log('[EMAIL-INTEL] Non-invoice not filed (no job match):', nonInvoice.filename, '—', nonInvoice.document_type);
      return false;
    }

    // Dedup: same filename + size already in this job's vault (catches resends/revisions with identical files)
    const dupe = db.prepare('SELECT id FROM job_documents WHERE job_id = ? AND file_name = ? AND file_size = ?')
      .get(job.id, nonInvoice.filename, buffer.length);
    if (dupe) {
      console.log('[EMAIL-INTEL] Non-invoice already in vault for', job.job_number, ':', nonInvoice.filename);
      return true;
    }

    const dt = (nonInvoice.document_type || '').toLowerCase();
    let doc_type = 'email-attachment';
    if (/proposal|quote|pricing|bid|estimate/.test(dt)) doc_type = 'proposal';
    else if (/submittal/.test(dt)) doc_type = 'submittal';
    else if (/contract|purchase order|\bpo\b/.test(dt)) doc_type = 'contract';
    else if (/statement|credit memo|payment/.test(dt)) doc_type = 'accounting';

    stmts.createDocument.run({
      job_id: job.id, doc_type, file_name: nonInvoice.filename,
      file_data: buffer.toString('base64'), mime_type: 'application/pdf',
      file_size: buffer.length, uploaded_by: (email && email.from_addr) || 'email-intake',
      parse_status: 'complete',
    });
    console.log('[EMAIL-INTEL] Filed non-invoice to Document Vault:', nonInvoice.filename, '→', job.job_number, '(' + doc_type + ')');
    return true;
  }

  // ── MAILGUN INBOUND WEBHOOK ──
  // Mailgun sends multipart/form-data — must use multer, not express.urlencoded
  router.post('/api/email/inbound', mailgunUpload.any(), express.urlencoded({ extended: false }), async (req, res) => {
    try {
      const from = req.body.from || req.body.sender || '';
      const subject = req.body.subject || '';
      let bodyText = req.body['stripped-text'] || req.body['body-plain'] || '';
      const bodyHtml = req.body['body-html'] || '';

      // Extract PDF attachments
      const pdfBuffers = [];
      if (req.files && req.files.length > 0) {
        const pdfParse = require('pdf-parse');
        for (const file of req.files) {
          if (file.mimetype === 'application/pdf' || (file.originalname && file.originalname.toLowerCase().endsWith('.pdf'))) {
            try {
              const pdfData = await pdfParse(file.buffer);
              if (pdfData.text) {
                pdfBuffers.push({ filename: file.originalname || 'document.pdf', text: pdfData.text, buffer: file.buffer });
                bodyText += '\n\n--- ATTACHMENT: ' + (file.originalname || 'document.pdf') + ' ---\n' + pdfData.text.substring(0, 2000);
              }
            } catch (pdfErr) {
              console.error('[EMAIL-INTEL] PDF parse error for', file.originalname, pdfErr.message);
            }
          }
        }
      }

      console.log('[EMAIL-INTEL] Inbound email received:', { from, subject, bodyLength: bodyText.length, pdfs: pdfBuffers.length, contentType: req.headers['content-type'] });

      if (!from && !subject && !bodyText) {
        console.warn('[EMAIL-INTEL] Empty payload — content-type may not be parsed. Headers:', req.headers['content-type']);
        return res.status(400).json({ error: 'Empty email payload' });
      }

      const emailId = stmts.insertInboundEmail.run({
        from_addr: from, subject, body_text: bodyText, body_html: bodyHtml,
        source: 'forwarded', procore_event_type: null, status: 'processing',
      }).lastInsertRowid;

      console.log('[EMAIL-INTEL] Stored email id:', emailId, '— starting AI processing');

      // Async processing pipeline: general intel + invoice classification
      (async () => {
        try {
          // Step 1: Existing general email AI processing
          await processInboundEmail(emailId);
          console.log('[EMAIL-INTEL] General processing complete for email:', emailId);

          // Step 2: Invoice classification (only if PDFs attached)
          if (pdfBuffers.length > 0) {
            console.log('[EMAIL-INTEL] Found', pdfBuffers.length, 'PDF(s) — running invoice classification');
            try {
              const classification = await classifyAndExtractInvoice(emailId, pdfBuffers);
              // Build filename→buffer map for PDF storage
              const bufferMap = {};
              for (const pb of pdfBuffers) { bufferMap[pb.filename] = pb.buffer; }
              if (classification && classification.invoices) {
                const invoiceItems = classification.invoices.filter(inv => inv.is_invoice && inv.confidence >= 0.7);
                console.log('[EMAIL-INTEL] Classified', invoiceItems.length, 'invoice(s) from', pdfBuffers.length, 'PDFs');
                for (const inv of invoiceItems) {
                  try { await createInvoiceFromEmail(emailId, inv, bufferMap); }
                  catch (invErr) { console.error('[EMAIL-INTEL] Failed to create invoice from email', emailId, ':', invErr.message); }
                }
              }
              if (classification && classification.non_invoices) {
                for (const ni of classification.non_invoices) {
                  try {
                    const filed = fileNonInvoiceAttachment(emailId, ni, bufferMap);
                    if (!filed) console.log('[EMAIL-INTEL] Skipped non-invoice:', ni.filename, '—', ni.document_type, ':', ni.reason);
                  } catch (docErr) {
                    console.error('[EMAIL-INTEL] Failed to file non-invoice', ni.filename, ':', docErr.message);
                  }
                }
              }
            } catch (classErr) {
              console.error('[EMAIL-INTEL] Invoice classification failed for email', emailId, ':', classErr.message);
            }
          }
        } catch (err) {
          console.error('[EMAIL-INTEL] Processing failed for email:', emailId, err);
          stmts.updateEmailProcessed.run({ id: emailId, status: 'error', matched_job_number: null, ai_summary: null, action_needed: 0, urgency: 'low' });
        }
      })();

      res.json({ success: true, email_id: emailId });
    } catch (e) {
      console.error('[EMAIL-INTEL] Inbound error:', e);
      res.status(500).json({ error: 'Failed to process email' });
    }
  });

  // ── PROCORE WEBHOOK ──
  router.post('/api/procore/webhook', express.json(), async (req, res) => {
    try {
      const event = req.body;
      const eventType = event.event_type || event.resource_name || 'unknown';

      console.log('[PROCORE] Webhook received:', eventType, JSON.stringify(event).substring(0, 200));

      const emailId = stmts.insertInboundEmail.run({
        from_addr: 'procore', subject: `${event.resource_name || 'Procore'}: ${eventType}`,
        body_text: JSON.stringify(event, null, 2), body_html: null,
        source: 'procore', procore_event_type: eventType, status: 'processing',
      }).lastInsertRowid;

      console.log('[PROCORE] Stored event id:', emailId, '— starting AI processing');

      processInboundEmail(emailId).then(() => {
        console.log('[PROCORE] Processing complete for event:', emailId);
      }).catch(err => {
        console.error('[PROCORE] Processing failed for event:', emailId, err);
        stmts.updateEmailProcessed.run({ id: emailId, status: 'error', matched_job_number: null, ai_summary: null, action_needed: 0, urgency: 'low' });
      });

      res.json({ ok: true });
    } catch (e) {
      console.error('[PROCORE] Webhook error:', e);
      res.status(500).json({ error: 'Failed to process event' });
    }
  });

  // ── LIST EMAILS ──
  router.get('/api/emails', requireAuth, (req, res) => {
    try {
      const filter = req.query.filter;
      let emails;
      if (filter === 'action') emails = stmts.getActionEmails.all();
      else if (filter === 'fyi') emails = stmts.getFyiEmails.all();
      else if (filter === 'unmatched') emails = stmts.getUnmatchedEmails.all();
      else emails = stmts.getProcessedEmails.all();

      res.json({ emails: emails.map(e => ({ ...e, ai_summary: JSON.parse(e.ai_summary || '{}') })) });
    } catch (e) {
      res.status(500).json({ error: 'Failed to get emails' });
    }
  });

  // ── JOB EMAILS ──
  router.get('/api/jobs/:jobId/emails', requireAuth, (req, res) => {
    try {
      const job = stmts.getJobById.get(parseInt(req.params.jobId));
      if (!job) return res.status(404).json({ error: 'Job not found' });
      const emails = stmts.getEmailsByJobNumber.all(job.job_number);
      res.json({ emails: emails.map(e => ({ ...e, ai_summary: JSON.parse(e.ai_summary || '{}') })) });
    } catch (e) {
      res.status(500).json({ error: 'Failed to get job emails' });
    }
  });

  // ── ASSIGN UNMATCHED EMAIL ──
  router.post('/api/emails/:emailId/assign', requireAuth, async (req, res) => {
    try {
      const { job_id } = req.body;
      const job = stmts.getJobById.get(parseInt(job_id));
      if (!job) return res.status(404).json({ error: 'Job not found' });

      stmts.updateEmailJobMatch.run(job.job_number, parseInt(req.params.emailId));

      // Post to job thread
      const email = stmts.getInboundEmail.get(parseInt(req.params.emailId));
      const summary = JSON.parse(email.ai_summary || '{}');
      stmts.insertMessage.run({
        job_id: job.id, username: 'ai-intel',
        message: summary.headline || email.subject,
        via: 'email-intel', mentions: '[]', image_url: null, image_caption: null,
        metadata: JSON.stringify({
          email_id: email.id, summary, from: email.from_addr, subject: email.subject,
        }),
      });

      if (broadcastToJob) broadcastToJob(job.id, 'new_message', { via: 'email-intel' });

      res.json({ success: true });
    } catch (e) {
      res.status(500).json({ error: 'Failed to assign email' });
    }
  });

  return router;
};
