# JRE Production Board — Feature Blueprints

## Blueprint 1: Bids Comms (Chat Thread per Bid)

### Overview
Add a full chat thread to each bid — same chat bubbles as job Comms, colored by estimator. @mention estimators, SSE real-time. Messages carry over to the job thread when bid is promoted to Win.

### Database
Add `bid_event_id TEXT` column to `job_messages` table so the same messaging infrastructure handles both jobs and bids.

### Endpoints
- `GET /api/bids/:eventId/messages` — Load bid thread
- `POST /api/bids/:eventId/messages` — Post to bid thread
- SSE broadcasts include bid messages

### Frontend
- Add Comms panel inside bid edit drawer (below the edit fields)
- Same chat bubble UI as job Comms — estimator colors instead of division colors
- @mention autocomplete against team_phones
- When bid is promoted to job, copy bid messages to the new job's thread

### Color Change
Bids color-coded by estimator only. Division shown as text badge but not the primary color.

---

## Blueprint 2: CEO Portal Dashboard

### Overview
Single admin-only view showing company health at a glance — aggregate metrics from Plexxis, local SQLite, and Fishbowl.

### Section 1: Financial Big Numbers (glowing cards)
- **Total Active Contract Value** — Sum all active job contract values
- **Total AR Outstanding** — Unpaid invoices from Plexxis AR
- **Active Backlog** — Pending + active contract values combined
- **Monthly Revenue** — Billing cycle totals from billing_items

### Section 2: Bid Pipeline Stats
- **Bids Won This Month** — Count + total estimated value
- **Bids Pending** — Count + estimated value
- **Win Rate %** — Won / (Won + Lost) for last 90 days
- **Avg Bid Size** — Mean estimated_amount for recent bids

### Section 3: Operations Pulse
- **Material Pipeline** — Count of jobs at each stage (submittals → ordered → received)
- **Billing Queue** — Pending billing requests count
- **Overdue Jobs** — Past end_date, not demobilized
- **Upcoming Mobilizations** — Jobs starting within 14 days
- **Fleet Grade** — Average grade across active jobs

### Section 4: AR/AP Aging Detail
- **AR Aging Buckets** — Current, 30-day, 60-day, 90-day+ totals from Plexxis
- **AP Aging Buckets** — Same structure for payables
- **Margin Trend** — Average margin % from last 3 billing cycles
- **Change Order Exposure** — Pending COs not yet pushed to Plexxis

### Data Sources
- Plexxis: AR invoices, AP bills, contracts, BVA, progress billing
- SQLite: jobs, billing_cycles, billing_items, billing_requests, bids, change_orders, grades
- Fishbowl: inventory levels (if relevant)

### Caching Strategy
- Cache Plexxis aggregate data for 15 minutes (avoid hammering API)
- Local SQLite queries are instant — no caching needed
- Show loading states for Plexxis data, instant for local data

### Files
- `routes/ceo-dashboard.js` — New route with aggregate endpoints
- `public/index.html` — CEODashboard component in admin-only nav
- `server.js` — Mount route
- `db.js` — Any new prepared statements needed

### Access Control
- Only `user.role === 'admin'` sees the CEO Portal nav item
- All endpoints require admin role
