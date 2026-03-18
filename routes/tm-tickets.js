const express = require('express');
const router = express.Router();

module.exports = function ({ db, stmts, safeError, requireAuth, getPlexxis }) {

// ── Helper: Push cumulative T&M cost code totals to Plexxis budget (non-fatal) ──
async function _pushTMToPlexxis(job) {
  const plexxis = getPlexxis();
  if (!plexxis || !job.job_number) return;
  try {
    const today = new Date().toISOString().split('T')[0];
    const tickets = stmts.getTMTickets.all(job.id);
    let jreLabor = 0, subLabor = 0, matRaw = 0;
    for (const t of tickets) {
      const laborLines = stmts.getTMLabor.all(t.id);
      const matLines   = stmts.getTMMaterials.all(t.id);
      for (const l of laborLines) {
        if ((l.labor_type || 'jre') === 'sub') subLabor += (l.total || 0);
        else                                    jreLabor += (l.total || 0);
      }
      for (const m of matLines) matRaw += (m.raw_amount || 0);
    }

    // Step 1: Verify job exists in Plexxis — T&M jobs are created manually by Michelle
    // Don't auto-create; if not in Plexxis yet, skip silently
    const existingJob = await plexxis.getJobByNumber(job.job_number).catch(() => null);
    if (!existingJob) {
      console.log(`T&M push skipped for ${job.job_number} — not yet in Plexxis (Michelle creates these)`);
      return;
    }

    // Step 2: Get or create the job's budget in Plexxis
    const budgetResp = await plexxis.plexxisPost('/budget_upsert', {
      budget_type:    'Contract Budget',
      job_number:     job.job_number,
      description:    job.name,
      reference_date: today,
    });
    console.log(`T&M budget_upsert response for ${job.job_number}:`, JSON.stringify(budgetResp));
    const budgetId = budgetResp?.budget_id
      || budgetResp?.items?.[0]?.budget_id
      || budgetResp?.id
      || budgetResp?.data?.[0]?.budget_id
      || (Array.isArray(budgetResp) ? budgetResp[0]?.budget_id : null);
    if (!budgetId) { console.warn('T&M push: no budget_id returned — raw:', JSON.stringify(budgetResp)); return; }

    const lines = [];
    // Compute total hours per type for proper qty/rate format
    let jreHours = 0, subHours = 0;
    for (const t of tickets) {
      const laborLines = stmts.getTMLabor.all(t.id);
      for (const l of laborLines) {
        const hrs = Number(l.men) * Number(l.hours);
        if ((l.labor_type || 'jre') === 'sub') subHours += hrs;
        else jreHours += hrs;
      }
    }
    const jreRate = jreHours > 0 ? Math.round((jreLabor / jreHours) * 100) / 100 : 90;
    const subRate = subHours > 0 ? Math.round((subLabor / subHours) * 100) / 100 : 90;

    if (jreLabor > 0) lines.push({
      budget_id:     budgetId,
      cost_code:     '17.00.01',
      activity_code: '17.00.01',
      description:   'JRE Field Labor',
      tab:           'LAB',
      expense_type:  'Labor',
      quantity:      Math.round(jreHours * 100) / 100,
      unit_cost:     jreRate,
      uom:           'HR',
    });
    if (subLabor > 0) lines.push({
      budget_id:     budgetId,
      cost_code:     '17.00.04',
      item_code:     'RESIDENTIAL REPAIR SUB (HR)',
      description:   'Sub Labor',
      tab:           'SUB',
      expense_type:  'Sub-Contract',
      quantity:      Math.round(subHours * 100) / 100,
      unit_cost:     subRate,
      uom:           'HR',
    });
    if (matRaw > 0) lines.push({
      budget_id:    budgetId,
      cost_code:    '17.00.02',
      description:  'Materials (T&M)',
      tab:          'Other Costs',
      expense_type: 'Material',
      cost:         Math.round(matRaw * 100) / 100,
    });

    if (lines.length > 0) {
      await plexxis.plexxisPost('/budget_details_upsert', { data: lines });
      console.log(`T&M Plexxis push OK: ${job.job_number} — JRE $${jreLabor.toFixed(2)}, Sub $${subLabor.toFixed(2)}, Mat $${matRaw.toFixed(2)}`);
    }
  } catch (e) {
    console.warn(`T&M Plexxis push failed for ${job.job_number}: ${e.message}`);
  }
}

// ── Helper: Send daily ticket email via Mailgun to GC contact + PM ──
async function _sendTicketEmail(job, ticket, laborLines, materialLines) {
  if (!process.env.MAILGUN_API_KEY || !process.env.MAILGUN_DOMAIN) return;
  try {
    const intake = stmts.getIntake ? stmts.getIntake.get(job.id) : null;
    const gcEmail  = intake ? intake.gc_contact_email : null;
    const gcName   = intake ? intake.gc_contact_name  : null;
    const pmSlug   = (job.pm || '').toLowerCase().replace(/\s+/g, '');
    const pmEmail  = `${pmSlug}@jamesriverexteriors.com`;

    const recipients = [pmEmail];
    if (gcEmail) recipients.push(gcEmail);

    const fmt = v => '$' + Number(v || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const fmtDate = d => d ? new Date(d + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }) : '';

    const jreLines = laborLines.filter(l => (l.labor_type || 'jre') !== 'sub');
    const subLines = laborLines.filter(l => (l.labor_type || 'jre') === 'sub');
    const jreTotal = jreLines.reduce((s, l) => s + (l.total || 0), 0);
    const subTotal = subLines.reduce((s, l) => s + (l.total || 0), 0);
    const matTotal = materialLines.reduce((s, m) => s + (m.marked_up_amount || 0), 0);

    const rowStyle = 'border:1px solid #e5e7eb;padding:6px 10px;';
    const thStyle  = 'background:#f3f4f6;border:1px solid #e5e7eb;padding:6px 10px;text-align:left;font-size:11px;font-weight:700;color:#374151;';

    let body = `<div style="font-family:Arial,sans-serif;font-size:13px;color:#1f2937;max-width:600px;">
<div style="background:#92400e;color:white;padding:12px 16px;border-radius:6px 6px 0 0;">
  <div style="font-size:10px;opacity:0.7;text-transform:uppercase;letter-spacing:0.1em;">James River Exteriors — T&M Daily Ticket</div>
  <div style="font-size:18px;font-weight:700;margin-top:2px;">${fmtDate(ticket.ticket_date)}</div>
</div>
<div style="background:#fffbeb;border:1px solid #fde68a;border-top:none;padding:12px 16px;margin-bottom:12px;">
  <strong>${job.name}</strong> ${job.job_number ? `(${job.job_number})` : ''}<br>
  ${job.location ? `📍 ${job.location}<br>` : ''}
  Supervisor: <strong>${ticket.supervisor || 'Not specified'}</strong> &nbsp;|&nbsp; PM: ${job.pm}
  ${gcName ? `<br>GC Contact: ${gcName}` : ''}
</div>`;

    if (jreLines.length > 0) {
      body += `<h3 style="font-size:12px;font-weight:700;color:#374151;margin:12px 0 6px;text-transform:uppercase;letter-spacing:0.05em;">JRE Field Labor — Cost Code 17.00.01</h3>
<table style="width:100%;border-collapse:collapse;font-size:12px;">
<tr><th style="${thStyle}">Men</th><th style="${thStyle}">Hours</th><th style="${thStyle}">Rate</th><th style="${thStyle}">Total</th></tr>`;
      for (const l of jreLines) body += `<tr><td style="${rowStyle}">${l.men}</td><td style="${rowStyle}">${l.hours}</td><td style="${rowStyle}">${fmt(l.rate)}/hr</td><td style="${rowStyle}"><strong>${fmt(l.total)}</strong></td></tr>`;
      body += `<tr style="background:#fef3c7;"><td colspan="3" style="${rowStyle}"><strong>JRE Labor Subtotal</strong></td><td style="${rowStyle}"><strong>${fmt(jreTotal)}</strong></td></tr></table>`;
    }

    if (subLines.length > 0) {
      body += `<h3 style="font-size:12px;font-weight:700;color:#374151;margin:12px 0 6px;text-transform:uppercase;letter-spacing:0.05em;">Sub Labor — Cost Code 17.00.04</h3>
<table style="width:100%;border-collapse:collapse;font-size:12px;">
<tr><th style="${thStyle}">Men</th><th style="${thStyle}">Hours</th><th style="${thStyle}">Rate</th><th style="${thStyle}">Total</th></tr>`;
      for (const l of subLines) body += `<tr><td style="${rowStyle}">${l.men}</td><td style="${rowStyle}">${l.hours}</td><td style="${rowStyle}">${fmt(l.rate)}/hr</td><td style="${rowStyle}"><strong>${fmt(l.total)}</strong></td></tr>`;
      body += `<tr style="background:#fef3c7;"><td colspan="3" style="${rowStyle}"><strong>Sub Labor Subtotal</strong></td><td style="${rowStyle}"><strong>${fmt(subTotal)}</strong></td></tr></table>`;
    }

    if (materialLines.length > 0) {
      body += `<h3 style="font-size:12px;font-weight:700;color:#374151;margin:12px 0 6px;text-transform:uppercase;letter-spacing:0.05em;">Materials — Cost Code 17.00.02</h3>
<table style="width:100%;border-collapse:collapse;font-size:12px;">
<tr><th style="${thStyle}">Vendor</th><th style="${thStyle}">Raw Amount</th><th style="${thStyle}">Markup</th><th style="${thStyle}">Billed</th></tr>`;
      for (const m of materialLines) body += `<tr><td style="${rowStyle}">${m.vendor || '—'}</td><td style="${rowStyle}">${fmt(m.raw_amount)}</td><td style="${rowStyle}">${m.markup_pct}%</td><td style="${rowStyle}"><strong>${fmt(m.marked_up_amount)}</strong></td></tr>`;
      body += `<tr style="background:#fef3c7;"><td colspan="3" style="${rowStyle}"><strong>Materials Subtotal (billed)</strong></td><td style="${rowStyle}"><strong>${fmt(matTotal)}</strong></td></tr></table>`;
    }

    if (ticket.notes || ticket.work_description) {
      body += `<h3 style="font-size:12px;font-weight:700;color:#374151;margin:12px 0 6px;text-transform:uppercase;letter-spacing:0.05em;">Work Description</h3>
<p style="background:#f9fafb;border:1px solid #e5e7eb;padding:10px 12px;border-radius:4px;margin:0;">${(ticket.work_description || ticket.notes || '').replace(/\n/g, '<br>')}</p>`;
    }

    body += `<div style="background:#92400e;color:white;padding:12px 16px;border-radius:0 0 6px 6px;margin-top:12px;display:flex;justify-content:space-between;">
<div><div style="font-size:10px;opacity:0.7;text-transform:uppercase;">Day Total</div><div style="font-size:18px;font-weight:800;">${fmt(ticket.day_total)}</div></div>
<div><div style="font-size:10px;opacity:0.7;text-transform:uppercase;">Cumulative Total</div><div style="font-size:18px;font-weight:800;">${fmt(ticket.cumulative_total)}</div></div>
</div></div>`;

    const formData = new URLSearchParams();
    formData.append('from', `JRE Field Tickets <tickets@${process.env.MAILGUN_DOMAIN}>`);
    formData.append('to', recipients.join(', '));
    formData.append('subject', `T&M Ticket — ${job.name} — ${ticket.ticket_date}`);
    formData.append('html', body);

    const resp = await fetch(`https://api.mailgun.net/v3/${process.env.MAILGUN_DOMAIN}/messages`, {
      method: 'POST',
      headers: { 'Authorization': 'Basic ' + Buffer.from('api:' + process.env.MAILGUN_API_KEY).toString('base64') },
      body: formData,
    });
    if (resp.ok) console.log(`T&M email sent → ${recipients.join(', ')}`);
    else console.warn(`T&M email failed: ${resp.status} ${await resp.text().catch(() => '')}`);
  } catch (e) {
    console.warn('T&M email error:', e.message);
  }
}

// Helper: recalculate cumulative totals in date order after any ticket change
function _recalcCumulatives(jobId) {
  const tickets = stmts.getTMTickets.all(jobId); // ordered by ticket_date ASC, id ASC
  let running = 0;
  const upd = db.prepare('UPDATE tm_tickets SET cumulative_total=? WHERE id=?');
  db.transaction(() => {
    for (const t of tickets) {
      running = Math.round((running + (t.day_total || 0)) * 100) / 100;
      upd.run(running, t.id);
    }
  })();
}

// ── Field role: T&M jobs assigned to this user as site_super ──
router.get('/api/tm/field-jobs', requireAuth, (req, res) => {
  const displayName = req.user.display_name;
  const jobs = db.prepare(`
    SELECT * FROM jobs
    WHERE job_track = 'B'
      AND status NOT IN ('done')
      AND site_super = ?
    ORDER BY name
  `).all(displayName);
  res.json(jobs);
});

// GET /api/tm/:jobId/settings
router.get('/api/tm/:jobId/settings', requireAuth, (req, res) => {
  const jobId = parseInt(req.params.jobId);
  const settings = stmts.getTMSettings.get(jobId);
  res.json(settings || { job_id: jobId, labor_rate: 90.00, material_markup_pct: 20.00 });
});

// PUT /api/tm/:jobId/settings
router.put('/api/tm/:jobId/settings', requireAuth, (req, res) => {
  const jobId = parseInt(req.params.jobId);
  const { labor_rate, material_markup_pct } = req.body;
  stmts.upsertTMSettings.run({ job_id: jobId, labor_rate: Number(labor_rate) || 90, material_markup_pct: Number(material_markup_pct) || 20 });
  res.json(stmts.getTMSettings.get(jobId));
});

// GET /api/tm/:jobId/tickets — returns tickets with their labor + material lines
router.get('/api/tm/:jobId/tickets', requireAuth, (req, res) => {
  const jobId = parseInt(req.params.jobId);
  const tickets = stmts.getTMTickets.all(jobId);
  const result = tickets.map(t => ({
    ...t,
    labor:     stmts.getTMLabor.all(t.id),
    materials: stmts.getTMMaterials.all(t.id),
  }));
  res.json(result);
});

// POST /api/tm/:jobId/tickets — create ticket with labor + material lines
// Recalculates day_total and cumulative_total server-side
router.post('/api/tm/:jobId/tickets', requireAuth, async (req, res) => {
  const jobId = parseInt(req.params.jobId);
  const { ticket_date, supervisor, labor = [], materials = [], notes, work_description } = req.body;
  if (!ticket_date) return res.status(400).json({ error: 'ticket_date required' });

  // Compute day total
  const laborTotal    = labor.reduce((s, l) => s + (Number(l.men) * Number(l.hours) * Number(l.rate)), 0);
  const materialTotal = materials.reduce((s, m) => s + (Number(m.raw_amount) * (1 + Number(m.markup_pct) / 100)), 0);
  const day_total     = Math.round((laborTotal + materialTotal) * 100) / 100;

  // Compute cumulative: sum of all prior tickets for this job + this day
  const prior = stmts.getTMTickets.all(jobId);
  const priorTotal = prior.reduce((s, t) => s + (t.day_total || 0), 0);
  const cumulative_total = Math.round((priorTotal + day_total) * 100) / 100;

  const insert = db.transaction(() => {
    const r = stmts.createTMTicket.run({ job_id: jobId, ticket_date, supervisor: supervisor || null, day_total, cumulative_total, notes: notes || null, work_description: work_description || null, created_by: req.user.id });
    const ticketId = r.lastInsertRowid;

    for (const l of labor) {
      const total = Math.round(Number(l.men) * Number(l.hours) * Number(l.rate) * 100) / 100;
      stmts.insertTMLabor.run({ ticket_id: ticketId, men: Number(l.men), hours: Number(l.hours), rate: Number(l.rate), total, labor_type: l.labor_type || 'jre', notes: l.notes || null });
    }
    for (const m of materials) {
      const marked_up_amount = Math.round(Number(m.raw_amount) * (1 + Number(m.markup_pct) / 100) * 100) / 100;
      stmts.insertTMMaterial.run({ ticket_id: ticketId, vendor: m.vendor || null, raw_amount: Number(m.raw_amount), markup_pct: Number(m.markup_pct), marked_up_amount, notes: m.notes || null });
    }
    return ticketId;
  });

  const ticketId = insert();

  // Recalculate ALL cumulative totals in date order (handles inserts out of order)
  _recalcCumulatives(jobId);

  const ticket    = stmts.getTMTicket.get(ticketId);
  const laborOut  = stmts.getTMLabor.all(ticketId);
  const matsOut   = stmts.getTMMaterials.all(ticketId);

  // Non-blocking: push to Plexxis + send email
  const job = stmts.getJobById.get(jobId);
  if (job) {
    _pushTMToPlexxis(job).catch(() => {});
    _sendTicketEmail(job, ticket, laborOut, matsOut).catch(() => {});
  }

  res.json({ ...ticket, labor: laborOut, materials: matsOut });
});

// PUT /api/tm/tickets/:ticketId — update ticket + replace labor/material lines
router.put('/api/tm/tickets/:ticketId', requireAuth, async (req, res) => {
  const ticketId = parseInt(req.params.ticketId);
  const existing = stmts.getTMTicket.get(ticketId);
  if (!existing) return res.status(404).json({ error: 'Ticket not found' });

  // Field users can only edit their own tickets
  if (req.user.role === 'field' && existing.created_by !== req.user.id) {
    return res.status(403).json({ error: 'You can only edit your own tickets' });
  }

  const { ticket_date, supervisor, labor = [], materials = [], notes, work_description } = req.body;

  const laborTotal    = labor.reduce((s, l) => s + (Number(l.men) * Number(l.hours) * Number(l.rate)), 0);
  const materialTotal = materials.reduce((s, m) => s + (Number(m.raw_amount) * (1 + Number(m.markup_pct) / 100)), 0);
  const day_total     = Math.round((laborTotal + materialTotal) * 100) / 100;

  db.transaction(() => {
    stmts.updateTMTicket.run({ id: ticketId, ticket_date: ticket_date || existing.ticket_date, supervisor: supervisor ?? existing.supervisor, day_total, cumulative_total: 0, notes: notes ?? existing.notes, work_description: work_description !== undefined ? work_description : existing.work_description });
    stmts.deleteTMLabor.run(ticketId);
    stmts.deleteTMMaterials.run(ticketId);
    for (const l of labor) {
      const total = Math.round(Number(l.men) * Number(l.hours) * Number(l.rate) * 100) / 100;
      stmts.insertTMLabor.run({ ticket_id: ticketId, men: Number(l.men), hours: Number(l.hours), rate: Number(l.rate), total, labor_type: l.labor_type || 'jre', notes: l.notes || null });
    }
    for (const m of materials) {
      const marked_up_amount = Math.round(Number(m.raw_amount) * (1 + Number(m.markup_pct) / 100) * 100) / 100;
      stmts.insertTMMaterial.run({ ticket_id: ticketId, vendor: m.vendor || null, raw_amount: Number(m.raw_amount), markup_pct: Number(m.markup_pct), marked_up_amount, notes: m.notes || null });
    }
  })();

  _recalcCumulatives(existing.job_id);

  const ticket   = stmts.getTMTicket.get(ticketId);
  const laborOut = stmts.getTMLabor.all(ticketId);
  const matsOut  = stmts.getTMMaterials.all(ticketId);

  const job = stmts.getJobById.get(existing.job_id);
  if (job) _pushTMToPlexxis(job).catch(() => {});

  res.json({ ...ticket, labor: laborOut, materials: matsOut });
});

// DELETE /api/tm/tickets/:ticketId
router.delete('/api/tm/tickets/:ticketId', requireAuth, (req, res) => {
  const ticketId = parseInt(req.params.ticketId);
  const ticket = stmts.getTMTicket.get(ticketId);
  if (!ticket) return res.status(404).json({ error: 'Ticket not found' });

  // Field users can only delete their own tickets
  if (req.user.role === 'field' && ticket.created_by !== req.user.id) {
    return res.status(403).json({ error: 'You can only delete your own tickets' });
  }

  stmts.deleteTMTicket.run(ticketId);
  _recalcCumulatives(ticket.job_id);
  const job = stmts.getJobById.get(ticket.job_id);
  if (job) _pushTMToPlexxis(job).catch(() => {});
  res.json({ ok: true });
});

// GET /api/tm/:jobId/invoice — compile all tickets into billable invoice summary
router.get('/api/tm/:jobId/invoice', requireAuth, (req, res) => {
  const jobId = parseInt(req.params.jobId);
  const job = stmts.getJobById.get(jobId);
  if (!job) return res.status(404).json({ error: 'Job not found' });

  const tickets = stmts.getTMTickets.all(jobId).map(t => ({
    ...t,
    labor:     stmts.getTMLabor.all(t.id),
    materials: stmts.getTMMaterials.all(t.id),
  }));

  const total_labor    = tickets.reduce((s, t) => s + t.labor.reduce((ls, l) => ls + l.total, 0), 0);
  const total_mat_raw  = tickets.reduce((s, t) => s + t.materials.reduce((ms, m) => ms + m.raw_amount, 0), 0);
  const total_mat_billed = tickets.reduce((s, t) => s + t.materials.reduce((ms, m) => ms + m.marked_up_amount, 0), 0);
  const grand_total    = tickets.reduce((s, t) => s + t.day_total, 0);

  res.json({
    job: { id: job.id, name: job.name, job_number: job.job_number, location: job.location, pm: job.pm },
    tickets,
    summary: {
      ticket_count:      tickets.length,
      total_labor:       Math.round(total_labor * 100) / 100,
      total_mat_raw:     Math.round(total_mat_raw * 100) / 100,
      total_mat_billed:  Math.round(total_mat_billed * 100) / 100,
      grand_total:       Math.round(grand_total * 100) / 100,
    },
    generated_at: new Date().toISOString(),
  });
});

  return router;
};
