# Phase E/F Testing Guide

## Quick Test (Automated — 26 tests)

Open a terminal in the project folder and run:

```
bash test-phase-ef.sh
```

You should see `ALL 26 TESTS PASSED`. If any fail, the output shows what went wrong.

---

## Prompt to Paste into Claude Chat

Copy everything below this line and paste it into a Claude chat session. Replace `[paste file here]` with the actual file contents when Claude asks.

---

I need help testing the Phase E/F features I just added to my JRE Production Board. Here's what was built:

**Phase E — Sky Logistics Engine:**
- Sky Logistics Command Center dashboard (cross-job view for Erin)
- Sky Purchase Orders (combine multiple job POs into manufacturer truck orders)
- Sky Receiving flow (material arrives, gets zoned, inventory tracked)
- PM Delivery Requests (PM schedules delivery from Sky to job site)
- Moffett/Truck dispatch (Sean dispatches, marks delivered)
- Billing-driven delivery windows (order-by dates based on billing cutoff)
- Manufacturers Admin (CRUD with lead times)
- Sky Zones (EIFS, Stone, Siding, Masonry, General, Equipment, Loading Dock)

**Phase F — Billing Engine:**
- SOV-to-cost-code mapping (Brian assigns cost codes to SOV lines)
- Pull-forward optimizer (shows available billing vs costs per SOV line)
- Gate check dashboard (receipt/photo/COI/submittal status per SOV line)
- Pull Trigger button (one-click: creates PO, requests COI, sets billing target)
- AIA G702/G703 pay app PDF generation
- Billing draft revision (create new revision of approved draft)

**Fixes included:**
- Qty tracking bug (items were all showing same ordered qty)
- Manufacturers admin page
- Receiving status labels (NOT RECEIVED/PARTIAL/COMPLETE)
- Bulk receive for full truck arrivals
- Sign out shows available inventory
- Sky notification on all approved POs
- PO generation groups by manufacturer instead of vendor
- Billing draft revision support

**My stack:** Node.js/Express, better-sqlite3, single-file React (in-browser Babel), deployed on Render.

**I already ran the automated test script and all 26 API endpoints pass.** Now I need help with:

1. **Testing in the browser** — I need to navigate through the UI and verify these features work visually. The frontend (index.html) hasn't been updated yet with UI components for the new Phase E/F features. Can you help me understand which existing UI elements should already show improvements (like the qty tracking fix, receiving status labels, manufacturer grouping on PO generation)?

2. **What still needs frontend work** — The backend APIs are complete, but the React frontend in index.html needs new components for:
   - Sky Logistics Command Center (new view or tab)
   - Sky PO management UI
   - SOV-to-cost-code mapping panel
   - Pull-forward optimizer display
   - Gate check dashboard visuals
   - Pull Trigger button on SOV lines
   - Pay App PDF download button
   
   Can you help me plan which frontend components to build first for maximum impact?

3. **End-to-end workflow testing** — Walk me through testing one complete flow:
   - PM creates a job → uploads budget → generates POs (should group by manufacturer now)
   - PO gets approved → Sky gets notified → Erin builds truck order
   - Material arrives at Sky → Sean receives → inventory tracked by zone
   - PM requests delivery → Sean dispatches → material at job site
   - Brian maps SOV lines → checks gates → pulls trigger → generates pay app

Which of these can I test now vs. what needs frontend UI first?
