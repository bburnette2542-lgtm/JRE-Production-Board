const express = require('express');
const router = express.Router();

module.exports = function ({ db, stmts, safeError, requireAuth }) {

  // ═══════════════════════════════════════════════════════════
  // SUBMITTAL COWORKER — Claude agent that searches the web
  // for manufacturer documents (product data, color charts,
  // install guides, warranties)
  // ═══════════════════════════════════════════════════════════

  // POST /api/submittal-coworker/dispatch — Dispatch agent to find docs
  router.post('/api/submittal-coworker/dispatch', requireAuth, async (req, res) => {
    const { package_id, package_doc_id, manufacturer, product, doc_types } = req.body;
    if (!manufacturer || !product) return res.status(400).json({ error: 'manufacturer and product required' });

    if (!process.env.ANTHROPIC_API_KEY) {
      return res.status(503).json({ error: 'AI not configured — set ANTHROPIC_API_KEY' });
    }

    // Create task record
    const taskResult = stmts.insertCoworkerTask.run({
      package_id: package_id || null,
      package_doc_id: package_doc_id || null,
      manufacturer,
      product,
      doc_types_requested: JSON.stringify(doc_types || ['product_data', 'color_chart', 'install_guide', 'warranty']),
      status: 'dispatched',
      dispatched_by: req.user.display_name,
    });

    const taskId = taskResult.lastInsertRowid;
    res.json({ task_id: Number(taskId), status: 'dispatched', message: 'Coworker dispatched to search for manufacturer documents' });

    // Background: run the web search
    searchForDocs(taskId, manufacturer, product, doc_types || ['product_data', 'color_chart', 'install_guide', 'warranty'], package_id, package_doc_id).catch(err => {
      console.error('[Coworker] Search failed:', err.message);
      stmts.updateCoworkerTask.run({
        id: taskId, status: 'failed', urls_found: null,
        ai_response: null, error: err.message,
        completed_at: new Date().toISOString(),
      });
    });
  });

  // GET /api/submittal-coworker/status/:taskId — Check task status
  router.get('/api/submittal-coworker/status/:taskId', requireAuth, (req, res) => {
    try {
      const task = stmts.getCoworkerTask.get(parseInt(req.params.taskId));
      if (!task) return res.status(404).json({ error: 'Task not found' });
      res.json(task);
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  // GET /api/submittal-coworker/tasks/:packageId — All tasks for a package
  router.get('/api/submittal-coworker/tasks/:packageId', requireAuth, (req, res) => {
    try {
      res.json(stmts.getCoworkerTasksByPackage.all(parseInt(req.params.packageId)));
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  // POST /api/submittal-coworker/:taskId/fetch-url — Fetch a found URL and save to library
  router.post('/api/submittal-coworker/:taskId/fetch-url', requireAuth, async (req, res) => {
    try {
      const { url, doc_type, doc_name } = req.body;
      if (!url) return res.status(400).json({ error: 'url required' });

      const task = stmts.getCoworkerTask.get(parseInt(req.params.taskId));
      if (!task) return res.status(404).json({ error: 'Task not found' });

      // Fetch the URL
      const response = await fetch(url);
      if (!response.ok) return res.status(400).json({ error: `Failed to fetch URL: ${response.status}` });

      const buffer = Buffer.from(await response.arrayBuffer());
      const contentType = response.headers.get('content-type') || 'application/pdf';
      const fileName = doc_name || url.split('/').pop() || 'document.pdf';

      // Save to library
      const libResult = stmts.insertSubmittalDoc.run({
        manufacturer: task.manufacturer,
        product_line: task.product,
        doc_type: doc_type || 'product_data',
        doc_name: fileName,
        file_name: fileName,
        file_data: buffer.toString('base64'),
        mime_type: contentType,
        file_size: buffer.length,
        tags: JSON.stringify([task.manufacturer, task.product, doc_type]),
        uploaded_by: 'Coworker Agent',
      });

      const libDoc = stmts.getSubmittalDocMeta.get(libResult.lastInsertRowid);

      // If we have a package_doc_id, attach it
      if (task.package_doc_id) {
        stmts.updatePackageDocAttach.run({
          id: task.package_doc_id,
          doc_source: 'coworker',
          library_doc_id: libDoc.id,
          file_name: fileName,
          file_data: null, // reference library doc instead
          mime_type: contentType,
          status: 'pending_review',
          attached_by: 'Coworker Agent',
          attached_at: new Date().toISOString(),
        });
      }

      res.json({ ok: true, library_doc: libDoc });
    } catch (e) { res.status(500).json({ error: safeError(e) }); }
  });

  // ─── Background search function ───
  async function searchForDocs(taskId, manufacturer, product, docTypes, packageId, packageDocId) {
    const Anthropic = require('@anthropic-ai/sdk');
    const client = new Anthropic();

    stmts.updateCoworkerTask.run({
      id: taskId, status: 'searching', urls_found: null,
      ai_response: null, error: null, completed_at: null,
    });

    const docTypeLabels = {
      product_data: 'Product Data Sheet / Technical Data Sheet (PDF)',
      color_chart: 'Color Chart / Color Selection Guide (PDF or image)',
      install_guide: 'Installation Guide / Installation Instructions (PDF)',
      warranty: 'Warranty Document / Warranty Information (PDF)',
    };

    const docsNeeded = docTypes.map(t => docTypeLabels[t] || t).join('\n- ');

    const response = await client.messages.create({
      model: 'claude-sonnet-4-6',
      max_tokens: 4096,
      tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 5 }],
      messages: [{
        role: 'user',
        content: `You are a construction submittal document researcher for James River Exteriors.

Find downloadable manufacturer documents for:
  Manufacturer: ${manufacturer}
  Product: ${product}

Documents needed:
- ${docsNeeded}

Instructions:
1. Search the manufacturer's official website first
2. Look for their product pages, downloads section, or resource library
3. Find direct links to downloadable PDFs for each document type
4. If you can't find a direct PDF link, provide the closest product page URL

Return your findings as a JSON array (and nothing else):
[
  {
    "doc_type": "product_data",
    "title": "Document title as shown on the site",
    "url": "https://direct-link-to-pdf-or-page",
    "is_direct_pdf": true,
    "description": "Brief description of what was found"
  }
]

If you cannot find a document, include it with url: null and description explaining what you searched.`,
      }],
    });

    // Extract text content from response (skip tool_use and server_tool_use blocks)
    let responseText = '';
    for (const block of response.content) {
      if (block.type === 'text') responseText += block.text;
    }
    console.log('[Coworker] Response text length:', responseText.length, 'Stop reason:', response.stop_reason);

    // Try to parse JSON from response — multiple strategies
    let urlsFound = [];
    try {
      // Strategy 1: find JSON array in response
      const jsonMatch = responseText.match(/\[[\s\S]*\]/);
      if (jsonMatch) {
        urlsFound = JSON.parse(jsonMatch[0]);
      }
    } catch (e) {
      console.warn('[Coworker] JSON array parse failed, trying line-by-line URL extraction');
    }

    // Strategy 2: if no JSON found, extract URLs directly from text
    if (urlsFound.length === 0) {
      const urlRegex = /https?:\/\/[^\s"'<>)\]]+/g;
      const urls = responseText.match(urlRegex) || [];
      // Filter to likely document URLs
      const docUrls = urls.filter(function(u) {
        return /\.pdf|spec|data.sheet|technical|install|warranty|icc|certification/i.test(u);
      });
      urlsFound = docUrls.map(function(u) {
        return { doc_type: 'product_data', title: 'Document', url: u, is_direct_pdf: /\.pdf/i.test(u), description: 'Auto-extracted from search results' };
      });
    }

    console.log('[Coworker] URLs found:', urlsFound.length);

    stmts.updateCoworkerTask.run({
      id: taskId,
      status: urlsFound.length > 0 ? 'found' : 'failed',
      urls_found: JSON.stringify(urlsFound),
      ai_response: responseText.substring(0, 5000),
      error: urlsFound.length === 0 ? 'No documents found — AI searched but could not locate downloadable PDFs' : null,
      completed_at: new Date().toISOString(),
    });
  }

  return router;
};
