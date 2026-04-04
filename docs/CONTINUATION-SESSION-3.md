# Continuation Session 3 — Build 5B Invoice Intake Pipeline
**Date:** April 3, 2026  
**Branch:** `claude/add-dataverse-doc-references-giTZl`

## What Was Built This Session

### Build 5B: Automated Email-to-Invoice Pipeline
Complete email-based vendor invoice intake with AI extraction, PO matching, and Plexxis push.

**Flow:**
1. Vendor sends invoice to `Accounting@JamesRiverExteriors.com`
2. M365 mail flow rule Bcc's to `accounting@mg.jamesriverexteriors.com`
3. Mailgun webhook POSTs to `/api/email/inbound`
4. PDF extracted via `pdf-parse` (text) or Claude Vision API (scanned images)
5. AI classifies: invoice vs non-invoice (COI, statement, lien waiver, etc.)
6. Invoices auto-created in `vendor_invoices` table with `source: 'email'`
7. Vendor code resolved via fuzzy matching (strips L.P./Inc/LLC, word overlap)
8. PO matching engine runs (vendor + amount + PO ref + job number)
9. AI-extracted job/PO preserved (bulletproof restore after auto-match)
10. User reviews → edits job # if needed → Create PO & Approve → pushes to Plexxis

### Files Modified
- **`db.js`** — Added `source`, `email_id` columns to `vendor_invoices`; new prepared statements
- **`routes/email-intel.js`** — Major: PDF extraction, AI classification via Claude Vision (document blocks), invoice creation, vendor fuzzy matching, job name resolution, PO matching, AI extraction logging
- **`routes/ap-invoices.js`** — Added: `/api/invoices/:id/pdf` (serve PDF), `/api/invoices/:id/create-po-and-approve` (create PO + AP bill in one click), `/api/invoices/:id/reverse` (reset pushed invoice to pending), `/api/invoices/:id/update-job` (manual job # edit), `DELETE /api/invoices/:id`
- **`public/index.html`** — Invoice cards: Email badge, Download PDF button, editable Job # field, Create PO & Approve button, Reverse button, Delete button

### External Setup Completed
- **Mailgun:** Receiving route `accounting@mg.jamesriverexteriors.com` → forward to webhook + store
- **M365 Exchange:** Mail flow rule — Bcc copies of `Accounting@JamesRiverExteriors.com` to Mailgun
- Both confirmed working in production

## Current State & Known Issues

### What Works
- Email arrives → AI reads PDF (including scanned images) → extracts vendor, invoice #, amount, PO, job, due date
- Vendor code resolution: "White Cap, L.P." → HDSWCAP, "Sky Building Supply" → SKYBLDG (fuzzy match, score 100)
- Invoice dedup: checks email_id + invoice#, AND vendor + invoice# + amount
- Editable Job # field: user can manually type correct JRE job number
- Create PO & Approve: one-click PO creation + AP bill push to Plexxis
- Reverse: resets pushed invoice to pending, reminds user to void in Plexxis
- Delete: permanent removal with confirmation
- Download PDF: downloads the original invoice PDF attachment

### Known Issues / Incomplete

1. **PDF Viewer** — Download works, but in-browser viewing doesn't work on Chromebooks. Current approach is download-only. Could improve with Google Docs viewer or PDF.js library.

2. **Job Number Resolution Still Imperfect** — AI extracts vendor's internal reference (e.g., "10006114304 Brusters Bell Creek") instead of JRE job number. Backend tries:
   - Dash insertion: "125011" → "125-011" (works when the number IS a JRE job)
   - Name matching: "Brusters Bell Creek" → search active jobs (works when job name matches)
   - But fails when vendor uses their own account numbers AND the job name in our DB is slightly different
   - **Fallback:** Editable Job # field lets user correct manually

3. **Stale POs in Plexxis** — Test pushes created POs/AP bills on wrong jobs. Need to void in Plexxis:
   - AP Bill 45739 + PO-158735 (Sky to wrong job 421-019)
   - AP Bill 45741 + PO-158736 (White Cap to wrong job)
   - Correct pushes: PO-158737/AP Bill 45743 (Sky → 725-011) and PO-158738/AP Bill 45744 (White Cap → 725-011)

4. **No Plexxis AP Bill Void/Delete via API** — Reverse only resets our local invoice status. User must manually void in Plexxis. Could investigate if `ap_bill_details_upsert` supports zeroing out or if there's an undocumented void endpoint.

5. **AI Prompt Context** — The AI extraction prompt now includes JRE job numbering context (XXX-XXX format, scope digits, dash insertion). But vendors like White Cap use their own "Customer Job No." field which is their internal number, not JRE's. The AI needs to learn to prefer "Customer PO" as the job number source for certain vendors.

## Architecture Reference

### Invoice Processing Pipeline
```
Email → Mailgun webhook → /api/email/inbound
  ├── pdf-parse (text extraction)
  ├── Claude Vision API (scanned PDF as document block)
  ├── AI Classification (invoice vs non-invoice)
  ├── Vendor Code Resolution (fuzzy match against Plexxis vendors)
  ├── Job Number Resolution (dash insertion, name matching)
  ├── PO Matching Engine (vendor + amount + PO ref + job)
  └── Bulletproof Restore (AI values override auto-match)

User Review → Edit Job # → Create PO & Approve
  ├── Resolve Plexxis job_id from job number
  ├── po_upsert (create PO header)
  ├── po_details_upsert (MISC line item)
  ├── ap_bill_upsert (create AP bill)
  ├── ap_bill_details_upsert (EXP tab, amount)
  └── Mark invoice as pushed
```

### Key API Endpoints (ap-invoices.js)
| Method | Path | Purpose |
|--------|------|---------|
| GET | `/api/invoices` | List all (filterable by ?status=) |
| GET | `/api/invoices/:id/pdf` | Serve invoice PDF |
| POST | `/api/invoices` | Manual invoice entry |
| POST | `/api/invoices/:id/match` | Run PO matching |
| POST | `/api/invoices/:id/approve` | Approve + push AP bill (with existing PO) |
| POST | `/api/invoices/:id/create-po-and-approve` | Create PO + push AP bill (no existing PO) |
| POST | `/api/invoices/:id/reverse` | Reset pushed invoice to pending |
| POST | `/api/invoices/:id/update-job` | Manually set job number |
| POST | `/api/invoices/:id/reject` | Reject invoice |
| POST | `/api/invoices/:id/flag` | Flag for review |
| DELETE | `/api/invoices/:id` | Permanently delete |

### Plexxis Push Chain
```
po_upsert({ job_id, po_type: 'PO', vendor_code })
  → po_details_upsert({ po_id, item_id: 'MISC', dimension_id: 'EA', qty: 1 })
  → ap_bill_upsert({ vendor, vendor_ref, invoice_date, type: 'BILL' })
  → ap_bill_details_upsert({ ap_bill_id, tab: 'EXP', amount })
```

### Critical Rules (from CLAUDE.md + docs)
- `success` is STRING — check `=== "true"` not `=== true`
- HTTP 200 returned even on Plexxis failure — always validate response body
- AP bills are FROZEN after GL posting — all matching must happen pre-posting
- All API routes must be defined BEFORE `app.get('*')` catch-all in server.js
- No optional chaining `?.` in nested JSX onClick async arrows

## Suggested Next Steps

1. **Improve job resolution** — Build a vendor-specific mapping table (`vendor_job_mappings`) that maps vendor account numbers to JRE job numbers. Once White Cap's "10006114304" is mapped to "125-011" once, it auto-resolves forever.

2. **Batch invoice processing** — When the M365 rule is live, dozens of emails will flow in daily. Need a dashboard view showing today's ingested invoices, success/failure counts, and quick-action buttons.

3. **AP Bill detail enrichment** — Currently pushes as `tab: 'EXP'` with just amount. Should include cost code (material code ending in `.02`), job section, and description from the invoice memo.

4. **Auto-match to existing POs** — When PO reference matches exactly, auto-approve without user intervention (confidence >= 98%).

5. **Void stale test data in Plexxis** — AP Bills 45739, 45741 and POs 158735, 158736 need manual voiding.

6. **PDF viewer improvement** — Consider PDF.js library for in-browser rendering on Chromebooks, or Google Docs viewer URL approach.

## Late Addition: Two-Stage Approval (committed end of session)

### Structure Built (needs fine-tuning tomorrow)

**New Status Flow:** `pending` → `matched` → `assigned` → `approved` → `pushed`

**Stage 1 — Office (Billing tab → Invoices):**
- Email invoices auto-ingested with AI extraction
- Office reviews, corrects job number in editable field
- Clicks **"Assign to Job"** → status becomes `assigned`
- Invoice linked to job via `assigned_to_job` column

**Stage 2 — PM (Job → Financials → Purchase Orders tab):**
- Purple "Vendor Invoices" section at top of PO tab
- Shows all invoices assigned to that job
- PM can download PDF, set cost code
- Clicks **"Approve & Push"** → creates PO + AP bill in Plexxis

**New DB Columns:** `assigned_to_job`, `assigned_by`, `assigned_at`, `cost_code`
**New Endpoints:** `POST /assign`, `GET /jobs/:jobNumber/invoices`, `POST /pm-approve`
**New Status:** `assigned` (purple badge)

### What Needs Fine-Tuning
1. PM should be able to reject/send back to office (not just approve)
2. Cost code field should have a dropdown of valid codes for that job
3. The PO tab invoice count should show in the tab label (like POs do)
4. Office should see which invoices are assigned vs waiting
5. Filter invoices view by status (pending / assigned / pushed)
6. Notifications: when invoice is assigned, PM should see it flagged
