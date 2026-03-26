# JRE Production Portal — System Flowchart

**Updated March 26, 2026**

This document maps the complete Production Portal architecture — existing modules, planned features, external integrations, and the full job lifecycle from bid through closeout.

**Purple nodes = NEW (not yet built) | Blue nodes = Existing | Green nodes = External integrations**

---

## System Flowchart

```mermaid
flowchart TD
    %% ENTRY & AUTHENTICATION
    START((User Visits Portal)) --> AUTH{Authenticated?}
    AUTH -->|No| LOGIN[Login Page]
    LOGIN --> VALIDATE{Valid Credentials?}
    VALIDATE -->|No| LOGIN
    VALIDATE -->|Yes| ROLE{User Role?}
    ROLE -->|Admin/Office| DASHBOARD[Main Dashboard]
    ROLE -->|PM| DASHBOARD
    ROLE -->|Field| FIELD_PORTAL[Field Portal]
    ROLE -->|Client/GC| CLIENT_PORTAL[Client Portal - NEW]

    %% MAIN DASHBOARD
    subgraph DASH[Dashboard Views]
        DASHBOARD --> BOARD[Job Board - Kanban]
        DASHBOARD --> CAL[Calendar View]
        DASHBOARD --> PIPELINE_VIEW[Material Pipeline]
        DASHBOARD --> BID_CAL[Bid Calendar]
        DASHBOARD --> BILLING_INTEL[Billing Intelligence]
        DASHBOARD --> INVENTORY_VIEW[Inventory]
        DASHBOARD --> INBOX_VIEW[Email Inbox]
        DASHBOARD --> MONTH_END[Month-End Dashboard - NEW]
        DASHBOARD --> AP_QUEUE_VIEW[AP Approval Queue - NEW]
        DASHBOARD --> SAFETY_DASH[Safety Dashboard - NEW]
    end

    %% BID → WIN → JOB LIFECYCLE
    subgraph BID_FLOW[Bidding & Intake]
        BID_CAL --> BID_EVENT[M365 Calendar Event]
        BID_EVENT --> BID_META[Add Metadata: Estimator, Division, Amount]
        BID_META --> BID_RESULT{Bid Result?}
        BID_RESULT -->|No Bid| ARCHIVE_BID[Archive]
        BID_RESULT -->|Loss| ARCHIVE_BID
        BID_RESULT -->|Win| PROMOTE[Promote to Job]
        PROMOTE --> CREATE_JOB[Create Job in Board + Plexxis]
    end

    %% GENESIS ONBOARDING
    subgraph GENESIS[Genesis - Job Setup]
        CREATE_JOB --> UPLOAD_CONTRACT[Upload Contract PDF]
        UPLOAD_CONTRACT --> AI_PARSE[Claude AI Parses Contract]
        AI_PARSE --> INTAKE_FORM[Genesis Intake Form]
        INTAKE_FORM --> PRICING[Pricing Worksheet Builder]
        PRICING --> PUSH_PLEXXIS{Push to Plexxis?}
        PUSH_PLEXXIS -->|Yes| PLEXXIS_CHAIN[jobs_upsert → contract_upsert → budget_details_upsert]
        PLEXXIS_CHAIN --> PUSH_OK{Push Success?}
        PUSH_OK -->|Yes| SETUP_COMPLETE[Phase I Complete]
        PUSH_OK -->|No| ERROR_LOG[Log Validation Error → PM Notification]
        ERROR_LOG --> INTAKE_FORM
    end

    %% SOV CONFIGURATION
    subgraph SOV[SOV Configuration]
        SETUP_COMPLETE --> SOV_SEED[Seed SOV from Budget]
        SOV_SEED --> SOV_EDIT[PM Crafts Strategic Billing Lines]
        SOV_EDIT --> SOV_PUSH[Push to Plexxis contract_details_upsert]
        SOV_PUSH --> CONTRACT_ACTIVATE[Activate Contract]
    end

    %% MATERIALS & PROCUREMENT
    subgraph MATERIALS[Materials & Procurement]
        SETUP_COMPLETE --> MAT_LINES[Load Material Lines from Budget]
        MAT_LINES --> PM_NOTES[PM Adds Notes + Vendor per Line]
        PM_NOTES --> GEN_POS[Generate POs by Vendor]
        GEN_POS --> PO_REVIEW{PM Reviews POs?}
        PO_REVIEW -->|Revise| PM_NOTES
        PO_REVIEW -->|Approve| PO_PDF[Generate PO PDF]
        PO_PDF --> PO_EMAIL[Email PO to Vendor]
        PO_PDF --> PO_PLEXXIS[Push PO to Plexxis - poUpsert]
    end

    %% SUBMITTALS
    subgraph SUBMITTALS[Submittal Packages]
        PM_NOTES --> CREATE_PKG[Create Submittal Package]
        CREATE_PKG --> DOC_SLOTS[5 Doc Slots: Cover, Product Data, Color, Install, Warranty]
        DOC_SLOTS --> DOC_SOURCE{Source?}
        DOC_SOURCE -->|Library| SEARCH_LIB[Search Document Library]
        DOC_SOURCE -->|Upload| MANUAL_UPLOAD[Manual PDF Upload]
        DOC_SOURCE -->|Coworker| DISPATCH_AGENT[Claude Web Search Agent]
        SEARCH_LIB --> ATTACH_DOC[Attach to Slot]
        MANUAL_UPLOAD --> ATTACH_DOC
        DISPATCH_AGENT --> AGENT_RESULT{Found?}
        AGENT_RESULT -->|Yes| ATTACH_DOC
        AGENT_RESULT -->|No| MANUAL_UPLOAD
        ATTACH_DOC --> PKG_COMPLETE{All Slots Filled?}
        PKG_COMPLETE -->|No| DOC_SOURCE
        PKG_COMPLETE -->|Yes| EXPORT_PDF[Export Combined PDF]
        EXPORT_PDF --> SUBMIT_GC[Submit to GC - NEW]
        SUBMIT_GC --> GC_REVIEW{GC Approves? - NEW}
        GC_REVIEW -->|Approved| MAT_APPROVED[Material Status → Approved]
        GC_REVIEW -->|Rejected| REVISE_PKG[Revise & Resubmit - NEW]
        REVISE_PKG --> DOC_SLOTS
    end

    %% CHANGE ORDERS
    subgraph CHANGE_ORDERS[Change Orders - NEW]
        BOARD --> CO_CREATE[Create Change Order]
        CO_CREATE --> CO_DUAL[Enter Budget Side + Charge Side]
        CO_DUAL --> CO_APPROVE{CO Approved?}
        CO_APPROVE -->|Yes| CO_PUSH[Push to Plexxis - contract_upsert + budget_details_upsert]
        CO_APPROVE -->|No| CO_REJECT[Reject / Revise]
    end

    %% LOGISTICS & FIELD
    subgraph LOGISTICS[Logistics & Execution]
        MAT_APPROVED --> SCHEDULE_DELIVERY[Schedule Deliveries]
        SCHEDULE_DELIVERY --> LAYDOWN[Assign Laydown Zones]
        LAYDOWN --> SCAFFOLD_REQ[Scaffold Requests]
        SCAFFOLD_REQ --> EQUIP_REQ[Equipment Requests]
        EQUIP_REQ --> MOBILIZE[Mobilize Crew]
        MOBILIZE --> FIELD_EXEC[Field Execution]
    end

    %% FIELD REPORTING
    subgraph FIELD[Field Reporting - NEW]
        FIELD_PORTAL --> DAILY_REPORT[Daily Crew Report]
        DAILY_REPORT --> REPORT_FIELDS[Crew Size, Hours, Tasks, Weather, Photos]
        REPORT_FIELDS --> SAFETY_CHECK{Safety Incidents?}
        SAFETY_CHECK -->|Yes| INCIDENT_REPORT[Log Incident - NEW]
        SAFETY_CHECK -->|No| SUBMIT_REPORT[Submit Report]
        FIELD_PORTAL --> TM_ENTRY[T&M Ticket Entry]
        TM_ENTRY --> TM_LABOR[Labor Lines]
        TM_ENTRY --> TM_MATERIAL[Material Lines]
        TM_LABOR --> TM_SUBMIT[Submit Ticket]
        TM_MATERIAL --> TM_SUBMIT
        TM_SUBMIT --> TM_PUSH[Push to Plexxis Cost Codes]
    end

    %% BILLING & INVOICING
    subgraph BILLING[Billing & Invoicing]
        FIELD_EXEC --> PROGRESS_BILL[Progress Billing Cycle]
        PROGRESS_BILL --> SOV_BILLING[Bill Against SOV Lines]
        SOV_BILLING --> RETAINAGE[Calculate Retainage]
        RETAINAGE --> DRAFT_INVOICE[Draft Invoice - NEW]
        DRAFT_INVOICE --> PM_APPROVE_INV{PM Approves?}
        PM_APPROVE_INV -->|Yes| BRIAN_APPROVE{Brian Approves?}
        BRIAN_APPROVE -->|Yes| CREATE_INVOICE[Create Invoice → AR]
        BRIAN_APPROVE -->|No| DRAFT_INVOICE
        CREATE_INVOICE --> SEND_INVOICE[Email Invoice to GC]
        SEND_INVOICE --> TRACK_AR[Track AR Aging - NEW]
    end

    %% AP PROCESS
    subgraph AP[AP Approval - NEW]
        AP_QUEUE_VIEW --> PENDING_BILLS[Pending Bills from Vendors]
        PENDING_BILLS --> PM_REVIEW_BILL{PM Reviews Bill?}
        PM_REVIEW_BILL -->|Approve| POST_BILL[Post AP Bill]
        PM_REVIEW_BILL -->|Reject| REJECT_BILL[Return to AP]
        PM_REVIEW_BILL -->|Hold| HOLD_BILL[Place on Hold]
    end

    %% SUBCONTRACTS
    subgraph SUBS[Subcontract Visibility - NEW]
        BOARD --> SUB_VIEW[View Subcontracts per Job]
        SUB_VIEW --> SUB_POS[Outstanding Sub POs]
        SUB_VIEW --> SUB_PAY[Pay Application Status]
        SUB_VIEW --> SUB_EXTRAS[Sub Change Orders]
    end

    %% CLOSEOUT
    subgraph CLOSEOUT[Project Closeout - NEW]
        FIELD_EXEC --> DEMOB{Demobilize?}
        DEMOB -->|Yes| PUNCH_LIST[Create Punch List - NEW]
        PUNCH_LIST --> WALKTHROUGH[Final Walkthrough]
        WALKTHROUGH --> DEFECT_FIX{All Defects Fixed?}
        DEFECT_FIX -->|No| REWORK[Rework Items]
        REWORK --> WALKTHROUGH
        DEFECT_FIX -->|Yes| FINAL_BILLING[Final Billing + Retainage Release]
        FINAL_BILLING --> LIEN_WAIVER[Collect Lien Waivers]
        LIEN_WAIVER --> WARRANTY_REG[Register Warranty]
        WARRANTY_REG --> JOB_CLOSED((Job Closed))
    end

    %% CLIENT PORTAL
    subgraph CLIENT[Client Portal - NEW]
        CLIENT_PORTAL --> CLIENT_DASH[Project Status Dashboard]
        CLIENT_DASH --> CLIENT_SUBMITTALS[Review Submittals]
        CLIENT_DASH --> CLIENT_COS[Review Change Orders]
        CLIENT_DASH --> CLIENT_INVOICES[View Invoices / Make Payments]
        CLIENT_DASH --> CLIENT_PHOTOS[Photo Gallery]
    end

    %% EXTERNAL INTEGRATIONS
    subgraph INTEGRATIONS[External Systems]
        PLEXXIS_ERP[(Plexxis ERP)]
        M365[(Microsoft 365)]
        CLAUDE_AI[(Claude AI)]
        FISHBOWL[(Fishbowl Inventory)]
        MAILGUN[(Mailgun Email)]
    end

    PLEXXIS_CHAIN -.-> PLEXXIS_ERP
    PO_PLEXXIS -.-> PLEXXIS_ERP
    SOV_PUSH -.-> PLEXXIS_ERP
    CO_PUSH -.-> PLEXXIS_ERP
    TM_PUSH -.-> PLEXXIS_ERP
    CREATE_INVOICE -.-> PLEXXIS_ERP
    BID_EVENT -.-> M365
    AI_PARSE -.-> CLAUDE_AI
    DISPATCH_AGENT -.-> CLAUDE_AI
    INBOX_VIEW -.-> MAILGUN
    INVENTORY_VIEW -.-> FISHBOWL

    classDef new fill:#1a0a2e,stroke:#7c3aed,color:#bf5af2
    classDef integration fill:#0a2615,stroke:#166534,color:#00ff88

    class CLIENT_PORTAL,CLIENT_DASH,CLIENT_SUBMITTALS,CLIENT_COS,CLIENT_INVOICES,CLIENT_PHOTOS new
    class CO_CREATE,CO_DUAL,CO_APPROVE,CO_PUSH,CO_REJECT new
    class DAILY_REPORT,REPORT_FIELDS,SAFETY_CHECK,INCIDENT_REPORT,SUBMIT_REPORT new
    class DRAFT_INVOICE,PM_APPROVE_INV,BRIAN_APPROVE,CREATE_INVOICE,SEND_INVOICE,TRACK_AR new
    class AP_QUEUE_VIEW,PENDING_BILLS,PM_REVIEW_BILL,POST_BILL,REJECT_BILL,HOLD_BILL new
    class SUB_VIEW,SUB_POS,SUB_PAY,SUB_EXTRAS new
    class PUNCH_LIST,WALKTHROUGH,DEFECT_FIX,REWORK,FINAL_BILLING,LIEN_WAIVER,WARRANTY_REG,JOB_CLOSED new
    class MONTH_END,SAFETY_DASH,SUBMIT_GC,GC_REVIEW,REVISE_PKG new
    class PLEXXIS_ERP,M365,CLAUDE_AI,FISHBOWL,MAILGUN integration
```

---

## Main Flows

### 1. Authentication & Role Routing
Users authenticate via JWT. Role determines entry point: Admin/PM/Office → full Dashboard; Field → simplified daily ticket portal; Client/GC → limited project visibility portal (new).

### 2. Bid → Job Lifecycle
Bids enter via M365 calendar sync. When won, they promote to a job in both the Board and Plexxis ERP. Genesis onboarding begins: contract upload → AI parsing → intake form → pricing worksheet → Plexxis push (jobs → contract → budget).

### 3. Materials & Submittals (Parallel)
PM adds notes and vendors to each material line. Two parallel tracks:
- **PO Track:** Lines group by vendor → PO PDF → email to vendor → push to Plexxis
- **Submittal Track:** Package builder assembles manufacturer docs → export PDF → submit to GC for approval

### 4. Field Execution
Logistics (deliveries, scaffolding, equipment) coordinate mobilization. Field crews submit daily reports with hours, tasks, weather, safety incidents, and photos. T&M tickets push costs to Plexxis.

### 5. Billing & Invoicing
Progress billing cycles bill against SOV lines with retainage. Invoices: draft → PM approves → Brian approves → AR created → sent to GC. AP bills flow through PM approval queue.

### 6. Closeout
Punch list → final walkthrough → defect rework → final billing → retainage release → lien waivers → warranty registration → job closed.

---

## Module Completion Status

| Module | Status | % |
|--------|--------|---|
| Job Management | Functional | 85% |
| Genesis / Budgeting | Functional (bugs fixed) | 75% |
| SOV Config | Complete | 100% |
| Job Grades | Complete | 100% |
| Materials & POs | Functional | 75% |
| Submittals | Functional | 75% |
| Logistics | Partial | 60% |
| Billing | Partial | 50% |
| T&M Tickets | Partial | 65% |
| Inventory | Partial | 50% |
| Bid Calendar | Partial | 35% |
| Plexxis Integration | Functional | 80% |
| Change Orders | **Not built** | 0% |
| Subcontracts | **Not built** | 0% |
| AP Approval Queue | **Not built** | 0% |
| Client Portal | **Not built** | 0% |
| Field Reporting | **Not built** | 0% |
| Safety/Compliance | **Not built** | 0% |
| Closeout/Punch Lists | **Not built** | 0% |
| Crew Scheduling | **Not built** | 0% |
| Month-End Dashboard | **Not built** | 0% |

---

## External Integrations

| System | Purpose | Status |
|--------|---------|--------|
| **Plexxis ERP** | Job/contract/budget/PO sync via DataVerse API | Active |
| **Microsoft 365** | Bid calendar sync via Graph API | Active |
| **Claude AI** | Contract parsing, job grading, submittal generation, web search coworker | Active |
| **Fishbowl** | Inventory sync (parts catalog, stock levels) | Active |
| **Mailgun** | Email ingestion (inbox), PO email to vendors | Active |
