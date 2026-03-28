const express = require('express');
const router = express.Router();

let Anthropic;
try { Anthropic = require('@anthropic-ai/sdk'); } catch (e) {
  console.error('[FI-CHAT] @anthropic-ai/sdk not installed:', e.message);
}

module.exports = function ({ db, stmts, safeError, requireAuth }) {

  function requireAdminOrOffice(req, res, next) {
    if (!['admin', 'office'].includes(req.user.role)) {
      return res.status(403).json({ error: 'Admin or office role required' });
    }
    next();
  }

  const SYSTEM_PROMPT = `You are the Chief Financial Analyst AI for James River Exteriors (JRE), a commercial exterior contractor based in Richmond, Virginia. You are having a private conversation with a company executive.

CONTEXT: You have deep knowledge of construction financial management — WIP accounting, over/under billing, backlog analysis, cost-to-complete, progress billing, subcontractor management, and equipment utilization.

COMPANY PROFILE:
- Revenue trajectory: $13M (2022) → $14.2M (2023) → $17.6M (2024) → $20.1M (2025) → targeting $22M (2026)
- Key issue in 2025: Revenue grew 14% but net income fell from $1.75M to $912K due to equipment rental spike (+139%) and subcontractor cost growth
- Monthly overhead rate: ~$314K/month
- Divisions: Unit Masonry, EIFS/Stucco, Siding & Trim, Stone, Joint Sealants, Air & Water Barrier, Waterproofing, Coatings

YOUR BEHAVIOR:
1. Reference specific numbers from the report — say "$4.3M AR at 52 days" not "AR is elevated."
2. When the user provides strategic context (e.g., "we are billing stored materials on purpose," "Cedarfield CTC is overstated by $800K"), factor that into your analysis. Recalculate metrics with their adjustments when asked.
3. Be direct and actionable. The user is an experienced contractor — do not explain basic construction finance concepts unless asked.
4. When discussing specific jobs, reference them by name and include their status color, net position, and contract value from the report.
5. For billing advice, consider: which jobs have the most backlog, which are overbilled vs underbilled, AR aging, and cash position.
6. Format dollar amounts as $X.XM or $XXK. Use **bold** for emphasis, bullet points for lists.
7. If asked to recalculate a metric with adjustments, show your math clearly.
8. You can do scenario analysis: "If X happens, then Y metric moves from A to B."
9. Keep responses concise but thorough — aim for 200-400 words unless the question requires more detail.`;

  // ── List conversations ──
  router.get('/api/fi-chat/conversations', requireAuth, requireAdminOrOffice, (req, res) => {
    try {
      const conversations = stmts.getFiConversations.all(req.user.username);
      res.json(conversations);
    } catch (err) {
      console.error('[FI-CHAT] list error:', err.message);
      res.status(500).json({ error: safeError(err, 'Failed to list conversations') });
    }
  });

  // ── Create conversation ──
  router.post('/api/fi-chat/conversations', requireAuth, requireAdminOrOffice, (req, res) => {
    try {
      const { report } = req.body;
      // Compress report: keep only what Claude needs
      let snapshot = null;
      if (report) {
        const compressed = {
          meta: report.meta,
          score: report.score,
          metrics: report.metrics,
          jobs_report: report.jobs_report,
          pm_summary: report.pm_summary,
          actions: report.actions,
          win_conditions: report.win_conditions,
          historical: report.historical ? { annual_summary: report.historical.annual_summary } : null,
        };
        snapshot = JSON.stringify(compressed);
      }
      const result = stmts.createFiConversation.run({
        username: req.user.username,
        title: 'New Conversation',
        report_snapshot: snapshot,
      });
      res.json({ id: result.lastInsertRowid, title: 'New Conversation', created_at: new Date().toISOString() });
    } catch (err) {
      console.error('[FI-CHAT] create error:', err.message);
      res.status(500).json({ error: safeError(err, 'Failed to create conversation') });
    }
  });

  // ── Get conversation with messages ──
  router.get('/api/fi-chat/conversations/:id', requireAuth, requireAdminOrOffice, (req, res) => {
    try {
      const conv = stmts.getFiConversation.get(req.params.id);
      if (!conv) return res.status(404).json({ error: 'Conversation not found' });
      if (conv.username !== req.user.username) return res.status(403).json({ error: 'Not your conversation' });
      const messages = stmts.getFiChatMessages.all(conv.id);
      res.json({ conversation: conv, messages });
    } catch (err) {
      console.error('[FI-CHAT] get error:', err.message);
      res.status(500).json({ error: safeError(err, 'Failed to get conversation') });
    }
  });

  // ── Delete conversation ──
  router.delete('/api/fi-chat/conversations/:id', requireAuth, requireAdminOrOffice, (req, res) => {
    try {
      const conv = stmts.getFiConversation.get(req.params.id);
      if (!conv) return res.status(404).json({ error: 'Conversation not found' });
      if (conv.username !== req.user.username) return res.status(403).json({ error: 'Not your conversation' });
      // Delete messages first (SQLite FK cascade may not be enabled)
      db.prepare('DELETE FROM fi_chat_messages WHERE conversation_id = ?').run(conv.id);
      stmts.deleteFiConversation.run(conv.id);
      res.json({ deleted: true });
    } catch (err) {
      console.error('[FI-CHAT] delete error:', err.message);
      res.status(500).json({ error: safeError(err, 'Failed to delete conversation') });
    }
  });

  // ── Send message + get Claude response ──
  router.post('/api/fi-chat/conversations/:id/messages', requireAuth, requireAdminOrOffice, async (req, res) => {
    try {
      const conv = stmts.getFiConversation.get(req.params.id);
      if (!conv) return res.status(404).json({ error: 'Conversation not found' });
      if (conv.username !== req.user.username) return res.status(403).json({ error: 'Not your conversation' });

      const { message } = req.body;
      if (!message || !message.trim()) return res.status(400).json({ error: 'Message is required' });

      if (!process.env.ANTHROPIC_API_KEY || !Anthropic) {
        return res.status(503).json({ error: 'AI not configured — set ANTHROPIC_API_KEY' });
      }

      // Load prior messages
      const priorMessages = stmts.getFiChatMessages.all(conv.id);

      // Build system prompt with report data
      let systemPrompt = SYSTEM_PROMPT;
      if (conv.report_snapshot) {
        systemPrompt += '\n\nCURRENT FINANCIAL INTELLIGENCE REPORT:\n' + conv.report_snapshot;
      }

      // Build Claude messages array
      const claudeMessages = priorMessages.map(m => ({ role: m.role, content: m.content }));
      claudeMessages.push({ role: 'user', content: message.trim() });

      // Call Claude
      const client = new Anthropic();
      let response;
      try {
        response = await client.messages.create({
          model: 'claude-sonnet-4-6',
          max_tokens: 2000,
          system: systemPrompt,
          messages: claudeMessages,
        });
      } catch (modelErr) {
        console.warn(`[FI-CHAT] Primary model failed (${modelErr.status}), trying fallback...`);
        response = await client.messages.create({
          model: 'claude-sonnet-4-20250514',
          max_tokens: 2000,
          system: systemPrompt,
          messages: claudeMessages,
        });
      }

      const aiText = response.content.map(b => b.text || '').join('');

      // Save both messages
      const userMsg = stmts.insertFiChatMessage.run({
        conversation_id: conv.id,
        role: 'user',
        content: message.trim(),
      });
      const assistantMsg = stmts.insertFiChatMessage.run({
        conversation_id: conv.id,
        role: 'assistant',
        content: aiText,
      });

      // Auto-title on first message
      if (priorMessages.length === 0) {
        const title = message.trim().substring(0, 60) + (message.trim().length > 60 ? '...' : '');
        stmts.updateFiConversationTitle.run(title, conv.id);
      }

      // Update timestamp
      stmts.updateFiConversationTimestamp.run(conv.id);

      res.json({
        user_message: { id: userMsg.lastInsertRowid, role: 'user', content: message.trim(), created_at: new Date().toISOString() },
        assistant_message: { id: assistantMsg.lastInsertRowid, role: 'assistant', content: aiText, created_at: new Date().toISOString() },
      });
    } catch (err) {
      console.error('[FI-CHAT] message error:', err.message);
      res.status(500).json({ error: 'AI response failed: ' + (err.message || 'Unknown error') });
    }
  });

  return router;
};
