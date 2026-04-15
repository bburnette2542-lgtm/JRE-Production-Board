# Phase E/F Testing Guide

## Status: ALL FRONTEND COMPONENTS ARE BUILT

Everything listed below has both backend APIs and frontend UI deployed.
Use `docs/Phase_EF_Testing_Walkthrough.md` for the detailed 14-test checklist.

---

## What's Live

**Sky Logistics (Erin/Sean):**
- Sky Command Center — Sky Logistics → Command Center tab (KPIs, pending POs by manufacturer, zones, incoming, outbound)
- Build Truck Order — Sky Logistics → Ordering Queue tab (scroll down past job queue)
- Sky Receiving — Sky Logistics → Inventory tab (top section)
- Delivery scheduling on POs — Materials → expand any PO → Delivery Scheduling section

**Billing Engine (Brian):**
- SOV-to-Cost-Code Mapping — Job → Financials → "Billing Setup" tab
- Pull-Forward Optimizer — Job → Financials → "Billing Optimizer" tab (live Plexxis data)
- Gate Check — colored M/P/C/S dots in the optimizer table
- Pull Trigger — button on ready SOV lines in optimizer
- Pay App PDF — "Pay App" button on approved billing drafts
- Billing Draft Revision — "Revise" button on approved drafts

**Fixes:**
- PO Approval — "ARE YOU SURE THIS MATERIAL IS APPROVED?" confirmation + logged
- Material Pipeline — simplified to 4 stages (Not Started / In Progress / Approved / Complete)
- Qty Tracking — each item shows its own ordered quantity
- Receiving Labels — NOT RECEIVED / PARTIAL / COMPLETE
- Multi-Worksheet — package jobs can have multiple named worksheets

---

## End-to-End Workflow (all testable now)

1. PM creates job → uploads budget → generates POs (grouped by vendor)
2. PO approved (with confirmation dialog) → Sky notified → Erin builds truck order (Ordering Queue)
3. Material arrives → Sean receives at Sky (Inventory tab) → tracked by zone
4. PM requests delivery from Sky (job Logistics tab) → Sean dispatches → delivered
5. Brian maps SOV lines (Billing Setup) → views optimizer (Billing Optimizer) → pulls trigger → downloads pay app PDF

---

## Quick Automated Test

```
bash test-phase-ef.sh
```
