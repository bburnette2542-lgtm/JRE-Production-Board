require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const { db, stmts } = require('./db');
const { hashPassword, verifyPassword, generateToken, requireAuth, requireAdmin } = require('./auth');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json({ limit: '20mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// ── RATE LIMITING ──
function rateLimit({ windowMs = 15 * 60 * 1000, max = 100, message = 'Too many requests' } = {}) {
  const hits = new Map();
  setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of hits) {
      if (now - entry.start > windowMs) hits.delete(key);
    }
  }, 5 * 60 * 1000).unref();

  return (req, res, next) => {
    const key = req.ip || req.connection.remoteAddress;
    const now = Date.now();
    const entry = hits.get(key);
    if (!entry || now - entry.start > windowMs) {
      hits.set(key, { start: now, count: 1 });
      return next();
    }
    entry.count++;
    if (entry.count > max) {
      return res.status(429).json({ error: message });
    }
    next();
  };
}

// ── ERROR SANITIZATION ──
const IS_PROD = process.env.NODE_ENV === 'production';
function safeError(err, fallback = 'Internal server error') {
  if (IS_PROD) return fallback;
  return err.message || fallback;
}

const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 20, message: 'Too many login attempts. Try again in 15 minutes.' });
const webhookLimiter = rateLimit({ windowMs: 60 * 1000, max: 30, message: 'Too many webhook requests.' });

// ── PLEXXIS MODULE (conditional) ──
let plexxis = null;
try {
  if (process.env.PLEXXIS_CLIENT_ID && process.env.PLEXXIS_CLIENT_SECRET) {
    plexxis = require('./plexxis');
    console.log('  Plexxis integration enabled');
  } else {
    console.log('  Plexxis integration disabled (no credentials)');
  }
} catch (e) {
  console.error('  Plexxis module load error:', e.message);
}

// Getter so route modules always see the current value
function getPlexxis() { return plexxis; }

// ── GENESIS STEPS INIT (shared by genesis + bids routes) ──
const { GENESIS_STEPS } = require('./routes/genesis');

function _initGenesisSteps(jobId) {
  let created = 0;
  for (const step of GENESIS_STEPS) {
    try {
      const r = stmts.initGenesisStep.run({
        job_id:     jobId,
        step_num:   step.num,
        step_name:  step.name,
        step_owner: step.owner,
      });
      if (r.changes > 0) created++;
    } catch (e) {
      console.error(`_initGenesisSteps: failed on step ${step.num} for job ${jobId}:`, e.message);
    }
  }
  console.log(`_initGenesisSteps: job ${jobId} → ${created} steps created`);
  return created;
}

// ── SHARED DEPENDENCIES ──
const deps = { db, stmts, safeError, requireAuth, requireAdmin, IS_PROD, getPlexxis };

// ── MOUNT ROUTE MODULES ──
app.use(require('./routes/auth')({ ...deps, hashPassword, verifyPassword, generateToken, loginLimiter }));
app.use(require('./routes/jobs')({ ...deps, initGenesisSteps: _initGenesisSteps }));
app.use(require('./routes/inbox')({ ...deps, webhookLimiter }));
app.use(require('./routes/plexxis-integration')(deps));
app.use(require('./routes/inventory')(deps));
app.use(require('./routes/billing')(deps));
app.use(require('./routes/plexxis-jobs')({ ...deps, initGenesisSteps: _initGenesisSteps }));
app.use(require('./routes/bids')({ ...deps, initGenesisSteps: _initGenesisSteps }));
app.use(require('./routes/genesis')({ ...deps, initGenesisSteps: _initGenesisSteps }));
app.use(require('./routes/materials')(deps));
app.use(require('./routes/tm-tickets')(deps));
// Old submittal routes removed — replaced by pipeline-spec submittal engine (Phase C)
// app.use(require('./routes/submittals')(deps));
// app.use(require('./routes/submittal-docs')(deps));
// app.use(require('./routes/submittal-coworker')(deps));
app.use(require('./routes/temp-po')(deps));
app.use(require('./routes/grades')(deps));
app.use(require('./routes/sov-config')(deps));
app.use(require('./routes/product-specs')(deps));
app.use(require('./routes/logistics')(deps));
app.use(require('./routes/change-orders')(deps));

// ── COMMS HUB + EMAIL INTELLIGENCE ──
const commsModule = require('./routes/comms');
app.use(commsModule(deps));
const commsExports = { broadcastToJob: commsModule.broadcastToJob, broadcastToAll: commsModule.broadcastToAll };
app.use(require('./routes/meetings')({ ...deps, ...commsExports }));
app.use(require('./routes/email-intel')({ ...deps, broadcastToJob: commsModule.broadcastToJob }));
app.use(require('./routes/ceo-dashboard')(deps));
app.use(require('./routes/fi-chat')(deps));
app.use(require('./routes/logistics-ai')(deps));
app.use(require('./routes/weekly-rollup')({ ...deps, getPlexxis }));
app.use(require('./routes/stone-pipeline')({ ...deps, getPlexxis }));
app.use(require('./routes/pl-report')(deps));
app.use(require('./routes/ap-invoices')(deps));
app.use(require('./routes/billing-drafts')(deps));

// ── PHASE E + F: SKY LOGISTICS + BILLING ENGINE ──
app.use(require('./routes/sky-logistics')(deps));
app.use(require('./routes/billing-engine')(deps));
app.use(require('./routes/catalog-reconcile')(deps));

// ── P3 SPRINT: OPERATIONS + FIELD ──
app.use(require('./routes/material-photos')(deps));
app.use(require('./routes/po-receipts')({ ...deps, getPlexxis }));
app.use(require('./routes/material-signouts')({ ...deps, getPlexxis }));
app.use(require('./routes/closeout')(deps));
app.use(require('./routes/lot-intake')({ ...deps, getPlexxis, initGenesisSteps: _initGenesisSteps }));

// ── FINANCIAL INTELLIGENCE — 15-min cache ──
const _fiCache = {};
const FI_CACHE_TTL = 15 * 60 * 1000;
const financialIntel = require('./financial_intelligence');

app.get('/api/financial-intelligence', requireAuth, async (req, res) => {
  const p = getPlexxis();
  if (!p) return res.status(503).json({ error: 'Plexxis integration not configured' });
  if (!['admin', 'office'].includes(req.user.role)) return res.status(403).json({ error: 'Admin access required' });
  const includeCommitted = req.query.committed === 'true';
  const cacheKey = 'fi:' + includeCommitted;
  const hit = _fiCache[cacheKey];
  if (hit && Date.now() < hit.expiry) return res.json(hit.data);
  try {
    const localJobs = stmts.getAllJobsFlat.all().filter(j => j.status === 'active' && j.job_number);
    const stoneNeighborhoods = stmts.getAllNeighborhoods ? stmts.getAllNeighborhoods.all() : [];
    const repairJobNumbers = stmts.getAllJobsFlat.all()
      .filter(j => j.division === 'Comm/Res Repairs' && j.job_number)
      .map(j => j.job_number);
    const report = await financialIntel.buildReport(p, { includeCommitted, localJobs, stoneNeighborhoods, repairJobNumbers });
    _fiCache[cacheKey] = { data: report, expiry: Date.now() + FI_CACHE_TTL };
    res.json(report);
  } catch (err) {
    console.error('[Financial Intelligence]', err.message);
    res.status(500).json({ error: 'Report generation failed: ' + err.message });
  }
});

app.post('/api/financial-intelligence/refresh', requireAuth, (req, res) => {
  Object.keys(_fiCache).forEach(k => delete _fiCache[k]);
  const p = getPlexxis();
  if (p && p.clearCache) p.clearCache();
  res.json({ cleared: true });
});

// ── Division-Level Margin Breakdown ──
// Uses job_budget_transactions grouped by division_id for charge (amount_approved)
// and cost (amount_actual) per trade. Joined with divisions master for display names.
app.get('/api/financial/division-margin', requireAuth, async (req, res) => {
  if (!['admin', 'office'].includes(req.user.role)) return res.status(403).json({ error: 'Admin access required' });
  const p = getPlexxis();
  if (!p) return res.status(503).json({ error: 'Plexxis not configured' });

  try {
    const [activeJobs, allTxns, divisions] = await Promise.all([
      p.getActiveJobs(),
      p.getAllJobBudgetTransactions(),
      p.getDivisions(),
    ]);

    // Build active job set
    const activeJobSet = new Set(activeJobs.map(j => j.job_number).filter(Boolean));

    // Build division name lookup
    const divNames = {};
    for (const d of divisions) {
      if (d.division_id) divNames[d.division_id] = d.name || d.code || ('Division ' + d.division_id);
    }

    // Group by division_id, sum charge + cost for active jobs only
    const byDiv = {};
    for (const tx of allTxns) {
      if (!tx.job_number || !activeJobSet.has(tx.job_number)) continue;
      if (tx.is_burden) continue;
      const did = tx.division_id;
      if (!did) continue;
      if (!byDiv[did]) byDiv[did] = { charge: 0, cost: 0 };
      byDiv[did].charge += (tx.amount_approved || 0);
      byDiv[did].cost += (tx.amount_actual || 0);
    }

    // Build response sorted by margin % ascending (worst first)
    const result = Object.keys(byDiv).map(function(did) {
      const d = byDiv[did];
      const margin = d.charge - d.cost;
      const marginPct = d.charge > 0 ? Math.round(margin / d.charge * 1000) / 10 : 0;
      return {
        division_id: parseInt(did),
        division: divNames[did] || ('Division ' + did),
        charge: Math.round(d.charge),
        cost: Math.round(d.cost),
        margin: Math.round(margin),
        margin_pct: marginPct,
      };
    }).filter(function(d) { return d.charge > 0 || d.cost > 0; })
      .sort(function(a, b) { return a.margin_pct - b.margin_pct; });

    // Diagnostic: log sample txn fields and totals per division for data verification
    if (result.length > 0) {
      console.log('[Division Margin] ' + result.length + ' divisions, total charge $' + Math.round(result.reduce(function(s,d){return s+d.charge;},0)/1000) + 'K, total cost $' + Math.round(result.reduce(function(s,d){return s+d.cost;},0)/1000) + 'K');
      // Log first 3 txns to verify field names exist
      var sample = allTxns.slice(0, 3).map(function(t) { return { job: t.job_number, div: t.division_id, approved: t.amount_approved, actual: t.amount_actual, budget: t.amount_budget, type: t.expense_type }; });
      console.log('[Division Margin] Sample txns:', JSON.stringify(sample));
    }

    res.json(result);
  } catch (e) {
    console.error('[Division Margin] Error:', e);
    res.status(500).json({ error: 'Failed to load division margins' });
  }
});

// ── ADMIN: Fix cost codes (Siding 07.46.XX → EIFS 07.20.XX) ──
app.post('/api/admin/fix-cost-codes', requireAuth, requireAdmin, (req, res) => {
  try {
    // Accept explicit job_ids in body, or fall back to pattern matching
    let matchedJobs = [];
    if (req.body && req.body.job_ids && req.body.job_ids.length > 0) {
      const getJob = db.prepare("SELECT id, name FROM jobs WHERE id = ?");
      for (const id of req.body.job_ids) {
        const job = getJob.get(id);
        if (job) matchedJobs.push(job);
      }
    } else {
      const targetJobs = [
        '%Seminole North%',
        '%Virginia Home%',
        '%95 Dominion%'
      ];
      const findJob = db.prepare("SELECT id, name FROM jobs WHERE name LIKE ?");
      for (const pattern of targetJobs) {
        const rows = findJob.all(pattern);
        matchedJobs.push(...rows);
      }
    }

    if (matchedJobs.length === 0) {
      return res.json({ updated: 0, message: 'No matching jobs found', matchedJobs: [] });
    }

    const jobIds = matchedJobs.map(j => j.id);
    const codeMap = {
      '07.46.00': '07.20.00',
      '07.46.01': '07.20.01',
      '07.46.02': '07.20.02',
      '07.46.04': '07.20.04'
    };

    const updateStmt = db.prepare(
      "UPDATE job_worksheet_items SET cost_code = ? WHERE job_id = ? AND cost_code = ?"
    );

    let totalUpdated = 0;
    const updateAll = db.transaction(() => {
      for (const jobId of jobIds) {
        for (const [oldCode, newCode] of Object.entries(codeMap)) {
          const result = updateStmt.run(newCode, jobId, oldCode);
          totalUpdated += result.changes;
        }
      }
    });
    updateAll();

    console.log(`[Admin] fix-cost-codes: updated ${totalUpdated} rows across jobs: ${matchedJobs.map(j => j.name).join(', ')}`);
    res.json({
      updated: totalUpdated,
      matchedJobs: matchedJobs.map(j => ({ id: j.id, name: j.name })),
      codeMapping: codeMap
    });
  } catch (err) {
    console.error('[Admin] fix-cost-codes error:', err.message);
    res.status(500).json({ error: safeError(err, 'Failed to update cost codes') });
  }
});

// ── SPA FALLBACK ──
app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

app.listen(PORT, () => {
  console.log(`\n  JRE Production Portal running at http://localhost:${PORT}\n`);

  // Auto-fix EIFS jobs that have wrong cost codes (07.46 → 07.20)
  try {
    const eifsJobs = db.prepare("SELECT id, name FROM jobs WHERE (name LIKE '%Seminole North%' OR name LIKE '%Virginia Home%' OR name LIKE '%95 Dominion%') AND division LIKE '%EIFS%'").all();
    if (eifsJobs.length > 0) {
      const codeMap = {'07.46.00':'07.20.00','07.46.01':'07.20.01','07.46.02':'07.20.02','07.46.04':'07.20.04'};
      const updateStmt = db.prepare("UPDATE job_worksheet_items SET cost_code = ? WHERE job_id = ? AND cost_code = ?");
      let total = 0;
      for (const job of eifsJobs) {
        for (const [old, neu] of Object.entries(codeMap)) {
          total += updateStmt.run(neu, job.id, old).changes;
        }
      }
      if (total > 0) console.log(`  [Startup] Fixed ${total} EIFS cost codes (07.46→07.20) for: ${eifsJobs.map(j=>j.name).join(', ')}`);
    }
  } catch (e) { console.warn('  [Startup] Cost code fix skipped:', e.message); }
});
