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
`);

// Migrations for existing DBs
function addCol(t,c,ty){const cols=db.prepare(`PRAGMA table_info(${t})`).all();if(!cols.find(x=>x.name===c)){db.exec(`ALTER TABLE ${t} ADD COLUMN ${c} ${ty}`);console.log(`  Migrated: ${t}.${c}`);}}
addCol('jobs','site_super','TEXT');
addCol('jobs','parent_id','INTEGER');
addCol('jobs','job_number','TEXT');

const stmts = {
  getUserByUsername: db.prepare('SELECT * FROM users WHERE username = ?'),
  getUserById: db.prepare('SELECT id, username, display_name, role FROM users WHERE id = ?'),
  createUser: db.prepare('INSERT INTO users (username, password_hash, display_name, role) VALUES (?, ?, ?, ?)'),
  getAllUsers: db.prepare('SELECT id, username, display_name, role FROM users'),

  getAllJobs: db.prepare(`SELECT * FROM jobs WHERE parent_id IS NULL ORDER BY
    CASE status WHEN 'delayed' THEN 0 WHEN 'active' THEN 1 WHEN 'demobilizing' THEN 2 WHEN 'pending' THEN 3 WHEN 'done' THEN 4 END, name`),

  getAllJobsFlat: db.prepare(`SELECT * FROM jobs ORDER BY
    CASE status WHEN 'delayed' THEN 0 WHEN 'active' THEN 1 WHEN 'demobilizing' THEN 2 WHEN 'pending' THEN 3 WHEN 'done' THEN 4 END, name`),

  getJobById: db.prepare('SELECT * FROM jobs WHERE id = ?'),
  getJobScopes: db.prepare(`SELECT * FROM jobs WHERE parent_id = ? ORDER BY division`),

  createJob: db.prepare(`INSERT INTO jobs (name,location,division,crew,labor_type,pm,site_super,status,start_date,end_date,progress,notes,next_milestone,parent_id,created_by,job_number)
    VALUES (@name,@location,@division,@crew,@labor_type,@pm,@site_super,@status,@start_date,@end_date,@progress,@notes,@next_milestone,@parent_id,@created_by,@job_number)`),

  updateJob: db.prepare(`UPDATE jobs SET name=@name,location=@location,division=@division,crew=@crew,labor_type=@labor_type,pm=@pm,site_super=@site_super,status=@status,start_date=@start_date,end_date=@end_date,progress=@progress,notes=@notes,next_milestone=@next_milestone,job_number=@job_number,updated_at=datetime('now') WHERE id=@id`),

  deleteJob: db.prepare('DELETE FROM jobs WHERE id = ?'),

  logChange: db.prepare('INSERT INTO job_history (job_id,changed_by,field_name,old_value,new_value) VALUES (?,?,?,?,?)'),
  getJobHistory: db.prepare('SELECT jh.*,u.display_name as changed_by_name FROM job_history jh LEFT JOIN users u ON jh.changed_by=u.id WHERE jh.job_id=? ORDER BY jh.changed_at DESC LIMIT 50'),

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
};

module.exports = { db, stmts };
