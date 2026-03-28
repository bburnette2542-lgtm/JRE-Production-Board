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
app.use(require('./routes/tm-tickets')(deps));
app.use(require('./routes/submittals')(deps));
app.use(require('./routes/temp-po')(deps));
app.use(require('./routes/grades')(deps));
app.use(require('./routes/sov-config')(deps));
app.use(require('./routes/product-specs')(deps));
app.use(require('./routes/logistics')(deps));
app.use(require('./routes/submittal-docs')(deps));
app.use(require('./routes/submittal-coworker')(deps));
app.use(require('./routes/change-orders')(deps));

// ── COMMS HUB + EMAIL INTELLIGENCE ──
const commsModule = require('./routes/comms');
app.use(commsModule(deps));
const commsExports = { broadcastToJob: commsModule.broadcastToJob, broadcastToAll: commsModule.broadcastToAll };
app.use(require('./routes/meetings')({ ...deps, ...commsExports }));
app.use(require('./routes/email-intel')({ ...deps, broadcastToJob: commsModule.broadcastToJob }));
app.use(require('./routes/ceo-dashboard')(deps));

// ── SPA FALLBACK ──
app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

app.listen(PORT, () => console.log(`\n  JRE Production Portal running at http://localhost:${PORT}\n`));
