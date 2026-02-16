/**
 * Seed the database with initial users and sample jobs.
 * Run once: node seed.js
 */

require('dotenv').config();
const { db, stmts } = require('./db');
const { hashPassword } = require('./auth');

console.log('Seeding JRE Production Board database...\n');

// ──────────────────────────────────────────────
// USERS
// Default password for all accounts: "jre2026"
// Change these after first login!
// ──────────────────────────────────────────────

const defaultPassword = hashPassword('jre2026');

const users = [
  { username: 'brian',       display_name: 'Brian',       role: 'admin' },
  { username: 'gladwell',    display_name: 'Gladwell',    role: 'pm' },
  { username: 'weaver',      display_name: 'Weaver',      role: 'pm' },
  { username: 'butner',      display_name: 'Butner',      role: 'pm' },
  { username: 'castellanos', display_name: 'Castellanos', role: 'pm' },
  { username: 'bankston',    display_name: 'Bankston',    role: 'pm' },
  { username: 'hunter',      display_name: 'Hunter',      role: 'pm' },
];

const insertUsers = db.transaction(() => {
  for (const u of users) {
    try {
      stmts.createUser.run(u.username, defaultPassword, u.display_name, u.role);
      console.log(`  Created user: ${u.username} (${u.role})`);
    } catch (err) {
      if (err.message.includes('UNIQUE')) {
        console.log(`  User already exists: ${u.username}`);
      } else {
        throw err;
      }
    }
  }
});

insertUsers();

// ──────────────────────────────────────────────
// SAMPLE JOBS (optional — remove if starting clean)
// ──────────────────────────────────────────────

const brianUser = stmts.getUserByUsername.get('brian');

const sampleJobs = [
  { name: "The Virginia Home", location: "Mechanicsville", division: "Unit Masonry", crew: "K. Harper", labor_type: null, pm: "Gladwell", status: "active", start_date: "2026-01-12", end_date: "2026-04-15", progress: 62, notes: "CMU on schedule", next_milestone: "Block delivery 2/23" },
  { name: "Kinsale Insurance HQ", location: "Richmond", division: "EIFS/Stucco", crew: "MC Stucco", labor_type: null, pm: "Weaver", status: "active", start_date: "2026-01-05", end_date: "2026-05-20", progress: 45, notes: "Scaffolding Phase 2 complete", next_milestone: "Base coat 2/24" },
  { name: "Short Pump Town Center", location: "Short Pump", division: "Comm/Res Repairs", crew: "Bankston", labor_type: null, pm: "Bankston", status: "active", start_date: "2026-02-01", end_date: "2026-03-15", progress: 55, notes: "Storefront facade on track", next_milestone: "Punch list 3/10" },
  { name: "Hanover Commons Apts", location: "Hanover", division: "Siding & Trim", crew: "ML Exteriors", labor_type: null, pm: "Butner", status: "active", start_date: "2025-12-01", end_date: "2026-03-28", progress: 78, notes: "Buildings 1-3 complete", next_milestone: "Bldg 4 wrap 3/14" },
  { name: "VCU Health Parking Deck", location: "Richmond", division: "Joint Sealants", crew: "MC Stucco", labor_type: null, pm: "Castellanos", status: "completing", start_date: "2025-11-15", end_date: "2026-02-28", progress: 92, notes: "Final inspections next week", next_milestone: "Final inspection 2/24" },
  { name: "Libbie Mill Midtown Ph. 3", location: "Henrico", division: "EIFS/Stucco", crew: "MC Stucco", labor_type: null, pm: "Weaver", status: "active", start_date: "2026-01-20", end_date: "2026-06-30", progress: 28, notes: "Material delivery on schedule", next_milestone: "Scaffold erect 3/2" },
  { name: "Dominion Energy West Creek", location: "Goochland", division: "Package Project", crew: null, labor_type: null, pm: "Hunter", status: "pending", start_date: "2026-03-15", end_date: "2026-07-10", progress: 0, notes: "Submittals in review", next_milestone: "Submittal approval 2/28" },
  { name: "Stony Point Residences", location: "Richmond", division: "Stone", crew: null, labor_type: null, pm: "Gladwell", status: "pending", start_date: "2026-04-01", end_date: "2026-08-15", progress: 0, notes: "Waiting on GC schedule", next_milestone: "GC kickoff TBD" },
  { name: "Bon Secours Training Fac.", location: "Richmond", division: "EIFS/Stucco", crew: null, labor_type: null, pm: "Castellanos", status: "pending", start_date: "2026-03-01", end_date: "2026-06-15", progress: 0, notes: "Pre-con meeting scheduled", next_milestone: "Pre-con 2/20" },
  { name: "Henrico Schools Addition", location: "Henrico", division: "Unit Masonry", crew: "M. Hennig", labor_type: null, pm: "Butner", status: "delayed", start_date: "2026-01-05", end_date: "2026-05-01", progress: 18, notes: "Weather delays — 2 weeks behind", next_milestone: "Resume masonry 2/18" },
  { name: "Brandermill Clubhouse", location: "Midlothian", division: "Package Project", crew: "J. Thomas", labor_type: "JRE", pm: "Hunter", status: "active", start_date: "2025-12-15", end_date: "2026-04-30", progress: 42, notes: "Masonry + sealants scope", next_milestone: "Sealant phase 3/5" },
  { name: "Courthouse Commons", location: "Chesterfield", division: "Unit Masonry", crew: "J. Thomas", labor_type: "MMA", pm: "Butner", status: "active", start_date: "2026-01-26", end_date: "2026-06-10", progress: 15, notes: "Block walls Phase 1", next_milestone: "Phase 1 pour 2/28" },
];

const insertJobs = db.transaction(() => {
  // Check if jobs already exist
  const count = db.prepare('SELECT COUNT(*) as count FROM jobs').get().count;
  if (count > 0) {
    console.log(`\n  Jobs table already has ${count} records — skipping sample data.`);
    return;
  }

  for (const j of sampleJobs) {
    stmts.createJob.run({ ...j, created_by: brianUser?.id || 1 });
    console.log(`  Created job: ${j.name} (${j.division})`);
  }
});

insertJobs();

console.log('\nSeed complete!');
console.log('\n  Default login for all accounts:');
console.log('  Password: jre2026');
console.log('  (Change passwords after first login)\n');
console.log('  Admin account: brian / jre2026');
console.log('  PM accounts: gladwell, weaver, butner, castellanos, bankston, hunter\n');
