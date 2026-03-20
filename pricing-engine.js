// pricing engine — scaffold

/**
 * Input contract
 * @typedef {Object} PricingInput
 * @property {'eifs'|'masonry'|'siding'} division
 * @property {string} job_id
 * @property {Object} takeoff
 * @property {number} [takeoff.SF]         - square feet
 * @property {number} [takeoff.LF]         - linear feet
 * @property {number} [takeoff.height]     - wall height (ft)
 * @property {string} [takeoff.brick_type] - e.g. 'modular', 'queen', 'utility'
 * @property {number} [takeoff.openings]   - number of openings
 * @property {number} [takeoff.corners]    - corner count
 * @property {string} [takeoff.substrate]  - substrate type
 * @property {string} [takeoff.finish]     - finish type
 */

/**
 * Output contract — one Plexxis budget line
 * @typedef {Object} PlexxisBudgetLine
 * @property {string} description       - line item description
 * @property {string} cost_code         - Plexxis cost code
 * @property {string} tab               - Plexxis tab grouping
 * @property {string} expense_type      - 'M' (material), 'L' (labor), 'E' (equipment), 'S' (sub)
 * @property {number} quantity
 * @property {number} unit_cost
 * @property {string} uom              - unit of measure (SF, LF, EA, HR, etc.)
 * @property {string} plexxis_item_code
 */

/**
 * Format calc results into Plexxis budget lines.
 * @param {Object[]} rawLines - raw line items from a division calc stub
 * @returns {PlexxisBudgetLine[]}
 */
function formatForPlexxis(rawLines) {
  return rawLines.map(line => ({
    description:       line.description       || '',
    cost_code:         line.cost_code         || '',
    tab:               line.tab               || '',
    expense_type:      line.expense_type      || '',
    quantity:          Number(line.quantity)   || 0,
    unit_cost:         Number(line.unit_cost)  || 0,
    uom:               line.uom              || '',
    plexxis_item_code: line.plexxis_item_code || '',
  }));
}

/**
 * Main entry point.
 * @param {PricingInput} input
 * @returns {PlexxisBudgetLine[]}
 */
function calculateEstimate(input) {
  const { division, job_id, takeoff } = input;

  // TODO: plug in division calc modules (eifs, masonry, siding)
  const rawLines = [];

  return formatForPlexxis(rawLines);
}

module.exports = { calculateEstimate, formatForPlexxis };
