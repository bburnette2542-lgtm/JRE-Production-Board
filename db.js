const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data', 'production.db');
const dataDir = path.dirname(DB_PATH);
if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });

const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    display_name TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'pm',
    created_at TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS jobs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    location TEXT,
    division TEXT NOT NULL,
    crew TEXT,
    labor_type TEXT,
    pm TEXT NOT NULL,
    site_super TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    start_date TEXT NOT NULL,
    end_date TEXT NOT NULL,
    progress INTEGER DEFAULT 0,
    notes TEXT,
    next_milestone TEXT,
    parent_id INTEGER REFERENCES jobs(id) ON DELETE CASCADE,
    created_by INTEGER REFERENCES users(id),
    updated_at TEXT DEFAULT (datetime('now')),
    created_at TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS job_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id INTEGER REFERENCES jobs(id),
    changed_by INTEGER REFERENCES users(id),
    field_name TEXT NOT NULL,
    old_value TEXT,
    new_value TEXT,
    changed_at TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS inbox_emails (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sender TEXT,
    subject TEXT,
    body_text TEXT,
    raw_from TEXT,
    status TEXT DEFAULT 'pending',
    parsed_at TEXT,
    received_at TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS inbox_suggestions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email_id INTEGER REFERENCES inbox_emails(id) ON DELETE CASCADE,
    job_id INTEGER REFERENCES jobs(id),
    job_name TEXT,
    field_name TEXT NOT NULL,
    current_value TEXT,
    suggested_value TEXT,
    reason TEXT,
    status TEXT DEFAULT 'pending',
    reviewed_by INTEGER REFERENCES users(id),
    reviewed_at TEXT,
    created_at TEXT DEFAULT (datetime('now'))
  );

  -- ═══════════════════════════════════════════
  -- PHASE 2A: FISHBOWL INVENTORY TABLES
  -- ═══════════════════════════════════════════

  -- Cached Fishbowl part catalog
  CREATE TABLE IF NOT EXISTS fb_parts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    fb_part_id INTEGER,
    part_number TEXT UNIQUE NOT NULL,
    description TEXT,
    category TEXT,
    uom TEXT,
    active INTEGER DEFAULT 1,
    avg_cost REAL DEFAULT 0,
    std_cost REAL DEFAULT 0,
    last_cost REAL DEFAULT 0,
    vendor TEXT,
    synced_at TEXT DEFAULT (datetime('now'))
  );

  -- Cached Fishbowl inventory levels
  CREATE TABLE IF NOT EXISTS fb_inventory (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    part_number TEXT NOT NULL,
    location_name TEXT,
    qty_on_hand REAL DEFAULT 0,
    qty_allocated REAL DEFAULT 0,
    qty_available REAL DEFAULT 0,
    qty_on_order REAL DEFAULT 0,
    synced_at TEXT DEFAULT (datetime('now')),
    UNIQUE(part_number, location_name)
  );

  -- Cycle count records (Sean's physical counts vs Fishbowl)
  CREATE TABLE IF NOT EXISTS inventory_counts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    part_number TEXT NOT NULL,
    part_description TEXT,
    location_name TEXT,
    system_qty REAL,
    counted_qty REAL NOT NULL,
    variance REAL,
    variance_pct REAL,
    counted_by INTEGER REFERENCES users(id),
    counted_by_name TEXT,
    notes TEXT,
    status TEXT DEFAULT 'pending',
    reviewed_by INTEGER REFERENCES users(id),
    reviewed_at TEXT,
    counted_at TEXT DEFAULT (datetime('now'))
  );

  -- Storage locations and capacity (Phase 2B foundation)
  CREATE TABLE IF NOT EXISTS storage_locations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT UNIQUE NOT NULL,
    description TEXT,
    facility TEXT NOT NULL,
    zone_type TEXT,
    sq_feet REAL DEFAULT 0,
    covered INTEGER DEFAULT 0,
    conditioned INTEGER DEFAULT 0,
    max_pallets INTEGER DEFAULT 0,
    current_utilization REAL DEFAULT 0,
    notes TEXT,
    updated_at TEXT DEFAULT (datetime('now'))
  );

  -- ═══════════════════════════════════════════
  -- PHASE 2E: STORED MATERIAL BILLING ENGINE
  -- ═══════════════════════════════════════════

  -- Monthly billing cycles
  CREATE TABLE IF NOT EXISTS billing_cycles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    cycle_month INTEGER NOT NULL,
    cycle_year INTEGER NOT NULL,
    target_date TEXT NOT NULL,
    aggressiveness INTEGER DEFAULT 100,
    status TEXT DEFAULT 'draft',
    total_billable REAL DEFAULT 0,
    total_cost REAL DEFAULT 0,
    total_margin REAL DEFAULT 0,
    items_count INTEGER DEFAULT 0,
    notes TEXT,
    generated_by INTEGER REFERENCES users(id),
    generated_at TEXT,
    submitted_by INTEGER REFERENCES users(id),
    submitted_at TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now')),
    UNIQUE(cycle_month, cycle_year)
  );

  -- Individual material billing line items within a cycle
  CREATE TABLE IF NOT EXISTS billing_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    cycle_id INTEGER NOT NULL REFERENCES billing_cycles(id) ON DELETE CASCADE,
    job_id INTEGER NOT NULL REFERENCES jobs(id),
    job_name TEXT,
    job_number TEXT,
    division TEXT,
    pm TEXT,
    material_status TEXT,
    contract_value REAL DEFAULT 0,
    material_cost REAL DEFAULT 0,
    billable_amount REAL DEFAULT 0,
    margin_amount REAL DEFAULT 0,
    margin_pct REAL DEFAULT 0,
    has_photos INTEGER DEFAULT 0,
    has_bill_of_sale INTEGER DEFAULT 0,
    has_coi INTEGER DEFAULT 0,
    doc_complete INTEGER DEFAULT 0,
    item_status TEXT DEFAULT 'pending',
    notes TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
  );

  -- ═══════════════════════════════════════════
  -- PHASE 3A: BID CALENDAR & JOB GENESIS
  -- ═══════════════════════════════════════════

  -- Local metadata layer on top of M365 "JRE Bids" calendar events
  CREATE TABLE IF NOT EXISTS bids (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event_id TEXT UNIQUE NOT NULL,        -- M365 calendar event ID
    result TEXT DEFAULT 'Pending',        -- Win / Loss / Pending / No-Bid
    estimator TEXT,                        -- Assigned estimator
    division TEXT,                         -- JRE division suggestion
    estimated_amount REAL,                 -- Submitted bid amount
    board_notes TEXT,                      -- Board-only notes
    linked_job_id INTEGER REFERENCES jobs(id),  -- Populated on promote to job
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
  );

  -- Job Genesis onboarding checklist (10 steps per job)
  CREATE TABLE IF NOT EXISTS genesis_steps (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    step_num INTEGER NOT NULL,
    step_name TEXT NOT NULL,
    step_owner TEXT,
    completed INTEGER DEFAULT 0,
    completed_by TEXT,
    completed_at TEXT,
    notes TEXT,
    UNIQUE(job_id, step_num)
  );

  -- ═══════════════════════════════════════════
  -- GENESIS INTAKE: CONTRACT DOCUMENTS + AI PARSE
  -- ═══════════════════════════════════════════

  CREATE TABLE IF NOT EXISTS job_documents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    doc_type TEXT NOT NULL DEFAULT 'contract',
    file_name TEXT NOT NULL,
    file_data TEXT,
    mime_type TEXT DEFAULT 'application/pdf',
    file_size INTEGER DEFAULT 0,
    uploaded_by TEXT,
    parse_status TEXT DEFAULT 'pending',
    parsed_data TEXT,
    parse_error TEXT,
    created_at TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS genesis_intake (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id INTEGER UNIQUE NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    doc_id INTEGER REFERENCES job_documents(id),
    contract_value REAL,
    gc_name TEXT,
    gc_contact_name TEXT,
    gc_contact_email TEXT,
    location TEXT,
    scope_notes TEXT,
    start_date TEXT,
    end_date TEXT,
    confidence TEXT,
    status TEXT DEFAULT 'empty',
    plexxis_budget_id TEXT,
    pushed_at TEXT,
    pushed_by TEXT,
    updated_at TEXT DEFAULT (datetime('now'))
  );

  -- ═══════════════════════════════════════════
  -- GENESIS PRICING: WORKSHEET LINE ITEMS
  -- ═══════════════════════════════════════════

  CREATE TABLE IF NOT EXISTS job_worksheet_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    source TEXT NOT NULL,
    category TEXT,
    description TEXT NOT NULL,
    qty REAL,
    unit TEXT,
    unit_cost REAL,
    extended_cost REAL NOT NULL,
    cost_with_tax REAL,
    cost_code TEXT NOT NULL,
    tab TEXT NOT NULL,
    expense_type TEXT NOT NULL,
    cost_uom TEXT,
    labor_hours REAL,
    plexxis_item_code TEXT,
    item_dimension TEXT,
    subsection TEXT,
    sort_order INTEGER DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now'))
  );

  -- ═══════════════════════════════════════════
  -- SCOPE PRODUCT CATALOG (for web-based scope forms)
  -- ═══════════════════════════════════════════

  CREATE TABLE IF NOT EXISTS scope_products (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    division TEXT NOT NULL,
    description TEXT NOT NULL,
    default_unit TEXT DEFAULT 'EA',
    default_unit_cost REAL,
    plexxis_item_code TEXT,
    category TEXT,
    sort_order INTEGER DEFAULT 0,
    active INTEGER DEFAULT 1,
    created_at TEXT DEFAULT (datetime('now')),
    UNIQUE(division, description)
  );

  -- Seed scope products per division (INSERT OR IGNORE based on division+description uniqueness)
  INSERT OR IGNORE INTO scope_products (division, description, default_unit, default_unit_cost, category, sort_order) VALUES
    -- Siding & Trim
    ('Siding & Trim', 'LP SmartSide Panel 4x8', 'SHT', 42.00, 'Panels', 1),
    ('Siding & Trim', 'LP SmartSide Panel 4x9', 'SHT', 47.00, 'Panels', 2),
    ('Siding & Trim', 'LP SmartSide Panel 4x10', 'SHT', 52.00, 'Panels', 3),
    ('Siding & Trim', 'HardiePlank Lap Siding', 'SHT', 38.00, 'Panels', 4),
    ('Siding & Trim', 'LP SmartSide Trim 1x4', 'LF', 1.85, 'Trim', 10),
    ('Siding & Trim', 'LP SmartSide Trim 1x6', 'LF', 2.50, 'Trim', 11),
    ('Siding & Trim', 'LP SmartSide Trim 1x8', 'LF', 3.25, 'Trim', 12),
    ('Siding & Trim', 'LP SmartSide Trim 1x12', 'LF', 5.50, 'Trim', 13),
    ('Siding & Trim', 'Azek PVC Trim Board', 'LF', 4.75, 'Trim', 14),
    ('Siding & Trim', 'J-Channel', 'LF', 1.25, 'Accessories', 20),
    ('Siding & Trim', 'Starter Strip', 'LF', 0.85, 'Accessories', 21),
    ('Siding & Trim', 'House Wrap / WRB', 'RL', 165.00, 'Accessories', 22),
    ('Siding & Trim', 'Fasteners (nails/screws)', 'BX', 45.00, 'Accessories', 23),
    ('Siding & Trim', 'Caulk / Sealant', 'CS', 85.00, 'Accessories', 24),
    ('Siding & Trim', 'Flashing - Z/L/J Channel', 'LF', 1.50, 'Accessories', 25),
    -- Joint Sealants
    ('Joint Sealants', 'Silicone Sealant', 'TB', 8.50, 'Sealants', 1),
    ('Joint Sealants', 'Urethane Sealant', 'TB', 7.25, 'Sealants', 2),
    ('Joint Sealants', 'Hybrid Sealant', 'TB', 9.00, 'Sealants', 3),
    ('Joint Sealants', 'Backer Rod 1/2"', 'LF', 0.08, 'Accessories', 10),
    ('Joint Sealants', 'Backer Rod 3/4"', 'LF', 0.10, 'Accessories', 11),
    ('Joint Sealants', 'Backer Rod 1"', 'LF', 0.14, 'Accessories', 12),
    ('Joint Sealants', 'Primer', 'QT', 22.00, 'Accessories', 13),
    ('Joint Sealants', 'Bond Breaker Tape', 'RL', 15.00, 'Accessories', 14),
    -- Air & Water Barrier
    ('Air & Water Barrier', 'Fluid-Applied Air Barrier', 'GL', 85.00, 'Barrier', 1),
    ('Air & Water Barrier', 'Sheet Membrane', 'RL', 225.00, 'Barrier', 2),
    ('Air & Water Barrier', 'Primer / Adhesive', 'GL', 65.00, 'Barrier', 3),
    ('Air & Water Barrier', 'Detail Membrane / Flashing', 'RL', 120.00, 'Barrier', 4),
    ('Air & Water Barrier', 'Transition Strips', 'LF', 3.50, 'Accessories', 10),
    ('Air & Water Barrier', 'Termination Bars', 'LF', 2.25, 'Accessories', 11),
    ('Air & Water Barrier', 'Sealant / Mastic', 'TB', 8.00, 'Accessories', 12),
    -- Waterproofing
    ('Waterproofing', 'Sheet Waterproofing Membrane', 'RL', 285.00, 'Membrane', 1),
    ('Waterproofing', 'Fluid-Applied Waterproofing', 'GL', 95.00, 'Membrane', 2),
    ('Waterproofing', 'Drainage Board', 'SHT', 32.00, 'Accessories', 10),
    ('Waterproofing', 'Primer', 'GL', 55.00, 'Accessories', 11),
    ('Waterproofing', 'Detail Membrane / Flashing', 'RL', 130.00, 'Accessories', 12),
    ('Waterproofing', 'Termination Bars', 'LF', 2.25, 'Accessories', 13),
    ('Waterproofing', 'Protection Board', 'SHT', 28.00, 'Accessories', 14);

  -- ═══════════════════════════════════════════
  -- MATERIAL CATALOG (canonical items from Material Mapping Framework)
  -- ═══════════════════════════════════════════

  CREATE TABLE IF NOT EXISTS material_catalog (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    canonical_name TEXT NOT NULL,
    plexxis_item_code TEXT,
    expense_type TEXT NOT NULL,
    cost_code TEXT NOT NULL,
    uom TEXT,
    cost_uom TEXT,
    division TEXT NOT NULL,
    category TEXT,
    item_dimension TEXT,
    aliases TEXT,
    active INTEGER DEFAULT 1,
    notes TEXT,
    default_unit_cost REAL,
    sort_order INTEGER DEFAULT 0,
    pushed_to_plexxis INTEGER DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now')),
    UNIQUE(canonical_name, division)
  );

  CREATE TABLE IF NOT EXISTS material_aliases (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    alias TEXT NOT NULL,
    canonical_name TEXT NOT NULL,
    plexxis_item_code TEXT,
    division TEXT,
    cost_code TEXT,
    UNIQUE(alias, division)
  );

  -- Seed material catalog with canonical items per division
  -- EIFS division (07.20)
  INSERT OR IGNORE INTO material_catalog (canonical_name, plexxis_item_code, expense_type, cost_code, uom, cost_uom, division, category, item_dimension, sort_order) VALUES
    ('RS SM WRB (Rollershield)', 'EIFS-WRB-RS', 'M', '07.20.02', 'BKTS', '1 BKTS', 'EIFS', 'WRB', NULL, 1),
    ('RS LG WRB (Rollershield)', 'EIFS-WRB-RS-LG', 'M', '07.20.02', 'BKTS', '1 BKTS', 'EIFS', 'WRB', NULL, 2),
    ('Felt Paper WRB', 'EIFS-WRB-FELT', 'M', '07.20.02', 'RL', '1 RL', 'EIFS', 'WRB', NULL, 3),
    ('Tyvek House Wrap', 'EIFS-WRB-TYVEK', 'M', '07.20.02', 'RL', '1 RL', 'EIFS', 'WRB', NULL, 4),
    ('MBB Base Coat', 'EIFS-BC-MBB', 'M', '07.20.02', 'BAG', '1 BAG', 'EIFS', 'BASECOAT', NULL, 10),
    ('MBB Plus Base Coat', 'EIFS-BC-MBBP', 'M', '07.20.02', 'BAG', '1 BAG', 'EIFS', 'BASECOAT', NULL, 11),
    ('MBB Gold Base Coat', 'EIFS-BC-MBBG', 'M', '07.20.02', 'BAG', '1 BAG', 'EIFS', 'BASECOAT', NULL, 12),
    ('Standard Mesh 38x150', 'EIFS-MESH-38', 'M', '07.20.02', 'RL', '1 RL', 'EIFS', 'MESH', NULL, 20),
    ('Standard Mesh 48x150', 'EIFS-MESH-48', 'M', '07.20.02', 'RL', '1 RL', 'EIFS', 'MESH', NULL, 21),
    ('Detail Mesh 9.5x150', 'EIFS-MESH-DET', 'M', '07.20.02', 'RL', '1 RL', 'EIFS', 'MESH', NULL, 22),
    ('Hi-Impact Mesh', 'EIFS-MESH-HI', 'M', '07.20.02', 'RL', '1 RL', 'EIFS', 'MESH', NULL, 23),
    ('EPS 1 in', 'EIFS-EPS-1', 'M', '07.20.02', 'SHT', '1 SF', 'EIFS', 'EPS', '1"', 30),
    ('EPS 1.5 in', 'EIFS-EPS-15', 'M', '07.20.02', 'SHT', '1 SF', 'EIFS', 'EPS', '1.5"', 31),
    ('EPS 2 in', 'EIFS-EPS-2', 'M', '07.20.02', 'SHT', '1 SF', 'EIFS', 'EPS', '2"', 32),
    ('EPS 2.5 in', 'EIFS-EPS-25', 'M', '07.20.02', 'SHT', '1 SF', 'EIFS', 'EPS', '2.5"', 33),
    ('EPS 3 in', 'EIFS-EPS-3', 'M', '07.20.02', 'SHT', '1 SF', 'EIFS', 'EPS', '3"', 34),
    ('EPS 4 in', 'EIFS-EPS-4', 'M', '07.20.02', 'SHT', '1 SF', 'EIFS', 'EPS', '4"', 35),
    ('Primer', 'EIFS-PRIMER', 'M', '07.20.02', 'GL', '1 GL', 'EIFS', 'FINISH', NULL, 40),
    ('Finish Coat', 'EIFS-FINISH', 'M', '07.20.02', 'PAIL', '1 PAIL', 'EIFS', 'FINISH', NULL, 41),
    ('EPS Adhesive', 'EIFS-ADH', 'M', '07.20.02', 'BAG', '1 BAG', 'EIFS', 'ADHESIVE', NULL, 45),
    ('Drip Edge / Starter Track', 'EIFS-DRIP', 'M', '07.20.02', 'LF', '1 LF', 'EIFS', 'ACCESSORIES', NULL, 50),
    ('Corner Bead', 'EIFS-CORNER', 'M', '07.20.02', 'LF', '1 LF', 'EIFS', 'ACCESSORIES', NULL, 51),
    ('Expansion Joint', 'EIFS-EXP', 'M', '07.20.02', 'LF', '1 LF', 'EIFS', 'ACCESSORIES', NULL, 52),
    ('Sealant / Caulk', 'EIFS-CAULK', 'M', '07.20.02', 'TB', '1 TB', 'EIFS', 'ACCESSORIES', NULL, 53),
    ('Fasteners / Washers', 'EIFS-FAST', 'M', '07.20.02', 'BX', '1 BX', 'EIFS', 'ACCESSORIES', NULL, 54),
    ('Delivery / Freight', 'EIFS-FREIGHT', 'M', '07.20.02', 'LS', '1 LS', 'EIFS', 'FREIGHT', NULL, 90),
    ('Misc Expense', 'EIFS-MISC', 'M', '07.20.02', 'LS', '1 LS', 'EIFS', 'MISC', NULL, 91),
    ('EIFS Field Labor (Sub)', 'EIFS-SUB-LABOR', 'S', '07.20.04', 'SF', '1 SF', 'EIFS', 'SUB LABOR', NULL, 100),
    ('EIFS Caulking Sub', 'EIFS-SUB-CAULK', 'S', '07.20.04', 'LF', '1 LF', 'EIFS', 'SUB LABOR', NULL, 101),
    ('EIFS DEFS Labor (Sub)', 'EIFS-SUB-DEFS', 'S', '07.20.04', 'SF', '1 SF', 'EIFS', 'SUB LABOR', NULL, 102),
    ('Scaffolding', 'EIFS-SCAFFOLD', 'E', '07.20.00', 'LF', '1 LF', 'EIFS', 'EQUIPMENT', 'MONTH', 110),
    ('Boom Lift', 'EIFS-BOOM', 'E', '07.20.00', 'MO', '1 MO', 'EIFS', 'EQUIPMENT', 'MONTH', 111),
    ('Consumables', 'EIFS-CONSUM', 'E', '07.20.00', 'LS', '1 LS', 'EIFS', 'EQUIPMENT', NULL, 112);

  -- MASONRY division (04.20)
  INSERT OR IGNORE INTO material_catalog (canonical_name, plexxis_item_code, expense_type, cost_code, uom, cost_uom, division, category, item_dimension, sort_order) VALUES
    ('Modular Brick', 'MAS-BRICK-MOD', 'M', '04.20.02', 'M', '1 M', 'MASONRY', 'BRICK', NULL, 1),
    ('Queen Brick', 'MAS-BRICK-QN', 'M', '04.20.02', 'M', '1 M', 'MASONRY', 'BRICK', NULL, 2),
    ('Utility Brick', 'MAS-BRICK-UTIL', 'M', '04.20.02', 'M', '1 M', 'MASONRY', 'BRICK', NULL, 3),
    ('King Brick', 'MAS-BRICK-KING', 'M', '04.20.02', 'M', '1 M', 'MASONRY', 'BRICK', NULL, 4),
    ('CMU 8x8x16', 'MAS-CMU-8', 'M', '04.20.02', 'EA', '1 EA', 'MASONRY', 'CMU', NULL, 10),
    ('CMU 12x8x16', 'MAS-CMU-12', 'M', '04.20.02', 'EA', '1 EA', 'MASONRY', 'CMU', NULL, 11),
    ('Split Face Block', 'MAS-SPLIT', 'M', '04.20.02', 'EA', '1 EA', 'MASONRY', 'CMU', NULL, 12),
    ('Type S Mortar', 'MAS-MORTAR-S', 'M', '04.20.02', 'BAG', '1 BAG', 'MASONRY', 'MORTAR', NULL, 20),
    ('Type N Mortar', 'MAS-MORTAR-N', 'M', '04.20.02', 'BAG', '1 BAG', 'MASONRY', 'MORTAR', NULL, 21),
    ('Grout', 'MAS-GROUT', 'M', '04.20.02', 'BAG', '1 BAG', 'MASONRY', 'MORTAR', NULL, 22),
    ('Sand', 'MAS-SAND', 'M', '04.20.02', 'TON', '1 TON', 'MASONRY', 'MORTAR', NULL, 23),
    ('Rebar #4', 'MAS-REBAR-4', 'M', '04.20.02', 'LF', '1 LF', 'MASONRY', 'REINFORCEMENT', NULL, 30),
    ('Rebar #5', 'MAS-REBAR-5', 'M', '04.20.02', 'LF', '1 LF', 'MASONRY', 'REINFORCEMENT', NULL, 31),
    ('Wire Ties', 'MAS-TIES', 'M', '04.20.02', 'BX', '1 BX', 'MASONRY', 'REINFORCEMENT', NULL, 32),
    ('Horiz Joint Reinforcement', 'MAS-LADDER', 'M', '04.20.02', 'LF', '1 LF', 'MASONRY', 'REINFORCEMENT', NULL, 33),
    ('Masonry Anchors', 'MAS-ANCHOR', 'M', '04.20.02', 'EA', '1 EA', 'MASONRY', 'REINFORCEMENT', NULL, 34),
    ('Flashing', 'MAS-FLASH', 'M', '04.20.02', 'LF', '1 LF', 'MASONRY', 'ACCESSORIES', NULL, 40),
    ('Lintels', 'MAS-LINTEL', 'M', '04.20.02', 'LF', '1 LF', 'MASONRY', 'ACCESSORIES', NULL, 41),
    ('Wall Ties', 'MAS-WALL-TIE', 'M', '04.20.02', 'EA', '1 EA', 'MASONRY', 'ACCESSORIES', NULL, 42),
    ('Weep Holes / Vents', 'MAS-WEEP', 'M', '04.20.02', 'EA', '1 EA', 'MASONRY', 'ACCESSORIES', NULL, 43),
    ('Delivery / Freight', 'MAS-FREIGHT', 'M', '04.20.02', 'LS', '1 LS', 'MASONRY', 'FREIGHT', NULL, 90),
    ('Misc Expense', 'MAS-MISC', 'M', '04.20.02', 'LS', '1 LS', 'MASONRY', 'MISC', NULL, 91),
    ('Brick Labor (JRE Crew)', 'MAS-LAB-JRE', 'L', '04.20.01', 'SF', '1 SF', 'MASONRY', 'JRE LABOR', NULL, 100),
    ('Block Labor (JRE Crew)', 'MAS-LAB-JRE-BLK', 'L', '04.20.01', 'SF', '1 SF', 'MASONRY', 'JRE LABOR', NULL, 101),
    ('MMA Sub Labor', 'MAS-SUB-MMA', 'S', '04.20.04', 'SF', '1 SF', 'MASONRY', 'SUB LABOR', NULL, 105),
    ('Masonry Sub Labor', 'MAS-SUB-GEN', 'S', '04.20.04', 'SF', '1 SF', 'MASONRY', 'SUB LABOR', NULL, 106),
    ('Scaffolding', 'MAS-SCAFFOLD', 'E', '04.20.00', 'LF', '1 LF', 'MASONRY', 'EQUIPMENT', 'MONTH', 110),
    ('Forklift', 'MAS-FORKLIFT', 'E', '04.20.00', 'MO', '1 MO', 'MASONRY', 'EQUIPMENT', 'MONTH', 111),
    ('Mortar Mixer', 'MAS-MIXER', 'E', '04.20.00', 'MO', '1 MO', 'MASONRY', 'EQUIPMENT', 'MONTH', 112),
    ('Consumables', 'MAS-CONSUM', 'E', '04.20.00', 'LS', '1 LS', 'MASONRY', 'EQUIPMENT', NULL, 113);

  -- STONE division (04.72)
  INSERT OR IGNORE INTO material_catalog (canonical_name, plexxis_item_code, expense_type, cost_code, uom, cost_uom, division, category, item_dimension, sort_order) VALUES
    ('Natural Stone Veneer', 'STN-NAT', 'M', '04.72.02', 'SF', '1 SF', 'STONE', 'STONE', NULL, 1),
    ('Manufactured Stone', 'STN-MFG', 'M', '04.72.02', 'SF', '1 SF', 'STONE', 'STONE', NULL, 2),
    ('Stone Corners', 'STN-CORNER', 'M', '04.72.02', 'LF', '1 LF', 'STONE', 'STONE', NULL, 3),
    ('Stone Sills / Caps', 'STN-SILL', 'M', '04.72.02', 'LF', '1 LF', 'STONE', 'STONE', NULL, 4),
    ('Thin-Set Mortar', 'STN-THINSET', 'M', '04.72.02', 'BAG', '1 BAG', 'STONE', 'MORTAR', NULL, 10),
    ('Type S Mortar', 'STN-MORTAR-S', 'M', '04.72.02', 'BAG', '1 BAG', 'STONE', 'MORTAR', NULL, 11),
    ('Grout', 'STN-GROUT', 'M', '04.72.02', 'BAG', '1 BAG', 'STONE', 'MORTAR', NULL, 12),
    ('Metal Lath', 'STN-LATH', 'M', '04.72.02', 'SF', '1 SF', 'STONE', 'SUBSTRATE', NULL, 20),
    ('WRB / Weather Barrier', 'STN-WRB', 'M', '04.72.02', 'SF', '1 SF', 'STONE', 'SUBSTRATE', NULL, 21),
    ('Weep Screed', 'STN-WEEP', 'M', '04.72.02', 'LF', '1 LF', 'STONE', 'SUBSTRATE', NULL, 22),
    ('Stone Sealer', 'STN-SEALER', 'M', '04.72.02', 'GL', '1 GL', 'STONE', 'ACCESSORIES', NULL, 30),
    ('Delivery / Freight', 'STN-FREIGHT', 'M', '04.72.02', 'LS', '1 LS', 'STONE', 'FREIGHT', NULL, 90),
    ('Misc Expense', 'STN-MISC', 'M', '04.72.02', 'LS', '1 LS', 'STONE', 'MISC', NULL, 91),
    ('Stone Install (Sub)', 'STN-SUB', 'S', '04.72.04', 'SF', '1 SF', 'STONE', 'SUB LABOR', NULL, 100),
    ('Scaffolding', 'STN-SCAFFOLD', 'E', '04.72.00', 'LF', '1 LF', 'STONE', 'EQUIPMENT', 'MONTH', 110),
    ('Wet Saw', 'STN-SAW', 'E', '04.72.00', 'MO', '1 MO', 'STONE', 'EQUIPMENT', 'MONTH', 111),
    ('Consumables', 'STN-CONSUM', 'E', '04.72.00', 'LS', '1 LS', 'STONE', 'EQUIPMENT', NULL, 112);

  -- SIDING division (07.46)
  INSERT OR IGNORE INTO material_catalog (canonical_name, plexxis_item_code, expense_type, cost_code, uom, cost_uom, division, category, item_dimension, sort_order) VALUES
    ('LP SmartSide Panel 4x8', 'SID-LP-48', 'M', '07.46.02', 'SHT', '1 SHT', 'SIDING', 'PANELS', NULL, 1),
    ('LP SmartSide Panel 4x9', 'SID-LP-49', 'M', '07.46.02', 'SHT', '1 SHT', 'SIDING', 'PANELS', NULL, 2),
    ('LP SmartSide Panel 4x10', 'SID-LP-410', 'M', '07.46.02', 'SHT', '1 SHT', 'SIDING', 'PANELS', NULL, 3),
    ('HardiePlank Lap Siding', 'SID-HARDIE', 'M', '07.46.02', 'SHT', '1 SHT', 'SIDING', 'PANELS', NULL, 4),
    ('LP SmartSide Trim 1x4', 'SID-TRIM-14', 'M', '07.46.02', 'LF', '1 LF', 'SIDING', 'TRIM', NULL, 10),
    ('LP SmartSide Trim 1x6', 'SID-TRIM-16', 'M', '07.46.02', 'LF', '1 LF', 'SIDING', 'TRIM', NULL, 11),
    ('LP SmartSide Trim 1x8', 'SID-TRIM-18', 'M', '07.46.02', 'LF', '1 LF', 'SIDING', 'TRIM', NULL, 12),
    ('LP SmartSide Trim 1x12', 'SID-TRIM-112', 'M', '07.46.02', 'LF', '1 LF', 'SIDING', 'TRIM', NULL, 13),
    ('Azek PVC Trim', 'SID-AZEK', 'M', '07.46.02', 'LF', '1 LF', 'SIDING', 'TRIM', NULL, 14),
    ('J-Channel', 'SID-JCHAN', 'M', '07.46.02', 'LF', '1 LF', 'SIDING', 'ACCESSORIES', NULL, 20),
    ('Starter Strip', 'SID-STARTER', 'M', '07.46.02', 'LF', '1 LF', 'SIDING', 'ACCESSORIES', NULL, 21),
    ('House Wrap / WRB', 'SID-WRAP', 'M', '07.46.02', 'RL', '1 RL', 'SIDING', 'ACCESSORIES', NULL, 22),
    ('Fasteners (nails/screws)', 'SID-FAST', 'M', '07.46.02', 'BX', '1 BX', 'SIDING', 'ACCESSORIES', NULL, 23),
    ('Caulk / Sealant', 'SID-CAULK', 'M', '07.46.02', 'CS', '1 CS', 'SIDING', 'ACCESSORIES', NULL, 24),
    ('Flashing', 'SID-FLASH', 'M', '07.46.02', 'LF', '1 LF', 'SIDING', 'ACCESSORIES', NULL, 25),
    ('Delivery / Freight', 'SID-FREIGHT', 'M', '07.46.02', 'LS', '1 LS', 'SIDING', 'FREIGHT', NULL, 90),
    ('Misc Expense', 'SID-MISC', 'M', '07.46.02', 'LS', '1 LS', 'SIDING', 'MISC', NULL, 91),
    ('Siding Install (Sub)', 'SID-SUB', 'S', '07.46.04', 'SF', '1 SF', 'SIDING', 'SUB LABOR', NULL, 100),
    ('Scaffolding', 'SID-SCAFFOLD', 'E', '07.46.00', 'MO', '1 MO', 'SIDING', 'EQUIPMENT', 'MONTH', 110),
    ('Boom Lift', 'SID-BOOM', 'E', '07.46.00', 'MO', '1 MO', 'SIDING', 'EQUIPMENT', 'MONTH', 111),
    ('Consumables', 'SID-CONSUM', 'E', '07.46.00', 'LS', '1 LS', 'SIDING', 'EQUIPMENT', NULL, 112);

  -- SEALANT division (07.92)
  INSERT OR IGNORE INTO material_catalog (canonical_name, plexxis_item_code, expense_type, cost_code, uom, cost_uom, division, category, item_dimension, sort_order) VALUES
    ('Silicone Sealant', 'SEAL-SIL', 'M', '07.92.02', 'TB', '1 TB', 'SEALANT', 'SEALANTS', NULL, 1),
    ('Urethane Sealant', 'SEAL-URE', 'M', '07.92.02', 'TB', '1 TB', 'SEALANT', 'SEALANTS', NULL, 2),
    ('Hybrid Sealant', 'SEAL-HYB', 'M', '07.92.02', 'TB', '1 TB', 'SEALANT', 'SEALANTS', NULL, 3),
    ('Fire-Rated Sealant', 'SEAL-FIRE', 'M', '07.92.02', 'TB', '1 TB', 'SEALANT', 'SEALANTS', NULL, 4),
    ('Traffic-Grade Sealant', 'SEAL-TRAF', 'M', '07.92.02', 'TB', '1 TB', 'SEALANT', 'SEALANTS', NULL, 5),
    ('Backer Rod 1/2 in', 'SEAL-BR-050', 'M', '07.92.02', 'LF', '1 LF', 'SEALANT', 'ACCESSORIES', '0.5"', 10),
    ('Backer Rod 3/4 in', 'SEAL-BR-075', 'M', '07.92.02', 'LF', '1 LF', 'SEALANT', 'ACCESSORIES', '0.75"', 11),
    ('Backer Rod 1 in', 'SEAL-BR-100', 'M', '07.92.02', 'LF', '1 LF', 'SEALANT', 'ACCESSORIES', '1"', 12),
    ('Primer', 'SEAL-PRIMER', 'M', '07.92.02', 'QT', '1 QT', 'SEALANT', 'ACCESSORIES', NULL, 13),
    ('Bond Breaker Tape', 'SEAL-TAPE', 'M', '07.92.02', 'RL', '1 RL', 'SEALANT', 'ACCESSORIES', NULL, 14),
    ('Delivery / Freight', 'SEAL-FREIGHT', 'M', '07.92.02', 'LS', '1 LS', 'SEALANT', 'FREIGHT', NULL, 90),
    ('Misc Expense', 'SEAL-MISC', 'M', '07.92.02', 'LS', '1 LS', 'SEALANT', 'MISC', NULL, 91),
    ('Sealant Install (Sub)', 'SEAL-SUB', 'S', '07.92.04', 'LF', '1 LF', 'SEALANT', 'SUB LABOR', NULL, 100),
    ('Boom Lift', 'SEAL-BOOM', 'E', '07.92.00', 'MO', '1 MO', 'SEALANT', 'EQUIPMENT', 'MONTH', 110),
    ('Swing Stage', 'SEAL-SWING', 'E', '07.92.00', 'MO', '1 MO', 'SEALANT', 'EQUIPMENT', 'MONTH', 111),
    ('Consumables', 'SEAL-CONSUM', 'E', '07.92.00', 'LS', '1 LS', 'SEALANT', 'EQUIPMENT', NULL, 112);

  -- WRB / Air & Water Barrier division (07.27)
  INSERT OR IGNORE INTO material_catalog (canonical_name, plexxis_item_code, expense_type, cost_code, uom, cost_uom, division, category, item_dimension, sort_order) VALUES
    ('Fluid-Applied Air Barrier', 'WRB-FLUID', 'M', '07.27.02', 'GL', '1 GL', 'WRB', 'BARRIER', NULL, 1),
    ('Sheet Membrane', 'WRB-SHEET', 'M', '07.27.02', 'RL', '1 RL', 'WRB', 'BARRIER', NULL, 2),
    ('Primer / Adhesive', 'WRB-PRIMER', 'M', '07.27.02', 'GL', '1 GL', 'WRB', 'BARRIER', NULL, 3),
    ('Detail Membrane', 'WRB-DETAIL', 'M', '07.27.02', 'RL', '1 RL', 'WRB', 'BARRIER', NULL, 4),
    ('Transition Strips', 'WRB-TRANS', 'M', '07.27.02', 'LF', '1 LF', 'WRB', 'ACCESSORIES', NULL, 10),
    ('Termination Bars', 'WRB-TERM', 'M', '07.27.02', 'LF', '1 LF', 'WRB', 'ACCESSORIES', NULL, 11),
    ('Sealant / Mastic', 'WRB-SEAL', 'M', '07.27.02', 'TB', '1 TB', 'WRB', 'ACCESSORIES', NULL, 12),
    ('Fasteners', 'WRB-FAST', 'M', '07.27.02', 'BX', '1 BX', 'WRB', 'ACCESSORIES', NULL, 13),
    ('Delivery / Freight', 'WRB-FREIGHT', 'M', '07.27.02', 'LS', '1 LS', 'WRB', 'FREIGHT', NULL, 90),
    ('Misc Expense', 'WRB-MISC', 'M', '07.27.02', 'LS', '1 LS', 'WRB', 'MISC', NULL, 91),
    ('AWB Install (Sub)', 'WRB-SUB', 'S', '07.27.04', 'SF', '1 SF', 'WRB', 'SUB LABOR', NULL, 100),
    ('Sprayer / Pump', 'WRB-SPRAY', 'E', '07.27.00', 'MO', '1 MO', 'WRB', 'EQUIPMENT', 'MONTH', 110),
    ('Boom Lift', 'WRB-BOOM', 'E', '07.27.00', 'MO', '1 MO', 'WRB', 'EQUIPMENT', 'MONTH', 111),
    ('Consumables', 'WRB-CONSUM', 'E', '07.27.00', 'LS', '1 LS', 'WRB', 'EQUIPMENT', NULL, 112);

  -- STUCCO division (09.24)
  INSERT OR IGNORE INTO material_catalog (canonical_name, plexxis_item_code, expense_type, cost_code, uom, cost_uom, division, category, item_dimension, sort_order) VALUES
    ('Portland Cement', 'STUC-CEMENT', 'M', '09.24.02', 'BAG', '1 BAG', 'STUCCO', 'BASE', NULL, 1),
    ('Sand / Aggregate', 'STUC-SAND', 'M', '09.24.02', 'TON', '1 TON', 'STUCCO', 'BASE', NULL, 2),
    ('Metal Lath 2.5 lb', 'STUC-LATH-25', 'M', '09.24.02', 'SHT', '1 SHT', 'STUCCO', 'LATH', NULL, 10),
    ('Metal Lath 3.4 lb', 'STUC-LATH-34', 'M', '09.24.02', 'SHT', '1 SHT', 'STUCCO', 'LATH', NULL, 11),
    ('Self-Furring Lath', 'STUC-LATH-SF', 'M', '09.24.02', 'SHT', '1 SHT', 'STUCCO', 'LATH', NULL, 12),
    ('Control Joints', 'STUC-CTRL', 'M', '09.24.02', 'LF', '1 LF', 'STUCCO', 'ACCESSORIES', NULL, 20),
    ('Weep Screed', 'STUC-WEEP', 'M', '09.24.02', 'LF', '1 LF', 'STUCCO', 'ACCESSORIES', NULL, 21),
    ('Corner Bead', 'STUC-CORNER', 'M', '09.24.02', 'LF', '1 LF', 'STUCCO', 'ACCESSORIES', NULL, 22),
    ('Expansion Joints', 'STUC-EXP', 'M', '09.24.02', 'LF', '1 LF', 'STUCCO', 'ACCESSORIES', NULL, 23),
    ('Acrylic Finish', 'STUC-FINISH', 'M', '09.24.02', 'PAIL', '1 PAIL', 'STUCCO', 'FINISH', NULL, 30),
    ('Primer / Sealer', 'STUC-PRIMER', 'M', '09.24.02', 'GL', '1 GL', 'STUCCO', 'FINISH', NULL, 31),
    ('Delivery / Freight', 'STUC-FREIGHT', 'M', '09.24.02', 'LS', '1 LS', 'STUCCO', 'FREIGHT', NULL, 90),
    ('Misc Expense', 'STUC-MISC', 'M', '09.24.02', 'LS', '1 LS', 'STUCCO', 'MISC', NULL, 91),
    ('Stucco Install (Sub)', 'STUC-SUB', 'S', '09.24.04', 'SF', '1 SF', 'STUCCO', 'SUB LABOR', NULL, 100),
    ('Scaffolding', 'STUC-SCAFFOLD', 'E', '09.24.00', 'LF', '1 LF', 'STUCCO', 'EQUIPMENT', 'MONTH', 110),
    ('Mixer', 'STUC-MIXER', 'E', '09.24.00', 'MO', '1 MO', 'STUCCO', 'EQUIPMENT', 'MONTH', 111),
    ('Boom Lift', 'STUC-BOOM', 'E', '09.24.00', 'MO', '1 MO', 'STUCCO', 'EQUIPMENT', 'MONTH', 112),
    ('Consumables', 'STUC-CONSUM', 'E', '09.24.00', 'LS', '1 LS', 'STUCCO', 'EQUIPMENT', NULL, 113);

  -- Seed common aliases
  INSERT OR IGNORE INTO material_aliases (alias, canonical_name, plexxis_item_code, division, cost_code) VALUES
    ('RS SM WRB', 'RS SM WRB (Rollershield)', 'EIFS-WRB-RS', 'EIFS', '07.20.02'),
    ('Rollershield Small', 'RS SM WRB (Rollershield)', 'EIFS-WRB-RS', 'EIFS', '07.20.02'),
    ('RS LG WRB', 'RS LG WRB (Rollershield)', 'EIFS-WRB-RS-LG', 'EIFS', '07.20.02'),
    ('Rollershield Large', 'RS LG WRB (Rollershield)', 'EIFS-WRB-RS-LG', 'EIFS', '07.20.02'),
    ('Felt Paper', 'Felt Paper WRB', 'EIFS-WRB-FELT', 'EIFS', '07.20.02'),
    ('30# Felt', 'Felt Paper WRB', 'EIFS-WRB-FELT', 'EIFS', '07.20.02'),
    ('MBB', 'MBB Base Coat', 'EIFS-BC-MBB', 'EIFS', '07.20.02'),
    ('Masterwall Base', 'MBB Base Coat', 'EIFS-BC-MBB', 'EIFS', '07.20.02'),
    ('Parex Base Coat', 'MBB Base Coat', 'EIFS-BC-MBB', 'EIFS', '07.20.02'),
    ('Std Mesh', 'Standard Mesh 48x150', 'EIFS-MESH-48', 'EIFS', '07.20.02'),
    ('Standard Mesh', 'Standard Mesh 48x150', 'EIFS-MESH-48', 'EIFS', '07.20.02'),
    ('4x150 Mesh', 'Standard Mesh 48x150', 'EIFS-MESH-48', 'EIFS', '07.20.02'),
    ('Detail Mesh', 'Detail Mesh 9.5x150', 'EIFS-MESH-DET', 'EIFS', '07.20.02'),
    ('EPS Board', 'EPS 2 in', 'EIFS-EPS-2', 'EIFS', '07.20.02'),
    ('EPS Insulation', 'EPS 2 in', 'EIFS-EPS-2', 'EIFS', '07.20.02'),
    ('Mod Brick', 'Modular Brick', 'MAS-BRICK-MOD', 'MASONRY', '04.20.02'),
    ('Modular', 'Modular Brick', 'MAS-BRICK-MOD', 'MASONRY', '04.20.02'),
    ('Queen', 'Queen Brick', 'MAS-BRICK-QN', 'MASONRY', '04.20.02'),
    ('Mortar', 'Type S Mortar', 'MAS-MORTAR-S', 'MASONRY', '04.20.02'),
    ('Mortar Mix', 'Type S Mortar', 'MAS-MORTAR-S', 'MASONRY', '04.20.02'),
    ('LP 4x8', 'LP SmartSide Panel 4x8', 'SID-LP-48', 'SIDING', '07.46.02'),
    ('SmartSide 4x8', 'LP SmartSide Panel 4x8', 'SID-LP-48', 'SIDING', '07.46.02'),
    ('Hardie', 'HardiePlank Lap Siding', 'SID-HARDIE', 'SIDING', '07.46.02'),
    ('HardiePlank', 'HardiePlank Lap Siding', 'SID-HARDIE', 'SIDING', '07.46.02');

  -- ═══════════════════════════════════════════
  -- BILLING SOV LINE DETAIL
  -- ═══════════════════════════════════════════

  CREATE TABLE IF NOT EXISTS billing_sov_lines (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    cycle_id INTEGER NOT NULL REFERENCES billing_cycles(id) ON DELETE CASCADE,
    item_id INTEGER NOT NULL REFERENCES billing_items(id) ON DELETE CASCADE,
    job_id INTEGER NOT NULL REFERENCES jobs(id),
    job_number TEXT,
    pb_detail_id INTEGER,
    seq INTEGER,
    group_name TEXT,
    description TEXT,
    contract_ref TEXT,
    contract_type TEXT,
    total_subcontract REAL DEFAULT 0,
    total_approved REAL DEFAULT 0,
    outstanding_amount REAL DEFAULT 0,
    billable_amount REAL DEFAULT 0
  );

  -- Sync log -- tracks when data was last pulled from Fishbowl
  CREATE TABLE IF NOT EXISTS fb_sync_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sync_type TEXT NOT NULL,
    status TEXT NOT NULL,
    parts_synced INTEGER DEFAULT 0,
    inventory_synced INTEGER DEFAULT 0,
    errors TEXT,
    started_at TEXT DEFAULT (datetime('now')),
    completed_at TEXT
  );
`);

// ═══════════════════════════════════════════
// ROLE-BASED JOB VISIBILITY: job_users join table
// ═══════════════════════════════════════════
db.exec(`
  CREATE TABLE IF NOT EXISTS job_users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    assigned_by INTEGER REFERENCES users(id),
    assigned_at TEXT DEFAULT (datetime('now')),
    UNIQUE(job_id, user_id)
  );
`);

// Migrations for existing DBs
function addCol(t,c,ty){try{const cols=db.prepare(`PRAGMA table_info(${t})`).all();if(!cols.find(x=>x.name===c)){db.exec(`ALTER TABLE ${t} ADD COLUMN ${c} ${ty}`);console.log(`  Migrated: ${t}.${c}`);}}catch(e){/* table may not exist yet — CREATE TABLE will include the column */}}
addCol('jobs','site_super','TEXT');
addCol('jobs','parent_id','INTEGER');
addCol('jobs','job_number','TEXT');
// Phase 2D: Material Pipeline Tracker
addCol('jobs','material_status','TEXT');       // not_started, submittals_pending, submittals_sent, approved, queued, released, ordered, received, staged, billed
addCol('jobs','material_path','TEXT');          // standard, residential_stone, no_submittals
addCol('jobs','job_track','TEXT');              // A = Lump Sum/GMP, B = T&M, C = Builder PO (Stone)
addCol('jobs','submittal_sent_date','TEXT');
addCol('jobs','submittal_approved_date','TEXT');
addCol('jobs','queued_date','TEXT');
addCol('jobs','released_date','TEXT');
// Phase 3A: Bids — co-estimator support
addCol('bids','co_estimators','TEXT');          // comma-separated list of supporting estimators
addCol('bids','takeoff_complete','INTEGER DEFAULT 0');    // 1 = takeoff done, Chaney needs to review
addCol('bids','chaney_input_needed','INTEGER DEFAULT 0'); // 1 = Chaney's input required on this bid
// Bids Comms — allow messages to be linked to bids (not just jobs)
addCol('job_messages','bid_event_id','TEXT');   // M365 event ID for bid-linked messages

// Genesis / Intake / Worksheet migrations (guard against partial prior deploys)
addCol('job_documents','parse_status',"TEXT DEFAULT 'pending'");
addCol('job_documents','parsed_data','TEXT');
addCol('job_documents','parse_error','TEXT');
addCol('job_documents','created_at',"TEXT DEFAULT (datetime('now'))");
addCol('genesis_intake','scope_notes','TEXT');
addCol('genesis_intake','confidence','TEXT');
addCol('genesis_intake','plexxis_budget_id','TEXT');
addCol('genesis_intake','pushed_at','TEXT');
addCol('genesis_intake','pushed_by','TEXT');
addCol('genesis_intake','updated_at',"TEXT DEFAULT (datetime('now'))");
addCol('genesis_intake','plexxis_contract_id','TEXT');
addCol('job_worksheet_items','cost_with_tax','REAL');
addCol('job_worksheet_items','created_at',"TEXT DEFAULT (datetime('now'))");
// Phase: Plexxis 1:1 column mapping (5 new fields for seamless budget import)
addCol('job_worksheet_items','cost_uom','TEXT');
addCol('job_worksheet_items','labor_hours','REAL');
addCol('job_worksheet_items','plexxis_item_code','TEXT');
addCol('job_worksheet_items','item_dimension','TEXT');
addCol('job_worksheet_items','subsection','TEXT');

// Job Performance Grade (Claude AI-powered)
addCol('jobs','grade_score','INTEGER');           // 0-100
addCol('jobs','grade_letter','TEXT');              // A+, A, B+, B, C+, C, D, F
addCol('jobs','grade_factors','TEXT');             // JSON array of {label, pts, max, detail}
addCol('jobs','grade_summary','TEXT');             // Claude AI narrative summary
addCol('jobs','grade_updated_at','TEXT');          // last graded timestamp
addCol('jobs','setup_overrides','TEXT');           // JSON: {"budget_uploaded":true,...} — manual bypass for legacy jobs
addCol('jobs','sov_config_status',"TEXT DEFAULT 'not_started'");  // not_started | in_progress | complete | pushed
addCol('jobs','plexxis_setup_status','TEXT');      // JSON tracking what succeeded in Plexxis push

// Ensure product_specs exists before migrating columns (full schema — must match the later CREATE TABLE IF NOT EXISTS)
db.exec(`CREATE TABLE IF NOT EXISTS product_specs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  worksheet_item_id INTEGER,
  generic_description TEXT NOT NULL DEFAULT '',
  brand TEXT,
  product_name TEXT,
  product_notes TEXT,
  spec_status TEXT DEFAULT 'unspecified',
  specified_by TEXT,
  specified_at TEXT,
  sort_order INTEGER DEFAULT 0,
  vendor TEXT,
  pm_notes TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
)`);
// Logistics: product_specs vendor/notes additions
addCol('product_specs','vendor','TEXT');            // vendor for this material line
addCol('product_specs','pm_notes','TEXT');          // flexible PM comment box — AI reads this for submittal data

// Migration: Remove UNIQUE(job_id) on temp_purchase_orders to support multi-PO per job
// Check if UNIQUE constraint exists by checking if vendor_name column is missing (migration marker)
{
  const cols = db.prepare('PRAGMA table_info(temp_purchase_orders)').all();
  if (cols.length > 0 && !cols.find(c => c.name === 'vendor_name')) {
    console.log('  Migrating temp_purchase_orders: removing UNIQUE(job_id), adding vendor_name/scope_group...');
    db.exec(`
      CREATE TABLE IF NOT EXISTS temp_purchase_orders_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
        vendor_name TEXT,
        scope_group TEXT,
        status TEXT DEFAULT 'draft',
        total REAL DEFAULT 0,
        confirm_deadline TEXT,
        created_by TEXT,
        approved_at TEXT,
        pushed_to_plexxis INTEGER DEFAULT 0,
        plexxis_po_id TEXT,
        created_at TEXT DEFAULT (datetime('now')),
        updated_at TEXT DEFAULT (datetime('now'))
      );
      INSERT INTO temp_purchase_orders_new (id,job_id,vendor_name,scope_group,status,total,confirm_deadline,created_by,approved_at,pushed_to_plexxis,plexxis_po_id,created_at,updated_at)
        SELECT id,job_id,NULL,NULL,status,total,confirm_deadline,created_by,approved_at,pushed_to_plexxis,plexxis_po_id,created_at,updated_at FROM temp_purchase_orders;
      DROP TABLE temp_purchase_orders;
      ALTER TABLE temp_purchase_orders_new RENAME TO temp_purchase_orders;
    `);
    console.log('  Migration complete: temp_purchase_orders now supports multi-PO per job');
  }
}
// Guard: temp_po_items may not exist yet on fresh DB
try{addCol('temp_po_items','product_spec_id','INTEGER')}catch(e){}  // links back to product_specs
try{addCol('temp_po_items','pm_notes','TEXT')}catch(e){}             // PM notes copied from product_specs
try{addCol('temp_po_items','vendor','TEXT')}catch(e){}               // vendor copied from product_specs
addCol('temp_purchase_orders','closed_at','TEXT');                    // timestamp when PO was closed

// Migrate old status values to new scheme
db.exec(`UPDATE jobs SET status = 'demobilized' WHERE status = 'demobilizing'`);
db.exec(`UPDATE jobs SET status = 'archived' WHERE status IN ('delayed', 'done')`);

// ═══════════════════════════════════════════
// TRACK B: TIME & MATERIAL TICKET SYSTEM
// ═══════════════════════════════════════════

db.exec(`
  -- Per-job T&M rate settings
  CREATE TABLE IF NOT EXISTS tm_settings (
    job_id INTEGER PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
    labor_rate REAL NOT NULL DEFAULT 90.00,
    material_markup_pct REAL NOT NULL DEFAULT 20.00,
    updated_at TEXT DEFAULT (datetime('now'))
  );

  -- One row per daily ticket
  CREATE TABLE IF NOT EXISTS tm_tickets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    ticket_date TEXT NOT NULL,
    supervisor TEXT,
    day_total REAL DEFAULT 0,
    cumulative_total REAL DEFAULT 0,
    notes TEXT,
    created_by INTEGER REFERENCES users(id),
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
  );

  -- Labor lines per ticket (multiple men/hours entries per day)
  CREATE TABLE IF NOT EXISTS tm_ticket_labor (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ticket_id INTEGER NOT NULL REFERENCES tm_tickets(id) ON DELETE CASCADE,
    men INTEGER NOT NULL DEFAULT 1,
    hours REAL NOT NULL DEFAULT 8,
    rate REAL NOT NULL DEFAULT 90.00,
    total REAL NOT NULL DEFAULT 0,
    notes TEXT
  );

  -- Material lines per ticket (one row per vendor receipt)
  CREATE TABLE IF NOT EXISTS tm_ticket_materials (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ticket_id INTEGER NOT NULL REFERENCES tm_tickets(id) ON DELETE CASCADE,
    vendor TEXT,
    raw_amount REAL NOT NULL DEFAULT 0,
    markup_pct REAL NOT NULL DEFAULT 20.00,
    marked_up_amount REAL NOT NULL DEFAULT 0,
    notes TEXT
  );
`);

// T&M migrations — must run AFTER the CREATE TABLE block above
addCol('tm_ticket_labor', 'labor_type', "TEXT DEFAULT 'jre'");   // 'jre' (17.00.01) | 'sub' (17.00.04)
addCol('tm_tickets', 'work_description', 'TEXT');                  // explicit work description (separate from notes)
addCol('vendor_profiles', 'plexxis_vendor_code', 'TEXT');          // maps local vendor name to Plexxis vendor code
addCol('vendor_invoices', 'source', "TEXT DEFAULT 'manual'");      // 'manual' | 'email'
addCol('vendor_invoices', 'email_id', 'INTEGER');                  // links to inbound_emails.id for traceability
addCol('vendor_invoices', 'assigned_to_job', 'TEXT');              // JRE job number assigned by office
addCol('vendor_invoices', 'assigned_by', 'INTEGER');               // user who assigned
addCol('vendor_invoices', 'assigned_at', 'TEXT');                  // when assigned
addCol('vendor_invoices', 'cost_code', 'TEXT');                    // PM can set cost code before push

// ── Billing Drafts (P1 Sprint Item 5) ──
db.exec(`
  CREATE TABLE IF NOT EXISTS billing_drafts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id INTEGER NOT NULL REFERENCES jobs(id),
    job_number TEXT,
    cycle_month INTEGER NOT NULL,
    cycle_year INTEGER NOT NULL,
    status TEXT DEFAULT 'draft',
    total_proposed REAL DEFAULT 0,
    notes TEXT,
    submitted_by INTEGER,
    submitted_at TEXT,
    reviewed_by INTEGER,
    reviewed_at TEXT,
    review_notes TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS billing_draft_lines (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    draft_id INTEGER NOT NULL REFERENCES billing_drafts(id) ON DELETE CASCADE,
    sov_line_ref TEXT,
    description TEXT NOT NULL,
    scheduled_value REAL DEFAULT 0,
    previous_billed REAL DEFAULT 0,
    current_pct REAL DEFAULT 0,
    current_amount REAL DEFAULT 0,
    stored_materials REAL DEFAULT 0,
    total_completed REAL DEFAULT 0,
    balance_to_finish REAL DEFAULT 0,
    sort_order INTEGER DEFAULT 0
  );
`);

// Stone lot billing tracking (invoice billing not exposed via Plexxis DataVerse API)
db.exec(`CREATE TABLE IF NOT EXISTS stone_lot_billing (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_number TEXT NOT NULL,
  contract_reference TEXT NOT NULL,
  description TEXT,
  committed_amount REAL DEFAULT 0,
  billed INTEGER DEFAULT 0,
  billed_date TEXT,
  billed_by TEXT,
  notes TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now')),
  UNIQUE(job_number, contract_reference)
);`);

// ═══════════════════════════════════════════
// SUBMITTAL PACKAGES — AI-generated submittals
// ═══════════════════════════════════════════
db.exec(`
  CREATE TABLE IF NOT EXISTS submittal_packages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    spec_section TEXT,
    status TEXT DEFAULT 'draft',
    source_docs TEXT,
    generated_package TEXT,
    cover_sheet TEXT,
    compliance_matrix TEXT,
    product_data TEXT,
    ai_model TEXT,
    generated_by TEXT,
    generated_at TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS temp_purchase_orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    vendor_name TEXT,
    scope_group TEXT,
    status TEXT DEFAULT 'draft',
    total REAL DEFAULT 0,
    confirm_deadline TEXT,
    created_by TEXT,
    approved_at TEXT,
    pushed_to_plexxis INTEGER DEFAULT 0,
    plexxis_po_id TEXT,
    closed_at TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS temp_po_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    temp_po_id INTEGER NOT NULL REFERENCES temp_purchase_orders(id) ON DELETE CASCADE,
    worksheet_item_id INTEGER,
    product_spec_id INTEGER,
    description TEXT NOT NULL,
    resolved_product TEXT,
    resolved_manufacturer TEXT,
    qty REAL,
    unit TEXT,
    unit_cost REAL,
    extended_cost REAL,
    cost_code TEXT,
    vendor TEXT,
    pm_notes TEXT,
    created_at TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS submittal_library (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    division TEXT,
    doc_type TEXT DEFAULT 'template',
    file_name TEXT,
    file_data TEXT,
    mime_type TEXT,
    description TEXT,
    uploaded_by TEXT,
    created_at TEXT DEFAULT (datetime('now'))
  );
`);

// ═══════════════════════════════════════════
// SOV CONFIG — Strategic billing line editor
// ═══════════════════════════════════════════
db.exec(`
  CREATE TABLE IF NOT EXISTS sov_config_lines (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    line_number INTEGER,
    description TEXT NOT NULL,
    code TEXT,
    group_name TEXT,
    contract_amount REAL NOT NULL DEFAULT 0,
    actual_cost_ref REAL,
    margin_pct REAL,
    notes TEXT,
    pushed_to_plexxis INTEGER DEFAULT 0,
    plexxis_contract_detail_id INTEGER,
    created_by TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
  );
`);

// ═══════════════════════════════════════════
// PRODUCT SPECS — Brand/product specification per material line
// ═══════════════════════════════════════════
db.exec(`
  CREATE TABLE IF NOT EXISTS product_specs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    worksheet_item_id INTEGER REFERENCES job_worksheet_items(id) ON DELETE SET NULL,
    generic_description TEXT NOT NULL,
    brand TEXT,
    product_name TEXT,
    product_notes TEXT,
    spec_status TEXT DEFAULT 'unspecified',
    specified_by TEXT,
    specified_at TEXT,
    sort_order INTEGER DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS brand_catalog (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    category TEXT NOT NULL,
    brand_name TEXT NOT NULL,
    common_products TEXT,
    is_active INTEGER DEFAULT 1,
    UNIQUE(category, brand_name)
  );
`);

// ═══════════════════════════════════════════
// LOGISTICS: DELIVERIES, SCAFFOLDING, EQUIPMENT
// ═══════════════════════════════════════════
db.exec(`
  -- Delivery scheduling: one-time and recurring weekly deliveries
  CREATE TABLE IF NOT EXISTS deliveries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    delivery_type TEXT NOT NULL DEFAULT 'one_time',  -- one_time | recurring_weekly
    description TEXT NOT NULL,
    vendor TEXT,
    po_reference TEXT,
    material_items TEXT,                              -- JSON array of item descriptions
    delivery_date TEXT,                               -- for one_time: specific date; for recurring: start date
    delivery_time TEXT,                               -- preferred time window e.g. "7:00 AM - 9:00 AM"
    recurrence_day TEXT,                              -- for recurring: MON,TUE,WED,THU,FRI
    recurrence_end_date TEXT,                         -- when recurring deliveries stop
    laydown_zone TEXT,                                -- where to place at Sky/site
    status TEXT DEFAULT 'scheduled',                  -- scheduled | in_transit | delivered | cancelled
    received_by TEXT,
    received_at TEXT,
    notes TEXT,
    created_by TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
  );

  -- Scaffolding requests and tracking
  CREATE TABLE IF NOT EXISTS scaffolding_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    request_type TEXT NOT NULL DEFAULT 'install',     -- install | modify | dismantle
    location_description TEXT NOT NULL,               -- where on the building
    height TEXT,                                      -- e.g. "40ft", "3 stories"
    length TEXT,                                      -- linear footage
    access_type TEXT,                                 -- frame | system | mast_climber | swing_stage
    needed_by TEXT,                                   -- date needed
    duration_weeks INTEGER,                           -- how long scaffold stays up
    status TEXT DEFAULT 'requested',                  -- requested | approved | scheduled | on_site | modified | dismantled
    vendor TEXT,                                      -- scaffold company
    daily_rate REAL,
    weekly_rate REAL,
    install_cost REAL,
    dismantle_cost REAL,
    on_site_date TEXT,
    off_site_date TEXT,
    notes TEXT,
    requested_by TEXT,
    approved_by TEXT,
    approved_at TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
  );

  -- Equipment requests and tracking
  CREATE TABLE IF NOT EXISTS equipment_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    request_type TEXT NOT NULL DEFAULT 'rental',      -- rental | purchase | internal
    equipment_type TEXT NOT NULL,                     -- forklift | boom_lift | scissor_lift | skid_steer | mixer | pump | generator | other
    description TEXT NOT NULL,
    make_model TEXT,
    vendor TEXT,
    needed_by TEXT,
    return_by TEXT,
    daily_rate REAL,
    weekly_rate REAL,
    monthly_rate REAL,
    purchase_cost REAL,
    status TEXT DEFAULT 'requested',                  -- requested | approved | on_order | on_site | returned | purchased
    on_site_date TEXT,
    off_site_date TEXT,
    po_reference TEXT,
    cost_code TEXT,
    notes TEXT,
    requested_by TEXT,
    approved_by TEXT,
    approved_at TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
  );

  -- Lay down area zones: tracked positions for material storage on site
  CREATE TABLE IF NOT EXISTS laydown_zones (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    zone_name TEXT NOT NULL,                          -- e.g. "Zone A - North Lot", "Zone B - Loading Dock"
    zone_type TEXT DEFAULT 'outdoor',                 -- outdoor | covered | indoor
    x_position REAL DEFAULT 0,                       -- relative position for visual map (0-100)
    y_position REAL DEFAULT 0,
    width REAL DEFAULT 15,
    height REAL DEFAULT 15,
    color TEXT DEFAULT '#00d4ff',
    capacity_description TEXT,                        -- e.g. "6 pallets", "20 bundles"
    current_contents TEXT,                            -- JSON array of {item, qty, po_ref, delivery_date}
    notes TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
  );
`);

// ═══════════════════════════════════════════
// SUBMITTAL DOCUMENT LIBRARY + PACKAGE BUILDER + COWORKER
// ═══════════════════════════════════════════
db.exec(`
  -- Reusable manufacturer document library (PDFs uploaded once, used across jobs)
  CREATE TABLE IF NOT EXISTS submittal_documents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    manufacturer TEXT NOT NULL,
    product_line TEXT,
    doc_type TEXT NOT NULL,
    doc_name TEXT NOT NULL,
    file_name TEXT NOT NULL,
    file_data TEXT,
    mime_type TEXT DEFAULT 'application/pdf',
    file_size INTEGER DEFAULT 0,
    tags TEXT,
    uploaded_by TEXT,
    created_at TEXT DEFAULT (datetime('now'))
  );

  -- Links individual docs to submittal packages (one row per required doc slot)
  CREATE TABLE IF NOT EXISTS submittal_package_docs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    package_id INTEGER NOT NULL REFERENCES submittal_packages(id) ON DELETE CASCADE,
    doc_type TEXT NOT NULL,
    doc_source TEXT DEFAULT 'missing',
    library_doc_id INTEGER REFERENCES submittal_documents(id),
    file_name TEXT,
    file_data TEXT,
    mime_type TEXT DEFAULT 'application/pdf',
    status TEXT DEFAULT 'missing',
    notes TEXT,
    attached_by TEXT,
    attached_at TEXT,
    created_at TEXT DEFAULT (datetime('now'))
  );

  -- Claude coworker task tracking
  CREATE TABLE IF NOT EXISTS coworker_tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    package_id INTEGER REFERENCES submittal_packages(id),
    package_doc_id INTEGER REFERENCES submittal_package_docs(id),
    manufacturer TEXT NOT NULL,
    product TEXT NOT NULL,
    doc_types_requested TEXT,
    urls_found TEXT,
    status TEXT DEFAULT 'dispatched',
    ai_response TEXT,
    error TEXT,
    dispatched_by TEXT,
    dispatched_at TEXT DEFAULT (datetime('now')),
    completed_at TEXT
  );
`);

// ═══════════════════════════════════════════
// CHANGE ORDERS — Dual-sided (budget + charge) CO drafts
// ═══════════════════════════════════════════
db.exec(`
  CREATE TABLE IF NOT EXISTS change_orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    co_number INTEGER,
    description TEXT NOT NULL,
    budget_amount REAL DEFAULT 0,
    charge_amount REAL DEFAULT 0,
    markup_pct REAL,
    detail_lines TEXT,
    status TEXT DEFAULT 'draft',
    plexxis_contract_id INTEGER,
    pushed_at TEXT,
    created_by TEXT,
    approved_by TEXT,
    approved_at TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
  );
`);

// ═══════════════════════════════════════════
// BILLING ACTION QUEUE
// ═══════════════════════════════════════════
db.exec(`
  CREATE TABLE IF NOT EXISTS billing_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id INTEGER NOT NULL REFERENCES jobs(id),
    job_number TEXT,
    job_name TEXT,
    requested_by TEXT NOT NULL,
    via TEXT DEFAULT 'board',
    amount_type TEXT DEFAULT 'percent',
    amount_value REAL DEFAULT 100,
    notes TEXT,
    status TEXT DEFAULT 'pending',
    approved_by TEXT,
    approved_at TEXT,
    billing_cycle_id INTEGER,
    created_at TEXT DEFAULT (datetime('now'))
  );
`);

// ═══════════════════════════════════════════
// COMMS HUB + EMAIL INTELLIGENCE TABLES
// ═══════════════════════════════════════════

db.exec(`
  -- Team phone/SMS directory
  CREATE TABLE IF NOT EXISTS team_phones (
    username     TEXT PRIMARY KEY,
    display_name TEXT NOT NULL,
    phone        TEXT NOT NULL UNIQUE,
    role         TEXT DEFAULT 'pm',
    sms_enabled  INTEGER DEFAULT 1
  );

  INSERT OR IGNORE INTO team_phones (username, display_name, phone, role) VALUES
    ('brian', 'Brian Burnette', '+18046411833', 'owner'),
    ('gladwell', 'Mike Gladwell', '+18049207627', 'pm'),
    ('weaver', 'Jesse Weaver', '+15403702169', 'pm'),
    ('butner', 'Clay Butner', '+18046405864', 'pm'),
    ('castellanos', 'Arnold Castellanos', '+19199282340', 'pm'),
    ('bankston', 'Chris Bankston', '+18048937030', 'field'),
    ('hunter', 'Ed Hunter', '+18043342378', 'pm'),
    ('erin', 'Erin Madison', '+18044262614', 'office'),
    ('shane', 'Shane Burnette', '+18046414554', 'pm'),
    ('sean', 'Sean Smethers', '+18049435842', 'warehouse'),
    ('rusty', 'Rusty Hobson', '+18042836463', 'pm'),
    ('paul', 'Paul Rafferty', '+18046414577', 'pm'),
    ('andrew', 'Andrew Blazar', '+12168707004', 'pm'),
    ('bill', 'Bill Guard', '+18043707834', 'pm'),
    ('michelle', 'Michelle Glass', '+18043802647', 'office'),
    ('mike', 'Mike Chaney', '+18043500582', 'pm');

  -- Job messages (the thread)
  CREATE TABLE IF NOT EXISTS job_messages (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id        INTEGER NOT NULL,
    username      TEXT NOT NULL,
    message       TEXT,
    via           TEXT DEFAULT 'board',
    mentions      TEXT DEFAULT '[]',
    image_url     TEXT,
    image_caption TEXT,
    metadata      TEXT,
    bid_event_id  TEXT,
    created_at    TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (job_id) REFERENCES jobs(id)
  );

  -- Read receipts
  CREATE TABLE IF NOT EXISTS message_reads (
    message_id  INTEGER NOT NULL,
    username    TEXT NOT NULL,
    read_at     TEXT DEFAULT (datetime('now')),
    PRIMARY KEY (message_id, username),
    FOREIGN KEY (message_id) REFERENCES job_messages(id)
  );

  -- SMS context tracker (maps phone → active job for reply routing)
  CREATE TABLE IF NOT EXISTS sms_context (
    phone       TEXT PRIMARY KEY,
    job_id      INTEGER NOT NULL,
    job_ids     TEXT DEFAULT '[]',
    message_id  INTEGER,
    updated_at  TEXT DEFAULT (datetime('now'))
  );

  -- Unread counts cache (denormalized for fast badge rendering)
  CREATE TABLE IF NOT EXISTS unread_counts (
    job_id      INTEGER NOT NULL,
    username    TEXT NOT NULL,
    count       INTEGER DEFAULT 0,
    PRIMARY KEY (job_id, username)
  );

  -- Meeting records
  CREATE TABLE IF NOT EXISTS meetings (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    channel      TEXT NOT NULL DEFAULT 'production',
    title        TEXT NOT NULL,
    meeting_date TEXT NOT NULL,
    duration_sec INTEGER,
    audio_path   TEXT,
    transcript   TEXT,
    status       TEXT DEFAULT 'uploading',
    jobs_found   INTEGER DEFAULT 0,
    attendees    TEXT DEFAULT '[]',
    created_at   TEXT DEFAULT (datetime('now'))
  );

  -- Per-job meeting recap documents
  CREATE TABLE IF NOT EXISTS meeting_recaps (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    meeting_id      INTEGER NOT NULL,
    job_id          INTEGER NOT NULL,
    job_number      TEXT,
    speakers        TEXT DEFAULT '[]',
    time_range      TEXT,
    status_update   TEXT,
    key_decisions   TEXT,
    issues_risks    TEXT,
    owner_direction TEXT,
    custom_sections TEXT DEFAULT '[]',
    confidence      REAL DEFAULT 0.95,
    created_at      TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (meeting_id) REFERENCES meetings(id),
    FOREIGN KEY (job_id) REFERENCES jobs(id)
  );

  -- Inbound emails (raw storage + AI results)
  CREATE TABLE IF NOT EXISTS inbound_emails (
    id                 INTEGER PRIMARY KEY AUTOINCREMENT,
    from_addr          TEXT,
    subject            TEXT,
    body_text          TEXT,
    body_html          TEXT,
    source             TEXT DEFAULT 'forwarded',
    procore_event_type TEXT,
    matched_job_number TEXT,
    ai_summary         TEXT,
    action_needed      INTEGER DEFAULT 0,
    urgency            TEXT DEFAULT 'low',
    status             TEXT DEFAULT 'pending',
    created_at         TEXT DEFAULT (datetime('now'))
  );

  -- Financial Intelligence AI Chat
  CREATE TABLE IF NOT EXISTS fi_chat_conversations (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    username        TEXT NOT NULL,
    title           TEXT DEFAULT 'New Conversation',
    report_snapshot TEXT,
    created_at      TEXT DEFAULT (datetime('now')),
    updated_at      TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS fi_chat_messages (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id INTEGER NOT NULL REFERENCES fi_chat_conversations(id) ON DELETE CASCADE,
    role            TEXT NOT NULL,
    content         TEXT NOT NULL,
    created_at      TEXT DEFAULT (datetime('now'))
  );

  -- Fleet Vehicles
  CREATE TABLE IF NOT EXISTS fleet_vehicles (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    name              TEXT NOT NULL,
    vehicle_type      TEXT NOT NULL,
    make_model        TEXT,
    year              INTEGER,
    vin               TEXT,
    license_plate     TEXT,
    capacity          TEXT,
    status            TEXT DEFAULT 'available',
    current_driver    TEXT,
    current_job_id    INTEGER REFERENCES jobs(id),
    mileage           INTEGER,
    next_service_date TEXT,
    next_service_type TEXT,
    insurance_expiry  TEXT,
    notes             TEXT,
    created_at        TEXT DEFAULT (datetime('now')),
    updated_at        TEXT DEFAULT (datetime('now'))
  );

  -- Vendor Profiles
  CREATE TABLE IF NOT EXISTS vendor_profiles (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    name              TEXT UNIQUE NOT NULL,
    contact_name      TEXT,
    email             TEXT,
    phone             TEXT,
    address           TEXT,
    vendor_type       TEXT,
    min_order_amount  REAL,
    min_order_qty     TEXT,
    lead_time_days    INTEGER,
    payment_terms     TEXT,
    rating            INTEGER DEFAULT 3,
    preferred         INTEGER DEFAULT 0,
    categories        TEXT,
    notes             TEXT,
    created_at        TEXT DEFAULT (datetime('now')),
    updated_at        TEXT DEFAULT (datetime('now'))
  );

  -- Weekly Rollup Agendas
  CREATE TABLE IF NOT EXISTS weekly_rollups (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    generated_at    TEXT DEFAULT (datetime('now')),
    week_label      TEXT,
    checkin_ids     TEXT,
    agenda_json     TEXT,
    summary         TEXT,
    status          TEXT DEFAULT 'generated',
    created_by      TEXT
  );

  -- Logistics AI Suggestions
  CREATE TABLE IF NOT EXISTS logistics_ai_suggestions (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    suggestion_type   TEXT NOT NULL,
    urgency           TEXT DEFAULT 'medium',
    job_id            INTEGER REFERENCES jobs(id),
    job_number        TEXT,
    job_name          TEXT,
    vendor            TEXT,
    items             TEXT,
    reasoning         TEXT,
    total_estimated   REAL,
    status            TEXT DEFAULT 'pending',
    accepted_by       TEXT,
    accepted_at       TEXT,
    dismissed_by      TEXT,
    dismissed_at      TEXT,
    generated_at      TEXT DEFAULT (datetime('now')),
    expires_at        TEXT
  );

  -- Vendor Invoice Queue (Build 5 — AP Invoice Processing)
  CREATE TABLE IF NOT EXISTS vendor_invoices (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    vendor_name       TEXT NOT NULL,
    vendor_code       TEXT,
    invoice_number    TEXT,
    invoice_date      TEXT NOT NULL,
    amount            REAL NOT NULL,
    due_date          TEXT,
    memo              TEXT,
    job_number        TEXT,
    job_name          TEXT,
    po_id             INTEGER,
    po_reference      TEXT,
    status            TEXT DEFAULT 'pending',
    match_confidence  REAL,
    match_details     TEXT,
    file_name         TEXT,
    file_data         TEXT,
    notes             TEXT,
    ap_bill_id        INTEGER,
    ap_bill_detail_id INTEGER,
    created_by        INTEGER REFERENCES users(id),
    approved_by       INTEGER REFERENCES users(id),
    approved_at       TEXT,
    pushed_at         TEXT,
    source            TEXT DEFAULT 'manual',
    email_id          INTEGER,
    assigned_to_job   TEXT,
    assigned_by       INTEGER,
    assigned_at       TEXT,
    cost_code         TEXT,
    created_at        TEXT DEFAULT (datetime('now')),
    updated_at        TEXT DEFAULT (datetime('now'))
  );

  -- Stone Pipeline — Neighborhood Master
  CREATE TABLE IF NOT EXISTS stone_neighborhoods (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    neighborhood_name   TEXT NOT NULL,
    builder             TEXT NOT NULL,
    job_number          TEXT,
    total_planned_lots  INTEGER NOT NULL DEFAULT 0,
    avg_lot_value       REAL NOT NULL DEFAULT 0,
    product_type        TEXT DEFAULT 'stone',
    phase               TEXT,
    notes               TEXT,
    source_url          TEXT,
    last_verified       TEXT,
    created_at          TEXT DEFAULT (datetime('now')),
    updated_at          TEXT DEFAULT (datetime('now'))
  );
`);

const stmts = {
  getUserByUsername: db.prepare('SELECT * FROM users WHERE username = ?'),
  getUserById: db.prepare('SELECT id, username, display_name, role FROM users WHERE id = ?'),
  createUser: db.prepare('INSERT INTO users (username, password_hash, display_name, role) VALUES (?, ?, ?, ?)'),
  getAllUsers: db.prepare('SELECT id, username, display_name, role FROM users'),

  getAllJobs: db.prepare(`SELECT * FROM jobs WHERE parent_id IS NULL ORDER BY
    CASE status WHEN 'active' THEN 0 WHEN 'pending' THEN 1 WHEN 'demobilized' THEN 2 WHEN 'archived' THEN 3 END, name`),

  getAllJobsFlat: db.prepare(`SELECT * FROM jobs ORDER BY
    CASE status WHEN 'active' THEN 0 WHEN 'pending' THEN 1 WHEN 'demobilized' THEN 2 WHEN 'archived' THEN 3 END, name`),

  getJobById: db.prepare('SELECT * FROM jobs WHERE id = ?'),
  getJobScopes: db.prepare(`SELECT * FROM jobs WHERE parent_id = ? ORDER BY division`),

  // Grade statements
  updateJobGrade: db.prepare(`UPDATE jobs SET grade_score=@grade_score, grade_letter=@grade_letter, grade_factors=@grade_factors, grade_summary=@grade_summary, grade_updated_at=datetime('now') WHERE id=@id`),
  getJobsNeedingGrade: db.prepare(`SELECT * FROM jobs WHERE parent_id IS NULL AND status IN ('active','pending','demobilized') AND (grade_updated_at IS NULL OR grade_updated_at < datetime('now','-4 hours')) ORDER BY grade_updated_at ASC LIMIT 10`),
  getLatestBillingItemForJob: db.prepare(`SELECT bi.* FROM billing_items bi JOIN billing_cycles bc ON bi.cycle_id = bc.id WHERE bi.job_id = ? ORDER BY bc.cycle_year DESC, bc.cycle_month DESC LIMIT 1`),

  createJob: db.prepare(`INSERT INTO jobs (name,location,division,crew,labor_type,pm,site_super,status,start_date,end_date,progress,notes,next_milestone,parent_id,created_by,job_number,material_status,material_path,job_track)
    VALUES (@name,@location,@division,@crew,@labor_type,@pm,@site_super,@status,@start_date,@end_date,@progress,@notes,@next_milestone,@parent_id,@created_by,@job_number,@material_status,@material_path,@job_track)`),

  updateJob: db.prepare(`UPDATE jobs SET name=@name,location=@location,division=@division,crew=@crew,labor_type=@labor_type,pm=@pm,site_super=@site_super,status=@status,start_date=@start_date,end_date=@end_date,progress=@progress,notes=@notes,next_milestone=@next_milestone,job_number=@job_number,material_status=@material_status,material_path=@material_path,job_track=@job_track,updated_at=datetime('now') WHERE id=@id`),

  deleteJob: db.prepare('DELETE FROM jobs WHERE id = ?'),

  logChange: db.prepare('INSERT INTO job_history (job_id,changed_by,field_name,old_value,new_value) VALUES (?,?,?,?,?)'),
  getJobHistory: db.prepare('SELECT jh.*,u.display_name as changed_by_name FROM job_history jh LEFT JOIN users u ON jh.changed_by=u.id WHERE jh.job_id=? ORDER BY jh.changed_at DESC LIMIT 50'),

  // Phase support counts — for auto-deriving project phase on the frontend
  getJobPhaseCounts: db.prepare(`SELECT
    (SELECT COUNT(*) FROM job_worksheet_items WHERE job_id = ?) as worksheet_item_count,
    (SELECT COUNT(*) FROM temp_purchase_orders WHERE job_id = ?) as temp_po_count,
    (SELECT status FROM temp_purchase_orders WHERE job_id = ?) as temp_po_status,
    (SELECT COUNT(*) FROM submittal_packages WHERE job_id = ?) as submittal_count,
    (SELECT COUNT(*) FROM genesis_steps WHERE job_id = ? AND completed = 1) as genesis_complete_count,
    (SELECT COUNT(*) FROM billing_sov_lines WHERE job_id = ?) as sov_line_count,
    (SELECT plexxis_contract_id FROM genesis_intake WHERE job_id = ?) as plexxis_contract_id,
    (SELECT COUNT(*) FROM sov_config_lines WHERE job_id = ?) as sov_config_count,
    (SELECT SUM(CASE WHEN pushed_to_plexxis = 1 THEN 1 ELSE 0 END) FROM sov_config_lines WHERE job_id = ?) as sov_config_pushed_count`),

  // Material Pipeline
  updateMaterialStatus: db.prepare(`UPDATE jobs SET material_status=@material_status, submittal_sent_date=@submittal_sent_date, submittal_approved_date=@submittal_approved_date, queued_date=@queued_date, released_date=@released_date, updated_at=datetime('now') WHERE id=@id`),
  getPipelineSummary: db.prepare(`SELECT material_status, COUNT(*) as count FROM jobs WHERE parent_id IS NULL AND status IN ('active','pending','demobilized') AND material_status IS NOT NULL AND material_status != 'not_started' GROUP BY material_status`),

  // Inbox
  createInboxEmail: db.prepare('INSERT INTO inbox_emails (sender,subject,body_text,raw_from,status) VALUES (@sender,@subject,@body_text,@raw_from,@status)'),
  getInboxEmails: db.prepare('SELECT * FROM inbox_emails ORDER BY received_at DESC LIMIT 50'),
  getInboxEmailById: db.prepare('SELECT * FROM inbox_emails WHERE id = ?'),
  updateInboxStatus: db.prepare(`UPDATE inbox_emails SET status=?, parsed_at=datetime('now') WHERE id=?`),
  createSuggestion: db.prepare('INSERT INTO inbox_suggestions (email_id,job_id,job_name,field_name,current_value,suggested_value,reason,status) VALUES (@email_id,@job_id,@job_name,@field_name,@current_value,@suggested_value,@reason,@status)'),
  getSuggestionsByEmail: db.prepare('SELECT * FROM inbox_suggestions WHERE email_id = ? ORDER BY id'),
  getPendingSuggestions: db.prepare(`SELECT s.*, e.subject as email_subject, e.sender as email_sender, e.received_at as email_received
    FROM inbox_suggestions s JOIN inbox_emails e ON s.email_id=e.id WHERE s.status='pending' ORDER BY s.created_at DESC`),
  getAllSuggestions: db.prepare('SELECT s.*, e.subject as email_subject, e.sender as email_sender, e.received_at as email_received FROM inbox_suggestions s JOIN inbox_emails e ON s.email_id=e.id ORDER BY s.created_at DESC LIMIT 100'),
  updateSuggestionStatus: db.prepare(`UPDATE inbox_suggestions SET status=?, reviewed_by=?, reviewed_at=datetime('now') WHERE id=?`),
  deleteInboxEmail: db.prepare('DELETE FROM inbox_emails WHERE id = ?'),

  // ═══ INVENTORY ═══

  // Parts
  upsertPart: db.prepare(`INSERT INTO fb_parts (fb_part_id, part_number, description, category, uom, active, avg_cost, std_cost, last_cost, vendor, synced_at)
    VALUES (@fb_part_id, @part_number, @description, @category, @uom, @active, @avg_cost, @std_cost, @last_cost, @vendor, datetime('now'))
    ON CONFLICT(part_number) DO UPDATE SET
      fb_part_id=@fb_part_id, description=@description, category=@category, uom=@uom, active=@active,
      avg_cost=@avg_cost, std_cost=@std_cost, last_cost=@last_cost, vendor=@vendor, synced_at=datetime('now')`),
  getAllParts: db.prepare(`SELECT p.*, COALESCE(i.total_on_hand, 0) as qty_on_hand, COALESCE(i.total_available, 0) as qty_available
    FROM fb_parts p
    LEFT JOIN (SELECT part_number, SUM(qty_on_hand) as total_on_hand, SUM(qty_available) as total_available FROM fb_inventory GROUP BY part_number) i
    ON p.part_number = i.part_number
    WHERE p.active = 1 ORDER BY p.part_number`),
  getPartsByCategory: db.prepare(`SELECT p.*, COALESCE(i.total_on_hand, 0) as qty_on_hand, COALESCE(i.total_available, 0) as qty_available
    FROM fb_parts p
    LEFT JOIN (SELECT part_number, SUM(qty_on_hand) as total_on_hand, SUM(qty_available) as total_available FROM fb_inventory GROUP BY part_number) i
    ON p.part_number = i.part_number
    WHERE p.active = 1 AND p.category = ? ORDER BY p.part_number`),
  searchParts: db.prepare(`SELECT p.*, COALESCE(i.total_on_hand, 0) as qty_on_hand, COALESCE(i.total_available, 0) as qty_available
    FROM fb_parts p
    LEFT JOIN (SELECT part_number, SUM(qty_on_hand) as total_on_hand, SUM(qty_available) as total_available FROM fb_inventory GROUP BY part_number) i
    ON p.part_number = i.part_number
    WHERE p.active = 1 AND (p.part_number LIKE ? OR p.description LIKE ?) ORDER BY p.part_number LIMIT 100`),
  getPartByNumber: db.prepare('SELECT * FROM fb_parts WHERE part_number = ?'),
  getPartsCount: db.prepare('SELECT COUNT(*) as count FROM fb_parts WHERE active = 1'),
  getPartsWithStock: db.prepare('SELECT COUNT(DISTINCT p.part_number) as count FROM fb_parts p INNER JOIN fb_inventory i ON p.part_number = i.part_number WHERE p.active = 1 AND i.qty_on_hand > 0'),

  // Inventory
  upsertInventory: db.prepare(`INSERT INTO fb_inventory (part_number, location_name, qty_on_hand, qty_allocated, qty_available, qty_on_order, synced_at)
    VALUES (@part_number, @location_name, @qty_on_hand, @qty_allocated, @qty_available, @qty_on_order, datetime('now'))
    ON CONFLICT(part_number, location_name) DO UPDATE SET
      qty_on_hand=@qty_on_hand, qty_allocated=@qty_allocated, qty_available=@qty_available, qty_on_order=@qty_on_order, synced_at=datetime('now')`),
  getInventoryForPart: db.prepare('SELECT * FROM fb_inventory WHERE part_number = ? ORDER BY location_name'),
  getInventorySummary: db.prepare(`SELECT category, COUNT(*) as part_count,
    SUM(CASE WHEN i.total_on_hand > 0 THEN 1 ELSE 0 END) as with_stock,
    SUM(COALESCE(i.total_on_hand, 0)) as total_qty,
    SUM(COALESCE(i.total_on_hand, 0) * p.avg_cost) as total_value
    FROM fb_parts p
    LEFT JOIN (SELECT part_number, SUM(qty_on_hand) as total_on_hand FROM fb_inventory GROUP BY part_number) i ON p.part_number = i.part_number
    WHERE p.active = 1 GROUP BY category ORDER BY total_value DESC`),
  clearInventory: db.prepare('DELETE FROM fb_inventory'),

  // Cycle Counts
  createCount: db.prepare(`INSERT INTO inventory_counts (part_number, part_description, location_name, system_qty, counted_qty, variance, variance_pct, counted_by, counted_by_name, notes, status)
    VALUES (@part_number, @part_description, @location_name, @system_qty, @counted_qty, @variance, @variance_pct, @counted_by, @counted_by_name, @notes, @status)`),
  getCounts: db.prepare('SELECT * FROM inventory_counts ORDER BY counted_at DESC LIMIT 200'),
  getPendingCounts: db.prepare("SELECT * FROM inventory_counts WHERE status = 'pending' ORDER BY counted_at DESC"),
  getCountsByPart: db.prepare('SELECT * FROM inventory_counts WHERE part_number = ? ORDER BY counted_at DESC LIMIT 20'),
  updateCountStatus: db.prepare(`UPDATE inventory_counts SET status=?, reviewed_by=?, reviewed_at=datetime('now') WHERE id=?`),

  // Storage Locations
  upsertStorageLocation: db.prepare(`INSERT INTO storage_locations (name, description, facility, zone_type, sq_feet, covered, conditioned, max_pallets, current_utilization, notes, updated_at)
    VALUES (@name, @description, @facility, @zone_type, @sq_feet, @covered, @conditioned, @max_pallets, @current_utilization, @notes, datetime('now'))
    ON CONFLICT(name) DO UPDATE SET
      description=@description, facility=@facility, zone_type=@zone_type, sq_feet=@sq_feet, covered=@covered, conditioned=@conditioned,
      max_pallets=@max_pallets, current_utilization=@current_utilization, notes=@notes, updated_at=datetime('now')`),
  getStorageLocations: db.prepare('SELECT * FROM storage_locations ORDER BY facility, name'),
  getStorageSummary: db.prepare(`SELECT facility, SUM(sq_feet) as total_sqft, SUM(max_pallets) as total_pallets,
    SUM(CASE WHEN covered = 1 THEN sq_feet ELSE 0 END) as covered_sqft,
    AVG(current_utilization) as avg_utilization
    FROM storage_locations GROUP BY facility`),
  getStorageById: db.prepare('SELECT * FROM storage_locations WHERE id = ?'),
  deleteStorageLocation: db.prepare('DELETE FROM storage_locations WHERE id = ?'),

  // Sync Log
  createSyncLog: db.prepare(`INSERT INTO fb_sync_log (sync_type, status) VALUES (?, ?)`),
  updateSyncLog: db.prepare(`UPDATE fb_sync_log SET status=?, parts_synced=?, inventory_synced=?, errors=?, completed_at=datetime('now') WHERE id=?`),
  getLastSync: db.prepare(`SELECT * FROM fb_sync_log WHERE status = 'completed' ORDER BY completed_at DESC LIMIT 1`),
  getRecentSyncs: db.prepare('SELECT * FROM fb_sync_log ORDER BY started_at DESC LIMIT 20'),

  // ═══ BILLING ENGINE ═══

  // Billing Cycles
  createBillingCycle: db.prepare(`INSERT INTO billing_cycles (cycle_month, cycle_year, target_date, aggressiveness, status, generated_by)
    VALUES (@cycle_month, @cycle_year, @target_date, @aggressiveness, @status, @generated_by)`),
  getBillingCycle: db.prepare('SELECT * FROM billing_cycles WHERE id = ?'),
  getBillingCycleByMonth: db.prepare('SELECT * FROM billing_cycles WHERE cycle_month = ? AND cycle_year = ?'),
  getAllBillingCycles: db.prepare('SELECT * FROM billing_cycles ORDER BY cycle_year DESC, cycle_month DESC'),
  updateBillingCycle: db.prepare(`UPDATE billing_cycles SET status=@status, total_billable=@total_billable, total_cost=@total_cost, total_margin=@total_margin, items_count=@items_count, aggressiveness=@aggressiveness, notes=@notes, updated_at=datetime('now') WHERE id=@id`),
  submitBillingCycle: db.prepare(`UPDATE billing_cycles SET status='submitted', submitted_by=?, submitted_at=datetime('now'), updated_at=datetime('now') WHERE id=?`),
  markCycleGenerated: db.prepare(`UPDATE billing_cycles SET status='generated', generated_at=datetime('now'), updated_at=datetime('now') WHERE id=?`),
  deleteBillingCycle: db.prepare('DELETE FROM billing_cycles WHERE id = ?'),

  // Billing Items
  createBillingItem: db.prepare(`INSERT INTO billing_items (cycle_id, job_id, job_name, job_number, division, pm, material_status, contract_value, material_cost, billable_amount, margin_amount, margin_pct, item_status, notes)
    VALUES (@cycle_id, @job_id, @job_name, @job_number, @division, @pm, @material_status, @contract_value, @material_cost, @billable_amount, @margin_amount, @margin_pct, @item_status, @notes)`),
  getBillingItemsByCycle: db.prepare('SELECT * FROM billing_items WHERE cycle_id = ? ORDER BY division, job_name'),
  updateBillingItem: db.prepare(`UPDATE billing_items SET has_photos=@has_photos, has_bill_of_sale=@has_bill_of_sale, has_coi=@has_coi, doc_complete=@doc_complete, item_status=@item_status, notes=@notes, billable_amount=@billable_amount, margin_amount=@margin_amount, margin_pct=@margin_pct, updated_at=datetime('now') WHERE id=@id`),
  getBillingItem: db.prepare('SELECT * FROM billing_items WHERE id = ?'),
  deleteBillingItemsByCycle: db.prepare('DELETE FROM billing_items WHERE cycle_id = ?'),

  // Billing SOV Lines
  createBillingSovLine: db.prepare(`INSERT INTO billing_sov_lines (cycle_id, item_id, job_id, job_number, pb_detail_id, seq, group_name, description, contract_ref, contract_type, total_subcontract, total_approved, outstanding_amount, billable_amount)
    VALUES (@cycle_id, @item_id, @job_id, @job_number, @pb_detail_id, @seq, @group_name, @description, @contract_ref, @contract_type, @total_subcontract, @total_approved, @outstanding_amount, @billable_amount)`),
  getBillingSovLinesByItem: db.prepare('SELECT * FROM billing_sov_lines WHERE item_id = ? ORDER BY seq, id'),
  updateBillingSovLine: db.prepare('UPDATE billing_sov_lines SET billable_amount = @billable_amount WHERE id = @id'),
  deleteBillingSovLinesByCycle: db.prepare('DELETE FROM billing_sov_lines WHERE cycle_id = ?'),

  // ═══ BIDS ═══
  getBid: db.prepare('SELECT * FROM bids WHERE event_id = ?'),
  getAllBids: db.prepare('SELECT * FROM bids ORDER BY created_at DESC'),
  upsertBid: db.prepare(`INSERT INTO bids (event_id, result, estimator, co_estimators, division, estimated_amount, board_notes, takeoff_complete, chaney_input_needed, updated_at)
    VALUES (@event_id, @result, @estimator, @co_estimators, @division, @estimated_amount, @board_notes, @takeoff_complete, @chaney_input_needed, datetime('now'))
    ON CONFLICT(event_id) DO UPDATE SET
      result = COALESCE(@result, result),
      estimator = COALESCE(@estimator, estimator),
      co_estimators = @co_estimators,
      division = COALESCE(@division, division),
      estimated_amount = COALESCE(@estimated_amount, estimated_amount),
      board_notes = COALESCE(@board_notes, board_notes),
      takeoff_complete = COALESCE(@takeoff_complete, takeoff_complete),
      chaney_input_needed = COALESCE(@chaney_input_needed, chaney_input_needed),
      updated_at = datetime('now')`),
  linkBidToJob: db.prepare(`UPDATE bids SET linked_job_id=?, updated_at=datetime('now') WHERE event_id=?`),

  // ═══ JOB GENESIS ═══
  initGenesisStep: db.prepare(`INSERT OR IGNORE INTO genesis_steps (job_id, step_num, step_name, step_owner)
    VALUES (@job_id, @step_num, @step_name, @step_owner)`),
  getGenesisSteps: db.prepare('SELECT * FROM genesis_steps WHERE job_id = ? ORDER BY step_num'),
  getGenesisStep: db.prepare('SELECT * FROM genesis_steps WHERE job_id = ? AND step_num = ?'),
  updateGenesisStep: db.prepare(`UPDATE genesis_steps
    SET completed=@completed, completed_by=@completed_by, completed_at=@completed_at, notes=@notes
    WHERE job_id=@job_id AND step_num=@step_num`),

  // Jobs eligible for the billing engine.
  // IMPORTANT: explicit allowlist — only stages where material is approved or further along.
  // Submittals Pending and Submittals Sent are excluded until the GC approves the submittal.
  // Stone lot billing
  upsertStoneLot: db.prepare(`INSERT INTO stone_lot_billing (job_number, contract_reference, description, committed_amount, billed, billed_date, billed_by, notes)
    VALUES (@job_number, @contract_reference, @description, @committed_amount, @billed, @billed_date, @billed_by, @notes)
    ON CONFLICT(job_number, contract_reference) DO UPDATE SET
      description=excluded.description, committed_amount=excluded.committed_amount,
      billed=excluded.billed, billed_date=excluded.billed_date, billed_by=excluded.billed_by,
      notes=excluded.notes, updated_at=datetime('now')`),
  getStoneLots: db.prepare('SELECT * FROM stone_lot_billing WHERE job_number = ? ORDER BY contract_reference'),
  markStoneLotBilled: db.prepare(`UPDATE stone_lot_billing SET billed=1, billed_date=datetime('now'), billed_by=?, updated_at=datetime('now') WHERE job_number=? AND contract_reference=?`),
  markStoneLotUnbilled: db.prepare(`UPDATE stone_lot_billing SET billed=0, billed_date=NULL, billed_by=NULL, updated_at=datetime('now') WHERE job_number=? AND contract_reference=?`),
  getAllUnbilledStoneLots: db.prepare(`SELECT * FROM stone_lot_billing WHERE billed=0 ORDER BY job_number, contract_reference`),

  // ═══ JOB DOCUMENTS ═══
  createDocument: db.prepare(`INSERT INTO job_documents (job_id, doc_type, file_name, file_data, mime_type, file_size, uploaded_by, parse_status) VALUES (@job_id, @doc_type, @file_name, @file_data, @mime_type, @file_size, @uploaded_by, @parse_status)`),
  getDocumentsByJob: db.prepare('SELECT id, job_id, doc_type, file_name, mime_type, file_size, uploaded_by, parse_status, parsed_data, parse_error, created_at FROM job_documents WHERE job_id = ? ORDER BY created_at DESC'),
  getDocumentById: db.prepare('SELECT * FROM job_documents WHERE id = ?'),
  updateDocumentParse: db.prepare(`UPDATE job_documents SET parse_status=@parse_status, parsed_data=@parsed_data, parse_error=@parse_error WHERE id=@id`),
  deleteDocument: db.prepare('DELETE FROM job_documents WHERE id = ?'),

  // ═══ GENESIS INTAKE ═══
  getIntake: db.prepare('SELECT * FROM genesis_intake WHERE job_id = ?'),
  upsertIntake: db.prepare(`INSERT INTO genesis_intake (job_id, doc_id, contract_value, gc_name, gc_contact_name, gc_contact_email, location, scope_notes, start_date, end_date, confidence, status, updated_at)
    VALUES (@job_id, @doc_id, @contract_value, @gc_name, @gc_contact_name, @gc_contact_email, @location, @scope_notes, @start_date, @end_date, @confidence, @status, datetime('now'))
    ON CONFLICT(job_id) DO UPDATE SET
      doc_id=@doc_id, contract_value=@contract_value, gc_name=@gc_name, gc_contact_name=@gc_contact_name,
      gc_contact_email=@gc_contact_email, location=@location, scope_notes=@scope_notes,
      start_date=@start_date, end_date=@end_date, confidence=@confidence, status=@status, updated_at=datetime('now')`),
  markIntakePushed: db.prepare(`UPDATE genesis_intake SET plexxis_budget_id=@plexxis_budget_id, plexxis_contract_id=@plexxis_contract_id, pushed_at=datetime('now'), pushed_by=@pushed_by, status='pushed', updated_at=datetime('now') WHERE job_id=@job_id`),

  // ═══ JOB WORKSHEET ITEMS ═══
  insertWorksheetItem: db.prepare(`INSERT INTO job_worksheet_items (job_id, source, category, description, qty, unit, unit_cost, extended_cost, cost_with_tax, cost_code, tab, expense_type, cost_uom, labor_hours, plexxis_item_code, item_dimension, subsection, sort_order)
    VALUES (@job_id, @source, @category, @description, @qty, @unit, @unit_cost, @extended_cost, @cost_with_tax, @cost_code, @tab, @expense_type, @cost_uom, @labor_hours, @plexxis_item_code, @item_dimension, @subsection, @sort_order)`),
  getWorksheetItems: db.prepare('SELECT * FROM job_worksheet_items WHERE job_id = ? ORDER BY sort_order, id'),
  deleteWorksheetItems: db.prepare('DELETE FROM job_worksheet_items WHERE job_id = ?'),
  getWorksheetSummary: db.prepare(`SELECT cost_code, tab, expense_type, COUNT(*) as line_count, SUM(extended_cost) as total_cost, SUM(COALESCE(cost_with_tax, extended_cost)) as total_with_tax FROM job_worksheet_items WHERE job_id = ? GROUP BY cost_code, tab ORDER BY cost_code, tab`),
  getWorksheetOverview: db.prepare(`SELECT w.job_id, j.name as job_name, j.division, j.pm, j.status, j.job_number, b.event_id as bid_event_id, b.result as bid_result, COUNT(*) as line_count, SUM(w.extended_cost) as total_cost, MAX(w.created_at) as last_updated FROM job_worksheet_items w JOIN jobs j ON w.job_id=j.id LEFT JOIN bids b ON b.linked_job_id=j.id GROUP BY w.job_id ORDER BY MAX(w.created_at) DESC`),

  // ═══ MATERIAL CATALOG ═══
  getMaterialCatalog: db.prepare('SELECT * FROM material_catalog WHERE active = 1 ORDER BY division, sort_order, canonical_name'),
  getMaterialCatalogByDivision: db.prepare('SELECT * FROM material_catalog WHERE division = ? AND active = 1 ORDER BY sort_order, canonical_name'),
  getMaterialCatalogById: db.prepare('SELECT * FROM material_catalog WHERE id = ?'),
  getMaterialCatalogByCode: db.prepare('SELECT * FROM material_catalog WHERE plexxis_item_code = ? AND active = 1'),
  getMaterialCatalogByName: db.prepare('SELECT * FROM material_catalog WHERE canonical_name = ? AND division = ? AND active = 1'),
  searchMaterialCatalog: db.prepare('SELECT * FROM material_catalog WHERE active = 1 AND (canonical_name LIKE ? OR plexxis_item_code LIKE ? OR category LIKE ? OR aliases LIKE ?) ORDER BY division, sort_order LIMIT 50'),
  insertMaterialCatalog: db.prepare(`INSERT OR REPLACE INTO material_catalog (canonical_name, plexxis_item_code, expense_type, cost_code, uom, cost_uom, division, category, item_dimension, aliases, active, notes, default_unit_cost, sort_order, pushed_to_plexxis, updated_at)
    VALUES (@canonical_name, @plexxis_item_code, @expense_type, @cost_code, @uom, @cost_uom, @division, @category, @item_dimension, @aliases, @active, @notes, @default_unit_cost, @sort_order, @pushed_to_plexxis, datetime('now'))`),
  updateMaterialCatalog: db.prepare(`UPDATE material_catalog SET canonical_name=@canonical_name, plexxis_item_code=@plexxis_item_code, expense_type=@expense_type, cost_code=@cost_code, uom=@uom, cost_uom=@cost_uom, division=@division, category=@category, item_dimension=@item_dimension, aliases=@aliases, active=@active, notes=@notes, default_unit_cost=@default_unit_cost, sort_order=@sort_order, pushed_to_plexxis=@pushed_to_plexxis, updated_at=datetime('now') WHERE id=@id`),
  deleteMaterialCatalog: db.prepare('UPDATE material_catalog SET active = 0, updated_at = datetime(\'now\') WHERE id = ?'),
  getUnpushedMaterials: db.prepare('SELECT * FROM material_catalog WHERE active = 1 AND pushed_to_plexxis = 0 ORDER BY division, sort_order'),
  markMaterialPushed: db.prepare('UPDATE material_catalog SET pushed_to_plexxis = 1, updated_at = datetime(\'now\') WHERE id = ?'),
  clearMaterialCatalog: db.prepare('DELETE FROM material_catalog'),

  // ═══ MATERIAL ALIASES ═══
  getMaterialAliases: db.prepare('SELECT * FROM material_aliases ORDER BY division, alias'),
  searchMaterialAlias: db.prepare('SELECT * FROM material_aliases WHERE alias LIKE ? ORDER BY division LIMIT 20'),
  getAliasByExact: db.prepare('SELECT * FROM material_aliases WHERE LOWER(alias) = LOWER(?) AND (division = ? OR division IS NULL) LIMIT 1'),
  getAliasesForCanonical: db.prepare('SELECT * FROM material_aliases WHERE canonical_name = ? ORDER BY alias'),
  insertMaterialAlias: db.prepare('INSERT OR REPLACE INTO material_aliases (alias, canonical_name, plexxis_item_code, division, cost_code) VALUES (@alias, @canonical_name, @plexxis_item_code, @division, @cost_code)'),
  clearMaterialAliases: db.prepare('DELETE FROM material_aliases'),

  // ═══ SCOPE PRODUCT CATALOG ═══
  getScopeProducts: db.prepare('SELECT * FROM scope_products WHERE division = ? AND active = 1 ORDER BY sort_order, description'),
  getAllScopeProducts: db.prepare('SELECT * FROM scope_products WHERE active = 1 ORDER BY division, sort_order, description'),
  insertScopeProduct: db.prepare(`INSERT INTO scope_products (division, description, default_unit, default_unit_cost, plexxis_item_code, category, sort_order) VALUES (@division, @description, @default_unit, @default_unit_cost, @plexxis_item_code, @category, @sort_order)`),
  updateScopeProduct: db.prepare(`UPDATE scope_products SET description=@description, default_unit=@default_unit, default_unit_cost=@default_unit_cost, plexxis_item_code=@plexxis_item_code, category=@category, sort_order=@sort_order, active=@active WHERE id=@id`),
  deleteScopeProduct: db.prepare('UPDATE scope_products SET active = 0 WHERE id = ?'),

  // ═══ TEMP PURCHASE ORDERS (multi-PO per job) ═══
  getTempPO: db.prepare('SELECT * FROM temp_purchase_orders WHERE job_id = ? ORDER BY id LIMIT 1'),  // backward compat: returns first PO
  getTempPOsByJob: db.prepare('SELECT * FROM temp_purchase_orders WHERE job_id = ? ORDER BY vendor_name, id'),  // returns ALL POs for job
  getTempPOById: db.prepare('SELECT * FROM temp_purchase_orders WHERE id = ?'),
  getTempPOByVendor: db.prepare('SELECT * FROM temp_purchase_orders WHERE job_id = ? AND vendor_name = ?'),
  getTempPOItems: db.prepare('SELECT * FROM temp_po_items WHERE temp_po_id = ? ORDER BY id'),
  insertTempPO: db.prepare(`INSERT INTO temp_purchase_orders (job_id, vendor_name, scope_group, status, total, confirm_deadline, created_by, updated_at)
    VALUES (@job_id, @vendor_name, @scope_group, @status, @total, @confirm_deadline, @created_by, datetime('now'))`),
  deleteTempPO: db.prepare('DELETE FROM temp_purchase_orders WHERE id = ?'),
  deleteTempPOsByJob: db.prepare('DELETE FROM temp_purchase_orders WHERE job_id = ?'),
  deleteTempPOItems: db.prepare('DELETE FROM temp_po_items WHERE temp_po_id = ?'),
  insertTempPOItem: db.prepare(`INSERT INTO temp_po_items (temp_po_id, worksheet_item_id, description, resolved_product, resolved_manufacturer, qty, unit, unit_cost, extended_cost, cost_code, product_spec_id, pm_notes, vendor)
    VALUES (@temp_po_id, @worksheet_item_id, @description, @resolved_product, @resolved_manufacturer, @qty, @unit, @unit_cost, @extended_cost, @cost_code, @product_spec_id, @pm_notes, @vendor)`),
  updateTempPOStatus: db.prepare(`UPDATE temp_purchase_orders SET status=?, updated_at=datetime('now') WHERE id=?`),
  updateTempPOApproved: db.prepare(`UPDATE temp_purchase_orders SET status='approved', approved_at=datetime('now'), updated_at=datetime('now') WHERE id=?`),
  updateTempPOPushed: db.prepare(`UPDATE temp_purchase_orders SET pushed_to_plexxis=1, plexxis_po_id=?, updated_at=datetime('now') WHERE id=?`),
  getJobsNeedingConfirmation: db.prepare(`SELECT j.*, tpo.status as po_status, tpo.confirm_deadline FROM jobs j LEFT JOIN temp_purchase_orders tpo ON j.id = tpo.job_id WHERE j.parent_id IS NULL AND j.status IN ('active','pending') AND j.material_status IN ('not_started','submittals_pending') AND (tpo.id IS NULL OR tpo.status = 'draft') ORDER BY j.created_at ASC`),
  // PO item editing (adjust)
  updateTempPOItem: db.prepare(`UPDATE temp_po_items SET description=@description, qty=@qty, unit=@unit, unit_cost=@unit_cost, extended_cost=@extended_cost, vendor=@vendor, pm_notes=@pm_notes WHERE id=@id AND temp_po_id=@temp_po_id`),
  deleteTempPOItem: db.prepare('DELETE FROM temp_po_items WHERE id = ? AND temp_po_id = ?'),
  updateTempPOVendor: db.prepare(`UPDATE temp_purchase_orders SET vendor_name=?, updated_at=datetime('now') WHERE id=?`),
  updateTempPOTotal: db.prepare(`UPDATE temp_purchase_orders SET total=?, updated_at=datetime('now') WHERE id=?`),
  closeTempPO: db.prepare(`UPDATE temp_purchase_orders SET status='closed', closed_at=datetime('now'), updated_at=datetime('now') WHERE id=?`),
  // Stale POs: open POs on completed/closed jobs
  getStalePOs: db.prepare(`SELECT tpo.*, j.name as job_name, j.job_number, j.status as job_status
    FROM temp_purchase_orders tpo JOIN jobs j ON tpo.job_id = j.id
    WHERE j.status IN ('done','complete','closed','demobilized','archived')
    AND tpo.status NOT IN ('closed','cancelled')
    ORDER BY j.name, tpo.vendor_name`),

  // ═══ JOB USERS (role-based visibility) ═══
  getJobUsers: db.prepare('SELECT ju.*, u.display_name, u.username, u.role FROM job_users ju JOIN users u ON ju.user_id = u.id WHERE ju.job_id = ? ORDER BY u.display_name'),
  getUserJobs: db.prepare('SELECT DISTINCT job_id FROM job_users WHERE user_id = ?'),
  addJobUser: db.prepare('INSERT OR IGNORE INTO job_users (job_id, user_id, assigned_by) VALUES (?, ?, ?)'),
  removeJobUser: db.prepare('DELETE FROM job_users WHERE job_id = ? AND user_id = ?'),
  removeAllJobUsers: db.prepare('DELETE FROM job_users WHERE job_id = ?'),
  getAllJobsForUser: db.prepare(`SELECT DISTINCT j.* FROM jobs j
    LEFT JOIN job_users ju ON j.id = ju.job_id
    LEFT JOIN jobs scope ON scope.parent_id = j.id
    WHERE (ju.user_id = ? OR j.pm = ? OR j.site_super = ? OR scope.pm = ? OR scope.site_super = ?) AND j.parent_id IS NULL
    ORDER BY CASE j.status WHEN 'active' THEN 0 WHEN 'pending' THEN 1 WHEN 'demobilized' THEN 2 WHEN 'archived' THEN 3 END, j.name`),

  getStagedJobs: db.prepare(`SELECT * FROM jobs WHERE material_status IN ('staged','received','ordered') AND status IN ('active','pending','demobilized') ORDER BY division, name`),
  // Billing engine gate: only jobs where material is physically ordered, received, or staged at Sky.
  // APPROVED/QUEUED/RELEASED are excluded — material hasn't been ordered yet at those stages.
  getBillableJobs: db.prepare(`SELECT * FROM jobs WHERE material_status IN ('ordered','received','staged') AND status IN ('active','pending','demobilized') AND (job_track IS NULL OR job_track = 'A') ORDER BY division, name`),

  // ═══ T&M TICKET SYSTEM ═══

  // Settings
  getTMSettings: db.prepare('SELECT * FROM tm_settings WHERE job_id = ?'),
  upsertTMSettings: db.prepare(`INSERT INTO tm_settings (job_id, labor_rate, material_markup_pct, updated_at)
    VALUES (@job_id, @labor_rate, @material_markup_pct, datetime('now'))
    ON CONFLICT(job_id) DO UPDATE SET
      labor_rate=@labor_rate, material_markup_pct=@material_markup_pct, updated_at=datetime('now')`),

  // Tickets
  getTMTickets: db.prepare(`SELECT t.*, u.display_name as created_by_name FROM tm_tickets t
    LEFT JOIN users u ON t.created_by=u.id
    WHERE t.job_id=? ORDER BY t.ticket_date ASC, t.id ASC`),
  getTMTicket: db.prepare('SELECT * FROM tm_tickets WHERE id = ?'),
  createTMTicket: db.prepare(`INSERT INTO tm_tickets (job_id, ticket_date, supervisor, day_total, cumulative_total, notes, work_description, created_by, created_at, updated_at)
    VALUES (@job_id, @ticket_date, @supervisor, @day_total, @cumulative_total, @notes, @work_description, @created_by, datetime('now'), datetime('now'))`),


  updateTMTicket: db.prepare(`UPDATE tm_tickets SET ticket_date=@ticket_date, supervisor=@supervisor, day_total=@day_total, cumulative_total=@cumulative_total, notes=@notes, work_description=@work_description, updated_at=datetime('now') WHERE id=@id`),
  deleteTMTicket: db.prepare('DELETE FROM tm_tickets WHERE id = ?'),

  // Labor lines
  getTMLabor: db.prepare('SELECT * FROM tm_ticket_labor WHERE ticket_id = ? ORDER BY id'),
  insertTMLabor: db.prepare('INSERT INTO tm_ticket_labor (ticket_id, men, hours, rate, total, labor_type, notes) VALUES (@ticket_id, @men, @hours, @rate, @total, @labor_type, @notes)'),
  deleteTMLabor: db.prepare('DELETE FROM tm_ticket_labor WHERE ticket_id = ?'),

  // Material lines
  getTMMaterials: db.prepare('SELECT * FROM tm_ticket_materials WHERE ticket_id = ? ORDER BY id'),
  insertTMMaterial: db.prepare('INSERT INTO tm_ticket_materials (ticket_id, vendor, raw_amount, markup_pct, marked_up_amount, notes) VALUES (@ticket_id, @vendor, @raw_amount, @markup_pct, @marked_up_amount, @notes)'),
  deleteTMMaterials: db.prepare('DELETE FROM tm_ticket_materials WHERE ticket_id = ?'),

  // Submittal Packages
  createSubmittalPackage: db.prepare(`INSERT INTO submittal_packages (job_id, title, spec_section, status, source_docs, generated_package, cover_sheet, compliance_matrix, product_data, ai_model, generated_by, generated_at) VALUES (@job_id, @title, @spec_section, @status, @source_docs, @generated_package, @cover_sheet, @compliance_matrix, @product_data, @ai_model, @generated_by, @generated_at)`),
  getSubmittalPackages: db.prepare('SELECT id, job_id, title, spec_section, status, generated_by, generated_at, created_at FROM submittal_packages WHERE job_id = ? ORDER BY created_at DESC'),
  getSubmittalPackage: db.prepare('SELECT * FROM submittal_packages WHERE id = ?'),
  updateSubmittalPackageStatus: db.prepare('UPDATE submittal_packages SET status = ?, updated_at = datetime(\'now\') WHERE id = ?'),
  deleteSubmittalPackage: db.prepare('DELETE FROM submittal_packages WHERE id = ?'),

  // Submittal Library
  createLibraryDoc: db.prepare('INSERT INTO submittal_library (name, division, doc_type, file_name, file_data, mime_type, description, uploaded_by) VALUES (@name, @division, @doc_type, @file_name, @file_data, @mime_type, @description, @uploaded_by)'),
  getLibraryDocs: db.prepare('SELECT id, name, division, doc_type, file_name, mime_type, description, uploaded_by, created_at FROM submittal_library ORDER BY created_at DESC'),
  getLibraryDoc: db.prepare('SELECT * FROM submittal_library WHERE id = ?'),
  deleteLibraryDoc: db.prepare('DELETE FROM submittal_library WHERE id = ?'),

  // ═══ SOV CONFIG (Strategic Billing Lines) ═══
  insertSovConfigLine: db.prepare(`INSERT INTO sov_config_lines (job_id, line_number, description, code, group_name, contract_amount, actual_cost_ref, margin_pct, notes, created_by)
    VALUES (@job_id, @line_number, @description, @code, @group_name, @contract_amount, @actual_cost_ref, @margin_pct, @notes, @created_by)`),
  getSovConfigLines: db.prepare('SELECT * FROM sov_config_lines WHERE job_id = ? ORDER BY line_number, id'),
  getSovConfigLine: db.prepare('SELECT * FROM sov_config_lines WHERE id = ?'),
  updateSovConfigLine: db.prepare(`UPDATE sov_config_lines SET description=@description, code=@code, group_name=@group_name, contract_amount=@contract_amount, actual_cost_ref=@actual_cost_ref, margin_pct=@margin_pct, notes=@notes, updated_at=datetime('now') WHERE id=@id`),
  deleteSovConfigLine: db.prepare('DELETE FROM sov_config_lines WHERE id = ?'),
  deleteSovConfigLinesByJob: db.prepare('DELETE FROM sov_config_lines WHERE job_id = ?'),
  updateSovConfigLinePushed: db.prepare(`UPDATE sov_config_lines SET pushed_to_plexxis=1, plexxis_contract_detail_id=@plexxis_contract_detail_id, updated_at=datetime('now') WHERE id=@id`),
  reorderSovConfigLines: db.prepare('UPDATE sov_config_lines SET line_number=@line_number, updated_at=datetime(\'now\') WHERE id=@id'),
  getSovConfigStats: db.prepare(`SELECT
    COUNT(*) as total_lines,
    SUM(contract_amount) as total_amount,
    SUM(CASE WHEN pushed_to_plexxis = 1 THEN 1 ELSE 0 END) as pushed_count
    FROM sov_config_lines WHERE job_id = ?`),

  // ═══ PRODUCT SPECS (Brand/Product per material line) ═══
  insertProductSpec: db.prepare(`INSERT INTO product_specs (job_id, worksheet_item_id, generic_description, brand, product_name, product_notes, spec_status, specified_by, sort_order)
    VALUES (@job_id, @worksheet_item_id, @generic_description, @brand, @product_name, @product_notes, @spec_status, @specified_by, @sort_order)`),
  getProductSpecs: db.prepare('SELECT * FROM product_specs WHERE job_id = ? ORDER BY sort_order, id'),
  getProductSpec: db.prepare('SELECT * FROM product_specs WHERE id = ?'),
  updateProductSpec: db.prepare(`UPDATE product_specs SET brand=@brand, product_name=@product_name, product_notes=@product_notes, vendor=@vendor, pm_notes=@pm_notes, spec_status=@spec_status, specified_by=@specified_by, specified_at=@specified_at, updated_at=datetime('now') WHERE id=@id`),
  deleteProductSpecsByJob: db.prepare('DELETE FROM product_specs WHERE job_id = ?'),
  getProductSpecStats: db.prepare(`SELECT
    COUNT(*) as total,
    SUM(CASE WHEN spec_status = 'specified' THEN 1 ELSE 0 END) as specified_count,
    SUM(CASE WHEN spec_status = 'not_applicable' THEN 1 ELSE 0 END) as na_count,
    SUM(CASE WHEN spec_status = 'unspecified' THEN 1 ELSE 0 END) as unspecified_count
    FROM product_specs WHERE job_id = ?`),
  bulkUpdateProductSpecBrand: db.prepare(`UPDATE product_specs SET brand=@brand, product_name=@product_name, spec_status='specified', specified_by=@specified_by, specified_at=datetime('now'), updated_at=datetime('now') WHERE job_id=@job_id AND generic_description LIKE @description_pattern`),

  // Brand Catalog
  insertBrandCatalog: db.prepare(`INSERT OR IGNORE INTO brand_catalog (category, brand_name, common_products) VALUES (@category, @brand_name, @common_products)`),
  getBrandCatalog: db.prepare('SELECT * FROM brand_catalog WHERE is_active = 1 ORDER BY category, brand_name'),
  getBrandCatalogByCategory: db.prepare('SELECT * FROM brand_catalog WHERE is_active = 1 AND category = ? ORDER BY brand_name'),
  searchBrandCatalog: db.prepare('SELECT * FROM brand_catalog WHERE is_active = 1 AND (category LIKE ? OR brand_name LIKE ?) ORDER BY category, brand_name LIMIT 50'),

  // ═══ DELIVERIES ═══
  insertDelivery: db.prepare(`INSERT INTO deliveries (job_id, delivery_type, description, vendor, po_reference, material_items, delivery_date, delivery_time, recurrence_day, recurrence_end_date, laydown_zone, status, notes, created_by)
    VALUES (@job_id, @delivery_type, @description, @vendor, @po_reference, @material_items, @delivery_date, @delivery_time, @recurrence_day, @recurrence_end_date, @laydown_zone, @status, @notes, @created_by)`),
  getDeliveries: db.prepare('SELECT * FROM deliveries WHERE job_id = ? ORDER BY delivery_date ASC, id'),
  getDelivery: db.prepare('SELECT * FROM deliveries WHERE id = ?'),
  updateDelivery: db.prepare(`UPDATE deliveries SET delivery_type=@delivery_type, description=@description, vendor=@vendor, po_reference=@po_reference, material_items=@material_items, delivery_date=@delivery_date, delivery_time=@delivery_time, recurrence_day=@recurrence_day, recurrence_end_date=@recurrence_end_date, laydown_zone=@laydown_zone, status=@status, notes=@notes, updated_at=datetime('now') WHERE id=@id`),
  updateDeliveryStatus: db.prepare(`UPDATE deliveries SET status=@status, received_by=@received_by, received_at=@received_at, updated_at=datetime('now') WHERE id=@id`),
  deleteDelivery: db.prepare('DELETE FROM deliveries WHERE id = ?'),
  getUpcomingDeliveries: db.prepare(`SELECT d.*, j.name as job_name, j.job_number FROM deliveries d JOIN jobs j ON d.job_id=j.id WHERE d.status IN ('scheduled','in_transit') AND d.delivery_date >= date('now','-1 day') ORDER BY d.delivery_date ASC LIMIT 50`),

  // ═══ SCAFFOLDING ═══
  insertScaffoldRequest: db.prepare(`INSERT INTO scaffolding_requests (job_id, request_type, location_description, height, length, access_type, needed_by, duration_weeks, status, vendor, daily_rate, weekly_rate, install_cost, dismantle_cost, notes, requested_by)
    VALUES (@job_id, @request_type, @location_description, @height, @length, @access_type, @needed_by, @duration_weeks, @status, @vendor, @daily_rate, @weekly_rate, @install_cost, @dismantle_cost, @notes, @requested_by)`),
  getScaffoldRequests: db.prepare('SELECT * FROM scaffolding_requests WHERE job_id = ? ORDER BY created_at DESC'),
  getScaffoldRequest: db.prepare('SELECT * FROM scaffolding_requests WHERE id = ?'),
  updateScaffoldRequest: db.prepare(`UPDATE scaffolding_requests SET request_type=@request_type, location_description=@location_description, height=@height, length=@length, access_type=@access_type, needed_by=@needed_by, duration_weeks=@duration_weeks, status=@status, vendor=@vendor, daily_rate=@daily_rate, weekly_rate=@weekly_rate, install_cost=@install_cost, dismantle_cost=@dismantle_cost, on_site_date=@on_site_date, off_site_date=@off_site_date, notes=@notes, approved_by=@approved_by, approved_at=@approved_at, updated_at=datetime('now') WHERE id=@id`),
  deleteScaffoldRequest: db.prepare('DELETE FROM scaffolding_requests WHERE id = ?'),
  getActiveScaffolding: db.prepare(`SELECT sr.*, j.name as job_name, j.job_number FROM scaffolding_requests sr JOIN jobs j ON sr.job_id=j.id WHERE sr.status IN ('on_site','scheduled','approved') ORDER BY sr.needed_by ASC`),

  // ═══ EQUIPMENT ═══
  insertEquipmentItem: db.prepare(`INSERT INTO equipment_items (job_id, request_type, equipment_type, description, make_model, vendor, needed_by, return_by, daily_rate, weekly_rate, monthly_rate, purchase_cost, status, po_reference, cost_code, notes, requested_by)
    VALUES (@job_id, @request_type, @equipment_type, @description, @make_model, @vendor, @needed_by, @return_by, @daily_rate, @weekly_rate, @monthly_rate, @purchase_cost, @status, @po_reference, @cost_code, @notes, @requested_by)`),
  getEquipmentItems: db.prepare('SELECT * FROM equipment_items WHERE job_id = ? ORDER BY created_at DESC'),
  getEquipmentItem: db.prepare('SELECT * FROM equipment_items WHERE id = ?'),
  updateEquipmentItem: db.prepare(`UPDATE equipment_items SET request_type=@request_type, equipment_type=@equipment_type, description=@description, make_model=@make_model, vendor=@vendor, needed_by=@needed_by, return_by=@return_by, daily_rate=@daily_rate, weekly_rate=@weekly_rate, monthly_rate=@monthly_rate, purchase_cost=@purchase_cost, status=@status, on_site_date=@on_site_date, off_site_date=@off_site_date, po_reference=@po_reference, cost_code=@cost_code, notes=@notes, approved_by=@approved_by, approved_at=@approved_at, updated_at=datetime('now') WHERE id=@id`),
  deleteEquipmentItem: db.prepare('DELETE FROM equipment_items WHERE id = ?'),
  getActiveEquipment: db.prepare(`SELECT ei.*, j.name as job_name, j.job_number FROM equipment_items ei JOIN jobs j ON ei.job_id=j.id WHERE ei.status IN ('on_site','on_order','approved') ORDER BY ei.needed_by ASC`),

  // ═══ LAYDOWN ZONES ═══
  insertLaydownZone: db.prepare(`INSERT INTO laydown_zones (job_id, zone_name, zone_type, x_position, y_position, width, height, color, capacity_description, current_contents, notes)
    VALUES (@job_id, @zone_name, @zone_type, @x_position, @y_position, @width, @height, @color, @capacity_description, @current_contents, @notes)`),
  getLaydownZones: db.prepare('SELECT * FROM laydown_zones WHERE job_id = ? ORDER BY zone_name'),
  getLaydownZone: db.prepare('SELECT * FROM laydown_zones WHERE id = ?'),
  updateLaydownZone: db.prepare(`UPDATE laydown_zones SET zone_name=@zone_name, zone_type=@zone_type, x_position=@x_position, y_position=@y_position, width=@width, height=@height, color=@color, capacity_description=@capacity_description, current_contents=@current_contents, notes=@notes, updated_at=datetime('now') WHERE id=@id`),
  deleteLaydownZone: db.prepare('DELETE FROM laydown_zones WHERE id = ?'),

  // ═══ SUBMITTAL DOCUMENT LIBRARY ═══
  insertSubmittalDoc: db.prepare(`INSERT INTO submittal_documents (manufacturer, product_line, doc_type, doc_name, file_name, file_data, mime_type, file_size, tags, uploaded_by)
    VALUES (@manufacturer, @product_line, @doc_type, @doc_name, @file_name, @file_data, @mime_type, @file_size, @tags, @uploaded_by)`),
  getSubmittalDoc: db.prepare('SELECT * FROM submittal_documents WHERE id = ?'),
  getSubmittalDocMeta: db.prepare('SELECT id, manufacturer, product_line, doc_type, doc_name, file_name, mime_type, file_size, tags, uploaded_by, created_at FROM submittal_documents WHERE id = ?'),
  searchSubmittalDocs: db.prepare(`SELECT id, manufacturer, product_line, doc_type, doc_name, file_name, mime_type, file_size, tags, uploaded_by, created_at FROM submittal_documents
    WHERE (manufacturer LIKE @q OR product_line LIKE @q OR doc_name LIKE @q OR tags LIKE @q)
    AND (@doc_type IS NULL OR doc_type = @doc_type)
    ORDER BY manufacturer, product_line, doc_type LIMIT 50`),
  getAllSubmittalDocs: db.prepare('SELECT id, manufacturer, product_line, doc_type, doc_name, file_name, mime_type, file_size, tags, uploaded_by, created_at FROM submittal_documents ORDER BY manufacturer, product_line, doc_type'),
  deleteSubmittalDoc: db.prepare('DELETE FROM submittal_documents WHERE id = ?'),

  // ═══ SUBMITTAL PACKAGE DOCS (slots within a package) ═══
  insertPackageDoc: db.prepare(`INSERT INTO submittal_package_docs (package_id, doc_type, doc_source, library_doc_id, file_name, file_data, mime_type, status, notes, attached_by, attached_at)
    VALUES (@package_id, @doc_type, @doc_source, @library_doc_id, @file_name, @file_data, @mime_type, @status, @notes, @attached_by, @attached_at)`),
  getPackageDocs: db.prepare('SELECT * FROM submittal_package_docs WHERE package_id = ? ORDER BY CASE doc_type WHEN \'cover_sheet\' THEN 0 WHEN \'product_data\' THEN 1 WHEN \'color_chart\' THEN 2 WHEN \'install_guide\' THEN 3 WHEN \'warranty\' THEN 4 ELSE 5 END'),
  getPackageDoc: db.prepare('SELECT * FROM submittal_package_docs WHERE id = ?'),
  updatePackageDocAttach: db.prepare(`UPDATE submittal_package_docs SET doc_source=@doc_source, library_doc_id=@library_doc_id, file_name=@file_name, file_data=@file_data, mime_type=@mime_type, status=@status, attached_by=@attached_by, attached_at=@attached_at WHERE id=@id`),
  updatePackageDocStatus: db.prepare(`UPDATE submittal_package_docs SET status=@status, notes=@notes WHERE id=@id`),
  deletePackageDoc: db.prepare('DELETE FROM submittal_package_docs WHERE id = ?'),

  // ═══ COWORKER TASKS ═══
  insertCoworkerTask: db.prepare(`INSERT INTO coworker_tasks (package_id, package_doc_id, manufacturer, product, doc_types_requested, status, dispatched_by)
    VALUES (@package_id, @package_doc_id, @manufacturer, @product, @doc_types_requested, @status, @dispatched_by)`),
  getCoworkerTask: db.prepare('SELECT * FROM coworker_tasks WHERE id = ?'),
  getCoworkerTasksByPackage: db.prepare('SELECT * FROM coworker_tasks WHERE package_id = ? ORDER BY dispatched_at DESC'),
  updateCoworkerTask: db.prepare(`UPDATE coworker_tasks SET status=@status, urls_found=@urls_found, ai_response=@ai_response, error=@error, completed_at=@completed_at WHERE id=@id`),

  // ═══ CHANGE ORDERS ═══
  insertCO: db.prepare(`INSERT INTO change_orders (job_id, co_number, description, budget_amount, charge_amount, markup_pct, detail_lines, status, created_by)
    VALUES (@job_id, @co_number, @description, @budget_amount, @charge_amount, @markup_pct, @detail_lines, @status, @created_by)`),
  getCOsByJob: db.prepare('SELECT * FROM change_orders WHERE job_id = ? ORDER BY co_number, id'),
  getCO: db.prepare('SELECT * FROM change_orders WHERE id = ?'),
  updateCO: db.prepare(`UPDATE change_orders SET description=@description, budget_amount=@budget_amount, charge_amount=@charge_amount, markup_pct=@markup_pct, detail_lines=@detail_lines, status=@status, approved_by=@approved_by, approved_at=@approved_at, updated_at=datetime('now') WHERE id=@id`),
  deleteCO: db.prepare('DELETE FROM change_orders WHERE id = ?'),
  updateCOPushed: db.prepare(`UPDATE change_orders SET status='pushed', plexxis_contract_id=@plexxis_contract_id, pushed_at=datetime('now'), updated_at=datetime('now') WHERE id=@id`),
  getNextCONumber: db.prepare('SELECT COALESCE(MAX(co_number), 0) + 1 as next_num FROM change_orders WHERE job_id = ?'),

  // ═══ BILLING REQUESTS ═══
  insertBillingRequest: db.prepare(`INSERT INTO billing_requests (job_id, job_number, job_name, requested_by, via, amount_type, amount_value, notes)
    VALUES (@job_id, @job_number, @job_name, @requested_by, @via, @amount_type, @amount_value, @notes)`),
  getPendingBillingRequests: db.prepare(`SELECT br.*, j.division, j.pm, j.location FROM billing_requests br JOIN jobs j ON j.id = br.job_id WHERE br.status = 'pending' ORDER BY br.created_at DESC`),
  getAllBillingRequests: db.prepare(`SELECT br.*, j.division, j.pm, j.location FROM billing_requests br JOIN jobs j ON j.id = br.job_id ORDER BY br.created_at DESC LIMIT 50`),
  getBillingRequestById: db.prepare('SELECT * FROM billing_requests WHERE id = ?'),
  approveBillingRequest: db.prepare(`UPDATE billing_requests SET status='approved', approved_by=?, approved_at=datetime('now') WHERE id=?`),
  dismissBillingRequest: db.prepare(`UPDATE billing_requests SET status='dismissed', approved_by=?, approved_at=datetime('now') WHERE id=?`),
  getBillingRequestsByJob: db.prepare('SELECT * FROM billing_requests WHERE job_id = ? ORDER BY created_at DESC'),
  getPendingBillingCount: db.prepare('SELECT COUNT(*) as count FROM billing_requests WHERE status = ?'),
  getJobByNumber: db.prepare('SELECT * FROM jobs WHERE job_number = ?'),

  // ═══ COMMS HUB ═══
  getJobMessages: db.prepare(`SELECT m.*, GROUP_CONCAT(mr.username) as read_by
    FROM job_messages m LEFT JOIN message_reads mr ON mr.message_id = m.id
    WHERE m.job_id = ? GROUP BY m.id ORDER BY m.created_at ASC`),
  getBidMessages: db.prepare(`SELECT m.*, GROUP_CONCAT(mr.username) as read_by
    FROM job_messages m LEFT JOIN message_reads mr ON mr.message_id = m.id
    WHERE m.bid_event_id = ? GROUP BY m.id ORDER BY m.created_at ASC`),
  copyBidMessagesToJob: db.prepare(`UPDATE job_messages SET job_id = ? WHERE bid_event_id = ?`),
  insertMessage: db.prepare(`INSERT INTO job_messages (job_id, username, message, via, mentions, image_url, image_caption, metadata)
    VALUES (@job_id, @username, @message, @via, @mentions, @image_url, @image_caption, @metadata)`),

  // CEO Dashboard aggregates
  getActiveJobCount: db.prepare("SELECT COUNT(*) as count FROM jobs WHERE status = 'active' AND parent_id IS NULL"),
  getPendingJobCount: db.prepare("SELECT COUNT(*) as count FROM jobs WHERE status = 'pending' AND parent_id IS NULL"),
  getActiveContractSum: db.prepare("SELECT SUM(CAST(gi.contract_value AS REAL)) as total FROM genesis_intake gi JOIN jobs j ON gi.job_id = j.id WHERE j.status IN ('active','pending') AND j.parent_id IS NULL"),
  getBidsWonThisMonth: db.prepare("SELECT COUNT(*) as count, SUM(estimated_amount) as value FROM bids WHERE result = 'Win' AND updated_at >= date('now','start of month')"),
  getBidsPending: db.prepare("SELECT COUNT(*) as count, SUM(estimated_amount) as value FROM bids WHERE result = 'Pending'"),
  getBidsDecidedLast90: db.prepare("SELECT result, COUNT(*) as count FROM bids WHERE result IN ('Win','Loss') AND updated_at >= date('now','-90 days') GROUP BY result"),
  getAvgBidSize: db.prepare("SELECT AVG(estimated_amount) as avg_size FROM bids WHERE estimated_amount > 0 AND updated_at >= date('now','-90 days')"),
  getBidsByDivision: db.prepare("SELECT division, result, COUNT(*) as count, COALESCE(SUM(estimated_amount),0) as total_value FROM bids WHERE division IS NOT NULL GROUP BY division, result ORDER BY division"),
  getMaterialStatusCounts: db.prepare("SELECT material_status, COUNT(*) as count FROM jobs WHERE status = 'active' AND parent_id IS NULL AND material_status IS NOT NULL GROUP BY material_status"),
  getOverdueJobs: db.prepare("SELECT id, name, job_number, end_date, pm, division FROM jobs WHERE status = 'active' AND parent_id IS NULL AND end_date < date('now') ORDER BY end_date ASC LIMIT 10"),
  getUpcomingMobilizations: db.prepare("SELECT id, name, job_number, start_date, pm, division FROM jobs WHERE status = 'pending' AND parent_id IS NULL AND start_date <= date('now','+14 days') AND start_date >= date('now') ORDER BY start_date ASC LIMIT 10"),
  getFleetGradeAvg: db.prepare("SELECT AVG(grade_score) as avg_score FROM jobs WHERE status IN ('active','pending') AND parent_id IS NULL AND grade_score IS NOT NULL"),
  getWorst3Jobs: db.prepare("SELECT id, name, job_number, grade_score, grade_letter FROM jobs WHERE status IN ('active','pending') AND parent_id IS NULL AND grade_score IS NOT NULL ORDER BY grade_score ASC LIMIT 3"),
  getPendingCOTotal: db.prepare("SELECT SUM(charge_amount) as total FROM change_orders WHERE status IN ('draft','pending')"),
  getLatest3BillingCycles: db.prepare("SELECT id, cycle_month, cycle_year, total_billable, total_cost, total_margin FROM billing_cycles ORDER BY cycle_year DESC, cycle_month DESC LIMIT 3"),
  markRead: db.prepare('INSERT OR IGNORE INTO message_reads (message_id, username) VALUES (?, ?)'),
  getUnreadMessages: db.prepare(`SELECT id FROM job_messages WHERE job_id = ? AND id NOT IN (SELECT message_id FROM message_reads WHERE username = ?)`),
  resetUnread: db.prepare('INSERT OR REPLACE INTO unread_counts (job_id, username, count) VALUES (?, ?, 0)'),
  incrementUnread: db.prepare(`INSERT INTO unread_counts (job_id, username, count) VALUES (?, ?, 1) ON CONFLICT(job_id, username) DO UPDATE SET count = count + 1`),
  getUnreadCounts: db.prepare('SELECT job_id, count FROM unread_counts WHERE username = ? AND count > 0'),
  getMessageById: db.prepare('SELECT * FROM job_messages WHERE id = ?'),

  // ═══ TEAM PHONES ═══
  getTeamMember: db.prepare('SELECT * FROM team_phones WHERE username = ?'),
  getTeamMemberByPhone: db.prepare('SELECT * FROM team_phones WHERE phone = ?'),
  getAllTeamPhones: db.prepare('SELECT * FROM team_phones ORDER BY display_name'),
  upsertTeamPhone: db.prepare(`INSERT INTO team_phones (username, display_name, phone, role, sms_enabled) VALUES (@username, @display_name, @phone, @role, @sms_enabled)
    ON CONFLICT(username) DO UPDATE SET display_name=@display_name, phone=@phone, role=@role, sms_enabled=@sms_enabled`),
  deleteTeamPhone: db.prepare('DELETE FROM team_phones WHERE username = ?'),

  // ═══ SMS CONTEXT ═══
  getSmsContext: db.prepare('SELECT * FROM sms_context WHERE phone = ?'),
  upsertSmsContext: db.prepare(`INSERT INTO sms_context (phone, job_id, job_ids, message_id, updated_at) VALUES (@phone, @job_id, @job_ids, @message_id, datetime('now'))
    ON CONFLICT(phone) DO UPDATE SET job_id=@job_id, job_ids=@job_ids, message_id=@message_id, updated_at=datetime('now')`),

  // ═══ MEETINGS ═══
  insertMeeting: db.prepare(`INSERT INTO meetings (channel, title, meeting_date, audio_path, status, attendees) VALUES (@channel, @title, @meeting_date, @audio_path, @status, @attendees)`),
  getMeetings: db.prepare('SELECT * FROM meetings ORDER BY meeting_date DESC'),
  getMeetingById: db.prepare('SELECT * FROM meetings WHERE id = ?'),
  updateMeetingStatus: db.prepare('UPDATE meetings SET status = ? WHERE id = ?'),
  updateMeetingTranscript: db.prepare('UPDATE meetings SET transcript = ?, duration_sec = ? WHERE id = ?'),
  updateMeetingComplete: db.prepare('UPDATE meetings SET status = ?, jobs_found = ? WHERE id = ?'),

  // ═══ MEETING RECAPS ═══
  insertRecap: db.prepare(`INSERT INTO meeting_recaps (meeting_id, job_id, job_number, speakers, time_range, status_update, key_decisions, issues_risks, owner_direction, custom_sections, confidence)
    VALUES (@meeting_id, @job_id, @job_number, @speakers, @time_range, @status_update, @key_decisions, @issues_risks, @owner_direction, @custom_sections, @confidence)`),
  getRecapsByMeeting: db.prepare(`SELECT mr.*, j.name as job_name, j.division, j.pm FROM meeting_recaps mr JOIN jobs j ON j.id = mr.job_id WHERE mr.meeting_id = ? ORDER BY mr.job_number`),
  getRecapsByJob: db.prepare(`SELECT mr.*, m.meeting_date, m.title, m.channel FROM meeting_recaps mr JOIN meetings m ON m.id = mr.meeting_id WHERE mr.job_id = ? ORDER BY m.meeting_date DESC`),

  // ═══ EMAIL INTELLIGENCE ═══
  insertInboundEmail: db.prepare(`INSERT INTO inbound_emails (from_addr, subject, body_text, body_html, source, procore_event_type, status)
    VALUES (@from_addr, @subject, @body_text, @body_html, @source, @procore_event_type, @status)`),
  getInboundEmail: db.prepare('SELECT * FROM inbound_emails WHERE id = ?'),
  updateEmailProcessed: db.prepare(`UPDATE inbound_emails SET status=@status, matched_job_number=@matched_job_number, ai_summary=@ai_summary, action_needed=@action_needed, urgency=@urgency WHERE id=@id`),
  getProcessedEmails: db.prepare(`SELECT * FROM inbound_emails WHERE status = 'processed' ORDER BY created_at DESC LIMIT 50`),
  getActionEmails: db.prepare(`SELECT * FROM inbound_emails WHERE status = 'processed' AND action_needed = 1 ORDER BY created_at DESC LIMIT 50`),
  getFyiEmails: db.prepare(`SELECT * FROM inbound_emails WHERE status = 'processed' AND action_needed = 0 ORDER BY created_at DESC LIMIT 50`),
  getUnmatchedEmails: db.prepare(`SELECT * FROM inbound_emails WHERE matched_job_number IS NULL AND status = 'processed' ORDER BY created_at DESC LIMIT 50`),
  getEmailsByJobNumber: db.prepare(`SELECT * FROM inbound_emails WHERE matched_job_number = ? AND status = 'processed' ORDER BY created_at DESC`),
  updateEmailJobMatch: db.prepare('UPDATE inbound_emails SET matched_job_number = ? WHERE id = ?'),
  getAllDistinctCommsUsers: db.prepare('SELECT DISTINCT username FROM team_phones'),

  // Financial Intelligence AI Chat
  createFiConversation: db.prepare(`INSERT INTO fi_chat_conversations (username, title, report_snapshot) VALUES (@username, @title, @report_snapshot)`),
  getFiConversations: db.prepare(`SELECT id, username, title, created_at, updated_at FROM fi_chat_conversations WHERE username = ? ORDER BY updated_at DESC`),
  getFiConversation: db.prepare(`SELECT * FROM fi_chat_conversations WHERE id = ?`),
  updateFiConversationTitle: db.prepare(`UPDATE fi_chat_conversations SET title = ? WHERE id = ?`),
  updateFiConversationTimestamp: db.prepare(`UPDATE fi_chat_conversations SET updated_at = datetime('now') WHERE id = ?`),
  deleteFiConversation: db.prepare(`DELETE FROM fi_chat_conversations WHERE id = ?`),
  insertFiChatMessage: db.prepare(`INSERT INTO fi_chat_messages (conversation_id, role, content) VALUES (@conversation_id, @role, @content)`),
  getFiChatMessages: db.prepare(`SELECT * FROM fi_chat_messages WHERE conversation_id = ? ORDER BY created_at ASC`),

  // Stone Pipeline
  getAllNeighborhoods: db.prepare('SELECT * FROM stone_neighborhoods ORDER BY builder, neighborhood_name'),
  getNeighborhoodById: db.prepare('SELECT * FROM stone_neighborhoods WHERE id = ?'),
  createNeighborhood: db.prepare(`INSERT INTO stone_neighborhoods (neighborhood_name, builder, job_number, total_planned_lots, avg_lot_value, product_type, phase, notes, source_url, last_verified) VALUES (@neighborhood_name, @builder, @job_number, @total_planned_lots, @avg_lot_value, @product_type, @phase, @notes, @source_url, @last_verified)`),
  updateNeighborhood: db.prepare(`UPDATE stone_neighborhoods SET neighborhood_name=@neighborhood_name, builder=@builder, job_number=@job_number, total_planned_lots=@total_planned_lots, avg_lot_value=@avg_lot_value, product_type=@product_type, phase=@phase, notes=@notes, source_url=@source_url, last_verified=@last_verified, updated_at=datetime('now') WHERE id=@id`),
  deleteNeighborhood: db.prepare('DELETE FROM stone_neighborhoods WHERE id = ?'),

  // Vendor Invoice Queue (Build 5)
  insertVendorInvoice: db.prepare(`INSERT INTO vendor_invoices (vendor_name, vendor_code, invoice_number, invoice_date, amount, due_date, memo, job_number, job_name, po_id, po_reference, status, match_confidence, match_details, file_name, file_data, notes, created_by, source, email_id) VALUES (@vendor_name, @vendor_code, @invoice_number, @invoice_date, @amount, @due_date, @memo, @job_number, @job_name, @po_id, @po_reference, @status, @match_confidence, @match_details, @file_name, @file_data, @notes, @created_by, @source, @email_id)`),
  getVendorInvoiceById: db.prepare('SELECT * FROM vendor_invoices WHERE id = ?'),
  getVendorInvoiceByEmailId: db.prepare('SELECT * FROM vendor_invoices WHERE email_id = ? AND invoice_number = ?'),
  getAllVendorInvoices: db.prepare('SELECT * FROM vendor_invoices ORDER BY created_at DESC'),
  getVendorInvoicesByStatus: db.prepare('SELECT * FROM vendor_invoices WHERE status = ? ORDER BY created_at DESC'),
  getPendingVendorInvoices: db.prepare("SELECT * FROM vendor_invoices WHERE status IN ('pending','matched','flagged') ORDER BY created_at DESC"),
  updateVendorInvoiceStatus: db.prepare("UPDATE vendor_invoices SET status=@status, notes=@notes, updated_at=datetime('now') WHERE id=@id"),
  updateVendorInvoiceMatch: db.prepare("UPDATE vendor_invoices SET vendor_code=@vendor_code, po_id=@po_id, po_reference=@po_reference, job_number=@job_number, job_name=@job_name, match_confidence=@match_confidence, match_details=@match_details, status='matched', updated_at=datetime('now') WHERE id=@id"),
  updateVendorInvoiceApproved: db.prepare("UPDATE vendor_invoices SET approved_by=@approved_by, approved_at=datetime('now'), status='approved', updated_at=datetime('now') WHERE id=@id"),
  updateVendorInvoicePushed: db.prepare("UPDATE vendor_invoices SET ap_bill_id=@ap_bill_id, ap_bill_detail_id=@ap_bill_detail_id, status='pushed', pushed_at=datetime('now'), updated_at=datetime('now') WHERE id=@id"),
  getVendorInvoiceCounts: db.prepare("SELECT status, COUNT(*) as count FROM vendor_invoices GROUP BY status"),
  getVendorInvoicesByJob: db.prepare("SELECT * FROM vendor_invoices WHERE assigned_to_job = ? ORDER BY created_at DESC"),
  assignVendorInvoice: db.prepare("UPDATE vendor_invoices SET assigned_to_job=@job_number, job_number=@job_number, assigned_by=@assigned_by, assigned_at=datetime('now'), status='assigned', updated_at=datetime('now') WHERE id=@id"),

  // Billing Drafts (P1 Item 5)
  createBillingDraft: db.prepare("INSERT INTO billing_drafts (job_id, job_number, cycle_month, cycle_year, status, notes, submitted_by) VALUES (@job_id, @job_number, @cycle_month, @cycle_year, @status, @notes, @submitted_by)"),
  getBillingDraftsByJob: db.prepare("SELECT * FROM billing_drafts WHERE job_id = ? ORDER BY cycle_year DESC, cycle_month DESC"),
  getBillingDraftById: db.prepare("SELECT * FROM billing_drafts WHERE id = ?"),
  getPendingBillingDrafts: db.prepare("SELECT bd.*, j.name as job_name, j.division, j.pm FROM billing_drafts bd JOIN jobs j ON bd.job_id = j.id WHERE bd.status IN ('submitted','draft') ORDER BY bd.updated_at DESC"),
  updateBillingDraftStatus: db.prepare("UPDATE billing_drafts SET status=@status, reviewed_by=@reviewed_by, reviewed_at=datetime('now'), review_notes=@review_notes, updated_at=datetime('now') WHERE id=@id"),
  updateBillingDraftTotal: db.prepare("UPDATE billing_drafts SET total_proposed=@total, updated_at=datetime('now') WHERE id=@id"),
  insertBillingDraftLine: db.prepare("INSERT INTO billing_draft_lines (draft_id, sov_line_ref, description, scheduled_value, previous_billed, current_pct, current_amount, stored_materials, total_completed, balance_to_finish, sort_order) VALUES (@draft_id, @sov_line_ref, @description, @scheduled_value, @previous_billed, @current_pct, @current_amount, @stored_materials, @total_completed, @balance_to_finish, @sort_order)"),
  getBillingDraftLines: db.prepare("SELECT * FROM billing_draft_lines WHERE draft_id = ? ORDER BY sort_order"),
  deleteBillingDraftLines: db.prepare("DELETE FROM billing_draft_lines WHERE draft_id = ?"),

};

module.exports = { db, stmts };
