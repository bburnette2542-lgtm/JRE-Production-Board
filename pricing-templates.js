// ═══════════════════════════════════════════════════════════
// JRE PRICING TEMPLATES — Standard templates per division
// ═══════════════════════════════════════════════════════════
//
// Each template provides:
//   - Division-specific cost codes from DIVISION_COST_CODE_MAP
//   - Standard line items (materials, equipment, labor)
//   - Default markup rates and typical quantities
//   - Plexxis tab mapping (MAT, SUB, Other Costs)
//
// PMs can: start from a template and customize, or build from scratch.

const DIVISION_COST_CODE_MAP = {
  'Unit Masonry':         { base: '04.20', material: '04.20.02', equipment: '04.20.00', labor: '04.20.01', sub: '04.20.04' },
  'EIFS/Stucco':          { base: '07.20', material: '07.20.02', equipment: '07.20.00', sub: '07.20.04', freight: '07.20.02', secondary: '09.24' },
  'Stucco':               { base: '09.24', material: '09.24.02', equipment: '09.24.00', sub: '09.24.04' },
  'Siding & Trim':        { base: '07.46', material: '07.46.02', equipment: '07.46.00', sub: '07.46.04' },
  'Knightwall':           { base: '07.46', material: '07.46.02', equipment: '07.46.00', sub: '07.46.04' },
  'Panels':               { base: '07.46', material: '07.46.02', equipment: '07.46.00', sub: '07.46.04' },
  'Stone':                { base: '04.72', material: '04.72.02', equipment: '04.72.00', sub: '04.72.04' },
  'Air & Water Barrier':  { base: '07.27', material: '07.27.02', equipment: '07.27.00', sub: '07.27.04' },
  'Joint Sealants':       { base: '07.92', material: '07.92.02', equipment: '07.92.00', sub: '07.92.04' },
  'Waterproofing':        { base: '07.10', material: '07.10.02', equipment: '07.10.00', sub: '07.10.04' },
  'Coatings':             { base: '09.96', material: '09.96.02', equipment: '09.96.00', sub: '09.96.04' },
  'Residential Repairs':  { base: '17.00', material: '17.00.02', equipment: '17.00.00', labor: '17.00.01', sub: '17.00.04' },
  'Commercial Repairs':   { base: '18.00', material: '18.00.02', equipment: '18.00.00', labor: '18.00.01', sub: '18.00.04' },
};

// Only these divisions have JRE in-house labor (.01). All others are sub-only (.04).
const DIVISIONS_WITH_JRE_LABOR = ['Unit Masonry', 'Residential Repairs', 'Commercial Repairs'];

/**
 * Check if a division supports JRE in-house labor (.01 cost codes).
 * All other divisions only have subcontractor labor (.04).
 */
function hasJRELabor(division) {
  if (!division) return false;
  return DIVISIONS_WITH_JRE_LABOR.some(d =>
    d.toLowerCase() === division.toLowerCase() ||
    d.toLowerCase().includes(division.toLowerCase()) ||
    division.toLowerCase().includes(d.toLowerCase())
  );
}

/**
 * Map expense type to the correct Plexxis tab.
 * Equipment → 'Other Costs', Material → 'MAT', Labor → 'LAB', Sub-Contract → 'SUB'
 */
function toTab(expenseType) {
  switch (expenseType) {
    case 'Equipment':    return 'Other Costs';
    case 'Material':     return 'MAT';
    case 'Labor':        return 'LAB';
    case 'Sub-Contract': return 'SUB';
    default:             return 'MAT';
  }
}

// Default cost split ratios (% of contract value)
const DEFAULT_SPLITS = {
  material: 0.44,
  equipment: 0.05,
  labor: 0.32,
};

// ═══════════════════════════════════════════════════════════
// TEMPLATE DEFINITIONS
// ═══════════════════════════════════════════════════════════

const TEMPLATES = {

  'Siding & Trim': {
    name: 'Siding & Trim',
    description: 'LP SmartSide, fiber cement, vinyl siding and trim packages',
    categories: [
      {
        name: 'Panels',
        items: [
          { description: 'LP SmartSide Panel 4x8', unit: 'SQFT', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'LP SmartSide Panel 4x9', unit: 'SQFT', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'LP SmartSide Panel 4x10', unit: 'SQFT', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'HardiePlank Lap Siding', unit: 'SQFT', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
        ],
      },
      {
        name: 'Trim',
        items: [
          { description: 'LP SmartSide Trim 1x4', unit: 'LF', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'LP SmartSide Trim 1x6', unit: 'LF', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'LP SmartSide Trim 1x8', unit: 'LF', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'LP SmartSide Trim 1x12', unit: 'LF', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Azek PVC Trim Board', unit: 'LF', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
        ],
      },
      {
        name: 'Accessories',
        items: [
          { description: 'Fasteners (nails/screws)', unit: 'EA', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Caulk / Sealant', unit: 'EA', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Flashing - Z/L/J Channel', unit: 'LF', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Starter Strip', unit: 'LF', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'House Wrap / WRB', unit: 'SQFT', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
        ],
      },
      {
        name: 'Freight',
        items: [
          { description: 'Freight / Delivery', unit: 'LS', defaultQty: 1, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
        ],
      },
      {
        name: 'Equipment',
        items: [
          { description: 'Scaffolding Rental', unit: 'MO', defaultQty: 0, defaultRate: 0, tab: 'Other Costs', expenseType: 'Equipment' },
          { description: 'Boom Lift Rental', unit: 'MO', defaultQty: 0, defaultRate: 0, tab: 'Other Costs', expenseType: 'Equipment' },
          { description: 'Consumables (blades, bits)', unit: 'LS', defaultQty: 1, defaultRate: 0, tab: 'Other Costs', expenseType: 'Equipment' },
        ],
      },
      {
        name: 'Subcontract',
        items: [
          { description: 'Sub Labor (by the piece)', unit: 'SQFT', defaultQty: 0, defaultRate: 0, tab: 'SUB', expenseType: 'Sub-Contract' },
        ],
      },
    ],
  },

  'EIFS/Stucco': {
    name: 'EIFS/Stucco',
    description: 'Exterior Insulation Finish System and traditional stucco',
    categories: [
      {
        name: 'EIFS Materials',
        items: [
          { description: 'EPS Insulation Board', unit: 'SQFT', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Base Coat Adhesive', unit: 'BAG', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Fiberglass Mesh', unit: 'SQFT', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Finish Coat', unit: 'PAIL', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Primer', unit: 'GAL', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
        ],
      },
      {
        name: 'Stucco Materials',
        items: [
          { description: 'Portland Cement', unit: 'BAG', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Sand / Aggregate', unit: 'TON', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Metal Lath', unit: 'SQFT', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Control Joints', unit: 'LF', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Weep Screed', unit: 'LF', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
        ],
      },
      {
        name: 'Accessories',
        items: [
          { description: 'Corner Bead / J-Bead', unit: 'LF', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Expansion Joints', unit: 'LF', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Sealant / Caulk', unit: 'EA', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Fasteners', unit: 'EA', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
        ],
      },
      {
        name: 'Freight',
        items: [
          { description: 'Freight / Delivery', unit: 'LS', defaultQty: 1, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
        ],
      },
      {
        name: 'Equipment',
        items: [
          { description: 'Scaffolding Rental', unit: 'MO', defaultQty: 0, defaultRate: 0, tab: 'Other Costs', expenseType: 'Equipment' },
          { description: 'Boom Lift Rental', unit: 'MO', defaultQty: 0, defaultRate: 0, tab: 'Other Costs', expenseType: 'Equipment' },
          { description: 'Mixer Rental', unit: 'MO', defaultQty: 0, defaultRate: 0, tab: 'Other Costs', expenseType: 'Equipment' },
          { description: 'Consumables', unit: 'LS', defaultQty: 1, defaultRate: 0, tab: 'Other Costs', expenseType: 'Equipment' },
        ],
      },
      {
        name: 'Subcontract',
        items: [
          { description: 'Sub Labor (by the piece)', unit: 'SQFT', defaultQty: 0, defaultRate: 0, tab: 'SUB', expenseType: 'Sub-Contract' },
        ],
      },
    ],
  },

  'Unit Masonry': {
    name: 'Unit Masonry',
    description: 'CMU block, brick veneer, and masonry construction',
    categories: [
      {
        name: 'Masonry Units',
        items: [
          { description: 'CMU Block 8x8x16', unit: 'EA', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'CMU Block 12x8x16', unit: 'EA', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Brick Veneer', unit: 'EA', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Split Face Block', unit: 'EA', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
        ],
      },
      {
        name: 'Mortar & Grout',
        items: [
          { description: 'Mortar Mix (Type S)', unit: 'BAG', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Grout', unit: 'CY', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Sand', unit: 'TON', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
        ],
      },
      {
        name: 'Reinforcement',
        items: [
          { description: 'Rebar #4', unit: 'LF', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Rebar #5', unit: 'LF', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Wire Ties', unit: 'EA', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Horizontal Joint Reinforcement', unit: 'LF', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Masonry Anchors', unit: 'EA', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
        ],
      },
      {
        name: 'Accessories',
        items: [
          { description: 'Flashing', unit: 'LF', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Lintels', unit: 'LF', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Wall Ties', unit: 'EA', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Weep Holes / Vents', unit: 'EA', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
        ],
      },
      {
        name: 'Freight',
        items: [
          { description: 'Freight / Delivery', unit: 'LS', defaultQty: 1, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
        ],
      },
      {
        name: 'Equipment',
        items: [
          { description: 'Scaffolding Rental', unit: 'MO', defaultQty: 0, defaultRate: 0, tab: 'Other Costs', expenseType: 'Equipment' },
          { description: 'Forklift Rental', unit: 'MO', defaultQty: 0, defaultRate: 0, tab: 'Other Costs', expenseType: 'Equipment' },
          { description: 'Mortar Mixer', unit: 'MO', defaultQty: 0, defaultRate: 0, tab: 'Other Costs', expenseType: 'Equipment' },
          { description: 'Consumables', unit: 'LS', defaultQty: 1, defaultRate: 0, tab: 'Other Costs', expenseType: 'Equipment' },
        ],
      },
      {
        name: 'Subcontract',
        items: [
          { description: 'Sub Labor (by the piece)', unit: 'SQFT', defaultQty: 0, defaultRate: 0, tab: 'SUB', expenseType: 'Sub-Contract' },
        ],
      },
    ],
  },

  'Stone': {
    name: 'Stone',
    description: 'Natural and manufactured stone veneer installation',
    categories: [
      {
        name: 'Stone Material',
        items: [
          { description: 'Natural Stone Veneer', unit: 'SQFT', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Manufactured Stone Veneer', unit: 'SQFT', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Stone Corners', unit: 'LF', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Stone Sills / Caps', unit: 'LF', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
        ],
      },
      {
        name: 'Mortar & Adhesive',
        items: [
          { description: 'Thin-Set Mortar', unit: 'BAG', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Type S Mortar', unit: 'BAG', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Grout', unit: 'BAG', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
        ],
      },
      {
        name: 'Substrate & Accessories',
        items: [
          { description: 'Metal Lath / Scratch Coat', unit: 'SQFT', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'WRB / Weather Barrier', unit: 'SQFT', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Weep Screed', unit: 'LF', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Stone Sealer', unit: 'GAL', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
        ],
      },
      {
        name: 'Freight',
        items: [
          { description: 'Freight / Delivery', unit: 'LS', defaultQty: 1, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
        ],
      },
      {
        name: 'Equipment',
        items: [
          { description: 'Scaffolding Rental', unit: 'MO', defaultQty: 0, defaultRate: 0, tab: 'Other Costs', expenseType: 'Equipment' },
          { description: 'Saw / Wet Saw Rental', unit: 'MO', defaultQty: 0, defaultRate: 0, tab: 'Other Costs', expenseType: 'Equipment' },
          { description: 'Consumables', unit: 'LS', defaultQty: 1, defaultRate: 0, tab: 'Other Costs', expenseType: 'Equipment' },
        ],
      },
      {
        name: 'Subcontract',
        items: [
          { description: 'Sub Labor (by the piece)', unit: 'SQFT', defaultQty: 0, defaultRate: 0, tab: 'SUB', expenseType: 'Sub-Contract' },
        ],
      },
    ],
  },

  'Air & Water Barrier': {
    name: 'Air & Water Barrier',
    description: 'Fluid-applied and sheet air/water barrier systems',
    categories: [
      {
        name: 'Barrier Materials',
        items: [
          { description: 'Fluid-Applied Air Barrier', unit: 'SQFT', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Sheet Membrane', unit: 'SQFT', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Primer / Adhesive', unit: 'GAL', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Detail Membrane / Flashing', unit: 'LF', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
        ],
      },
      {
        name: 'Accessories',
        items: [
          { description: 'Transition Strips', unit: 'LF', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Termination Bars', unit: 'LF', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Sealant / Mastic', unit: 'EA', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Fasteners', unit: 'EA', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
        ],
      },
      {
        name: 'Freight',
        items: [
          { description: 'Freight / Delivery', unit: 'LS', defaultQty: 1, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
        ],
      },
      {
        name: 'Equipment',
        items: [
          { description: 'Sprayer / Pump Rental', unit: 'MO', defaultQty: 0, defaultRate: 0, tab: 'Other Costs', expenseType: 'Equipment' },
          { description: 'Boom Lift Rental', unit: 'MO', defaultQty: 0, defaultRate: 0, tab: 'Other Costs', expenseType: 'Equipment' },
          { description: 'Consumables', unit: 'LS', defaultQty: 1, defaultRate: 0, tab: 'Other Costs', expenseType: 'Equipment' },
        ],
      },
      {
        name: 'Subcontract',
        items: [
          { description: 'Sub Labor (by the piece)', unit: 'SQFT', defaultQty: 0, defaultRate: 0, tab: 'SUB', expenseType: 'Sub-Contract' },
        ],
      },
    ],
  },

  'Joint Sealants': {
    name: 'Joint Sealants',
    description: 'Caulking, joint sealants, and weatherproofing',
    categories: [
      {
        name: 'Sealant Materials',
        items: [
          { description: 'Silicone Sealant', unit: 'EA', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Urethane Sealant', unit: 'EA', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Hybrid Sealant', unit: 'EA', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Backer Rod', unit: 'LF', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Primer', unit: 'QT', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Bond Breaker Tape', unit: 'RL', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
        ],
      },
      {
        name: 'Freight',
        items: [
          { description: 'Freight / Delivery', unit: 'LS', defaultQty: 1, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
        ],
      },
      {
        name: 'Equipment',
        items: [
          { description: 'Boom Lift Rental', unit: 'MO', defaultQty: 0, defaultRate: 0, tab: 'Other Costs', expenseType: 'Equipment' },
          { description: 'Swing Stage Rental', unit: 'MO', defaultQty: 0, defaultRate: 0, tab: 'Other Costs', expenseType: 'Equipment' },
          { description: 'Consumables (guns, tips)', unit: 'LS', defaultQty: 1, defaultRate: 0, tab: 'Other Costs', expenseType: 'Equipment' },
        ],
      },
      {
        name: 'Subcontract',
        items: [
          { description: 'Sub Labor (by the piece)', unit: 'SQFT', defaultQty: 0, defaultRate: 0, tab: 'SUB', expenseType: 'Sub-Contract' },
        ],
      },
    ],
  },

  'Waterproofing': {
    name: 'Waterproofing',
    description: 'Below-grade and above-grade waterproofing systems',
    categories: [
      {
        name: 'Waterproofing Materials',
        items: [
          { description: 'Sheet Waterproofing Membrane', unit: 'SQFT', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Fluid-Applied Waterproofing', unit: 'SQFT', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Drainage Board', unit: 'SQFT', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Primer', unit: 'GAL', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Detail Membrane / Flashing', unit: 'LF', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
        ],
      },
      {
        name: 'Accessories',
        items: [
          { description: 'Termination Bars', unit: 'LF', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Sealant / Mastic', unit: 'EA', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Protection Board', unit: 'SQFT', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
        ],
      },
      {
        name: 'Freight',
        items: [
          { description: 'Freight / Delivery', unit: 'LS', defaultQty: 1, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
        ],
      },
      {
        name: 'Equipment',
        items: [
          { description: 'Sprayer / Pump Rental', unit: 'MO', defaultQty: 0, defaultRate: 0, tab: 'Other Costs', expenseType: 'Equipment' },
          { description: 'Consumables', unit: 'LS', defaultQty: 1, defaultRate: 0, tab: 'Other Costs', expenseType: 'Equipment' },
        ],
      },
      {
        name: 'Subcontract',
        items: [
          { description: 'Sub Labor (by the piece)', unit: 'SQFT', defaultQty: 0, defaultRate: 0, tab: 'SUB', expenseType: 'Sub-Contract' },
        ],
      },
    ],
  },

  'Coatings': {
    name: 'Coatings',
    description: 'Elastomeric, acrylic, and specialty coating systems',
    categories: [
      {
        name: 'Coating Materials',
        items: [
          { description: 'Elastomeric Coating', unit: 'GAL', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Acrylic Coating', unit: 'GAL', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Primer / Sealer', unit: 'GAL', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Patching Compound', unit: 'GAL', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Caulk / Sealant', unit: 'EA', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
        ],
      },
      {
        name: 'Accessories',
        items: [
          { description: 'Masking / Tape', unit: 'EA', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Drop Cloths / Protection', unit: 'EA', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Rollers / Brushes', unit: 'EA', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
        ],
      },
      {
        name: 'Freight',
        items: [
          { description: 'Freight / Delivery', unit: 'LS', defaultQty: 1, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
        ],
      },
      {
        name: 'Equipment',
        items: [
          { description: 'Boom Lift Rental', unit: 'MO', defaultQty: 0, defaultRate: 0, tab: 'Other Costs', expenseType: 'Equipment' },
          { description: 'Swing Stage Rental', unit: 'MO', defaultQty: 0, defaultRate: 0, tab: 'Other Costs', expenseType: 'Equipment' },
          { description: 'Sprayer / Pump Rental', unit: 'MO', defaultQty: 0, defaultRate: 0, tab: 'Other Costs', expenseType: 'Equipment' },
          { description: 'Consumables', unit: 'LS', defaultQty: 1, defaultRate: 0, tab: 'Other Costs', expenseType: 'Equipment' },
        ],
      },
      {
        name: 'Subcontract',
        items: [
          { description: 'Coatings Sub Labor', unit: 'SQFT', defaultQty: 0, defaultRate: 0, tab: 'SUB', expenseType: 'Sub-Contract' },
        ],
      },
    ],
  },

  'Residential Repairs': {
    name: 'Residential Repairs',
    description: 'T&M and fixed-price residential repair work — supports JRE crew + subcontractor labor',
    categories: [
      {
        name: 'Repair Materials',
        items: [
          { description: 'Patch Material', unit: 'EA', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Sealant / Caulk', unit: 'EA', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Flashing / Trim', unit: 'LF', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Misc Materials', unit: 'LS', defaultQty: 1, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
        ],
      },
      {
        name: 'Freight',
        items: [
          { description: 'Freight / Delivery', unit: 'LS', defaultQty: 1, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
        ],
      },
      {
        name: 'Equipment',
        items: [
          { description: 'Boom Lift Rental', unit: 'MO', defaultQty: 0, defaultRate: 0, tab: 'Other Costs', expenseType: 'Equipment' },
          { description: 'Consumables', unit: 'LS', defaultQty: 1, defaultRate: 0, tab: 'Other Costs', expenseType: 'Equipment' },
        ],
      },
      {
        name: 'JRE Labor',
        items: [
          { description: 'JRE Crew Labor', unit: 'HR', defaultQty: 0, defaultRate: 0, tab: 'LAB', expenseType: 'Labor' },
        ],
      },
      {
        name: 'Subcontract',
        items: [
          { description: 'Sub Labor', unit: 'HR', defaultQty: 0, defaultRate: 0, tab: 'SUB', expenseType: 'Sub-Contract' },
        ],
      },
    ],
  },

  'Commercial Repairs': {
    name: 'Commercial Repairs',
    description: 'T&M and fixed-price commercial repair work — supports JRE crew + subcontractor labor',
    categories: [
      {
        name: 'Repair Materials',
        items: [
          { description: 'Patch Material', unit: 'EA', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Sealant / Caulk', unit: 'EA', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Flashing / Trim', unit: 'LF', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Misc Materials', unit: 'LS', defaultQty: 1, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
        ],
      },
      {
        name: 'Freight',
        items: [
          { description: 'Freight / Delivery', unit: 'LS', defaultQty: 1, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
        ],
      },
      {
        name: 'Equipment',
        items: [
          { description: 'Boom Lift Rental', unit: 'MO', defaultQty: 0, defaultRate: 0, tab: 'Other Costs', expenseType: 'Equipment' },
          { description: 'Scaffolding Rental', unit: 'MO', defaultQty: 0, defaultRate: 0, tab: 'Other Costs', expenseType: 'Equipment' },
          { description: 'Consumables', unit: 'LS', defaultQty: 1, defaultRate: 0, tab: 'Other Costs', expenseType: 'Equipment' },
        ],
      },
      {
        name: 'JRE Labor',
        items: [
          { description: 'JRE Crew Labor', unit: 'HR', defaultQty: 0, defaultRate: 0, tab: 'LAB', expenseType: 'Labor' },
        ],
      },
      {
        name: 'Subcontract',
        items: [
          { description: 'Sub Labor', unit: 'HR', defaultQty: 0, defaultRate: 0, tab: 'SUB', expenseType: 'Sub-Contract' },
        ],
      },
    ],
  },

  'Knightwall': {
    name: 'Knightwall',
    description: 'Knightwall CI panel systems — HCI/CI girts, rails, coatings',
    categories: [
      {
        name: 'CI System',
        items: [
          { description: 'HCI-150 Horizontal Girt', unit: 'LF', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'CI-150 Vertical Girt', unit: 'LF', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: '.75" HCI Horizontal Girt', unit: 'LF', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'CI-75 Vertical Girt', unit: 'LF', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Vertical Panel Rail', unit: 'LF', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Vertical Reveal Rail', unit: 'LF', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Ankit HCR Coating', unit: 'EA', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
        ],
      },
      {
        name: 'Accessories',
        items: [
          { description: 'Outside Corner FC1', unit: 'EA', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Outside Corner FC2', unit: 'EA', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Shop Drawings', unit: 'LS', defaultQty: 1, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Crate', unit: 'EA', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
        ],
      },
      {
        name: 'Freight',
        items: [
          { description: 'Freight / Delivery', unit: 'LS', defaultQty: 1, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
        ],
      },
      {
        name: 'Equipment',
        items: [
          { description: 'Scaffolding Rental', unit: 'MO', defaultQty: 0, defaultRate: 0, tab: 'Other Costs', expenseType: 'Equipment' },
          { description: 'Aerial Man Lift', unit: 'MO', defaultQty: 0, defaultRate: 0, tab: 'Other Costs', expenseType: 'Equipment' },
        ],
      },
      {
        name: 'Subcontract',
        items: [
          { description: 'Knightwall Install (Sub)', unit: 'SF', defaultQty: 0, defaultRate: 0, tab: 'SUB', expenseType: 'Sub-Contract' },
        ],
      },
    ],
  },

  'Panels': {
    name: 'Panels',
    description: 'Architectural wall panels — Decoro, Tectiva, FC, AWP, CeraClad, FRP',
    categories: [
      {
        name: 'Panel Systems',
        items: [
          { description: 'Decoro Job Package', unit: 'LS', defaultQty: 1, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Tectiva Panel #1', unit: 'EA', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Tectiva Panel #2', unit: 'EA', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'Tectiva Panel #3', unit: 'EA', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'FC1 Arch Wall Panel', unit: 'EA', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'FC2 Arch Wall Panel', unit: 'EA', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'CeraClad Job Package', unit: 'LS', defaultQty: 1, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
          { description: 'FRP Cornice', unit: 'LF', defaultQty: 0, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
        ],
      },
      {
        name: 'Accessories',
        items: [
          { description: 'Shop Drawings', unit: 'LS', defaultQty: 1, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
        ],
      },
      {
        name: 'Freight',
        items: [
          { description: 'Freight / Delivery', unit: 'LS', defaultQty: 1, defaultRate: 0, tab: 'MAT', expenseType: 'Material' },
        ],
      },
      {
        name: 'Equipment',
        items: [
          { description: 'Scaffolding Rental', unit: 'MO', defaultQty: 0, defaultRate: 0, tab: 'Other Costs', expenseType: 'Equipment' },
          { description: 'Aerial Man Lift', unit: 'MO', defaultQty: 0, defaultRate: 0, tab: 'Other Costs', expenseType: 'Equipment' },
        ],
      },
      {
        name: 'Subcontract',
        items: [
          { description: 'Panel Install (Sub)', unit: 'SF', defaultQty: 0, defaultRate: 0, tab: 'SUB', expenseType: 'Sub-Contract' },
        ],
      },
    ],
  },

};

// ═══════════════════════════════════════════════════════════
// PLEXXIS EXPENSE TYPE SHORTCODE MAPPING
// Maps our internal expense_type strings to Plexxis single-char codes
// ═══════════════════════════════════════════════════════════
const EXPENSE_TYPE_MAP = {
  'Material':     'M',
  'Equipment':    'E',
  'Sub-Contract': 'S',
  'Labor':        'L',
};

function toExpenseTypeCode(expenseType) {
  return EXPENSE_TYPE_MAP[expenseType] || 'M';
}

// ═══════════════════════════════════════════════════════════
// HELPERS
// ═══════════════════════════════════════════════════════════

/**
 * Get a template for a division. Falls back to closest match or generic.
 */
function getTemplate(division) {
  if (!division) return null;
  // Exact match
  if (TEMPLATES[division]) return TEMPLATES[division];
  // Fuzzy match
  const key = Object.keys(TEMPLATES).find(k =>
    k.toLowerCase().includes(division.toLowerCase()) ||
    division.toLowerCase().includes(k.toLowerCase())
  );
  return key ? TEMPLATES[key] : null;
}

/**
 * Get cost codes for a division.
 */
function getCostCodes(division) {
  if (!division) return DIVISION_COST_CODE_MAP['Siding & Trim'];
  const key = Object.keys(DIVISION_COST_CODE_MAP).find(k =>
    k.toLowerCase() === division.toLowerCase() ||
    k.toLowerCase().includes(division.toLowerCase()) ||
    division.toLowerCase().includes(k.toLowerCase())
  );
  return key ? DIVISION_COST_CODE_MAP[key] : DIVISION_COST_CODE_MAP['Siding & Trim'];
}

/**
 * Generate worksheet items from a template + user overrides.
 * @param {string} division - Division name
 * @param {Array} lineItems - Array of { description, qty, unit, unitCost, tab, expenseType, costCodeOverride,
 *                                        costUom, laborHours, plexxisItemCode, itemDimension, subsection }
 * @returns {Array} - Worksheet items ready for DB insert (includes all 11 Plexxis columns)
 */
function buildWorksheetFromTemplate(division, lineItems) {
  const codes = getCostCodes(division);
  let sort = 0;

  return lineItems
    .filter(item => {
      const ext = (item.qty || 0) * (item.unitCost || 0);
      return ext > 0 || (item.extendedCost && item.extendedCost > 0);
    })
    .map(item => {
      const ext = item.extendedCost || (item.qty || 0) * (item.unitCost || 0);
      let costCode;
      if (item.costCodeOverride) {
        costCode = item.costCodeOverride;
      } else if (item.expenseType === 'Equipment') {
        costCode = codes.equipment;
      } else if (item.expenseType === 'Sub-Contract') {
        costCode = codes.sub;
      } else if (item.expenseType === 'Labor') {
        costCode = codes.labor;
      } else {
        costCode = codes.material;
      }

      return {
        source: 'Builder',
        category: item.category || 'General',
        description: item.description,
        qty: item.qty || null,
        unit: item.unit || null,
        unit_cost: item.unitCost || null,
        extended_cost: ext,
        cost_with_tax: item.costWithTax || ext,
        cost_code: costCode,
        tab: item.tab || 'MAT',
        expense_type: item.expenseType || 'Material',
        cost_uom: item.costUom || item.unit || null,
        labor_hours: item.laborHours || null,
        plexxis_item_code: item.plexxisItemCode || null,
        item_dimension: item.itemDimension || null,
        subsection: item.subsection || null,
        sort_order: sort++,
      };
    });
}

/**
 * Auto-detect division from Excel cost codes.
 */
function detectDivisionFromCostCodes(materialCode, equipmentCode) {
  const code = materialCode || equipmentCode || '';
  const prefix = code.split('.').slice(0, 2).join('.');
  for (const [div, codes] of Object.entries(DIVISION_COST_CODE_MAP)) {
    if (codes.base === prefix) return div;
  }
  return null;
}

module.exports = {
  TEMPLATES,
  DIVISION_COST_CODE_MAP,
  DIVISIONS_WITH_JRE_LABOR,
  DEFAULT_SPLITS,
  EXPENSE_TYPE_MAP,
  getTemplate,
  getCostCodes,
  buildWorksheetFromTemplate,
  detectDivisionFromCostCodes,
  toExpenseTypeCode,
  hasJRELabor,
  toTab,
};
