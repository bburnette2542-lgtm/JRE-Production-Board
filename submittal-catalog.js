// ═══════════════════════════════════════════════════════════
// JRE SUBMITTAL CATALOG — Product knowledge base + base guidelines
// ═══════════════════════════════════════════════════════════
//
// Maps division + spec keywords → actual manufacturers & products
// that JRE installs. This is the "brain" that knows:
//   "drainable EIFS" → Masterwall Rollershield SM
//   "fiber cement siding" → LP SmartSide or HardiePlank
//   "brick veneer, modular" → Modular brick @ 6.86/SF
//
// Sources: pricing-engine.js, pricing-templates.js, field knowledge

// ═══════════════════════════════════════════════════════════
// BASE GUIDELINES — keyword → product mapping rules
// ═══════════════════════════════════════════════════════════

const BASE_GUIDELINES = [
  // ── EIFS / Stucco ──
  {
    division: 'EIFS/Stucco',
    keywords: ['drainable eifs', 'drainable', 'drainage plane', 'eifs drainage'],
    product: 'Masterwall Rollershield SM',
    manufacturer: 'Masterwall',
    category: 'WRB / Drainage Plane',
    spec_sections: ['07 24 00', '07 24 13'],
    notes: 'Fluid-applied WRB for drainable EIFS assemblies',
    standards: ['ASTM E2357', 'ASTM E331', 'ICC-ES ESR'],
  },
  {
    division: 'EIFS/Stucco',
    keywords: ['eifs', 'exterior insulation', 'finish system', 'etics'],
    product: 'Masterwall MBB Basecoat',
    manufacturer: 'Masterwall',
    category: 'Base Coat',
    spec_sections: ['07 24 00', '07 24 13'],
    notes: 'Base coat adhesive for EIFS assemblies',
    standards: ['ASTM E2486', 'ASTM C1397'],
  },
  {
    division: 'EIFS/Stucco',
    keywords: ['eifs', 'exterior insulation', 'finish system'],
    product: 'Masterwall Grid Tape',
    manufacturer: 'Masterwall',
    category: 'Reinforcement',
    spec_sections: ['07 24 00'],
    notes: 'WRB grid tape for EIFS drainage',
    standards: ['ASTM D226'],
  },
  {
    division: 'EIFS/Stucco',
    keywords: ['eifs', 'exterior insulation'],
    product: 'EPS Insulation Board',
    manufacturer: 'Various (per spec)',
    category: 'Insulation',
    spec_sections: ['07 24 00', '07 21 00'],
    notes: 'Available in 1", 1.5", 2", 2.5", 3", 4", 7" thickness',
    standards: ['ASTM C578', 'ASTM E2430'],
    properties: { thicknesses: [1, 1.5, 2, 2.5, 3, 4, 7] },
  },
  {
    division: 'EIFS/Stucco',
    keywords: ['eifs finish', 'finish coat', 'textured finish', 'acrylic finish'],
    product: 'Superior Finish',
    manufacturer: 'Masterwall',
    category: 'Finish Coat',
    spec_sections: ['07 24 00', '09 24 00'],
    notes: 'Acrylic finish coat — multiple textures and colors available',
    standards: ['ASTM C1063', 'ASTM D4214'],
  },
  {
    division: 'EIFS/Stucco',
    keywords: ['eifs primer', 'primer', 'primecoat'],
    product: 'Primecoat',
    manufacturer: 'Masterwall',
    category: 'Primer',
    spec_sections: ['07 24 00'],
    notes: 'Primer for EIFS finish coat application',
    standards: [],
  },
  {
    division: 'EIFS/Stucco',
    keywords: ['residential', 'residential eifs', 'felt', 'wrb felt'],
    product: 'Jumbo Tex Felt',
    manufacturer: 'Jumbo Tex',
    category: 'WRB / Felt',
    spec_sections: ['07 24 00', '07 25 00'],
    notes: 'WRB felt for residential EIFS substrates',
    standards: ['ASTM D226', 'ASTM E2556'],
  },
  {
    division: 'EIFS/Stucco',
    keywords: ['mesh', 'fiberglass mesh', 'reinforcing mesh'],
    product: 'Standard Fiberglass Mesh (48"x150\')',
    manufacturer: 'Masterwall',
    category: 'Reinforcement',
    spec_sections: ['07 24 00'],
    notes: 'Standard and detail mesh for base coat reinforcement',
    standards: ['ASTM D578'],
  },
  {
    division: 'EIFS/Stucco',
    keywords: ['stucco', 'portland cement', 'three coat', '3-coat'],
    product: 'Portland Cement Stucco System',
    manufacturer: 'Various',
    category: 'Stucco',
    spec_sections: ['09 24 00', '09 24 23'],
    notes: 'Traditional 3-coat stucco over metal lath',
    standards: ['ASTM C926', 'ASTM C1063'],
  },

  // ── Masonry ──
  {
    division: 'Unit Masonry',
    keywords: ['brick', 'brick veneer', 'face brick', 'clay brick'],
    product: 'Face Brick Veneer',
    manufacturer: 'Per spec / architect selection',
    category: 'Masonry Units',
    spec_sections: ['04 21 00', '04 21 13'],
    notes: 'Brick type per architect spec — Modular, Standard, Queen, King, Norman, etc.',
    standards: ['ASTM C216', 'ASTM C62', 'ASTM C652'],
  },
  {
    division: 'Unit Masonry',
    keywords: ['cmu', 'concrete masonry', 'block', 'concrete block'],
    product: 'CMU Block',
    manufacturer: 'Per spec',
    category: 'Masonry Units',
    spec_sections: ['04 22 00', '04 22 13'],
    notes: 'Standard and lightweight CMU — 8x8x16, 12x8x16 available',
    standards: ['ASTM C90', 'ASTM C140'],
  },
  {
    division: 'Unit Masonry',
    keywords: ['split face', 'split-face', 'ground face', 'architectural block'],
    product: 'Split Face / Ground Face Block',
    manufacturer: 'Per spec',
    category: 'Masonry Units',
    spec_sections: ['04 22 00'],
    notes: 'Architectural masonry units',
    standards: ['ASTM C90', 'ASTM C1372'],
  },
  {
    division: 'Unit Masonry',
    keywords: ['mortar', 'type s', 'type n', 'masonry mortar'],
    product: 'Mortar Mix (Type S)',
    manufacturer: 'Per spec',
    category: 'Mortar & Grout',
    spec_sections: ['04 05 13', '04 05 16'],
    notes: 'Type S mortar for structural masonry',
    standards: ['ASTM C270', 'ASTM C1714'],
  },
  {
    division: 'Unit Masonry',
    keywords: ['rebar', 'reinforcement', 'reinforcing'],
    product: 'Reinforcing Steel (#4 & #5 Rebar)',
    manufacturer: 'Per spec',
    category: 'Reinforcement',
    spec_sections: ['04 05 23'],
    notes: 'Deformed reinforcing bars for masonry',
    standards: ['ASTM A615', 'ASTM A706'],
  },
  {
    division: 'Unit Masonry',
    keywords: ['flashing', 'perma', 'through-wall', 'thru-wall'],
    product: 'Permaflashing',
    manufacturer: 'Various',
    category: 'Accessories',
    spec_sections: ['04 05 23', '07 62 00'],
    notes: 'Through-wall flashing for masonry drainage',
    standards: ['ASTM D6153'],
  },
  {
    division: 'Unit Masonry',
    keywords: ['anchor', 'veneer anchor', 'wall tie', 'tie'],
    product: 'Veneer Anchors / Wall Ties',
    manufacturer: 'Hohmann & Barnard or equal',
    category: 'Accessories',
    spec_sections: ['04 05 23'],
    notes: 'Adjustable veneer anchors for brick ties',
    standards: ['ASTM A1008', 'ICC-ES ESR'],
  },

  // ── Siding ──
  {
    division: 'Siding & Trim',
    keywords: ['lp', 'smartside', 'lp smartside', 'engineered wood'],
    product: 'LP SmartSide Panels & Trim',
    manufacturer: 'LP Building Solutions',
    category: 'Siding Panels',
    spec_sections: ['07 46 00', '07 46 23'],
    notes: 'Engineered wood siding — panels (4x8, 4x9, 4x10) and trim (1x4 through 1x12)',
    standards: ['ASTM D7032', 'ICC-ES ESR-2403'],
  },
  {
    division: 'Siding & Trim',
    keywords: ['hardie', 'hardieplank', 'fiber cement', 'fibre cement', 'james hardie'],
    product: 'HardiePlank Lap Siding',
    manufacturer: 'James Hardie',
    category: 'Siding Panels',
    spec_sections: ['07 46 00', '07 46 46'],
    notes: 'Fiber cement lap siding — HZ10 for moisture resistance',
    standards: ['ASTM C1186', 'ASTM C1325', 'ICC-ES ESR-2290'],
  },
  {
    division: 'Siding & Trim',
    keywords: ['nichiha', 'fiber cement panel', 'architectural panel'],
    product: 'Nichiha Fiber Cement Panels',
    manufacturer: 'Nichiha',
    category: 'Architectural Wall Panels',
    spec_sections: ['07 46 00', '07 46 46'],
    notes: 'Architectural fiber cement wall panels — add $0.50/SF labor premium',
    standards: ['ASTM C1186', 'ICC-ES ESR'],
  },
  {
    division: 'Siding & Trim',
    keywords: ['azek', 'pvc trim', 'cellular pvc'],
    product: 'Azek PVC Trim Board',
    manufacturer: 'Azek (TimberTech)',
    category: 'Trim',
    spec_sections: ['07 46 00', '06 22 00'],
    notes: 'Cellular PVC trim — moisture and rot resistant',
    standards: ['ASTM D6662', 'ASTM D7032'],
  },

  // ── Stone ──
  {
    division: 'Stone',
    keywords: ['natural stone', 'stone veneer', 'thin stone'],
    product: 'Natural Stone Veneer',
    manufacturer: 'Per architect selection',
    category: 'Stone Material',
    spec_sections: ['04 42 00', '04 42 13'],
    notes: 'Natural thin stone veneer — field and corner pieces',
    standards: ['ASTM C1528', 'ASTM C170', 'ASTM C99'],
  },
  {
    division: 'Stone',
    keywords: ['manufactured stone', 'cultured stone', 'faux stone', 'cast stone'],
    product: 'Manufactured Stone Veneer',
    manufacturer: 'Per spec',
    category: 'Stone Material',
    spec_sections: ['04 73 00', '04 72 00'],
    notes: 'Manufactured stone veneer — lighter weight alternative',
    standards: ['ASTM C1670', 'ASTM C67'],
  },

  // ── Air & Water Barrier ──
  {
    division: 'Air & Water Barrier',
    keywords: ['air barrier', 'water barrier', 'fluid applied', 'vapor barrier'],
    product: 'Fluid-Applied Air & Water Barrier',
    manufacturer: 'Per spec',
    category: 'Barrier Materials',
    spec_sections: ['07 27 00', '07 27 26'],
    notes: 'Spray or roller-applied air/water resistive barrier',
    standards: ['ASTM E2357', 'ASTM E331', 'ASTM E283'],
  },

  // ── Joint Sealants ──
  {
    division: 'Joint Sealants',
    keywords: ['sealant', 'caulk', 'silicone', 'urethane sealant', 'joint seal'],
    product: 'Joint Sealant System',
    manufacturer: 'Per spec (Pecora, Tremco, Sika, Dow)',
    category: 'Sealant Materials',
    spec_sections: ['07 92 00', '07 92 13'],
    notes: 'Silicone, urethane, or hybrid sealant per spec with backer rod and primer',
    standards: ['ASTM C920', 'ASTM C1193', 'ASTM C1521'],
  },

  // ── Waterproofing ──
  {
    division: 'Waterproofing',
    keywords: ['waterproofing', 'below grade', 'foundation', 'membrane'],
    product: 'Waterproofing Membrane System',
    manufacturer: 'Per spec (Carlisle, Henry, Tremco)',
    category: 'Waterproofing Materials',
    spec_sections: ['07 10 00', '07 11 00', '07 13 00'],
    notes: 'Sheet or fluid-applied waterproofing with drainage board',
    standards: ['ASTM D6153', 'ASTM C836', 'ASTM D4068'],
  },

  // ── Coatings ──
  {
    division: 'Coatings',
    keywords: ['coating', 'elastomeric', 'acrylic coating', 'paint', 'exterior coating'],
    product: 'Elastomeric / Acrylic Coating System',
    manufacturer: 'Per spec',
    category: 'Coating Materials',
    spec_sections: ['09 96 00', '09 96 23'],
    notes: 'Exterior elastomeric or acrylic wall coating system',
    standards: ['ASTM D6083', 'ASTM D2370', 'ASTM D412'],
  },
];

// ═══════════════════════════════════════════════════════════
// DIVISION → DEFAULT PRODUCT SET (what every job in that division gets)
// ═══════════════════════════════════════════════════════════

const DIVISION_DEFAULTS = {
  'EIFS/Stucco': [
    'Masterwall Rollershield SM',
    'Masterwall Grid Tape',
    'EPS Insulation Board',
    'Masterwall MBB Basecoat',
    'Standard Fiberglass Mesh (48"x150\')',
    'Primecoat',
    'Superior Finish',
  ],
  'Unit Masonry': [
    'Face Brick Veneer',
    'Mortar Mix (Type S)',
    'Reinforcing Steel (#4 & #5 Rebar)',
    'Veneer Anchors / Wall Ties',
    'Permaflashing',
  ],
  'Siding & Trim': [
    'LP SmartSide Panels & Trim',
    'Azek PVC Trim Board',
  ],
  'Stone': [
    'Natural Stone Veneer',
  ],
};


// ═══════════════════════════════════════════════════════════
// CATALOG FUNCTIONS
// ═══════════════════════════════════════════════════════════

/**
 * Get all catalog products for a given division.
 */
function getCatalogForDivision(division) {
  if (!division) return BASE_GUIDELINES;
  return BASE_GUIDELINES.filter(g =>
    g.division.toLowerCase() === division.toLowerCase() ||
    g.division.toLowerCase().includes(division.toLowerCase()) ||
    division.toLowerCase().includes(g.division.toLowerCase())
  );
}

/**
 * Match keywords from spec/scope text against catalog.
 * Returns matched products sorted by relevance (most keyword hits first).
 */
function matchProductsFromText(text, division) {
  if (!text) return [];
  const lower = text.toLowerCase();
  const candidates = division ? getCatalogForDivision(division) : BASE_GUIDELINES;

  const scored = candidates.map(g => {
    let score = 0;
    for (const kw of g.keywords) {
      if (lower.includes(kw)) score += kw.split(' ').length; // longer phrases = higher score
    }
    return { ...g, score };
  }).filter(g => g.score > 0);

  // De-duplicate by product name, keep highest score
  const seen = new Map();
  for (const item of scored) {
    const existing = seen.get(item.product);
    if (!existing || item.score > existing.score) {
      seen.set(item.product, item);
    }
  }

  return Array.from(seen.values()).sort((a, b) => b.score - a.score);
}

/**
 * Get default product set for a division.
 */
function getDefaultProducts(division) {
  if (!division) return [];
  const key = Object.keys(DIVISION_DEFAULTS).find(k =>
    k.toLowerCase() === division.toLowerCase() ||
    k.toLowerCase().includes(division.toLowerCase()) ||
    division.toLowerCase().includes(k.toLowerCase())
  );
  if (!key) return [];

  const names = DIVISION_DEFAULTS[key];
  return names.map(name => BASE_GUIDELINES.find(g => g.product === name)).filter(Boolean);
}

/**
 * Build a smart product recommendation for a job.
 * Combines: division defaults + worksheet material matches + scope/spec text matches.
 *
 * @param {Object} opts
 * @param {string} opts.division - Job division
 * @param {string} [opts.scopeNotes] - Genesis scope notes
 * @param {string} [opts.specText] - Spec section text or keywords
 * @param {Array}  [opts.worksheetItems] - job_worksheet_items rows
 * @returns {Object} { recommended: [...products], fromWorksheet: [...matched], fromSpec: [...matched] }
 */
function buildRecommendation({ division, scopeNotes, specText, worksheetItems }) {
  // Start with division defaults
  const defaults = getDefaultProducts(division);

  // Match from spec/scope text
  const combinedText = [scopeNotes || '', specText || ''].join(' ');
  const specMatches = matchProductsFromText(combinedText, division);

  // Match from worksheet item descriptions
  const wsMatches = [];
  if (worksheetItems && worksheetItems.length > 0) {
    const wsText = worksheetItems.map(w => w.description || '').join(' ');
    const matches = matchProductsFromText(wsText, division);
    wsMatches.push(...matches);
  }

  // Merge: defaults first, then spec matches, then worksheet matches (de-duped)
  const seen = new Set();
  const recommended = [];

  for (const list of [defaults, specMatches, wsMatches]) {
    for (const item of list) {
      if (!seen.has(item.product)) {
        seen.add(item.product);
        recommended.push(item);
      }
    }
  }

  return {
    recommended,
    fromDefaults: defaults.map(d => d.product),
    fromSpec: specMatches.map(m => m.product),
    fromWorksheet: wsMatches.map(m => m.product),
  };
}

/**
 * Format catalog products for the AI prompt — gives Claude real product data
 * instead of hallucinating manufacturers.
 */
function formatCatalogForPrompt(products) {
  if (!products || products.length === 0) return '';

  let text = '\n\nJRE PRODUCT CATALOG — Use these EXACT products and manufacturers:\n';
  for (const p of products) {
    text += `\n• ${p.product} — Manufacturer: ${p.manufacturer}`;
    if (p.category) text += ` — Category: ${p.category}`;
    if (p.standards && p.standards.length > 0) text += `\n  Standards: ${p.standards.join(', ')}`;
    if (p.notes) text += `\n  Notes: ${p.notes}`;
    if (p.spec_sections && p.spec_sections.length > 0) text += `\n  Spec Sections: ${p.spec_sections.join(', ')}`;
  }
  text += '\n\nIMPORTANT: Use the products listed above as the primary materials in the submittal. Do NOT substitute with generic products or guess manufacturers.';
  return text;
}

/**
 * Format worksheet items for the AI prompt — gives Claude the actual budget/material list.
 */
function formatWorksheetForPrompt(worksheetItems) {
  if (!worksheetItems || worksheetItems.length === 0) return '';

  const materialItems = worksheetItems.filter(w => w.expense_type === 'Material' || w.tab === 'MAT');
  if (materialItems.length === 0) return '';

  let text = '\n\nJOB MATERIAL LIST (from pricing worksheet / budget):';
  for (const item of materialItems) {
    text += `\n• ${item.description}`;
    if (item.qty && item.unit) text += ` — Qty: ${item.qty} ${item.unit}`;
    if (item.unit_cost) text += ` @ $${item.unit_cost}/${item.unit || 'EA'}`;
    if (item.plexxis_item_code) text += ` [${item.plexxis_item_code}]`;
  }
  text += '\n\nThese are the actual materials budgeted for this job. Reference them in the submittal.';
  return text;
}


module.exports = {
  BASE_GUIDELINES,
  DIVISION_DEFAULTS,
  getCatalogForDivision,
  matchProductsFromText,
  getDefaultProducts,
  buildRecommendation,
  formatCatalogForPrompt,
  formatWorksheetForPrompt,
};
