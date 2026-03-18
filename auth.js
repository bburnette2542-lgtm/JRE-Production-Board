const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const { stmts } = require('./db');

const SECRET = process.env.JWT_SECRET;
if (!SECRET) {
  console.error('\n  ⚠  WARNING: JWT_SECRET is not set. Using an insecure default.\n  Set JWT_SECRET in your .env file before deploying to production.\n');
}
const JWT_KEY = SECRET || 'jre-production-board-secret-change-me';
const TOKEN_EXPIRY = '7d';

function hashPassword(password) {
  return bcrypt.hashSync(password, 10);
}

function verifyPassword(password, hash) {
  return bcrypt.compareSync(password, hash);
}

function generateToken(user) {
  return jwt.sign(
    { id: user.id, username: user.username, role: user.role, display_name: user.display_name },
    JWT_KEY,
    { expiresIn: TOKEN_EXPIRY }
  );
}

// Middleware: require valid token
function requireAuth(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'No token provided' });
  }

  try {
    const token = authHeader.split(' ')[1];
    const decoded = jwt.verify(token, JWT_KEY);
    req.user = decoded;
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}

// Middleware: require admin role
function requireAdmin(req, res, next) {
  if (req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Admin access required' });
  }
  next();
}

module.exports = { hashPassword, verifyPassword, generateToken, requireAuth, requireAdmin };
