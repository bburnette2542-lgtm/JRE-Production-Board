const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const { stmts } = require('./db');

const crypto = require('crypto');
const SECRET = process.env.JWT_SECRET;
let JWT_KEY;
if (SECRET) {
  JWT_KEY = SECRET;
} else {
  // Generate a random secret for this process — tokens won't survive restarts
  JWT_KEY = crypto.randomBytes(32).toString('hex');
  console.error('\n  ⚠  WARNING: JWT_SECRET is not set. Using a random ephemeral secret.');
  console.error('  Sessions will NOT survive server restarts.');
  console.error('  Set JWT_SECRET in your .env file or Render environment variables.\n');
}
const TOKEN_EXPIRY = '7d';

function hashPassword(password) {
  return bcrypt.hashSync(password, 10);
}

function verifyPassword(password, hash) {
  return bcrypt.compareSync(password, hash);
}

function generateToken(user) {
  return jwt.sign(
    { id: user.id, username: user.username, display_name: user.display_name, role: user.role },
    JWT_KEY,
    { expiresIn: TOKEN_EXPIRY }
  );
}

function requireAuth(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader) return res.status(401).json({ error: 'No token provided' });
  const token = authHeader.replace('Bearer ', '');
  try {
    req.user = jwt.verify(token, JWT_KEY);
    next();
  } catch (e) {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}

function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Admin access required' });
  }
  next();
}

module.exports = { hashPassword, verifyPassword, generateToken, requireAuth, requireAdmin, JWT_KEY };
