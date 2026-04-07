const express = require('express');
const router = express.Router();
const { DIVISION_PREFIX } = require('./plexxis-jobs');

module.exports = function ({ db, stmts, safeError, requireAuth, IS_PROD, getPlexxis, initGenesisSteps }) {

// ═══════════════════════════════════════════════════════════
// BID CALENDAR (M365 Graph + local metadata layer)
// ═══════════════════════════════════════════════════════════

const MS_GRAPH_ENABLED = !!(
  process.env.MS_TENANT_ID && process.env.MS_CLIENT_ID && process.env.MS_CLIENT_SECRET
);
if (MS_GRAPH_ENABLED) {
  console.log('  M365 Graph integration enabled (Bid Calendar)');
} else {
  console.log('  M365 Graph integration disabled — set MS_TENANT_ID, MS_CLIENT_ID, MS_CLIENT_SECRET');
}

const BIDS_MAILBOX = 'bids@jamesriverexteriors.com';
const BIDS_CALENDAR_NAME = 'JRE Bids';

let _graphToken = null;
let _graphTokenExpiry = 0;
let _bidCalendarId = null;

// ── MS Graph helpers ──

async function getGraphToken() {
  if (_graphToken && Date.now() < _graphTokenExpiry) return _graphToken;
  const resp = await fetch(
    `https://login.microsoftonline.com/${process.env.MS_TENANT_ID}/oauth2/v2.0/token`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: process.env.MS_CLIENT_ID,
        client_secret: process.env.MS_CLIENT_SECRET,
        scope: 'https://graph.microsoft.com/.default',
      }).toString(),
    }
  );
  if (!resp.ok) throw new Error('Graph auth failed: ' + resp.status);
  const data = await resp.json();
  _graphToken = data.access_token;
  _graphTokenExpiry = Date.now() + ((data.expires_in || 3600) - 60) * 1000;
  return _graphToken;
}

async function graphGet(path, params = {}) {
  const token = await getGraphToken();
  const qs = new URLSearchParams(params).toString();
  const url = `https://graph.microsoft.com/v1.0${path}${qs ? '?' + qs : ''}`;
  const resp = await fetch(url, { headers: { Authorization: 'Bearer ' + token } });
  if (!resp.ok) throw new Error(`Graph GET ${path} failed: ${resp.status}`);
  return resp.json();
}

async function getBidCalendarId() {
  if (_bidCalendarId) return _bidCalendarId;
  const result = await graphGet(`/users/${BIDS_MAILBOX}/calendars`);
  const cal = (result.value || []).find(c => c.name === BIDS_CALENDAR_NAME);
  if (!cal) throw new Error(`"${BIDS_CALENDAR_NAME}" calendar not found in ${BIDS_MAILBOX}`);
  _bidCalendarId = cal.id;
  return _bidCalendarId;
}

// ── HTML parsing helpers ──

function stripHtml(html = '') {
  return html
    .replace(/<style[^>]*>.*?<\/style>/gis, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/?(p|div|tr|li|td|th|h[1-6])[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .split('\n').map(l => l.trim()).filter(Boolean).join('\n');
}

// Extract key fields from the intake form HTML body written by bid-automation
function parseBidBody(html = '') {
  const text = stripHtml(html);
  const extract = (label) => {
    const re = new RegExp(label + '[:\\s]+([^\\n]+)', 'i');
    const m = text.match(re);
    return m ? m[1].trim() : '';
  };
  return {
    gc_name:          extract('GC Name'),
    project_location: extract('Project Location') || extract('Location'),
    estimated_value:  extract('Estimated Value'),
    jre_scope:        extract('JRE Scope'),
    bond_required:    extract('Bond Required'),
    prevailing_wage:  extract('Prevailing Wage'),
    gc_notes:         extract('GC NOTES') || extract('GC Notes'),
    forwarded_by:     extract('Forwarded By'),
  };
}

// Suggest a board division from the parsed JRE scope text
function scopeToDivision(scope = '') {
  const s = scope.toLowerCase();
  if (s.includes('stone'))                                   return 'Stone';
  if (s.includes('eifs') || s.includes('stucco'))           return 'EIFS/Stucco';
  if (s.includes('cmu') || s.includes('masonry') || s.includes('brick')) return 'Unit Masonry';
  if (s.includes('siding') || s.includes('fiber cement') || s.includes('metal panel')) return 'Siding & Trim';
  if (s.includes('sealant') || s.includes('caulk'))         return 'Joint Sealants';
  if (s.includes('waterproof') || s.includes('air barrier')) return 'Air & Water Barrier';
  return null;
}

// ═══════════════════════════════════════════════════════════
// ROUTES
// ═══════════════════════════════════════════════════════════

// GET /api/bids — Merge M365 calendar events with local bid metadata
router.get('/api/bids', requireAuth, async (req, res) => {
  try {
    const localBids = stmts.getAllBids.all();
    const localByEventId = {};
    localBids.forEach(b => { localByEventId[b.event_id] = b; });

    let graphEvents = [];
    if (MS_GRAPH_ENABLED) {
      try {
        // calendarView is the correct Graph endpoint for date-range queries.
        // /events + $filter on start/dateTime is unreliable and often returns nothing.
        const startDT = new Date();
        startDT.setDate(startDT.getDate() - 90);
        const endDT = new Date();
        endDT.setDate(endDT.getDate() + 120);

        const calId = await getBidCalendarId();
        const eventsResp = await graphGet(
          `/users/${BIDS_MAILBOX}/calendars/${calId}/calendarView`,
          {
            'startDateTime': startDT.toISOString(),
            'endDateTime':   endDT.toISOString(),
            '$select': 'id,subject,start,end,location,body,createdDateTime',
            '$orderby': 'start/dateTime asc',
            '$top': '200',
          }
        );
        graphEvents = eventsResp.value || [];
        console.log(`  Bid calendar: ${graphEvents.length} events from Graph`);
      } catch (graphErr) {
        console.warn('Graph calendar fetch failed:', graphErr.message);
        // Fall through — return local-only bids
      }
    }

    // Build merged list from Graph events
    const seenEventIds = new Set();
    const merged = graphEvents.map(evt => {
      seenEventIds.add(evt.id);
      const local = localByEventId[evt.id] || {};
      const parsed = parseBidBody(evt.body?.content || '');
      const suggestedDiv = scopeToDivision(parsed.jre_scope);
      return {
        event_id:         evt.id,
        project_name:     evt.subject || '(No title)',
        bid_due:          evt.start?.dateTime || null,
        bid_due_tz:       evt.start?.timeZone || null,
        project_location: evt.location?.displayName || parsed.project_location || '',
        gc_name:          parsed.gc_name || '',
        estimated_value:  parsed.estimated_value || '',
        jre_scope:        parsed.jre_scope || '',
        gc_notes:         parsed.gc_notes || '',
        forwarded_by:     parsed.forwarded_by || '',
        bond_required:    parsed.bond_required || '',
        created_at:       evt.createdDateTime || null,
        // Local board metadata (editable)
        local_id:          local.id || null,
        result:            local.result || 'Pending',
        estimator:         local.estimator || null,
        division:          local.division || suggestedDiv || null,
        estimated_amount:  local.estimated_amount || null,
        board_notes:       local.board_notes || null,
        co_estimators:     local.co_estimators || null,
        linked_job_id:     local.linked_job_id || null,
        takeoff_complete:  local.takeoff_complete || 0,
        chaney_input_needed: local.chaney_input_needed || 0,
      };
    });

    // Append local-only bid records (no matching Graph event — Graph was down, or event deleted)
    localBids
      .filter(b => !seenEventIds.has(b.event_id))
      .forEach(b => {
        merged.push({
          event_id:         b.event_id,
          project_name:     '(M365 event unavailable)',
          bid_due:          null,
          project_location: '',
          gc_name:          '',
          local_id:         b.id,
          result:           b.result || 'Pending',
          estimator:        b.estimator || null,
          division:         b.division || null,
          estimated_amount: b.estimated_amount || null,
          board_notes:      b.board_notes || null,
          co_estimators:    b.co_estimators || null,
          linked_job_id:    b.linked_job_id || null,
          takeoff_complete: b.takeoff_complete || 0,
          chaney_input_needed: b.chaney_input_needed || 0,
          _local_only: true,
        });
      });

    res.json({ bids: merged, graph_connected: MS_GRAPH_ENABLED, count: merged.length });
  } catch (err) {
    console.error('Bids fetch error:', err.message);
    res.status(500).json({ error: safeError(err) });
  }
});

// PUT /api/bids/:eventId — Update local metadata for a bid (result, estimator, division, notes, amount, flags)
router.put('/api/bids/:eventId', requireAuth, (req, res) => {
  const { eventId } = req.params;
  const { result, estimator, co_estimators, division, estimated_amount, board_notes, takeoff_complete, chaney_input_needed } = req.body;

  // Validate result
  const VALID_RESULTS = ['Win','Loss','Pending','Bid Sent','No-Bid'];
  if (result && !VALID_RESULTS.includes(result)) {
    return res.status(400).json({ error: 'Invalid result value' });
  }

  try {
    stmts.upsertBid.run({
      event_id: eventId,
      result: result || null,
      estimator: estimator || null,
      co_estimators: co_estimators || null,
      division: division || null,
      estimated_amount: estimated_amount || null,
      board_notes: board_notes || null,
      takeoff_complete: takeoff_complete != null ? (takeoff_complete ? 1 : 0) : null,
      chaney_input_needed: chaney_input_needed != null ? (chaney_input_needed ? 1 : 0) : null,
    });

    // Auto-clear Chaney flags when result is final (Win/Loss/No-Bid)
    if (['Win','Loss','No-Bid'].includes(result)) {
      db.prepare('UPDATE bids SET takeoff_complete=0, chaney_input_needed=0 WHERE event_id=?').run(eventId);
    }

    res.json(stmts.getBid.get(eventId));
  } catch (err) {
    console.error('Bid update error:', err.message);
    res.status(500).json({ error: safeError(err) });
  }
});

// POST /api/bids/:eventId/promote — Win → create job in Plexxis + board + Genesis checklist
// Flow:
//   1. Attempt to auto-match gc_name against Plexxis customer list (fuzzy)
//   2. If match found → create job in Plexxis, generate job number, create board job
//   3. If no match → create board job only (job_number null), flag needs_customer_match
//      Frontend shows banner: "Plexxis setup needed — customer not found"
router.post('/api/bids/:eventId/promote', requireAuth, async (req, res) => {
  const { eventId } = req.params;
  const {
    project_name, gc_name, location, division, pm, estimator,
    start_date, end_date, notes, estimated_amount,
    customer_code,  // optional override — sent if user manually selects from dropdown
  } = req.body;

  if (!project_name || !division || !pm || !start_date || !end_date) {
    return res.status(400).json({ error: 'project_name, division, pm, start_date, end_date required' });
  }

  // Prevent duplicate promotes — check if this bid is already linked to a job
  const existingBidRecord = stmts.getBid.get(eventId);
  if (existingBidRecord && existingBidRecord.linked_job_id) {
    return res.status(400).json({ error: 'This bid has already been promoted to job #' + existingBidRecord.linked_job_id + '. Check the board for duplicates.' });
  }

  const plexxis = getPlexxis();

  const autoNotes = [
    gc_name ? `GC: ${gc_name}` : null,
    estimated_amount ? `Est. bid: $${Number(estimated_amount).toLocaleString()}` : null,
    notes || null,
  ].filter(Boolean).join(' | ') || null;

  // ── Step 1: Try to match GC name → Plexxis customer code ──
  let resolvedCustomerCode = customer_code || null;
  let plexxisJobNumber      = null;
  let plexxisCreated        = false;
  let needsCustomerMatch    = false;

  if (plexxis && gc_name && !resolvedCustomerCode) {
    try {
      // Use getCustomers() which tries /customers endpoint first (includes new customers),
      // then falls back to extracting from /jobs
      const customers = await plexxis.getCustomers();
      const gcLower = gc_name.toLowerCase().trim();

      // Try exact match first, then starts-with, then includes
      const exact      = customers.find(c => c.name.toLowerCase() === gcLower);
      const startsWith = customers.find(c => c.name.toLowerCase().startsWith(gcLower) || gcLower.startsWith(c.name.toLowerCase()));
      const includes   = customers.find(c => c.name.toLowerCase().includes(gcLower) || gcLower.includes(c.name.toLowerCase()));
      const match      = exact || startsWith || includes;

      if (match) {
        resolvedCustomerCode = match.code;
        console.log(`Promote: matched "${gc_name}" → "${resolvedCustomerCode}" (${match.name})`);
      } else {
        needsCustomerMatch = true;
        console.log(`Promote: no Plexxis customer match for "${gc_name}"`);
      }
    } catch (e) {
      console.warn(`Promote: customer lookup failed (non-fatal): ${e.message}`);
      needsCustomerMatch = true;
    }
  }

  // ── Step 2: Create in Plexxis if we have a customer code ──
  if (plexxis && resolvedCustomerCode) {
    try {
      const prefix = DIVISION_PREFIX[division] || '5';
      plexxisJobNumber = await plexxis.getNextJobNumber(prefix, false);

      // Look up default branch from Plexxis
      let branchCode = null;
      const branches = await plexxis.getBranches();
      const brItems = Array.isArray(branches) ? branches : (branches && branches.items ? branches.items : []);
      if (brItems.length > 0) branchCode = brItems[0].name || brItems[0].code;

      // Resolve PM display name → Plexxis internal username
      let pmUsername = null;
      try {
        if (plexxis.resolveEmployeeUsername) {
          pmUsername = await plexxis.resolveEmployeeUsername(pm);
        }
      } catch (_) {}

      const jobResp = await plexxis.plexxisPost('/jobs_upsert', {
        job_number:           plexxisJobNumber,
        job_name:             project_name,
        job_type:             'Commercial',
        branch_name:          branchCode || 'GENERAL',
        customer_code:        resolvedCustomerCode,
        project_manager:      pmUsername || undefined,
        address1:             location || null,
        start_date:           start_date || null,
        est_completion_date:  end_date   || null,
        original_contract:    Number(estimated_amount) || 0,
        original_estimate:    Number(estimated_amount) || 0,
      });

      if (!plexxis.isUpsertSuccess(jobResp)) {
        throw new Error('Plexxis jobs_upsert failed: ' + plexxis.extractUpsertError(jobResp));
      }

      // Verify job exists in Plexxis
      const verified = await plexxis.getJobByNumber(plexxisJobNumber);
      if (!verified) throw new Error('Job ' + plexxisJobNumber + ' not found in Plexxis after upsert');

      plexxisCreated = true;
      console.log(`Promote: created Plexxis job ${plexxisJobNumber} for "${project_name}"`);
    } catch (e) {
      console.warn(`Promote: Plexxis job creation failed (non-fatal): ${e.message}`);
      plexxisJobNumber   = null;
      plexxisCreated     = false;
      needsCustomerMatch = true;
    }
  }

  // ── Step 3: Create board job ──
  try {
    const jobResult = stmts.createJob.run({
      name:             project_name,
      location:         location || null,
      division,
      crew:             null,
      labor_type:       null,
      pm,
      site_super:       null,
      status:           'pending',
      start_date,
      end_date,
      progress:         0,
      notes:            autoNotes,
      next_milestone:   'Subcontract execution',
      parent_id:        null,
      created_by:       req.user.id,
      job_number:       plexxisJobNumber || null,
      material_status:  'not_started',
      material_path:    null,
      job_track:        'A',
    });
    const newJobId = jobResult.lastInsertRowid;

    initGenesisSteps(newJobId);

    // Pre-populate genesis intake with bid data so customer name links up
    stmts.upsertIntake.run({
      job_id:           newJobId,
      doc_id:           null,
      contract_value:   Number(estimated_amount) || null,
      gc_name:          gc_name || null,
      gc_contact_name:  null,
      gc_contact_email: null,
      location:         location || null,
      scope_notes:      null,
      start_date:       start_date || null,
      end_date:         end_date || null,
      confidence:       null,
      status:           'pending',
    });

    // Preserve existing co_estimators when promoting (upsertBid would otherwise null them out)
    const existingBid = stmts.getBid.get(eventId);
    stmts.upsertBid.run({
      event_id:         eventId,
      result:           'Win',
      estimator:        estimator || null,
      co_estimators:    existingBid ? existingBid.co_estimators : null,
      division:         division || null,
      estimated_amount: estimated_amount || null,
      board_notes:      null,
      takeoff_complete: 0,
      chaney_input_needed: 0,
    });
    stmts.linkBidToJob.run(newJobId, eventId);

    // Copy bid Comms messages to the new job's thread
    try {
      const copied = stmts.copyBidMessagesToJob.run(newJobId, eventId);
      if (copied.changes > 0) console.log('[BIDS] Copied', copied.changes, 'bid messages to job', newJobId);
    } catch (e) { console.warn('[BIDS] Message copy failed:', e.message); }

    const job   = stmts.getJobById.get(newJobId);
    const steps = stmts.getGenesisSteps.all(newJobId);

    res.json({
      success:            true,
      job,
      genesis_steps:      steps,
      plexxis_created:    plexxisCreated,
      plexxis_job_number: plexxisJobNumber,
      needs_customer_match: needsCustomerMatch,
    });
  } catch (err) {
    console.error('Promote bid error:', err.message);
    res.status(500).json({ error: safeError(err) });
  }
});

// Force-clear the cached calendar ID (useful if calendar was recreated)
router.post('/api/bids/refresh-calendar', requireAuth, (req, res) => {
  _bidCalendarId = null;
  _graphToken = null;
  _graphTokenExpiry = 0;
  res.json({ success: true, message: 'Graph calendar cache cleared' });
});

// DEBUG: Inspect raw Graph responses to diagnose empty calendar
if (!IS_PROD) {
router.get('/api/bids/debug', requireAuth, async (req, res) => {
  if (!MS_GRAPH_ENABLED) return res.json({ error: 'Graph not configured' });
  try {
    const token = await getGraphToken();
    const out = { token_ok: true, steps: [] };

    // Step 1: list all calendars on the mailbox
    const calList = await graphGet(`/users/${BIDS_MAILBOX}/calendars`, { '$top': '20' });
    out.calendars = (calList.value || []).map(c => ({ id: c.id, name: c.name }));
    out.steps.push(`Found ${out.calendars.length} calendars`);

    // Step 2: try to find JRE Bids calendar
    const jreCal = out.calendars.find(c => c.name === BIDS_CALENDAR_NAME);
    out.jre_bids_found = !!jreCal;
    out.jre_bids_calendar_name_searched = BIDS_CALENDAR_NAME;
    if (!jreCal) {
      out.steps.push(`"${BIDS_CALENDAR_NAME}" NOT found — check calendar name spelling`);
      return res.json(out);
    }
    out.steps.push(`Found calendar: ${jreCal.name} (${jreCal.id.slice(0,20)}...)`);

    // Step 3: try calendarView
    const startDT = new Date(); startDT.setDate(startDT.getDate() - 180);
    const endDT = new Date(); endDT.setDate(endDT.getDate() + 180);
    const cvResp = await graphGet(
      `/users/${BIDS_MAILBOX}/calendars/${jreCal.id}/calendarView`,
      { startDateTime: startDT.toISOString(), endDateTime: endDT.toISOString(), '$top': '10', '$select': 'id,subject,start,end' }
    );
    out.calendarView_count = (cvResp.value || []).length;
    out.calendarView_events = (cvResp.value || []).map(e => ({ id: e.id.slice(0,20), subject: e.subject, start: e.start }));
    out.steps.push(`calendarView returned ${out.calendarView_count} events`);

    // Step 4: also try the DEFAULT calendar calendarView (no calendar ID)
    const defResp = await graphGet(
      `/users/${BIDS_MAILBOX}/calendarView`,
      { startDateTime: startDT.toISOString(), endDateTime: endDT.toISOString(), '$top': '10', '$select': 'id,subject,start,end,calendar' }
    );
    out.default_calview_count = (defResp.value || []).length;
    out.default_calview_events = (defResp.value || []).map(e => ({ subject: e.subject, start: e.start }));
    out.steps.push(`Default calendarView returned ${out.default_calview_count} events`);

    res.json(out);
  } catch (err) {
    res.json({ error: err.message, stack: err.stack });
  }
});
} // end bids DEBUG

return router;
};
