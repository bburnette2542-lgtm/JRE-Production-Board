const express = require('express');
const router = express.Router();

module.exports = function ({ db, stmts, safeError, hashPassword, verifyPassword, generateToken, requireAuth, requireAdmin, loginLimiter }) {

  // ── AUTH ──
  router.post('/api/login', loginLimiter, (req, res) => {
    const { username, password } = req.body;
    if (!username || !password) return res.status(400).json({ error: 'Username and password required' });
    const user = stmts.getUserByUsername.get(username.toLowerCase());
    if (!user || !verifyPassword(password, user.password_hash)) return res.status(401).json({ error: 'Invalid credentials' });
    const token = generateToken(user);
    res.json({ token, user: { id: user.id, username: user.username, display_name: user.display_name, role: user.role } });
  });

  router.get('/api/me', requireAuth, (req, res) => {
    const user = stmts.getUserById.get(req.user.id);
    if (!user) return res.status(404).json({ error: 'User not found' });
    res.json(user);
  });

  // ── USERS ──
  router.get('/api/users', requireAuth, (req, res) => res.json(stmts.getAllUsers.all()));

  router.post('/api/users', requireAuth, requireAdmin, (req, res) => {
    const { username, password, display_name, role } = req.body;
    if (!username || !password || !display_name) return res.status(400).json({ error: 'Username, password, and display name required' });
    try {
      const hash = hashPassword(password);
      const result = stmts.createUser.run(username.toLowerCase(), hash, display_name, role || 'pm');
      res.json({ id: result.lastInsertRowid, username, display_name, role: role || 'pm' });
    } catch (err) {
      if (err.message.includes('UNIQUE')) return res.status(409).json({ error: 'Username already exists' });
      res.status(500).json({ error: 'Failed to create user' });
    }
  });

  router.put('/api/users/:id', requireAuth, requireAdmin, (req, res) => {
    const userId = parseInt(req.params.id);
    if (isNaN(userId)) return res.status(400).json({ error: 'Invalid user id' });
    const existing = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    if (!existing) return res.status(404).json({ error: 'User not found' });
    const { role, password, display_name } = req.body;
    try {
      if (display_name) db.prepare('UPDATE users SET display_name = ? WHERE id = ?').run(display_name, userId);
      if (role) db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, userId);
      if (password) db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(password), userId);
      res.json(stmts.getUserById.get(userId));
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  router.delete('/api/users/:id', requireAuth, requireAdmin, (req, res) => {
    const userId = parseInt(req.params.id);
    if (userId === req.user.id) return res.status(400).json({ error: 'Cannot delete your own account' });
    try {
      db.prepare('DELETE FROM users WHERE id = ?').run(userId);
      res.json({ success: true });
    } catch (e) {
      res.status(500).json({ error: safeError(e) });
    }
  });

  return router;
};
