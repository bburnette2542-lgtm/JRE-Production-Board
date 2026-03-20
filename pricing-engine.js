// pricing engine — JRE Production Board
// Formulas sourced from:
//   EIFS:    /spreadsheets/JRE EIFS Pricing Module.xlsx    (v5.4)
//   Masonry: /spreadsheets/JRE Masonry Pricing Module.xlsx (v10)
//   Siding:  /spreadsheets/JRE Siding Pricing Module.xlsx  (v2.0)

/**
 * Input contract
 * @typedef {Object} PricingInput
 * @property {'eifs'|'masonry'|'siding'} division
 * @property {string} job_id
 * @property {Object} takeoff
 * @property {number} [takeoff.SF]         - square feet (net finish area)
 * @property {number} [takeoff.LF]         - linear feet (scaffold / trim)
 * @property {number} [takeoff.height]     - wall height (ft)
 * @property {string} [takeoff.brick_type] - e.g. 'Modular', 'Queen', 'Utility'
 * @property {number} [takeoff.openings]   - number of openings
 * @property {number} [takeoff.corners]    - corner count
 * @property {string} [takeoff.substrate]  - 'Commercial' or 'Residential'
 * @property {string} [takeoff.finish]     - finish type
 * @property {number} [takeoff.eps_thickness] - EPS board thickness (inches): 1,1.5,2,2.5,3,4,7
 * @property {number} [takeoff.caulk_lf]     - total caulking LF
 * @property {number} [takeoff.scaffold_lf]  - scaffold linear feet
 * @property {number} [takeoff.equipment_months] - equipment rental months
 */

/**
 * Output contract — one Plexxis budget line
 * @typedef {Object} PlexxisBudgetLine
 * @property {string} description       - line item description
 * @property {string} cost_code         - Plexxis cost code
 * @property {string} tab               - Plexxis tab grouping (MAT, LAB, EQP, SUB)
 * @property {string} expense_type      - Material, Labor, Equipment, Sub
 * @property {number} quantity
 * @property {number} unit_cost
 * @property {string} uom              - unit of measure (SF, LF, EA, HR, etc.)
 * @property {string} plexxis_item_code
 */

/**
 * Format calc results into Plexxis budget lines.
 * @param {Object[]} rawLines - raw line items from a division calc
 * @returns {PlexxisBudgetLine[]}
 */
function formatForPlexxis(rawLines) {
  return rawLines.map(function (line) {
    return {
      description:       line.description       || '',
      cost_code:         line.cost_code         || '',
      tab:               line.tab               || '',
      expense_type:      line.expense_type      || '',
      quantity:          round2(Number(line.quantity)   || 0),
      unit_cost:         round2(Number(line.unit_cost)  || 0),
      uom:               line.uom              || '',
      plexxis_item_code: line.plexxis_item_code || '',
    };
  });
}

function round2(n) { return Math.round(n * 100) / 100; }

// ---------------------------------------------------------------------------
//  EIFS CALC
//  Source: JRE EIFS Pricing Module.xlsx — Material Calc + Pricing Summary
//  Defaults from Project Info sheet:
//    Labor rate   $4.75/SF (EIFS) | $4.00/SF (DEFS)
//    Labor burden 5%      | Sales tax 6%     | EPS waste 20%
//    Complexity   1.0     | Freight  $950 lump
//    Scaffold rates: 6ft=$8, 12=$10, 18=$11, 24=$12, 30=$38, 36=$48,
//                    42=$60, 48=$72, 54=$85, 60=$100, 66=$115
// ---------------------------------------------------------------------------

var EIFS_DEFAULTS = {
  laborRate: 4.75,        // Project Info C24 — $/SF
  laborBurden: 0.05,      // Project Info C26
  salesTax: 0.06,         // Project Info C27
  epsWaste: 0.20,         // Project Info C30
  complexity: 1.0,        // Project Info C31
  freight: 950,           // Project Info C47
};

// EPS coverage lookup — { thickness: sf_per_bag }
// Source: Takeoff Input E16 VLOOKUP array
var EPS_COVERAGE = { 1: 144, 1.5: 96, 2: 72, 2.5: 56, 3: 48, 4: 32, 7: 16 };

// Scaffold rate lookup — { height_ft: $/LF }
// Source: Project Info B33:C43
var SCAFFOLD_RATES = { 6: 8, 12: 10, 18: 11, 24: 12, 30: 38, 36: 48, 42: 60, 48: 72, 54: 85, 60: 100, 66: 115 };

function getScaffoldRate(heightFt) {
  var heights = Object.keys(SCAFFOLD_RATES).map(Number).sort(function (a, b) { return a - b; });
  var best = heights[0];
  for (var i = 0; i < heights.length; i++) {
    if (heights[i] <= heightFt) best = heights[i];
  }
  return SCAFFOLD_RATES[best];
}

/**
 * calculateEIFS — produces MAT, LAB, EQP lines from EIFS takeoff.
 *
 * Source cells documented inline — all from Material Calc sheet unless noted.
 *
 * @param {Object} takeoff
 * @returns {Object[]} raw line items
 */
function calculateEIFS(takeoff) {
  var sf      = Number(takeoff.SF) || 0;       // net finish SF (Takeoff Input C72)
  var height  = Number(takeoff.height) || 18;
  var system  = (takeoff.substrate || 'Commercial').toLowerCase() === 'residential'
                ? 'Residential' : 'Commercial';
  var epsThk  = Number(takeoff.eps_thickness) || 2;
  var caulkLF = Number(takeoff.caulk_lf) || 0;
  var scaffLF = Number(takeoff.scaffold_lf) || Number(takeoff.LF) || 0;

  var tax  = EIFS_DEFAULTS.salesTax;
  var lines = [];

  // --- MATERIAL LINES (MAT) ---

  // 1. WRB — Material Calc rows 6-8
  if (system === 'Commercial') {
    // Fluid WRB: ROUNDUP(net SF ÷ 300) buckets × $130   (Cell C7, E7)
    var wrbBkts = Math.ceil(sf / 300);
    lines.push({
      description: 'Fluid Applied WRB (Rollershield SM)',
      cost_code: '04.20.02', tab: 'MAT', expense_type: 'Material',
      quantity: wrbBkts, unit_cost: round2(130 * (1 + tax)), uom: 'EA',
      plexxis_item_code: 'EIFS FLUID WRB'
    });
    // Grid Tape: ROUNDUP(net SF × 0.75 ÷ 300) rolls × $24.60   (Cell C8, E8)
    var gridRolls = Math.ceil(sf * 0.75 / 300);
    if (gridRolls > 0) {
      lines.push({
        description: 'WRB Grid Tape (Masterwall)',
        cost_code: '04.20.02', tab: 'MAT', expense_type: 'Material',
        quantity: gridRolls, unit_cost: round2(24.60 * (1 + tax)), uom: 'EA',
        plexxis_item_code: 'EIFS GRID TAPE'
      });
    }
  } else {
    // Residential felt: ROUNDUP(gross SF ÷ 400) rolls × $25   (Cell C6, E6)
    // Use net SF as proxy for gross (conservative)
    var feltRolls = Math.ceil(sf / 400);
    lines.push({
      description: 'WRB Felt (Jumbo Tex)',
      cost_code: '04.20.02', tab: 'MAT', expense_type: 'Material',
      quantity: feltRolls, unit_cost: round2(25 * (1 + tax)), uom: 'EA',
      plexxis_item_code: 'EIFS WRB FELT'
    });
    // Fasteners (Res only): ROUNDUP(net SF ÷ 1000) + 1 boxes × $250   (Cell C10, E10)
    var fastBoxes = Math.ceil(sf / 1000) + 1;
    lines.push({
      description: 'Mechanical Fasteners',
      cost_code: '04.20.02', tab: 'MAT', expense_type: 'Material',
      quantity: fastBoxes, unit_cost: round2(250 * (1 + tax)), uom: 'EA',
      plexxis_item_code: 'EIFS FASTENERS'
    });
  }

  // 2. Basecoat (MBB) — Cell C18
  // Commercial: ROUNDUP(net SF ÷ 55) bags
  // Residential: ROUNDUP(net SF ÷ 75) + 2 bags
  var basecoatBags = system === 'Commercial'
    ? Math.ceil(sf / 55)
    : Math.ceil(sf / 75) + 2;
  lines.push({
    description: 'Basecoat (Masterwall MBB)',
    cost_code: '04.20.02', tab: 'MAT', expense_type: 'Material',
    quantity: basecoatBags, unit_cost: round2(31 * (1 + tax)), uom: 'EA',
    plexxis_item_code: 'EIFS BASECOAT'
  });

  // 3. Standard Mesh — ROUNDUP(net SF ÷ 500) rolls × $133   (Cell C26, E26)
  var stdMeshRolls = Math.ceil(sf / 500);
  lines.push({
    description: 'Standard Mesh 48"x150\'',
    cost_code: '04.20.02', tab: 'MAT', expense_type: 'Material',
    quantity: stdMeshRolls, unit_cost: round2(133 * (1 + tax)), uom: 'EA',
    plexxis_item_code: 'EIFS STD MESH'
  });

  // 4. Detail Mesh — estimate from caulk LF ÷ 500   (Cell C24)
  // Source: (CaulkTB×2 + Open + Vert + Trim + FJ) ÷ 500
  // Simplified: use caulk_lf as proxy
  if (caulkLF > 0) {
    var detMeshRolls = Math.ceil(caulkLF / 500);
    lines.push({
      description: 'Detail Mesh Roll',
      cost_code: '04.20.02', tab: 'MAT', expense_type: 'Material',
      quantity: detMeshRolls, unit_cost: round2(133 * (1 + tax)), uom: 'EA',
      plexxis_item_code: 'EIFS DETAIL MESH'
    });
  }

  // 5. Primer — ROUNDUP(net SF ÷ 800) pails × $133   (Cell C35, E35)
  var primerPails = Math.ceil(sf / 800);
  lines.push({
    description: 'Primer (Primecoat)',
    cost_code: '04.20.02', tab: 'MAT', expense_type: 'Material',
    quantity: primerPails, unit_cost: round2(133 * (1 + tax)), uom: 'EA',
    plexxis_item_code: 'EIFS PRIMER'
  });

  // 6. Finish Coat — ROUNDUP(net SF ÷ 115) + 1 pails × $57   (Cell C37, E37)
  var finishPails = Math.ceil(sf / 115) + 1;
  lines.push({
    description: 'Finish Coat (Superior Finish)',
    cost_code: '04.20.02', tab: 'MAT', expense_type: 'Material',
    quantity: finishPails, unit_cost: round2(57 * (1 + tax)), uom: 'EA',
    plexxis_item_code: 'EIFS FINISH COAT'
  });

  // 7. EPS Insulation Board — ROUNDUP(SF × (1 + waste) ÷ coverage) bags   (Cells C39-C45)
  var epsCov = EPS_COVERAGE[epsThk] || 72;
  var epsPrice = epsThk <= 3 ? 40 : 50;  // $40 for ≤3", $50 for 4" and 7" (E39-E45)
  var epsBags = Math.ceil(sf * (1 + EIFS_DEFAULTS.epsWaste) / epsCov);
  lines.push({
    description: 'EPS Insulation Board ' + epsThk + '"',
    cost_code: '04.20.02', tab: 'MAT', expense_type: 'Material',
    quantity: epsBags, unit_cost: round2(epsPrice * (1 + tax)), uom: 'EA',
    plexxis_item_code: 'EIFS EPS BOARD ' + epsThk + 'IN'
  });

  // 8. Drip Edge Bead — CEILING(caulk_lf × 1.1, 10) LF × $3   (Cell C12, E12)
  if (caulkLF > 0) {
    var debLF = Math.ceil(caulkLF * 1.1 / 10) * 10;
    lines.push({
      description: 'Drip Edge Bead (DEBD)',
      cost_code: '04.20.02', tab: 'MAT', expense_type: 'Material',
      quantity: debLF, unit_cost: round2(3 * (1 + tax)), uom: 'LF',
      plexxis_item_code: 'EIFS DRIP EDGE'
    });
  }

  // 9. Freight — lump sum $950   (Project Info C47)
  lines.push({
    description: 'Freight (lump sum)',
    cost_code: '04.20.02', tab: 'MAT', expense_type: 'Material',
    quantity: 1, unit_cost: EIFS_DEFAULTS.freight, uom: 'LS',
    plexxis_item_code: 'EIFS FREIGHT'
  });

  // --- LABOR LINE (LAB) ---
  // Pricing Summary C7: Net EIFS SF × Labor Rate × Complexity
  // Plus 5% burden (Pricing Summary C9)
  var laborCost = sf * EIFS_DEFAULTS.laborRate * EIFS_DEFAULTS.complexity;
  var laborBurden = laborCost * EIFS_DEFAULTS.laborBurden;
  var totalLaborPerSF = round2((laborCost + laborBurden) / (sf || 1));
  lines.push({
    description: 'EIFS Installation Labor (incl. 5% burden)',
    cost_code: '04.20.01', tab: 'LAB', expense_type: 'Labor',
    quantity: sf, unit_cost: totalLaborPerSF, uom: 'SF',
    plexxis_item_code: 'EIFS INSTALL LABOR'
  });

  // --- EQUIPMENT LINE (EQP) ---
  // Scaffolding: LF × rate from height lookup   (Takeoff Input F47)
  if (scaffLF > 0) {
    var scaffRate = getScaffoldRate(height);
    lines.push({
      description: 'Scaffold ' + height + ' ft',
      cost_code: '04.20.00', tab: 'EQP', expense_type: 'Equipment',
      quantity: scaffLF, unit_cost: scaffRate, uom: 'LF',
      plexxis_item_code: 'EIFS SCAFFOLD'
    });
  }

  return lines;
}

/**
 * Main entry point.
 * @param {PricingInput} input
 * @returns {PlexxisBudgetLine[]}
 */
function calculateEstimate(input) {
  var division = input.division;
  var takeoff  = input.takeoff || {};
  var rawLines = [];

  if (division === 'eifs') {
    rawLines = calculateEIFS(takeoff);
  }
  // masonry and siding modules — next commits

  return formatForPlexxis(rawLines);
}

module.exports = { calculateEstimate, formatForPlexxis, calculateEIFS };
