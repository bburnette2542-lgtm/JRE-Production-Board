# CLAUDE.md — JRE Production Board

## Self-Improvement Loop
- After ANY correction from the user: note the pattern so the same mistake isn't repeated
- Spreadsheet formula knowledge is accumulated incrementally — never assume calc logic, always confirm against the actual Excel modules (EPS, Masonry, Siding)
- When a pricing engine stub gets real formulas, document the source cells/ranges so future changes can be traced back

## Verification Before Done
- Never mark a pricing calc task complete until it produces real numbers that match the spreadsheet
- Calc stubs are stubs until verified — label them clearly, don't pretend they work
- Before calling any pricing feature "done": run it with sample takeoff inputs and confirm the output shape and values make sense
- Ask: "Would this pass a PM's review against the actual Excel pricing module?"
