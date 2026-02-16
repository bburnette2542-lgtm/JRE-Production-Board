const Database = require('better-sqlite3');
const path = require('path');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data', 'production.db');

// Ensure data directory exists
const fs = require('fs');
const dataDir = path.dirname(DB_PATH);
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

const db = new Database(DB_PATH);

// Enable WAL mode for better concurrent access
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// ──────────────────────────────────────────────
// CREATE TABLES
// ──────────────────────────────────────────────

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
    status TEXT NOT NULL DEFAULT 'pending',
    start_date TEXT NOT NULL,
    end_date TEXT NOT NULL,
    progress INTEGER DEFAULT 0,
    notes TEXT,
    next_milestone TEXT,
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
`);

// ──────────────────────────────────────────────
// PREPARED STATEMENTS
// ──────────────────────────────────────────────

const stmts = {
  // Users
  getUserByUsername: db.prepare('SELECT * FROM users WHERE username = ?'),
  getUserById: db.prepare('SELECT id, username, display_name, role FROM users WHERE id = ?'),
  createUser: db.prepare('INSERT INTO users (username, password_hash, display_name, role) VALUES (?, ?, ?, ?)'),
  getAllUsers: db.prepare('SELECT id, username, display_name, role FROM users'),

  // Jobs
  getAllJobs: db.prepare('SELECT * FROM jobs ORDER BY CASE status WHEN \'delayed\' THEN 0 WHEN \'active\' THEN 1 WHEN \'completing\' THEN 2 WHEN \'pending\' THEN 3 END, name'),
  getJobById: db.prepare('SELECT * FROM jobs WHERE id = ?'),
  getJobsByPM: db.prepare('SELECT * FROM jobs WHERE pm = ?'),

  createJob: db.prepare(`
    INSERT INTO jobs (name, location, division, crew, labor_type, pm, status, start_date, end_date, progress, notes, next_milestone, created_by)
    VALUES (@name, @location, @division, @crew, @labor_type, @pm, @status, @start_date, @end_date, @progress, @notes, @next_milestone, @created_by)
  `),

  updateJob: db.prepare(`
    UPDATE jobs SET
      name = @name, location = @location, division = @division, crew = @crew,
      labor_type = @labor_type, pm = @pm, status = @status,
      start_date = @start_date, end_date = @end_date, progress = @progress,
      notes = @notes, next_milestone = @next_milestone,
      updated_at = datetime('now')
    WHERE id = @id
  `),

  deleteJob: db.prepare('DELETE FROM jobs WHERE id = ?'),

  // History
  logChange: db.prepare(`
    INSERT INTO job_history (job_id, changed_by, field_name, old_value, new_value)
    VALUES (?, ?, ?, ?, ?)
  `),

  getJobHistory: db.prepare('SELECT jh.*, u.display_name as changed_by_name FROM job_history jh LEFT JOIN users u ON jh.changed_by = u.id WHERE jh.job_id = ? ORDER BY jh.changed_at DESC LIMIT 50'),
};

module.exports = { db, stmts };
