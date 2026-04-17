# JRE Field Portal v2 — Planning Spec

**Author:** Brian + Claude
**Status:** Planning / pre-code
**Predecessor:** Field Portal v1 (FieldPortal component in public/index.html, tm-tickets.js, material-photos.js)
**Successor to:** Jesse's standalone field billing entry concept

---

## 1. Purpose

Field Portal v1 today does two things for one person (Chris Bankston): T&M ticket entry and material photos. Meanwhile, the rest of the field — PMs' crews, site supers, masons, EIFS/stucco guys — has no mobile surface at all.

Field Portal v2 expands the Field surface into the **daily home screen for every superintendent and tradesperson at JRE**. Three strategic goals:

1. **Production Log → billing accuracy.** Field-sourced unit counts per SOV line become the authoritative completion signal, replacing inference from cost ratios in the billing engine.
2. **Material Request → faster procurement.** Any field person can request material from the catalog; PM approves; it flows into the existing Sky command center ordering queue.
3. **Safety module → Gilbane/Hourigan scorecard.** Daily PTPs, toolbox talks, inspections, incidents, certifications, SDS library, and a public-facing safety scorecard page that turns "above and beyond safety" from a claim into a dashboard.

The bar: everything runs on the iPhone/iPad each person already carries. No paper backup required to be defensible.

---

## 2. Architecture Decisions

- **Same single-file React frontend.** New tabs and subviews inside the existing `FieldPortal` component tree in `public/index.html`. No separate SPA.
- **New route modules under `/routes/`.** One module per domain (production-log, material-request, safety-ptp, safety-toolbox, safety-inspection, safety-incident, safety-equipment, safety-cert, safety-sds, safety-scorecard, field-assignments). Mounted in `server.js` after existing Phase E/F routes.
- **DB changes as forward-only migrations in `db.js`.** Follow the existing `CREATE TABLE IF NOT EXISTS` pattern. Add new prepared statements to `stmts`.
- **Photo uploads reuse the `material-photos.js` pattern.** Base64 in SQLite, served via `/image` endpoint, size-capped.
- **Approval routing reuses the `tm-tickets.js` pattern.** Create/edit restricted to job-assigned users; approval restricted to PM/admin; non-blocking side effects (Plexxis push, email, broadcast).
- **No optional chaining in deep JSX onClick.** Ternaries only. Standing rule per CLAUDE.md.
- **All new routes mounted before `app.get('*')` catch-all.** Standing rule.
- **Offline tolerance via optimistic UI + localStorage retry queue.** Pure PWA/service worker is v1.1 territory.

---

## 3. Role Model

### Current state
- Roles: `admin`, `pm`, `office`, `field`
- `field` users see only T&M jobs where they are `site_super` (tm-tickets.js `getFieldTMJobs`)

### v2 additions
- New column on `users`: `field_role TEXT DEFAULT NULL` — values `'super'` or `'crew'` (only meaningful when base `role = 'field'`)
- New table: `field_assignments` (user_id, job_id, role_on_job, active, assigned_by, assigned_at)
- Visibility: `field` users see every active job where they have an active row in `field_assignments`, in addition to the existing T&M site_super match
- Capability matrix:

| Action                          | field:crew | field:super | pm | admin |
|---------------------------------|-----------|-------------|-----|-------|
| View assigned jobs              | ✓         | ✓           | ✓   | ✓     |
| Log production units (draft)    |           | ✓           | ✓   | ✓     |
| Submit production entry         |           | ✓           | ✓   | ✓     |
| Approve production entry        |           |             | ✓   | ✓     |
| Submit material request         | ✓         | ✓           | ✓   | ✓     |
| Approve material request        |           |             | ✓   | ✓     |
| Create/close daily PTP          |           | ✓           | ✓   | ✓     |
| Sign PTP                        | ✓         | ✓           | ✓   | ✓     |
| Ack toolbox talk                | ✓         | ✓           | ✓   | ✓     |
| Run safety inspection           |           | ✓           | ✓   | ✓     |
| Report incident/near-miss       | ✓         | ✓           | ✓   | ✓     |
| Log equipment inspection        | ✓         | ✓           | ✓   | ✓     |
| View SDS / my certs             | ✓         | ✓           | ✓   | ✓     |
| Manage cert library (all users) |           |             |     | ✓     |
| Designate competent person      |           | ✓*          | ✓   | ✓     |
| View safety scorecard           |           | ✓           | ✓   | ✓     |

\* Site supers can designate CPs on their own jobs; PMs and admin on any.

---

## 4. Tab Architecture

Six-tab mobile layout (bottom nav on phone, top tabs on iPad):

| Tab             | Purpose                                   | Status     |
|-----------------|-------------------------------------------|------------|
| **My Jobs**     | Landing page — assigned jobs + today's agenda | NEW     |
| **Production**  | Unit count + man hours per SOV line       | NEW        |
| **Materials**   | Catalog pick + quantity + vendor pref     | NEW        |
| **Safety**      | Subtab nav: PTP, Toolbox, Inspect, Incident, Equipment, Certs, SDS | NEW |
| **T&M**         | Existing field ticket entry (Bankston)    | KEEP as-is |
| **Photos**      | Existing material photo upload            | KEEP as-is |

**My Jobs landing page** is the single most important v2 view. It's what the field person sees every morning when they open the app. It answers: *What am I doing today and what's hanging over my head?*

Contents:
- Assigned jobs list (3–8 cards typically), each showing: job number, name, PM, today's status flags (PTP not signed, toolbox not ack'd, open incident, expired equipment tag)
- "Today's agenda" strip: 3–5 item rows of the form "PTP needs signing on Chipotle Yorktown" with one-tap action
- Quick-action row: Start PTP / Log Units / Request Materials / Report Incident
- Cert expiration warning banner if any user cert expires in <60 days

---

## 5. Database Schema

All new tables. All migrations forward-only with `CREATE TABLE IF NOT EXISTS`.

### 5.1 Field Assignments

```sql
CREATE TABLE IF NOT EXISTS field_assignments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  job_id INTEGER NOT NULL,
  role_on_job TEXT DEFAULT 'crew',   -- 'super' | 'crew'
  active INTEGER DEFAULT 1,
  assigned_by INTEGER,
  assigned_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id),
  FOREIGN KEY (job_id) REFERENCES jobs(id),
  UNIQUE(user_id, job_id)
);
CREATE INDEX IF NOT EXISTS idx_field_assign_user ON field_assignments(user_id, active);
CREATE INDEX IF NOT EXISTS idx_field_assign_job ON field_assignments(job_id, active);
```

### 5.2 Production Log

```sql
CREATE TABLE IF NOT EXISTS production_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  period_start DATE NOT NULL,       -- billing period start (1st of month)
  period_end DATE NOT NULL,         -- billing cutoff (20th for commercial)
  entry_date DATE DEFAULT (date('now')),
  notes TEXT,
  status TEXT DEFAULT 'draft',      -- draft | submitted | approved | rejected
  submitted_at DATETIME,
  approved_by INTEGER,
  approved_at DATETIME,
  rejected_reason TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (job_id) REFERENCES jobs(id),
  FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS production_entry_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entry_id INTEGER NOT NULL,
  sov_config_id INTEGER,            -- nullable FK to sov_config
  cost_code TEXT,                   -- fallback if no sov mapping
  description TEXT,
  units_completed REAL NOT NULL,
  uom TEXT NOT NULL,
  man_hours REAL,
  line_notes TEXT,
  FOREIGN KEY (entry_id) REFERENCES production_entries(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_prod_entries_job ON production_entries(job_id, status);
CREATE INDEX IF NOT EXISTS idx_prod_entries_period ON production_entries(period_start, period_end);
```

### 5.3 Material Request

```sql
CREATE TABLE IF NOT EXISTS material_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  status TEXT DEFAULT 'draft',     -- draft | submitted | approved | rejected | ordered | delivered | cancelled
  vendor_preference TEXT,          -- free text or catalog vendor name
  route_through_sky INTEGER DEFAULT 0,  -- if 1, Sky receives and distributes
  need_by_date DATE,
  priority TEXT DEFAULT 'normal',   -- urgent | normal | stock
  notes TEXT,
  submitted_at DATETIME,
  approved_by INTEGER,
  approved_at DATETIME,
  rejected_reason TEXT,
  temp_po_id INTEGER,              -- FK to temp_purchase_orders once created
  plexxis_po_number TEXT,          -- filled once real PO issued
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (job_id) REFERENCES jobs(id),
  FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS material_request_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id INTEGER NOT NULL,
  material_catalog_id INTEGER,
  description TEXT NOT NULL,
  qty REAL NOT NULL,
  uom TEXT NOT NULL,
  unit_cost_est REAL,
  line_notes TEXT,
  FOREIGN KEY (request_id) REFERENCES material_requests(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_mat_req_job ON material_requests(job_id, status);
```

### 5.4 Safety — Daily Workflow

```sql
CREATE TABLE IF NOT EXISTS safety_ptps (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id INTEGER NOT NULL,
  ptp_date DATE NOT NULL,
  created_by INTEGER NOT NULL,
  task_description TEXT NOT NULL,
  hazards_json TEXT,              -- JSON array of {hazard, severity, likelihood}
  controls_json TEXT,             -- JSON array of {control, type: eng|admin|ppe}
  ppe_required_json TEXT,         -- JSON array of strings
  competent_person_user_id INTEGER,
  weather TEXT,
  site_conditions TEXT,
  status TEXT DEFAULT 'active',   -- draft | active | closed
  closed_at DATETIME,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (job_id) REFERENCES jobs(id),
  UNIQUE(job_id, ptp_date)
);

CREATE TABLE IF NOT EXISTS safety_ptp_signoffs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ptp_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  signed_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  signature_type TEXT DEFAULT 'tap',   -- tap | typed_name
  typed_name TEXT,
  FOREIGN KEY (ptp_id) REFERENCES safety_ptps(id) ON DELETE CASCADE,
  UNIQUE(ptp_id, user_id)
);

CREATE TABLE IF NOT EXISTS toolbox_talks_library (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  category TEXT,                  -- silica | fall | scaffold | ladder | heat | ppe | haz_com | electrical | other
  content_md TEXT,                -- markdown body
  content_es TEXT,                -- Spanish translation
  file_data TEXT,                 -- optional PDF base64
  file_name TEXT,
  mime_type TEXT,
  created_by INTEGER,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  active INTEGER DEFAULT 1
);

CREATE TABLE IF NOT EXISTS toolbox_talk_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  talk_id INTEGER NOT NULL,
  job_id INTEGER NOT NULL,
  event_date DATE NOT NULL,
  presented_by INTEGER NOT NULL,
  notes TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (talk_id) REFERENCES toolbox_talks_library(id),
  FOREIGN KEY (job_id) REFERENCES jobs(id)
);

CREATE TABLE IF NOT EXISTS toolbox_talk_acks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  acked_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (event_id) REFERENCES toolbox_talk_events(id) ON DELETE CASCADE,
  UNIQUE(event_id, user_id)
);
```

### 5.5 Safety — Inspections & Incidents

```sql
CREATE TABLE IF NOT EXISTS safety_inspections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id INTEGER NOT NULL,
  inspector_id INTEGER NOT NULL,
  inspection_type TEXT DEFAULT 'daily_walk',  -- daily_walk | weekly | monthly | gc_audit
  inspection_date DATE NOT NULL,
  items_json TEXT,                -- JSON array of {item, pass, note, photo_id}
  overall_pass INTEGER,
  corrective_actions TEXT,
  closed_at DATETIME,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (job_id) REFERENCES jobs(id)
);

CREATE TABLE IF NOT EXISTS safety_incidents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id INTEGER NOT NULL,
  incident_type TEXT NOT NULL,   -- near_miss | first_aid | recordable | lost_time | property | env
  severity TEXT DEFAULT 'low',   -- low | med | high | critical
  incident_date DATE NOT NULL,
  incident_time TEXT,
  reporter_id INTEGER NOT NULL,
  description TEXT NOT NULL,
  people_involved_json TEXT,     -- JSON array
  injury_details TEXT,
  root_cause TEXT,
  corrective_actions TEXT,
  status TEXT DEFAULT 'open',    -- open | investigating | closed
  reported_to_osha INTEGER DEFAULT 0,
  osha_report_ref TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  closed_at DATETIME,
  FOREIGN KEY (job_id) REFERENCES jobs(id),
  FOREIGN KEY (reporter_id) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS safety_incident_photos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  incident_id INTEGER NOT NULL,
  file_data TEXT NOT NULL,
  file_name TEXT,
  mime_type TEXT DEFAULT 'image/jpeg',
  caption TEXT,
  captured_by TEXT,
  captured_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (incident_id) REFERENCES safety_incidents(id) ON DELETE CASCADE
);
```

### 5.6 Safety — Equipment, Certs, SDS, Competent Persons

```sql
CREATE TABLE IF NOT EXISTS equipment_inspections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  equipment_tag TEXT NOT NULL,   -- harness serial, scaffold tag, ladder ID
  equipment_type TEXT NOT NULL,  -- harness | lanyard | ladder | scaffold | aerial_lift | telehandler | other
  inspector_id INTEGER NOT NULL,
  job_id INTEGER,
  inspection_date DATE NOT NULL,
  pass INTEGER NOT NULL,
  damage_notes TEXT,
  next_due_date DATE,
  photo_id INTEGER,              -- FK to safety_incident_photos or separate table
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (inspector_id) REFERENCES users(id),
  FOREIGN KEY (job_id) REFERENCES jobs(id)
);
CREATE INDEX IF NOT EXISTS idx_equip_insp_tag ON equipment_inspections(equipment_tag, inspection_date);

CREATE TABLE IF NOT EXISTS safety_certifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  cert_type TEXT NOT NULL,       -- osha10 | osha30 | aerial_lift | scaffold_user | scaffold_erector | fall_protection | silica_awareness | first_aid | cpr | other
  cert_number TEXT,
  issuing_body TEXT,
  issued_date DATE,
  expires_date DATE,
  file_data TEXT,                -- base64 cert doc
  file_name TEXT,
  mime_type TEXT,
  verified_by INTEGER,
  verified_at DATETIME,
  notes TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS idx_certs_user ON safety_certifications(user_id);
CREATE INDEX IF NOT EXISTS idx_certs_expires ON safety_certifications(expires_date);

CREATE TABLE IF NOT EXISTS sds_library (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  material_catalog_id INTEGER,
  product_name TEXT NOT NULL,
  manufacturer TEXT,
  sds_version TEXT,
  sds_date DATE,
  file_data TEXT NOT NULL,
  file_name TEXT,
  mime_type TEXT DEFAULT 'application/pdf',
  uploaded_by INTEGER,
  uploaded_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  active INTEGER DEFAULT 1,
  FOREIGN KEY (material_catalog_id) REFERENCES materials_catalog(id)
);

CREATE TABLE IF NOT EXISTS competent_persons (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  scope TEXT NOT NULL,           -- fall_protection | scaffold | silica | confined_space | excavation | other
  assigned_by INTEGER,
  assigned_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  active INTEGER DEFAULT 1,
  FOREIGN KEY (job_id) REFERENCES jobs(id),
  FOREIGN KEY (user_id) REFERENCES users(id),
  UNIQUE(job_id, user_id, scope)
);
```

---

## 6. API Routes

All routes live under `/routes/` as new files, mounted in `server.js`. Naming mirrors the existing pattern: `/api/{domain}/{action}`.

### 6.1 `routes/field-assignments.js`

| Method | Path                                     | Who         | Purpose                              |
|--------|------------------------------------------|-------------|--------------------------------------|
| GET    | `/api/field/my-jobs`                     | field+      | Jobs I'm assigned to                 |
| GET    | `/api/field/assignments?job_id=`         | pm, admin   | List assignments for a job           |
| POST   | `/api/field/assignments`                 | pm, admin   | Assign user to job                   |
| PUT    | `/api/field/assignments/:id`             | pm, admin   | Update role_on_job or active         |
| DELETE | `/api/field/assignments/:id`             | pm, admin   | Unassign                             |

### 6.2 `routes/production-log.js`

| Method | Path                                               | Who         | Purpose                                           |
|--------|----------------------------------------------------|-------------|---------------------------------------------------|
| GET    | `/api/field/production-entries?job_id=&period=`    | assigned+   | List entries                                      |
| GET    | `/api/field/production-entries/mine`               | field+      | My entries this period                            |
| GET    | `/api/field/production-entries/:id`                | assigned+   | Detail with lines                                 |
| POST   | `/api/field/production-entries`                    | super, pm   | Create draft with lines                           |
| PUT    | `/api/field/production-entries/:id`                | owner, pm   | Update draft                                      |
| POST   | `/api/field/production-entries/:id/submit`         | owner       | Submit for PM approval                            |
| POST   | `/api/field/production-entries/:id/approve`        | pm, admin   | Approve → flows to billing optimizer              |
| POST   | `/api/field/production-entries/:id/reject`         | pm, admin   | Reject with reason                                |
| DELETE | `/api/field/production-entries/:id`                | owner, pm   | Delete (draft/rejected only)                      |
| GET    | `/api/field/production-entries/period-info`        | field+      | Current billing period dates (20th cutoff logic)  |

**Integration:** `routes/billing-engine.js` adds a helper `getFieldProductionCompletion(jobId, sovConfigId)` that returns total approved units for the SOV line. Billing optimizer uses this in preference to cost-ratio inference when present.

### 6.3 `routes/material-request.js`

| Method | Path                                               | Who         | Purpose                                           |
|--------|----------------------------------------------------|-------------|---------------------------------------------------|
| GET    | `/api/field/material-requests?job_id=&status=`     | assigned+   | List                                              |
| GET    | `/api/field/material-requests/:id`                 | assigned+   | Detail with items                                 |
| POST   | `/api/field/material-requests`                     | field+      | Create draft                                      |
| PUT    | `/api/field/material-requests/:id`                 | owner       | Update draft                                      |
| POST   | `/api/field/material-requests/:id/submit`          | owner       | Submit for PM approval                            |
| POST   | `/api/field/material-requests/:id/approve`         | pm, admin   | Approve → creates temp_purchase_orders row        |
| POST   | `/api/field/material-requests/:id/reject`          | pm, admin   | Reject with reason                                |
| GET    | `/api/field/material-catalog/search?q=`            | field+      | Type-ahead catalog lookup (uses existing catalog) |

**Integration:** approve handler creates `temp_purchase_orders` + `temp_po_items` rows using the existing temp-po route pattern, then flows naturally into Sky Command Center's ordering queue. If `route_through_sky = 1`, the status is set so Sky sees it; otherwise it's tagged vendor-direct.

### 6.4 Safety routes

Split into separate modules for code locality and git-blame clarity.

**`routes/safety-ptp.js`**

| Method | Path                                     | Who         | Purpose                           |
|--------|------------------------------------------|-------------|-----------------------------------|
| GET    | `/api/safety/ptps?job_id=&date=`         | assigned+   | List                              |
| GET    | `/api/safety/ptps/today?job_id=`         | assigned+   | Today's PTP (if exists)           |
| POST   | `/api/safety/ptps`                       | super, pm   | Create today's PTP                |
| PUT    | `/api/safety/ptps/:id`                   | creator, pm | Update hazards/controls           |
| POST   | `/api/safety/ptps/:id/signoff`           | assigned+   | Current user signs                |
| POST   | `/api/safety/ptps/:id/close`             | super, pm   | Close end of day                  |
| GET    | `/api/safety/ptp-templates?division=`    | all         | Pre-built templates by trade      |

**`routes/safety-toolbox.js`**

| Method | Path                                        | Who        | Purpose                        |
|--------|---------------------------------------------|------------|--------------------------------|
| GET    | `/api/safety/toolbox/library`               | all        | All active talks               |
| GET    | `/api/safety/toolbox/library/:id`           | all        | Detail with content            |
| POST   | `/api/safety/toolbox/library`               | admin      | Add new talk                   |
| POST   | `/api/safety/toolbox/events`                | super, pm  | Log talk event (job+date)      |
| POST   | `/api/safety/toolbox/events/:id/ack`        | assigned+  | Current user acknowledges      |
| GET    | `/api/safety/toolbox/events?job_id=`        | assigned+  | Job toolbox history            |

**`routes/safety-inspection.js`**

| Method | Path                                          | Who        | Purpose                |
|--------|-----------------------------------------------|------------|------------------------|
| GET    | `/api/safety/inspections?job_id=`             | assigned+  | List                   |
| POST   | `/api/safety/inspections`                     | super, pm  | Create inspection      |
| PUT    | `/api/safety/inspections/:id`                 | creator,pm | Update findings        |
| POST   | `/api/safety/inspections/:id/close`           | super, pm  | Close                  |
| GET    | `/api/safety/inspection-templates`            | all        | Checklists by type     |

**`routes/safety-incident.js`**

| Method | Path                                          | Who        | Purpose                 |
|--------|-----------------------------------------------|------------|-------------------------|
| POST   | `/api/safety/incidents`                       | field+     | Create incident         |
| GET    | `/api/safety/incidents?job_id=&status=`       | pm+        | List                    |
| GET    | `/api/safety/incidents/:id`                   | pm+        | Detail                  |
| PUT    | `/api/safety/incidents/:id`                   | pm, admin  | Update status/root/actions |
| POST   | `/api/safety/incidents/:id/photos`            | reporter+  | Add photo               |
| GET    | `/api/safety/incidents/photos/:id/image`      | pm+        | Serve photo             |
| DELETE | `/api/safety/incidents/photos/:id`            | admin      | Remove photo            |

**Side-effects on critical/high incident create:** broadcast to Comms Hub job board (`broadcastToJob`), SMS to Brian, email to PM via existing pattern.

**`routes/safety-equipment.js`**

| Method | Path                                         | Who       | Purpose                      |
|--------|----------------------------------------------|-----------|------------------------------|
| POST   | `/api/safety/equipment-inspections`          | field+    | Log inspection               |
| GET    | `/api/safety/equipment-inspections?tag=`     | field+    | History for a tag            |
| GET    | `/api/safety/equipment-inspections/due`      | super, pm | Items due for inspection     |

**`routes/safety-cert.js`**

| Method | Path                                            | Who       | Purpose                      |
|--------|-------------------------------------------------|-----------|------------------------------|
| GET    | `/api/safety/certifications/mine`               | all       | My certs (wallet view)       |
| GET    | `/api/safety/certifications?user_id=`           | pm, admin | Any user's certs             |
| POST   | `/api/safety/certifications`                    | admin     | Add for any user             |
| POST   | `/api/safety/certifications/self`               | field+    | Upload my own (pending verify) |
| PUT    | `/api/safety/certifications/:id`                | admin     | Update / mark verified       |
| DELETE | `/api/safety/certifications/:id`                | admin     | Remove                       |
| GET    | `/api/safety/certifications/expiring?days=60`   | pm, admin | Alerts                       |
| GET    | `/api/safety/certifications/:id/file`           | owner, admin | Serve cert doc            |

**`routes/safety-sds.js`**

| Method | Path                                   | Who    | Purpose              |
|--------|----------------------------------------|--------|----------------------|
| GET    | `/api/safety/sds?q=&catalog_id=`       | all    | Search SDS library   |
| POST   | `/api/safety/sds`                      | admin  | Upload new SDS       |
| GET    | `/api/safety/sds/:id/pdf`              | all    | Stream PDF           |
| DELETE | `/api/safety/sds/:id`                  | admin  | Remove               |

**`routes/safety-scorecard.js`**

| Method | Path                                      | Who          | Purpose                              |
|--------|-------------------------------------------|--------------|--------------------------------------|
| GET    | `/api/safety/scorecard?days=90`           | pm+          | Aggregate stats JSON                 |
| GET    | `/api/safety/scorecard/public/:token`     | public       | Signed read-only view (for GC precon)|
| POST   | `/api/safety/scorecard/public-tokens`     | admin        | Issue one-time view token            |
| GET    | `/api/safety/scorecard/export?days=90`    | pm+          | PDF download                         |

Scorecard metrics:
- Toolbox talk completion rate (last N days)
- PTPs signed per active job-day
- Inspection frequency (walks per job per week)
- Near-miss reporting rate per 100 field-days
- Incident count by severity
- Certification currency (% of field roster with current OSHA 10, fall protection, silica awareness)
- Equipment inspection compliance (% of tagged equipment inspected in last 30 days)
- EMR and TRIR (manually entered annually, pulled from workers comp carrier)

---

## 7. Integration Map

```
Production Log entry (approved)
    → billing-engine: getFieldProductionCompletion(job, sov_line)
    → billing optimizer: uses units as authoritative completion %
    → Job Portal → Financials → Billing Optimizer tab displays field-source indicator

Material Request (approved)
    → temp_purchase_orders row created
    → sky-logistics: shows in ordering queue if route_through_sky = 1
    → PM converts to real Plexxis PO via existing plexxis-integration flow

Safety Incident (critical/high create)
    → comms: broadcastToJob(job_id, incident summary)
    → comms: SMS to Brian via existing Twilio
    → comms: email to PM via Mailgun

Safety Scorecard
    → CEO Dashboard: sidebar widget with rolling 90-day numbers
    → Public token URL: handed to Gilbane/Hourigan precon teams
    → PDF export: for in-person meetings
```

---

## 8. Offline Tolerance

Field jobsites have spotty reception. Safety signoffs and PTP signs will routinely be attempted with no network.

**MVP approach: optimistic UI + localStorage retry queue.**
- Each mutating call (PTP sign, toolbox ack, production line save, incident create) writes to `localStorage.jre_field_queue` as a record of intent
- Client attempts immediate POST; on failure, marks record `pending` and shows a yellow "queued" indicator in the UI
- Background interval (30 sec) retries pending records
- On app foreground, queue is flushed
- Server endpoints accept optional `client_id` UUID to be idempotent against replay

Pure PWA/service worker is v1.1 if the queue approach proves insufficient.

---

## 9. Build Order

Each sprint is a single deploy session per CLAUDE.md rules.

### Sprint 1 — Production Log + Field Assignments (foundation)
- **Files:** `db.js`, new `routes/field-assignments.js`, new `routes/production-log.js`, `server.js` (mount), `public/index.html` (MyJobs landing, ProductionLog component, tab nav rebuild), `routes/billing-engine.js` (consume completion %)
- **Outcome:** Jesse can log units + hours per SOV line per job per period; PM approves; billing optimizer uses field data
- **Estimated:** 1 deploy session

### Sprint 2 — Material Request
- **Files:** `db.js`, new `routes/material-request.js`, `server.js` (mount), `public/index.html` (MaterialRequest component), `routes/sky-logistics.js` (visibility of requests)
- **Outcome:** Any field user can request materials; PM approves; flows to Sky ordering queue
- **Estimated:** 1 deploy session

### Sprint 3a — Safety: PTP + Toolbox Talks
- **Files:** `db.js`, new `routes/safety-ptp.js`, `routes/safety-toolbox.js`, `server.js` (mount), `public/index.html` (Safety tab + PTP/Toolbox subviews), seed data for toolbox talk library (at least 10 talks covering silica, fall, scaffold, ladder, heat, PPE, haz com, electrical, aerial lift, housekeeping)
- **Outcome:** Daily PTP signed by crew, daily toolbox talk ack'd, all timestamped
- **Estimated:** 1 deploy session

### Sprint 3b — Safety: Inspections + Incidents + Equipment
- **Files:** `db.js`, new `routes/safety-inspection.js`, `routes/safety-incident.js`, `routes/safety-equipment.js`, `server.js` (mount), `public/index.html` (Inspect/Incident/Equipment subviews)
- **Outcome:** Site supers run weekly walks; any user reports incidents with photos; equipment tags get scannable QR
- **Estimated:** 1 deploy session

### Sprint 3c — Safety: Certs + SDS + Competent Persons
- **Files:** `db.js`, new `routes/safety-cert.js`, `routes/safety-sds.js`, `routes/safety-cp.js`, `server.js` (mount), `public/index.html` (Cert wallet + SDS search + CP assignment)
- **Outcome:** Cert wallet per user with expiry alerts; searchable SDS library; CP designation per job+scope
- **Estimated:** 1 deploy session

### Sprint 4 — Safety Scorecard + Gilbane/Hourigan Pitch Page
- **Files:** new `routes/safety-scorecard.js`, `server.js` (mount), `public/index.html` (Scorecard view), public token-based read-only page
- **Outcome:** One URL Brian hands to a GC precon team. PDF export for in-person meetings. Sidebar widget on CEO Dashboard.
- **Estimated:** 0.5 deploy session

**Total estimated scope:** 5.5 deploy sessions. Parallelizable with Plexxis MCP work and other Horizon items.

---

## 10. Open Questions for Brian

1. **Production Log → Plexxis pushback?** When an entry is approved, do we also POST to Plexxis as a budget actual (quantity field on MAT/LAB lines)? Or keep it board-only for billing optimizer input? Lean: board-only for now, add Plexxis pushback in a follow-on if the reconciliation value is clear.
2. **Material Request routing.** Does Erin need to see the request before PM approval (so she can merge it into a Sky truck order), or is PM approval the first checkpoint and Sky sees it after?
3. **Spanish translations.** Masonry crews need ES toolbox talks and PTP hazard lists. In MVP or v1.1?
4. **Equipment tag format.** Use existing Plexxis equipment IDs (HARNESS, LANYARD, etc. from Item List), or print new QR tags in-house with equipment-specific serials?
5. **Competent Person auto-suggest.** Should the system flag a user who signs the silica control portion of 5 PTPs in a row as a suggested CP candidate? Lean: yes, surface as a suggestion in Sprint 3c.
6. **Scorecard public token.** Should the public URL be IP-restricted to the GC's office, or open with a time-limited token? Lean: time-limited token (30 days) is enough friction.
7. **Day-1 roster for field_assignments.** Who gets seeded? Proposed: Gladwell, Butner, Weaver, Castellanos, Bankston, Hunter as supers on their current jobs; Hildreth as super on Gladwell's jobs; masonry/EIFS/stucco crew members added via admin UI in Sprint 1.
8. **EMR / TRIR entry.** Annual manual entry by Brian, or pull from Virginia Risk or whoever the WC carrier is via API? Lean: annual manual in MVP.

---

## 11. Carry-Forward Prompt for Sprint 1 Code Session

```
Task: Implement Field Portal v2 Sprint 1 — Production Log + Field Assignments.

Before writing any code, confirm you have these current production files in context:
- db.js (post-Phase E/F)
- server.js
- public/index.html (post-Phase E/F with Billing Setup + Optimizer)
- routes/tm-tickets.js (pattern reference)
- routes/material-photos.js (pattern reference)
- routes/billing-engine.js (integration target)
- routes/plexxis-integration.js (for potential Plexxis pushback later)

Spec reference: JRE_Field_Portal_v2_Spec.md sections 3, 5.1, 5.2, 6.1, 6.2, 7, 9 (Sprint 1 only).

Deliverables:
1. db.js migration: add `field_assignments`, `production_entries`, `production_entry_lines` tables + prepared statements.
2. Add `field_role` column to users table (migration).
3. routes/field-assignments.js: all endpoints per spec section 6.1.
4. routes/production-log.js: all endpoints per spec section 6.2, including billing period calculation (20th commercial cutoff).
5. server.js: mount both new routers after existing Phase E/F routes, before SPA catch-all.
6. public/index.html: rebuild FieldPortal component to six-tab layout. Implement MyJobs landing page (section 4) and ProductionLog tab. Keep existing Field Tickets and Material Photos as two of the six tabs.
7. routes/billing-engine.js: add helper to pull approved production completion per SOV line; update optimizer to prefer field data over cost-ratio inference.

Hard constraints:
- No optional chaining in deep JSX onClick arrow functions — ternaries only.
- All routes before `app.get('*')`.
- No 5-digit unicode escapes in JSX.
- Full file replacements, not patches.
- One deploy, verify Render logs, then move on.
- Carry-forward prompt at end of session for Sprint 2.
```
