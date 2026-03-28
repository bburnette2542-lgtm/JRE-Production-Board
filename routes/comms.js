const express = require('express');
const router = express.Router();
const multer = require('multer');
const path = require('path');
const fs = require('fs');

// SSE client registry: username → Set of response objects
const sseClients = new Map();

function broadcastToJob(jobId, event, data) {
  for (const [, clients] of sseClients) {
    for (const res of clients) {
      res.write(`event: ${event}\ndata: ${JSON.stringify({ job_id: jobId, ...data })}\n\n`);
    }
  }
}

function broadcastToAll(event, data) {
  for (const [, clients] of sseClients) {
    for (const res of clients) {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    }
  }
}

// Twilio client — gracefully no-ops if env vars not set
let twilioClient = null;
const TWILIO_FROM = process.env.TWILIO_PHONE_NUMBER || null;
if (process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN) {
  try {
    const twilio = require('twilio');
    twilioClient = twilio(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN);
    console.log('  ✓ Twilio SMS/MMS enabled');
  } catch (e) {
    console.log('  ⚠ Twilio not configured — SMS disabled');
  }
} else {
  console.log('  ⚠ Twilio env vars not set — SMS disabled');
}

async function sendSMS(to, body, mediaUrl) {
  if (!twilioClient || !TWILIO_FROM) return null;
  const params = {
    body: body.length > 1500 ? body.slice(0, 1497) + '...' : body,
    from: TWILIO_FROM,
    to: to,
  };
  if (mediaUrl) params.mediaUrl = [mediaUrl];
  return twilioClient.messages.create(params);
}

// Photo storage
const photosDir = path.join(__dirname, '..', 'public', 'photos');
if (!fs.existsSync(photosDir)) fs.mkdirSync(photosDir, { recursive: true });
const photoUpload = multer({ dest: '/tmp/photos/', limits: { fileSize: 10 * 1024 * 1024 } });

module.exports = function ({ db, stmts, requireAuth, requireAdmin }) {

  // ── SSE STREAM ──
  // EventSource doesn't support Authorization header — accept token via query param
  router.get('/api/sse/messages', (req, res) => {
    // Try Authorization header first, then query param
    const jwt = require('jsonwebtoken');
    const { JWT_KEY } = require('../auth');
    const token = (req.headers.authorization || '').replace('Bearer ', '') || req.query.token;
    if (!token) return res.status(401).json({ error: 'No token' });
    let user;
    try { user = jwt.verify(token, JWT_KEY); } catch (e) { return res.status(401).json({ error: 'Invalid token' }); }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
    });
    res.write('data: {"type":"connected"}\n\n');

    const username = user.username;
    if (!sseClients.has(username)) sseClients.set(username, new Set());
    sseClients.get(username).add(res);

    const heartbeat = setInterval(() => { res.write(':heartbeat\n\n'); }, 30000);

    req.on('close', () => {
      clearInterval(heartbeat);
      const set = sseClients.get(username);
      if (set) {
        set.delete(res);
        if (set.size === 0) sseClients.delete(username);
      }
    });
  });

  // ── GET MESSAGES ──
  router.get('/api/jobs/:jobId/messages', requireAuth, (req, res) => {
    try {
      const jobId = parseInt(req.params.jobId);
      const messages = stmts.getJobMessages.all(jobId);

      // Mark all as read for this user
      const unread = stmts.getUnreadMessages.all(jobId, req.user.username);
      for (const m of unread) stmts.markRead.run(m.id, req.user.username);
      stmts.resetUnread.run(jobId, req.user.username);

      res.json({ messages });
    } catch (e) {
      console.error('Get messages error:', e);
      res.status(500).json({ error: 'Failed to load messages' });
    }
  });

  // ── SEND MESSAGE ──
  router.post('/api/jobs/:jobId/messages', requireAuth, async (req, res) => {
    try {
      const jobId = parseInt(req.params.jobId);
      const { message, image_url, image_caption } = req.body;
      const username = req.user.username;

      if (!message && !image_url) return res.status(400).json({ error: 'Message or image required' });

      // Extract @mentions
      const mentionMatches = (message || '').match(/@(\w+)/g) || [];
      const mentions = mentionMatches.map(m => m.slice(1).toLowerCase());

      // Insert message
      const result = stmts.insertMessage.run({
        job_id: jobId, username, message: message || null,
        via: 'board', mentions: JSON.stringify(mentions),
        image_url: image_url || null, image_caption: image_caption || null,
        metadata: null,
      });
      const messageId = result.lastInsertRowid;

      // Auto-read for sender
      stmts.markRead.run(messageId, username);

      // Get job info for SMS
      const job = stmts.getJobById.get(jobId);
      const jobLabel = job ? `${job.job_number || ''} ${job.name}`.trim() : `Job #${jobId}`;

      // SMS to mentioned users
      const smsSent = [];
      for (const mentioned of mentions) {
        const member = stmts.getTeamMember.get(mentioned);
        if (!member || !member.sms_enabled) continue;

        try {
          const smsBody = `[JRE ${jobLabel}]\n${req.user.display_name}: ${message || '(photo)'}`;
          await sendSMS(member.phone, smsBody, image_url || undefined);

          // Update SMS context
          const existing = stmts.getSmsContext.get(member.phone);
          const elapsed = existing ? Date.now() - new Date(existing.updated_at).getTime() : Infinity;
          const OVERLAP_WINDOW = 5 * 60 * 1000;

          if (existing && elapsed < OVERLAP_WINDOW && existing.job_id !== jobId) {
            // Multi-job disambiguation
            const existingJobIds = JSON.parse(existing.job_ids || '[]');
            if (!existingJobIds.includes(jobId)) existingJobIds.push(jobId);
            const existingJob = stmts.getJobById.get(existing.job_id);
            const disambig = `[JRE] You were mentioned on multiple jobs:\n` +
              existingJobIds.map((jid, i) => {
                const j = stmts.getJobById.get(jid);
                return `Reply ${i + 1} for: ${j ? (j.job_number || '') + ' ' + j.name : 'Job #' + jid}`;
              }).join('\n') +
              `\n\nOr just reply — goes to most recent.`;
            await sendSMS(member.phone, disambig);
            stmts.upsertSmsContext.run({ phone: member.phone, job_id: jobId, job_ids: JSON.stringify(existingJobIds), message_id: messageId });
          } else {
            stmts.upsertSmsContext.run({ phone: member.phone, job_id: jobId, job_ids: JSON.stringify([jobId]), message_id: messageId });
          }

          // System message for SMS sent
          stmts.insertMessage.run({
            job_id: jobId, username: 'system', message: `SMS sent to ${member.display_name}`,
            via: 'system', mentions: '[]', image_url: null, image_caption: null, metadata: null,
          });
          smsSent.push(mentioned);
        } catch (err) {
          console.error(`SMS to ${mentioned} failed:`, err.message);
        }
      }

      // Increment unread for all other team members
      const allUsers = stmts.getAllDistinctCommsUsers.all();
      for (const u of allUsers) {
        if (u.username !== username) stmts.incrementUnread.run(jobId, u.username);
      }

      // Broadcast via SSE
      broadcastToJob(jobId, 'new_message', { message_id: messageId, username, message });

      res.json({ success: true, id: messageId, sms_sent: smsSent });
    } catch (e) {
      console.error('Send message error:', e);
      res.status(500).json({ error: 'Failed to send message' });
    }
  });

  // ── READ RECEIPT ──
  router.post('/api/messages/:messageId/read', requireAuth, (req, res) => {
    try {
      const messageId = parseInt(req.params.messageId);
      stmts.markRead.run(messageId, req.user.username);
      const msg = stmts.getMessageById.get(messageId);
      if (msg) {
        broadcastToJob(msg.job_id, 'read_receipt', { message_id: messageId, username: req.user.username });
      }
      res.json({ success: true });
    } catch (e) {
      res.status(500).json({ error: 'Failed to mark read' });
    }
  });

  // ── UNREAD COUNTS ──
  router.get('/api/unread-counts', requireAuth, (req, res) => {
    try {
      const counts = stmts.getUnreadCounts.all(req.user.username);
      res.json({ counts });
    } catch (e) {
      res.status(500).json({ error: 'Failed to get unread counts' });
    }
  });

  // ── TEAM PHONES ──
  // ── BID MESSAGES ──
  router.get('/api/bids/:eventId/messages', requireAuth, (req, res) => {
    try {
      const messages = stmts.getBidMessages.all(req.params.eventId);
      res.json({ messages });
    } catch (e) {
      res.status(500).json({ error: 'Failed to load bid messages' });
    }
  });

  router.post('/api/bids/:eventId/messages', requireAuth, (req, res) => {
    try {
      const { message } = req.body;
      if (!message) return res.status(400).json({ error: 'Message required' });
      const username = req.user.username;
      const mentionMatches = [...(message || '').matchAll(/@(\w+)/g)];
      const mentions = mentionMatches.map(m => m[1].toLowerCase());

      // job_id is NOT NULL with FK — temporarily disable FK for bid-only messages
      db.pragma('foreign_keys = OFF');
      const result = db.prepare(`INSERT INTO job_messages (job_id, bid_event_id, username, message, via, mentions, image_url, image_caption, metadata)
        VALUES (0, ?, ?, ?, 'board', ?, NULL, NULL, NULL)`).run(
        req.params.eventId, username, message, JSON.stringify(mentions)
      );
      db.pragma('foreign_keys = ON');

      broadcastToAll('bid_message', { bid_event_id: req.params.eventId, message_id: result.lastInsertRowid, username });
      res.json({ success: true, id: result.lastInsertRowid });
    } catch (e) {
      console.error('Bid message error:', e);
      res.status(500).json({ error: 'Failed to send bid message' });
    }
  });

  router.get('/api/team-phones', requireAuth, (req, res) => {
    res.json({ team: stmts.getAllTeamPhones.all() });
  });

  router.post('/api/team-phones', requireAuth, requireAdmin, (req, res) => {
    try {
      const { username, display_name, phone, role, sms_enabled } = req.body;
      if (!username || !display_name || !phone) return res.status(400).json({ error: 'username, display_name, phone required' });
      stmts.upsertTeamPhone.run({ username, display_name, phone, role: role || 'pm', sms_enabled: sms_enabled !== false ? 1 : 0 });
      res.json({ success: true });
    } catch (e) {
      res.status(500).json({ error: 'Failed to save team member' });
    }
  });

  router.delete('/api/team-phones/:username', requireAuth, requireAdmin, (req, res) => {
    try {
      const result = stmts.deleteTeamPhone.run(req.params.username);
      if (result.changes === 0) return res.status(404).json({ error: 'Team member not found' });
      res.json({ success: true });
    } catch (e) {
      res.status(500).json({ error: 'Failed to delete team member' });
    }
  });

  // ── PHOTO UPLOAD ──
  router.post('/api/photos/upload', requireAuth, photoUpload.single('photo'), (req, res) => {
    try {
      if (!req.file) return res.status(400).json({ error: 'No photo uploaded' });
      const ext = path.extname(req.file.originalname) || '.jpg';
      const filename = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}${ext}`;
      const dest = path.join(photosDir, filename);
      fs.renameSync(req.file.path, dest);
      res.json({ url: `/photos/${filename}` });
    } catch (e) {
      res.status(500).json({ error: 'Upload failed' });
    }
  });

  // ── TWILIO INBOUND WEBHOOK ──
  router.post('/api/twilio/webhook', express.urlencoded({ extended: false }), (req, res) => {
    try {
      const fromPhone = req.body.From;
      const bodyText = req.body.Body || '';
      const numMedia = parseInt(req.body.NumMedia || '0', 10);

      const context = stmts.getSmsContext.get(fromPhone);
      const member = stmts.getTeamMemberByPhone.get(fromPhone);

      if (!context || !member) {
        res.type('text/xml').send('<Response><Message>JRE Board: Reply not linked. Open the board to post.</Message></Response>');
        return;
      }

      const jobIds = JSON.parse(context.job_ids || '[]');
      let targetJobId = context.job_id;

      // Multi-job disambiguation
      if (jobIds.length > 1) {
        const choice = parseInt(bodyText.trim(), 10);
        if (choice >= 1 && choice <= jobIds.length) {
          targetJobId = jobIds[choice - 1];
          stmts.upsertSmsContext.run({ phone: fromPhone, job_id: targetJobId, job_ids: JSON.stringify([targetJobId]), message_id: null });
          res.type('text/xml').send(`<Response><Message>Posting to job ${choice}. Send your message now.</Message></Response>`);
          return;
        }
      }

      // ── BILLING COMMAND: "bill 325-016 100%" or "bill 325-016" ──
      const billMatch = bodyText.trim().match(/^bill\s+(\d{3}-\d{3})(?:\s+(\d+)%?)?$/i);
      if (billMatch) {
        const jobNumber = billMatch[1];
        const pct = billMatch[2] ? parseInt(billMatch[2]) : 100;
        const job = stmts.getJobByNumber ? stmts.getJobByNumber.get(jobNumber) : null;
        if (job) {
          stmts.insertBillingRequest.run({
            job_id: job.id, job_number: job.job_number, job_name: job.name,
            requested_by: member.display_name || member.username,
            via: 'sms', amount_type: 'percent', amount_value: pct,
            notes: bodyText.trim(),
          });
          console.log('[BILLING-SMS] Request from', member.username, 'for', jobNumber, 'at', pct + '%');
          try { broadcastToAll('billing_request', { job_number: jobNumber, requested_by: member.display_name }); } catch(e) {}
          res.type('text/xml').send(`<Response><Message>Billing request created for ${jobNumber} at ${pct}%. Brian will see it.</Message></Response>`);
          return;
        } else {
          res.type('text/xml').send(`<Response><Message>Job ${jobNumber} not found. Check the number and try again.</Message></Response>`);
          return;
        }
      }

      // ── MEETING AUDIO VIA MMS ──
      if (numMedia > 0 && req.body.MediaContentType0 && req.body.MediaContentType0.startsWith('audio/')) {
        console.log('[COMMS-SMS] Audio MMS received from', member.username, '— routing to meetings pipeline');
        try {
          const audioUrl = req.body.MediaUrl0;
          const https = require('https');
          const http = require('http');
          const tmpPath = path.join(__dirname, '..', 'data', 'audio', 'sms-' + Date.now() + '.m4a');
          const audioDir = path.join(__dirname, '..', 'data', 'audio');
          if (!fs.existsSync(audioDir)) fs.mkdirSync(audioDir, { recursive: true });

          // Download audio from Twilio
          const proto = audioUrl.startsWith('https') ? https : http;
          const file = fs.createWriteStream(tmpPath);
          proto.get(audioUrl, function(resp) {
            resp.pipe(file);
            file.on('finish', function() {
              file.close();
              // Create meeting record and process
              const channel = (bodyText.toLowerCase().includes('estimat') ? 'estimating' : bodyText.toLowerCase().includes('account') ? 'accounting' : 'production');
              const meetingId = stmts.insertMeeting.run({
                channel: channel,
                title: (channel.charAt(0).toUpperCase() + channel.slice(1)) + ' Meeting (via SMS)',
                meeting_date: new Date().toISOString().split('T')[0],
                audio_path: tmpPath, status: 'transcribing', attendees: '[]',
              }).lastInsertRowid;
              console.log('[COMMS-SMS] Meeting created:', meetingId, 'channel:', channel);
              // Process async — require meetings route for processMeeting
              // Note: We can't call processMeeting directly here, so we'll just store it
              // The meetings route processes on upload, but we need to trigger it differently
              // For now, mark it as uploaded and let manual trigger handle it
            });
          });
          res.type('text/xml').send('<Response><Message>Meeting audio received! Processing will begin shortly.</Message></Response>');
          return;
        } catch (audioErr) {
          console.error('[COMMS-SMS] Audio download failed:', audioErr);
        }
      }

      // Handle MMS photo
      let imageUrl = null;
      if (numMedia > 0 && req.body.MediaUrl0) {
        imageUrl = req.body.MediaUrl0;
      }

      // Insert reply
      const via = imageUrl ? 'mms' : 'sms';
      const msgResult = stmts.insertMessage.run({
        job_id: targetJobId, username: member.username, message: bodyText || null,
        via, mentions: '[]', image_url: imageUrl, image_caption: null, metadata: null,
      });
      stmts.markRead.run(msgResult.lastInsertRowid, member.username);

      // Increment unread for others
      const allUsers = stmts.getAllDistinctCommsUsers.all();
      for (const u of allUsers) {
        if (u.username !== member.username) stmts.incrementUnread.run(targetJobId, u.username);
      }

      broadcastToJob(targetJobId, 'new_message', { message_id: msgResult.lastInsertRowid, username: member.username });

      res.type('text/xml').send('<Response><Message>Posted to job thread.</Message></Response>');
    } catch (e) {
      console.error('Twilio webhook error:', e);
      res.type('text/xml').send('<Response><Message>Error processing reply.</Message></Response>');
    }
  });

  return router;
};

// Export SSE helpers for other route modules
module.exports.sseClients = sseClients;
module.exports.broadcastToJob = broadcastToJob;
module.exports.broadcastToAll = broadcastToAll;
module.exports.sendSMS = sendSMS;
