# JRE Comms Hub + Email Intelligence — Setup & Continuation Prompt

Paste this into a new Claude session to configure third-party services and continue development.

---

## What Was Built

The **Comms Hub** and **Email Intelligence** system was added to the JRE Production Board in commit `4ca65f0`. It adds unified job-level messaging, SMS/MMS via Twilio, AI meeting recaps, and inbound email intelligence.

### New Files
| File | Lines | Purpose |
|------|-------|---------|
| `routes/comms.js` | 319 | SSE real-time messaging, SMS/MMS via Twilio, photo uploads, read receipts, unread badge counts, team phone directory |
| `routes/meetings.js` | 252 | Audio upload, OpenAI Whisper transcription (with chunking for large files), Claude AI recap generation for 3 meeting channels (production/estimating/accounting) |
| `routes/email-intel.js` | 220 | Mailgun inbound email webhook, Procore event webhook, AI email summarization + job matching, email-to-thread posting |

### Modified Files
| File | Changes |
|------|---------|
| `db.js` | +194 lines — 9 new tables: `team_phones`, `job_messages`, `message_reads`, `sms_context`, `unread_counts`, `meetings`, `meeting_recaps`, `inbound_emails` + prepared statements |
| `server.js` | +7 lines — Mounts comms, meetings, email-intel routes with shared SSE broadcasting |
| `public/index.html` | +299 lines — "Comms" tab in job drawer, SSE connection, unread badges on job cards, chat thread UI, meeting recap viewer, email intel cards |
| `package.json` | +2 deps — `twilio`, `openai` |

### New SQLite Tables
```
team_phones          — Team SMS directory (username, phone E.164, sms_enabled)
job_messages         — Job thread messages (via: board|sms|mms|system|email-intel)
message_reads        — Read receipts (message_id + username)
sms_context          — SMS reply routing for multi-job disambiguation
unread_counts        — Denormalized badge counts per job per user
meetings             — Meeting records (channel, audio_path, transcript, status)
meeting_recaps       — Per-job AI-generated recap sections
inbound_emails       — Raw email storage + AI analysis results
```

### API Endpoints Added
```
SSE:     GET  /api/sse/messages              — Real-time event stream
Thread:  GET  /api/jobs/:jobId/messages       — Load job thread
         POST /api/jobs/:jobId/messages       — Send message (triggers SMS on @mention)
Read:    POST /api/messages/:messageId/read   — Mark as read
Badges:  GET  /api/unread-counts              — All unread counts for board
Team:    GET  /api/team-phones                — Team phone directory
         POST /api/team-phones                — Add/update member (admin)
Photos:  POST /api/photos/upload              — Upload photo (10MB max)
SMS:     POST /api/twilio/webhook             — Inbound SMS/MMS from Twilio
Meet:    POST /api/meetings/upload            — Upload meeting audio (200MB max)
         GET  /api/meetings                   — List all meetings
         GET  /api/meetings/:id/recaps        — Recaps for a meeting
         GET  /api/jobs/:jobId/recaps         — Recaps for a job
Email:   POST /api/email/inbound              — Mailgun inbound webhook
         POST /api/procore/webhook            — Procore event webhook
         GET  /api/emails                     — List processed emails
         GET  /api/jobs/:jobId/emails         — Emails matched to a job
         POST /api/emails/:emailId/assign     — Manually assign email to job
```

---

## Third-Party Account Setup — Step by Step

### Service 1: Twilio (SMS/MMS Messaging)

**What it does:** Lets the board send SMS notifications when someone @mentions a team member, and receives inbound SMS/MMS replies that get posted back to the job thread.

#### Step 1: Create a Twilio Account
1. Go to **https://www.twilio.com/try-twilio**
2. Sign up with your email (or Google/GitHub SSO)
3. Verify your email and phone number
4. You'll land on the Twilio Console dashboard

#### Step 2: Get Your Credentials
1. From the Console dashboard, find your **Account SID** and **Auth Token**
   - Account SID looks like: `ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx`
   - Auth Token looks like: `xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx`
2. Copy both — you'll add these to Render environment variables

#### Step 3: Buy a Phone Number
1. In the Twilio Console, go to **Phone Numbers → Manage → Buy a number**
2. Search for a number with **SMS** and **MMS** capabilities
3. Choose a local number (US) — costs ~$1.15/month
4. Buy the number (Twilio trial gives you $15.50 credit)
5. Copy the number in E.164 format: `+1XXXXXXXXXX`

#### Step 4: Configure the Inbound Webhook
1. Go to **Phone Numbers → Manage → Active numbers**
2. Click your new number
3. Under **Messaging → A MESSAGE COMES IN**:
   - Set to: **Webhook**
   - URL: `https://YOUR-RENDER-APP.onrender.com/api/twilio/webhook`
   - Method: **HTTP POST**
4. Click **Save configuration**

#### Step 5: Upgrade from Trial (When Ready)
- Trial accounts can only send to verified numbers (your phone)
- To send to your whole team: **Billing → Upgrade** in Twilio Console
- SMS costs: ~$0.0079/message sent, ~$0.0075/message received
- Estimated cost for a 10-person team: $5-15/month

#### Twilio Env Vars for Render:
```
TWILIO_ACCOUNT_SID=ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
TWILIO_AUTH_TOKEN=xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
TWILIO_PHONE_NUMBER=+1XXXXXXXXXX
```

---

### Service 2: OpenAI (Meeting Transcription via Whisper)

**What it does:** Transcribes uploaded meeting audio files using OpenAI's Whisper model, then Claude AI generates per-job recap summaries from the transcript.

#### Step 1: Create an OpenAI Account
1. Go to **https://platform.openai.com/signup**
2. Sign up with email, Google, Microsoft, or Apple
3. Verify your email

#### Step 2: Add Billing
1. Go to **https://platform.openai.com/settings/organization/billing/overview**
2. Click **Add payment method**
3. Add a credit card
4. Set a monthly spending limit (recommended: **$20-50/month** to start)
   - Whisper costs: $0.006/minute of audio
   - A 2-hour meeting = ~$0.72
   - Typical month (4 weekly meetings): ~$3-5

#### Step 3: Create an API Key
1. Go to **https://platform.openai.com/api-keys**
2. Click **Create new secret key**
3. Name it: `JRE Production Board - Whisper`
4. Copy the key immediately (it won't be shown again)
   - Looks like: `sk-proj-xxxxxxxxxxxxxxxxxxxxxxxxxxxx`

#### Step 4: (Optional) Set Up Organization
1. Go to **Settings → Organization**
2. This is useful if multiple people will manage the API

#### OpenAI Env Var for Render:
```
OPENAI_API_KEY=sk-proj-xxxxxxxxxxxxxxxxxxxxxxxxxxxx
```

#### Audio Requirements:
- **Max upload**: 200 MB (the app auto-chunks files >24MB using ffmpeg)
- **Supported formats**: WebM (from browser recording), MP3
- **ffmpeg**: Must be available on your Render server
  - Render's default Node.js environment includes ffmpeg
  - If not, add a build command: `apt-get install -y ffmpeg`

---

### Service 3: Mailgun (Inbound Email Intelligence)

**What it does:** Forwards emails to your app for AI analysis. When someone forwards a GC meeting minutes email or schedule update, the AI matches it to the right job and posts a summary to that job's Comms thread.

#### Step 1: Create a Mailgun Account
1. Go to **https://signup.mailgun.com/new/signup**
2. Sign up with email
3. Verify your email
4. You'll need to add a credit card (free tier: 1,000 emails/month for 3 months, then $0.80/1,000)

#### Step 2: Add Your Domain (or Use Sandbox)
**Option A — Custom domain (recommended for production):**
1. Go to **Sending → Domains → Add New Domain**
2. Add a subdomain like `mg.jamesriverexteriors.com`
3. Follow the DNS verification steps:
   - Add the TXT records to your domain's DNS
   - Add the MX records for inbound email
   - Wait for verification (can take up to 48 hours)

**Option B — Sandbox domain (for testing):**
1. Mailgun provides a sandbox domain automatically
2. Only works with verified recipient emails (up to 5)
3. Good for testing, not for production

#### Step 3: Set Up Inbound Email Routing
1. Go to **Receiving → Routes → Create Route**
2. Configure the route:
   - **Expression Type**: Match Recipient
   - **Recipient**: `updates@mg.jamesriverexteriors.com` (or your chosen address)
   - **Actions**:
     - Check **Forward**
     - URL: `https://YOUR-RENDER-APP.onrender.com/api/email/inbound`
   - **Priority**: 0
3. Click **Create Route**

#### Step 4: How Your Team Uses It
- Team members forward GC emails to: `updates@mg.jamesriverexteriors.com`
- The AI processes the email, matches it to a job, and posts a summary to the job's Comms thread
- Unmatched emails go to an "Email Intelligence" inbox for manual assignment

#### Mailgun Env Vars for Render (Optional):
```
MAILGUN_DOMAIN=mg.jamesriverexteriors.com
```
> Note: The current implementation doesn't require Mailgun API keys for inbound — it's purely webhook-based. The API key is only needed if you want to send outbound email from the app later.

---

### Service 4: Procore (Construction Project Webhooks)

**What it does:** Receives real-time notifications from Procore when submittals are updated, RFIs are filed, or change orders change — the AI summarizes these and posts to the relevant job thread.

#### Step 1: Access Procore Developer Portal
1. Go to **https://developers.procore.com**
2. Sign in with your Procore company credentials
3. If you don't have developer access, ask your Procore admin to grant it

#### Step 2: Create an App (for Webhooks)
1. Go to **App Management → Create App**
2. App Name: `JRE Production Board`
3. Description: `Real-time project event notifications`
4. Set the app type to **Data Connection** or **Service Account**

#### Step 3: Configure Webhooks
1. In your app settings, go to **Webhooks**
2. Add a webhook:
   - **Delivery URL**: `https://YOUR-RENDER-APP.onrender.com/api/procore/webhook`
   - **Events to subscribe**:
     - `submittals.update`
     - `submittals.create`
     - `rfis.create`
     - `rfis.update`
     - `change_orders.create`
     - `change_orders.update`
3. Save the webhook configuration

#### Step 4: Install the App on Your Company
1. In Procore, go to **Company Admin → App Management**
2. Find your app and install it
3. Grant it access to the relevant projects

#### Procore Env Vars for Render (Optional):
```
PROCORE_WEBHOOK_SECRET=your-webhook-signing-secret
```
> Note: The current implementation accepts all POST requests to `/api/procore/webhook`. For production, add webhook signature verification.

---

## Complete Environment Variable Checklist

Add these to your **Render Dashboard → Your Service → Environment**:

### Already Configured (Should Exist)
```
ANTHROPIC_API_KEY=sk-ant-xxxxx        # Claude AI — used for meeting recaps + email intel
JWT_SECRET=your-secret-here            # Auth tokens
SEED_PASSWORD=your-admin-password      # Initial admin account
DB_PATH=/opt/render/data/production.db # SQLite database path
```

### New — Required for Comms Hub
```
TWILIO_ACCOUNT_SID=ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
TWILIO_AUTH_TOKEN=xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
TWILIO_PHONE_NUMBER=+1XXXXXXXXXX
OPENAI_API_KEY=sk-proj-xxxxxxxxxxxxxxxxxxxxxxxxxxxx
```

### New — Optional (Email Intelligence)
```
MAILGUN_DOMAIN=mg.jamesriverexteriors.com
PROCORE_WEBHOOK_SECRET=your-webhook-signing-secret
```

### Graceful Degradation
The app works without any of these services configured:
- **No Twilio vars** → @mention SMS silently skipped, inbound SMS webhook returns 200 but does nothing
- **No OpenAI key** → Meeting upload endpoint returns error "OPENAI_API_KEY not configured"
- **No Mailgun** → Email inbound webhook still accepts POSTs, AI processing uses Anthropic (already configured)
- **No Procore** → Procore webhook still accepts POSTs, no events arrive

---

## Webhook URLs Summary

Once your Render app is deployed, these are the URLs to configure in each service:

| Service | Webhook URL | Method | Format |
|---------|-------------|--------|--------|
| Twilio | `https://YOUR-APP.onrender.com/api/twilio/webhook` | POST | Form-encoded |
| Mailgun | `https://YOUR-APP.onrender.com/api/email/inbound` | POST | Form-encoded |
| Procore | `https://YOUR-APP.onrender.com/api/procore/webhook` | POST | JSON |

Replace `YOUR-APP` with your actual Render service name.

---

## Estimated Monthly Costs

| Service | Free Tier | Typical Usage | Monthly Cost |
|---------|-----------|---------------|-------------|
| Twilio | $15.50 trial credit | 200 SMS/month + 1 phone number | ~$3-5 |
| OpenAI | None (pay-as-you-go) | 4 meetings × 2 hours | ~$5 |
| Mailgun | 1,000 emails/month × 3 months | 50-100 forwarded emails | Free → $0.80/1K |
| Procore | Included with Procore subscription | Webhook events | $0 |
| **Total** | | | **~$8-10/month** |

---

## Post-Setup Verification Checklist

After configuring all services, test each one:

### Twilio SMS
- [ ] Add a team member's phone: `POST /api/team-phones` with `{ "username": "brent", "phone": "+1XXXXXXXXXX", "sms_enabled": true }`
- [ ] Send a message with @mention: Post `"@brent check the scaffold delivery"` in a job's Comms thread
- [ ] Verify SMS received on Brent's phone
- [ ] Reply to the SMS — verify it appears in the job thread

### Meeting Recaps
- [ ] Navigate to a job's Comms tab → Meeting Recaps sub-tab
- [ ] Upload a test audio file (MP3 or WebM, under 25MB)
- [ ] Watch the processing status: uploading → transcribing → processing → complete
- [ ] Verify recap cards appear with job-matched summaries

### Email Intelligence
- [ ] Forward a GC meeting minutes email to `updates@mg.jamesriverexteriors.com`
- [ ] Check the Email Intelligence inbox: `GET /api/emails`
- [ ] Verify the AI matched it to the correct job
- [ ] Check the job's Comms thread for the email intel card

### Procore Webhooks
- [ ] Create or update a submittal in Procore
- [ ] Check `GET /api/emails` for the Procore event
- [ ] Verify it posted to the matched job's thread

---

## Build Instructions for Future Claude Sessions

Paste this context block into a new Claude Code session to continue development:

```
I'm working on the JRE Production Board at /home/user/JRE-Production-Board.

The Comms Hub + Email Intelligence was built in commit 4ca65f0. Key files:
- routes/comms.js (319 lines) — SSE, messaging, SMS, photos, read receipts
- routes/meetings.js (252 lines) — Whisper transcription + Claude recaps
- routes/email-intel.js (220 lines) — Mailgun + Procore webhooks + AI processing
- db.js — 9 new tables (team_phones, job_messages, message_reads, sms_context, unread_counts, meetings, meeting_recaps, inbound_emails)
- public/index.html — Comms tab in job drawer, SSE connection, unread badges, thread UI

Key architecture decisions:
- SSE broadcasting: comms.js exports broadcastToJob() and broadcastToAll() — meetings.js and email-intel.js import these
- Messages have a `via` field: board, sms, mms, system, email-intel
- Twilio gracefully no-ops when env vars not set
- Meeting recaps use 3 channel-specific prompts: production, estimating, accounting
- Email intel uses Claude to match emails to jobs by job number, name, and context

Priority work items:
1. Add Twilio webhook signature verification (security)
2. Add Procore webhook signature verification (security)
3. Add notification preferences per user (UI in settings)
4. Add message search across all job threads
5. Add email attachment processing (PDFs, images)
6. Add meeting recap editing/approval workflow
7. Mobile-optimize the Comms thread UI
```
