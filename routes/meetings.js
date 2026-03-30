const express = require('express');
const router = express.Router();
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { execSync } = require('child_process');

const audioDir = path.join(__dirname, '..', 'data', 'audio');
if (!fs.existsSync(audioDir)) fs.mkdirSync(audioDir, { recursive: true });
const audioUpload = multer({ dest: audioDir, limits: { fileSize: 200 * 1024 * 1024 } });

// Channel-specific AI prompts for recap generation
const CHANNEL_PROMPTS = {
  production: {
    context: `This is a Tuesday production meeting at James River Exteriors, a specialty exterior subcontractor in Richmond, VA. They discuss active construction jobs — field status, material deliveries, schedule, crew assignments, and issues.`,
    sections: `For each job, provide:
      - "status_update": Current field/schedule status discussed
      - "key_decisions": Decisions made or direction given
      - "issues_risks": Problems raised, risks flagged (null if none)
      - "owner_direction": Direct quotes or paraphrased direction from Brian (null if none)`
  },
  estimating: {
    context: `This is a Wednesday estimating meeting at James River Exteriors. They discuss active bids, pricing strategy, scope reviews, takeoff quantities, and bid/no-bid decisions.`,
    sections: `For each job/bid, provide:
      - "bid_status": Current status of the estimate/bid
      - "scope_notes": Scope details, inclusions/exclusions discussed
      - "pricing_discussion": Pricing strategy, value engineering, margins discussed
      - "competitor_intel": Any competitor info mentioned (null if none)`
  },
  accounting: {
    context: `This is a Thursday accounting meeting at James River Exteriors. They discuss AR aging, AP processing, cash flow, collections, billing issues, and vendor payment terms.`,
    sections: `For each job, provide:
      - "ar_status": Receivables status, billing submitted, payments received
      - "ap_issues": Payables issues, vendor invoices, disputes
      - "cash_flow_notes": Cash position, timing of payments in/out
      - "collection_actions": Collections direction, follow-up needed (null if none)`
  },
  pm_checkin: {
    context: `This is a 1-on-1 PM check-in at James River Exteriors. The PM is giving Brian a quick 10-minute update on their active jobs — field status, blockers, material needs, schedule confidence, and anything they need a decision on.`,
    sections: `For each job discussed, provide:
      - "field_status": What the PM said is happening on site right now
      - "blockers": Anything holding up progress (null if none)
      - "material_needs": Orders pending, deliveries expected, material issues (null if none)
      - "schedule_outlook": Timeline confidence, upcoming milestones, completion outlook
      - "asks_of_brian": Anything they need a decision or action on from Brian (null if none)`
  }
};

module.exports = function ({ db, stmts, requireAuth, broadcastToAll, broadcastToJob }) {

  // ── TRANSCRIPTION ──
  async function transcribeAudio(filePath) {
    const OpenAI = require('openai');
    const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
    const fileSize = fs.statSync(filePath).size;

    // Whisper limit is 25MB — chunk if needed
    if (fileSize > 24 * 1024 * 1024) {
      return await transcribeChunked(openai, filePath);
    }

    const result = await openai.audio.transcriptions.create({
      file: fs.createReadStream(filePath),
      model: 'whisper-1',
      response_format: 'verbose_json',
      timestamp_granularities: ['segment'],
    });
    return { text: result.text, duration: result.duration || 0 };
  }

  async function transcribeChunked(openai, filePath) {
    const chunkDir = `/tmp/chunks-${Date.now()}`;
    fs.mkdirSync(chunkDir, { recursive: true });

    try {
      execSync(`ffmpeg -i "${filePath}" -f segment -segment_time 600 -c copy "${chunkDir}/chunk_%03d.webm"`, { stdio: 'pipe' });
    } catch (e) {
      // Fallback: try with re-encoding
      execSync(`ffmpeg -i "${filePath}" -f segment -segment_time 600 -ar 16000 -ac 1 "${chunkDir}/chunk_%03d.mp3"`, { stdio: 'pipe' });
    }

    const chunks = fs.readdirSync(chunkDir).sort();
    let fullText = '';
    let totalDuration = 0;

    for (const chunk of chunks) {
      const result = await openai.audio.transcriptions.create({
        file: fs.createReadStream(path.join(chunkDir, chunk)),
        model: 'whisper-1',
        response_format: 'verbose_json',
      });
      fullText += ' ' + result.text;
      totalDuration += result.duration || 0;
    }

    fs.rmSync(chunkDir, { recursive: true, force: true });
    return { text: fullText.trim(), duration: totalDuration };
  }

  // ── AI RECAP GENERATION ──
  async function generateJobRecaps(transcript, activeJobs, channel) {
    const Anthropic = require('@anthropic-ai/sdk');
    const anthropic = new Anthropic();
    const prompt = CHANNEL_PROMPTS[channel] || CHANNEL_PROMPTS.production;
    const jobList = activeJobs.map(j => `${j.job_number || 'N/A'} | ${j.name} | ${j.division} | PM: ${j.pm}`).join('\n');

    const response = await anthropic.messages.create({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 8000,
      messages: [{
        role: 'user',
        content: `You are an assistant for James River Exteriors, a specialty exterior subcontractor.

${prompt.context}

Here is the meeting transcript:

<transcript>
${transcript}
</transcript>

Active jobs on their board:

<jobs>
${jobList}
</jobs>

For EACH job that was actually discussed in the meeting, generate a structured recap.
Only include jobs that were genuinely discussed — do not fabricate content.

Return a JSON array where each element has:
{
  "job_number": "string",
  "job_name": "string",
  "time_range": "approximate timestamp range",
  "speakers": ["names of people who spoke about this job"],
  "confidence": 0.0 to 1.0,
  "sections": {
    ${prompt.sections}
  }
}

Return ONLY the JSON array. No markdown, no code fences.`
      }],
    });

    const text = response.content[0].text;
    const jsonMatch = text.match(/\[[\s\S]*\]/);
    if (!jsonMatch) return [];
    return JSON.parse(jsonMatch[0]);
  }

  // ── ASYNC PIPELINE ──
  async function processMeeting(meetingId) {
    const meeting = stmts.getMeetingById.get(meetingId);
    if (!meeting) throw new Error(`Meeting ${meetingId} not found`);

    // Step 1: Transcribe
    if (broadcastToAll) broadcastToAll('meeting_status', { meeting_id: meetingId, step: 'transcribing' });
    stmts.updateMeetingStatus.run('transcribing', meetingId);

    const transcript = await transcribeAudio(meeting.audio_path);
    stmts.updateMeetingTranscript.run(transcript.text, Math.ceil(transcript.duration), meetingId);

    // Step 2: Get active jobs
    if (broadcastToAll) broadcastToAll('meeting_status', { meeting_id: meetingId, step: 'processing' });
    stmts.updateMeetingStatus.run('processing', meetingId);
    const activeJobs = db.prepare("SELECT id, job_number, name, division, pm FROM jobs WHERE status IN ('active','pending')").all();

    // Step 3: AI recap generation
    if (broadcastToAll) broadcastToAll('meeting_status', { meeting_id: meetingId, step: 'generating' });
    const recaps = await generateJobRecaps(transcript.text, activeJobs, meeting.channel);

    // Step 4: Store recaps
    for (const recap of recaps) {
      const job = activeJobs.find(j => j.job_number === recap.job_number);
      if (!job) continue;

      const sections = recap.sections || {};
      // For PM check-ins, map channel-specific fields to generic columns as fallback
      const statusUpdate = sections.status_update || sections.field_status || null;
      const issuesRisks = sections.issues_risks || sections.blockers || null;
      const ownerDirection = sections.owner_direction || sections.asks_of_brian || null;
      const keyDecisions = sections.key_decisions || sections.schedule_outlook || null;
      stmts.insertRecap.run({
        meeting_id: meetingId, job_id: job.id, job_number: recap.job_number,
        speakers: JSON.stringify(recap.speakers || []), time_range: recap.time_range || null,
        status_update: statusUpdate,
        key_decisions: keyDecisions,
        issues_risks: issuesRisks,
        owner_direction: ownerDirection,
        custom_sections: JSON.stringify(sections),
        confidence: recap.confidence || 0.95,
      });

      // Post recap notification to job thread
      if (broadcastToJob) {
        const summaryParts = [];
        if (sections.status_update) summaryParts.push(sections.status_update);
        if (sections.key_decisions) summaryParts.push('Decisions: ' + sections.key_decisions);
        const summaryText = summaryParts.join(' | ') || 'Meeting recap available';

        stmts.insertMessage.run({
          job_id: job.id, username: 'system',
          message: `Meeting Recap (${meeting.channel}): ${summaryText}`,
          via: 'system', mentions: '[]', image_url: null, image_caption: null,
          metadata: JSON.stringify({ meeting_id: meetingId, recap_type: meeting.channel }),
        });
        broadcastToJob(job.id, 'new_message', { meeting_recap: true });
      }
    }

    // Step 5: Delete audio file to save disk space (transcript is preserved in DB)
    try {
      if (meeting.audio_path && fs.existsSync(meeting.audio_path)) {
        fs.unlinkSync(meeting.audio_path);
        console.log('[MEETINGS] Deleted audio file:', meeting.audio_path);
      }
    } catch (delErr) { console.warn('[MEETINGS] Failed to delete audio:', delErr.message); }

    // Step 6: Mark complete
    stmts.updateMeetingComplete.run('complete', recaps.length, meetingId);
    if (broadcastToAll) broadcastToAll('meeting_status', { meeting_id: meetingId, step: 'complete', jobs_found: recaps.length });
  }

  // ── ENDPOINTS ──

  // Upload + process meeting
  router.post('/api/meetings/upload', requireAuth, audioUpload.single('audio'), async (req, res) => {
    try {
      const { channel, title, date } = req.body;
      if (!req.file) return res.status(400).json({ error: 'Audio file required' });

      // Multer saves without extension — Whisper needs it to detect format
      const ext = path.extname(req.file.originalname || '').toLowerCase() || '.m4a';
      const properPath = req.file.path + ext;
      fs.renameSync(req.file.path, properPath);
      console.log('[MEETINGS] Upload received:', req.file.originalname, '→', properPath, 'size:', req.file.size);

      const meetingId = stmts.insertMeeting.run({
        channel: channel || 'production',
        title: title || `${(channel || 'Production').charAt(0).toUpperCase() + (channel || 'production').slice(1)} Meeting`,
        meeting_date: date || new Date().toISOString().split('T')[0],
        audio_path: properPath,
        status: 'transcribing',
        attendees: '[]',
      }).lastInsertRowid;

      // Async — don't block
      processMeeting(meetingId).catch(err => {
        console.error('Meeting processing failed:', err);
        stmts.updateMeetingStatus.run('error', meetingId);
      });

      res.json({ success: true, meeting_id: meetingId });
    } catch (e) {
      console.error('Meeting upload error:', e);
      res.status(500).json({ error: 'Failed to upload meeting' });
    }
  });

  // List meetings
  router.get('/api/meetings', requireAuth, (req, res) => {
    res.json({ meetings: stmts.getMeetings.all() });
  });

  // Get meeting details with recaps
  router.get('/api/meetings/:id/recaps', requireAuth, (req, res) => {
    const recaps = stmts.getRecapsByMeeting.all(parseInt(req.params.id));
    res.json({ recaps });
  });

  // Get all recaps for a job
  router.get('/api/jobs/:jobId/recaps', requireAuth, (req, res) => {
    const recaps = stmts.getRecapsByJob.all(parseInt(req.params.jobId));
    res.json({ recaps });
  });

  // ── Rename meeting ──
  router.put('/api/meetings/:id', requireAuth, (req, res) => {
    try {
      const id = parseInt(req.params.id);
      const { title } = req.body;
      if (!title) return res.status(400).json({ error: 'Title required' });
      db.prepare('UPDATE meetings SET title = ? WHERE id = ?').run(title, id);
      res.json({ success: true, id: id, title: title });
    } catch (e) {
      res.status(500).json({ error: 'Failed to rename meeting' });
    }
  });

  // ── Delete transcript (cleanup after processing) ──
  router.delete('/api/meetings/:id/transcript', requireAuth, (req, res) => {
    try {
      if (!['admin', 'office'].includes(req.user.role)) return res.status(403).json({ error: 'Admin access required' });
      const id = parseInt(req.params.id);
      const meeting = db.prepare('SELECT id, transcript FROM meetings WHERE id = ?').get(id);
      if (!meeting) return res.status(404).json({ error: 'Meeting not found' });
      db.prepare('UPDATE meetings SET transcript = NULL WHERE id = ?').run(id);
      console.log('[MEETINGS] Transcript deleted for meeting #' + id + ' by ' + req.user.username);
      res.json({ deleted: true, id: id });
    } catch (e) {
      res.status(500).json({ error: 'Failed to delete transcript' });
    }
  });

  return router;
};
