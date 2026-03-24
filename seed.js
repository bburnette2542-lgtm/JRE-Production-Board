require('dotenv').config();
const { db, stmts } = require('./db');
const { hashPassword } = require('./auth');

console.log('Seeding JRE Production Portal...\n');

const seedPassword = process.env.SEED_PASSWORD;
if (!seedPassword) {
  console.error('\n  ✖  FATAL: SEED_PASSWORD is not set.\n  Set SEED_PASSWORD in your .env file before running the seed script.\n');
  process.exit(1);
}
const pw = hashPassword(seedPassword);
const users = [
  { u:'brian', d:'Brian', r:'admin' }, { u:'gladwell', d:'Gladwell', r:'pm' },
  { u:'weaver', d:'Weaver', r:'pm' }, { u:'butner', d:'Butner', r:'pm' },
  { u:'castellanos', d:'Castellanos', r:'pm' }, { u:'bankston', d:'Bankston', r:'pm' },
  { u:'hunter', d:'Hunter', r:'pm' },
];

db.transaction(() => {
  for (const u of users) {
    try { stmts.createUser.run(u.u, pw, u.d, u.r); console.log(`  User: ${u.u} (${u.r})`); }
    catch(e) { if(e.message.includes('UNIQUE')) console.log(`  Exists: ${u.u}`); else throw e; }
  }
})();

const brian = stmts.getUserByUsername.get('brian');
const uid = brian?.id || 1;

const count = db.prepare('SELECT COUNT(*) as c FROM jobs').get().c;
if (count > 0) { console.log(`\n  ${count} jobs exist — skipping.\n`); process.exit(0); }

const jobs = [
  { name:"Kinsale Insurance HQ", location:"Richmond", division:"EIFS/Stucco", crew:"MC Stucco", labor_type:null, pm:"Weaver", site_super:"R. Dawson", status:"active", start_date:"2026-01-05", end_date:"2026-05-20", progress:45, notes:"Scaffolding Phase 2 complete", next_milestone:"Base coat 2/24", parent_id:null },
  { name:"Short Pump Town Center", location:"Short Pump", division:"Comm/Res Repairs", crew:"Bankston", labor_type:null, pm:"Bankston", site_super:"T. Lane", status:"active", start_date:"2026-02-01", end_date:"2026-03-15", progress:55, notes:"Storefront facade on track", next_milestone:"Punch list 3/10", parent_id:null },
  { name:"VCU Health Parking Deck", location:"Richmond", division:"Joint Sealants", crew:"MC Stucco", labor_type:null, pm:"Castellanos", site_super:"P. Webb", status:"demobilizing", start_date:"2025-11-15", end_date:"2026-02-28", progress:92, notes:"Final inspections next week", next_milestone:"Final inspection 2/24", parent_id:null },
  { name:"Libbie Mill Midtown Ph. 3", location:"Henrico", division:"EIFS/Stucco", crew:"MC Stucco", labor_type:null, pm:"Weaver", site_super:"R. Dawson", status:"active", start_date:"2026-01-20", end_date:"2026-06-30", progress:28, notes:"Material delivery on schedule", next_milestone:"Scaffold erect 3/2", parent_id:null },
  { name:"Stony Point Residences", location:"Richmond", division:"Stone", crew:null, labor_type:null, pm:"Gladwell", site_super:null, status:"pending", start_date:"2026-04-01", end_date:"2026-08-15", progress:0, notes:"Waiting on GC schedule", next_milestone:"GC kickoff TBD", parent_id:null },
  { name:"Bon Secours Training Fac.", location:"Richmond", division:"EIFS/Stucco", crew:null, labor_type:null, pm:"Castellanos", site_super:null, status:"pending", start_date:"2026-03-01", end_date:"2026-06-15", progress:0, notes:"Pre-con meeting scheduled", next_milestone:"Pre-con 2/20", parent_id:null },
  { name:"Henrico Schools Addition", location:"Henrico", division:"Unit Masonry", crew:"M. Hennig", labor_type:null, pm:"Butner", site_super:"C. Fields", status:"delayed", start_date:"2026-01-05", end_date:"2026-05-01", progress:18, notes:"Weather delays — 2 weeks behind", next_milestone:"Resume masonry 2/18", parent_id:null },
  { name:"Westhampton Condos", location:"Richmond", division:"Joint Sealants", crew:"Bankston", labor_type:null, pm:"Bankston", site_super:"T. Lane", status:"active", start_date:"2026-01-15", end_date:"2026-03-20", progress:68, notes:"Floors 1-4 sealed", next_milestone:"Roof sealant 2/27", parent_id:null },
  { name:"Midlothian Library", location:"Midlothian", division:"Stone", crew:"Stone Quality", labor_type:null, pm:"Castellanos", site_super:"J. Vega", status:"active", start_date:"2026-01-08", end_date:"2026-04-20", progress:35, notes:"Foundation stone complete", next_milestone:"Veneer start 2/25", parent_id:null },
  { name:"River Road Estates", location:"Richmond", division:"Unit Masonry", crew:"D. Johnson", labor_type:null, pm:"Gladwell", site_super:"M. Perry", status:"active", start_date:"2026-01-20", end_date:"2026-05-30", progress:22, notes:"Footing work in progress", next_milestone:"First lift 3/1", parent_id:null },
  { name:"Gayton Crossing Retail", location:"Short Pump", division:"Siding & Trim", crew:"S Trim", labor_type:null, pm:"Weaver", site_super:"A. Blake", status:"active", start_date:"2026-02-10", end_date:"2026-04-10", progress:12, notes:"Material on site", next_milestone:"Start install 2/18", parent_id:null },
  { name:"Courthouse Commons", location:"Chesterfield", division:"Unit Masonry", crew:"J. Thomas", labor_type:"MMA", pm:"Butner", site_super:"C. Fields", status:"active", start_date:"2026-01-26", end_date:"2026-06-10", progress:15, notes:"Block walls Phase 1", next_milestone:"Phase 1 pour 2/28", parent_id:null },
];

const seedDefaults = { job_number: null, material_status: 'not_started', material_path: null, job_track: 'A' };

db.transaction(() => {
  for (const j of jobs) {
    stmts.createJob.run({ ...seedDefaults, ...j, created_by: uid });
    console.log(`  Job: ${j.name}`);
  }
})();

// ── PACKAGE PROJECT: The Virginia Home ──
const pkg1 = stmts.createJob.run({
  ...seedDefaults, name:"The Virginia Home", location:"Mechanicsville", division:"Package Project", crew:null, labor_type:null,
  pm:"Gladwell", site_super:"M. Perry", status:"active", start_date:"2026-01-12", end_date:"2026-07-30",
  progress:35, notes:"Multi-trade package — masonry, EIFS, siding", next_milestone:"See scopes",
  parent_id:null, created_by:uid
});
console.log(`  Package: The Virginia Home`);

const pkg1Id = pkg1.lastInsertRowid;
const scopes1 = [
  { name:"Virginia Home — Unit Masonry", location:"Mechanicsville", division:"Unit Masonry", crew:"K. Harper", labor_type:null, pm:"Gladwell", site_super:"M. Perry", status:"active", start_date:"2026-01-12", end_date:"2026-04-15", progress:62, notes:"CMU on schedule", next_milestone:"Block delivery 2/23" },
  { name:"Virginia Home — EIFS", location:"Mechanicsville", division:"EIFS/Stucco", crew:"MC Stucco", labor_type:null, pm:"Weaver", site_super:"R. Dawson", status:"pending", start_date:"2026-04-01", end_date:"2026-06-30", progress:0, notes:"Starts after masonry complete", next_milestone:"Mob after masonry" },
  { name:"Virginia Home — Siding", location:"Mechanicsville", division:"Siding & Trim", crew:"ML Exteriors", labor_type:null, pm:"Butner", site_super:"A. Blake", status:"pending", start_date:"2026-05-01", end_date:"2026-07-30", progress:0, notes:"Last phase", next_milestone:"Awaiting EIFS completion" },
];
db.transaction(() => {
  for (const s of scopes1) {
    stmts.createJob.run({ ...seedDefaults, ...s, parent_id: pkg1Id, created_by: uid });
    console.log(`    Scope: ${s.division}`);
  }
})();

// ── PACKAGE PROJECT: Dominion Energy ──
const pkg2 = stmts.createJob.run({
  ...seedDefaults, name:"Dominion Energy West Creek", location:"Goochland", division:"Package Project", crew:null, labor_type:null,
  pm:"Hunter", site_super:null, status:"pending", start_date:"2026-03-15", end_date:"2026-07-10",
  progress:0, notes:"Submittals in review", next_milestone:"Submittal approval 2/28",
  parent_id:null, created_by:uid
});
console.log(`  Package: Dominion Energy West Creek`);

const pkg2Id = pkg2.lastInsertRowid;
const scopes2 = [
  { name:"Dominion — Unit Masonry", location:"Goochland", division:"Unit Masonry", crew:null, labor_type:null, pm:"Hunter", site_super:null, status:"pending", start_date:"2026-03-15", end_date:"2026-05-30", progress:0, notes:"", next_milestone:"Submittal approval 2/28" },
  { name:"Dominion — Joint Sealants", location:"Goochland", division:"Joint Sealants", crew:null, labor_type:null, pm:"Hunter", site_super:null, status:"pending", start_date:"2026-05-15", end_date:"2026-07-10", progress:0, notes:"After masonry", next_milestone:"TBD" },
];
db.transaction(() => {
  for (const s of scopes2) {
    stmts.createJob.run({ ...seedDefaults, ...s, parent_id: pkg2Id, created_by: uid });
    console.log(`    Scope: ${s.division}`);
  }
})();

// ── PACKAGE PROJECT: Brandermill ──
const pkg3 = stmts.createJob.run({
  ...seedDefaults, name:"Brandermill Clubhouse", location:"Midlothian", division:"Package Project", crew:null, labor_type:null,
  pm:"Hunter", site_super:"J. Vega", status:"active", start_date:"2025-12-15", end_date:"2026-04-30",
  progress:42, notes:"Masonry + sealants scope", next_milestone:"Sealant phase 3/5",
  parent_id:null, created_by:uid
});
console.log(`  Package: Brandermill Clubhouse`);

const pkg3Id = pkg3.lastInsertRowid;
const scopes3 = [
  { name:"Brandermill — Unit Masonry", location:"Midlothian", division:"Unit Masonry", crew:"J. Thomas", labor_type:"JRE", pm:"Hunter", site_super:"J. Vega", status:"active", start_date:"2025-12-15", end_date:"2026-03-15", progress:72, notes:"On schedule", next_milestone:"Final course 3/1" },
  { name:"Brandermill — Joint Sealants", location:"Midlothian", division:"Joint Sealants", crew:"MC Stucco", labor_type:null, pm:"Hunter", site_super:"J. Vega", status:"pending", start_date:"2026-03-05", end_date:"2026-04-30", progress:0, notes:"After masonry", next_milestone:"Sealant phase 3/5" },
];
db.transaction(() => {
  for (const s of scopes3) {
    stmts.createJob.run({ ...seedDefaults, ...s, parent_id: pkg3Id, created_by: uid });
    console.log(`    Scope: ${s.division}`);
  }
})();

console.log('\nSeed complete!');
console.log('\n  All accounts use the password from SEED_PASSWORD env var.');
console.log('  Admin: brian | PMs: gladwell, weaver, butner, castellanos, bankston, hunter\n');
