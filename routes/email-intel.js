const express = require('express');
const router = express.Router();
const multer = require('multer');
const mailgunUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } });

module.exports = function ({ db, stmts, requireAuth, broadcastToJob }) {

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
        content: `You are an assistant for Brian Burnette, owner of James River Exteriors (JRE), a specialty exterior subcontractor in Richmond, VA.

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

Analyze this email and return a JSON object:

{
  "job_number": "best matching job number from the list, or null if no match",
  "action_needed": true or false,
  "urgency": "high" or "medium" or "low",
  "headline": "One-line plain English summary (max 15 words)",
  "body": "2-3 sentences. What does this mean for JRE? What should Brian do?",
  "people": ["Names and companies of people involved"],
  "tags": ["2-3 short category tags"],
  "source_type": "procore_submittal" or "procore_rfi" or "procore_co" or "gc_email" or "supplier_email" or "other",
  "billing_request": true or false,
  "billing_pct": 100
}

Rules:
- "billing_request" = true ONLY if the sender is explicitly asking to bill/invoice a job (e.g., "ready to bill", "bill this 100%", "send invoice")
- "billing_pct" = the percentage to bill (default 100 if not specified)
- "action_needed" = true ONLY if Brian or his team must DO something
- "urgency": high = needs response today, medium = this week, low = FYI only
- Write the headline like a text message, not a corporate memo
- Match to a job using project names, job numbers, addresses, GC names, or context clues
- If the email is from Procore, detect the event type from the subject/body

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

  // ── MAILGUN INBOUND WEBHOOK ──
  // Mailgun sends multipart/form-data — must use multer, not express.urlencoded
  router.post('/api/email/inbound', mailgunUpload.any(), express.urlencoded({ extended: false }), async (req, res) => {
    try {
      const from = req.body.from || req.body.sender || '';
      const subject = req.body.subject || '';
      const bodyText = req.body['stripped-text'] || req.body['body-plain'] || '';
      const bodyHtml = req.body['body-html'] || '';

      console.log('[EMAIL-INTEL] Inbound email received:', { from, subject, bodyLength: bodyText.length, contentType: req.headers['content-type'] });

      if (!from && !subject && !bodyText) {
        console.warn('[EMAIL-INTEL] Empty payload — content-type may not be parsed. Headers:', req.headers['content-type']);
        return res.status(400).json({ error: 'Empty email payload' });
      }

      const emailId = stmts.insertInboundEmail.run({
        from_addr: from, subject, body_text: bodyText, body_html: bodyHtml,
        source: 'forwarded', procore_event_type: null, status: 'processing',
      }).lastInsertRowid;

      console.log('[EMAIL-INTEL] Stored email id:', emailId, '— starting AI processing');

      processInboundEmail(emailId).then(() => {
        console.log('[EMAIL-INTEL] Processing complete for email:', emailId);
      }).catch(err => {
        console.error('[EMAIL-INTEL] Processing failed for email:', emailId, err);
        stmts.updateEmailProcessed.run({ id: emailId, status: 'error', matched_job_number: null, ai_summary: null, action_needed: 0, urgency: 'low' });
      });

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
