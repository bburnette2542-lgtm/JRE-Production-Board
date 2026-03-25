require('dotenv').config();
const { db, stmts } = require('./db');
const { hashPassword } = require('./auth');

console.log('Seeding JRE Production Portal...\n');

const crypto = require('crypto');
const seedPassword = process.env.SEED_PASSWORD || crypto.randomBytes(6).toString('base64url');
const pw = hashPassword(seedPassword);
const users = [
  { u:'brian', d:'Brian', r:'admin' }, { u:'gladwell', d:'Gladwell', r:'pm' },
  { u:'weaver', d:'Weaver', r:'pm' }, { u:'butner', d:'Butner', r:'pm' },
  { u:'castellanos', d:'Castellanos', r:'pm' }, { u:'bankston', d:'Bankston', r:'pm' },
  { u:'hunter', d:'Hunter', r:'pm' },
];

db.transaction(() => {
  for (const { u, d, r } of users) {
    const existing = stmts.getUserByUsername.get(u);
    if (!existing) {
      stmts.createUser.run(u, pw, d, r);
      console.log(`  Created user: ${u} (${r})`);
    } else {
      console.log(`  Exists: ${u}`);
    }
  }
})();

// Get admin user for job ownership
const admin = stmts.getUserByUsername.get('brian');
const uid = admin ? admin.id : 1;

const seedDefaults = {
  location: null, crew: null, labor_type: null, site_super: null,
  progress: 0, notes: null, next_milestone: null,
  job_number: null, material_status: 'not_started', material_path: 'standard', job_track: 'A',
};

// Create sample jobs
const j1 = stmts.createJob.run({ ...seedDefaults,
  name:"Rosie's 2026 Exterior Improvements", location:"Richmond, VA", division:"Siding & Trim",
  crew:"MC Stucco", labor_type:"Sub", pm:"Gladwell", site_super:"M. Rodriguez",
  status:"active", start_date:"2025-11-01", end_date:"2026-06-30",
  notes:"Siding, trim, and soffit replacement", next_milestone:"Mobilization",
  parent_id:null, created_by:uid
});
console.log(`  Job: Rosie's 2026 Exterior Improvements`);

const j2 = stmts.createJob.run({ ...seedDefaults,
  name:"Chowdhury Residence", location:"Hanover, VA", division:"Stone",
  crew:"MC Stucco", labor_type:"Sub", pm:"Weaver", site_super:"Emil",
  status:"active", start_date:"2025-09-15", end_date:"2026-04-15",
  notes:"Stone veneer and masonry", next_milestone:"Stone delivery",
  parent_id:null, created_by:uid
});
console.log(`  Job: Chowdhury Residence`);

// Package Project with scopes
const pkg1 = stmts.createJob.run({ ...seedDefaults,
  name:"Seminole Square East", location:"Charlottesville, VA", division:"Package Project",
  pm:"Gladwell", site_super:"J. Vega",
  status:"active", start_date:"2025-10-01", end_date:"2026-08-30",
  notes:"Multi-scope: EIFS, siding, masonry", next_milestone:"Scope kickoff",
  parent_id:null, created_by:uid
});
console.log(`  Package: Seminole Square East`);

const pkg1Id = pkg1.lastInsertRowid;
const scopes = [
  { name:"Seminole — EIFS/Stucco", location:"Charlottesville", division:"EIFS/Stucco", crew:"MC Stucco", labor_type:null, pm:"Gladwell", site_super:"J. Vega", status:"active", start_date:"2025-10-15", end_date:"2026-04-30", progress:35, notes:"EIFS system installation", next_milestone:"Base coat phase 2" },
  { name:"Seminole — Siding", location:"Charlottesville", division:"Siding & Trim", crew:"Unassigned", labor_type:null, pm:"Gladwell", site_super:"J. Vega", status:"pending", start_date:"2026-02-01", end_date:"2026-06-30", progress:0, notes:"After EIFS complete", next_milestone:"Material order" },
  { name:"Seminole — Unit Masonry", location:"Charlottesville", division:"Unit Masonry", crew:"J. Thomas", labor_type:"JRE", pm:"Butner", site_super:"J. Vega", status:"active", start_date:"2025-10-15", end_date:"2026-03-30", progress:55, notes:"CMU block walls", next_milestone:"Level 3 pour" },
];
db.transaction(() => {
  for (const s of scopes) {
    stmts.createJob.run({ ...seedDefaults, ...s, parent_id: pkg1Id, created_by: uid });
    console.log(`    Scope: ${s.division}`);
  }
})();

// Second package
const pkg2 = stmts.createJob.run({ ...seedDefaults,
  name:"THe Virginia Home (P&P Bond - EIFS)", location:"Mechanicsville, VA", division:"Package Project",
  pm:"Castellanos", site_super:"Emil",
  status:"active", start_date:"2025-12-01", end_date:"2026-05-15",
  notes:"EIFS and bond scope", next_milestone:"Bond submittal",
  parent_id:null, created_by:uid
});
console.log(`  Package: THe Virginia Home`);

const pkg2Id = pkg2.lastInsertRowid;
const scopes2 = [
  { name:"VA Home — EIFS", location:"Mechanicsville", division:"EIFS/Stucco", crew:"MC Stucco", labor_type:null, pm:"Castellanos", site_super:"Emil", status:"active", start_date:"2026-01-15", end_date:"2026-04-30", progress:15, notes:"Dryvit system", next_milestone:"Scaffolding erect 1/20" },
];
db.transaction(() => {
  for (const s of scopes2) {
    stmts.createJob.run({ ...seedDefaults, ...s, parent_id: pkg2Id, created_by: uid });
    console.log(`    Scope: ${s.division}`);
  }
})();

// Third package
const pkg3 = stmts.createJob.run({ ...seedDefaults,
  name:"Brandermill Clubhouse", location:"Midlothian, VA", division:"Package Project",
  pm:"Hunter", site_super:"J. Vega",
  status:"active", start_date:"2025-11-15", end_date:"2026-04-30",
  notes:"Unit masonry and joint sealants", next_milestone:"Mobilization",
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
console.log(`\n  All accounts — password: ${seedPassword}`);
console.log('  Admin: brian | PMs: gladwell, weaver, butner, castellanos, bankston, hunter\n');
