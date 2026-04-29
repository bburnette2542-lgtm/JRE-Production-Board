# Plexxis DataVerse — PO Push Reference
**Created:** April 29, 2026  
**Source:** Live testing session against `https://jre.plexxis.software/ords/db1/dataverse`  
**Purpose:** Drop-in context for any Claude Code session that touches PO creation or Plexxis inventory integration.

---

## Overview

When the JRE Portal pushes a Purchase Order to Plexxis, it's a multi-step process:

1. **Resolve the vendor** → get `vendor_code` (string)
2. **Resolve each line item** → get `item_id` (integer) + `dimension_id` (integer)
3. **Create PO header** → `POST /po_upsert` → returns `po_id` (integer)
4. **Create PO detail lines** → `POST /po_details_upsert` → returns `po_detail_id` per line

Every ID that Plexxis expects on PO details is an **integer**, not a string code. This was the root cause of the original 502: the portal sent `item_code` (string) where Plexxis expected `item_id` (integer).

---

## Step 1 — Vendor Lookup

**Endpoint:** `GET /vendors`  
**Filter for active:** `?q={"active_flag":{"$eq":"Y"}}`  
**Filter by name:** `?q={"name":{"$like":"%Sky Building%"}}`

### Key Fields
| Field | Type | Example | Notes |
|-------|------|---------|-------|
| `code` | string | `"SKYBLDG"` | **This goes on the PO header as `vendor_code`** |
| `name` | string | `"Sky Building Supply"` | Display name |
| `active_flag` | string | `"Y"` or `"N"` | String, NOT boolean |
| `type` | string | `"Vendor"` or `"Subcontractor"` | |
| `expense_type` | string | `"Material"` | |

### JRE Default
Sky Building Supply is the vendor on ~99% of JRE POs.
- **Code:** `SKYBLDG`
- **Name:** `Sky Building Supply`
- **Type:** Vendor
- **Expense Type:** Material
- **Payment Terms:** Net Thirty Days

---

## Step 2 — Item Lookup

**Endpoint:** `GET /items`  
**Search by description:** `?q={"description":{"$like":"%BASECOAT%"},"is_active":{"$eq":1}}`  
**Search by code:** `?q={"code":{"$like":"%BASECOAT%"},"is_active":{"$eq":1}}`  
**Limit:** Always set `&limit=50` — there are 10,000+ total items but only ~500 active.

### Key Fields
| Field | Type | Example | Notes |
|-------|------|---------|-------|
| `item_id` | integer | `52399` | **Required for PO detail push — NOT the code** |
| `code` | string | `"EIFS - BASECOAT"` | Display/lookup identifier |
| `description` | string | `"EIFS - BASECOAT"` | Often same as code |
| `type_code` | string | `"EIFS"` | Item type group |
| `main_uom` | string | `"BAG"` | Unit of measure |
| `default_cost_code` | string | `"07.20.02"` | Maps to Plexxis cost code |
| `is_active` | integer | `1` or `0` | **Integer, NOT boolean** — use `$eq: 1` in query |

### Search Strategy
1. First search by `description` with `$like` + `is_active: 1`
2. If zero results, retry searching by `code` with `$like` + `is_active: 1`
3. Cap at 50 results
4. Debounce on frontend: 300ms, minimum 3 characters

### Important: Field Names
The `/items` endpoint uses `description` and `code`, **NOT** `item_description` and `item_code`. Using the wrong field names causes a 403 Forbidden from ORDS (silent filter failure).

---

## Step 3 — Dimension Lookup

**Endpoint:** `GET /item_dimensions`  
**Filter by item:** `?q={"item_id":{"$eq":52399}}`

Every item in Plexxis has one or more dimensions. The `dimension_id` is **required** on PO detail lines.

### Key Fields
| Field | Type | Example | Notes |
|-------|------|---------|-------|
| `dimension_id` | integer | `125273` | **Required for PO detail push** |
| `item_id` | integer | `52399` | Parent item |
| `dimension_code` | string | `"BAG"` | Matches against PO line UOM |
| `uom` | string | `"BAG"` | Dimension unit of measure |
| `default_package_uom` | string | `"BAG"` | |
| `is_active` | integer | `1` or `0` | Filter to active only |

### Resolution Logic
1. Fetch all dimensions for the item's `item_id`
2. Filter to `is_active` truthy
3. Match `dimension_code` against the PO line's UOM (case-insensitive)
4. If no match, take the first active dimension as default
5. Use the matched `dimension_id` in the push payload

### Example: EIFS - BASECOAT (item_id: 52399)
```json
[
  { "dimension_id": 125273, "dimension_code": "BAG", "uom": "BAG" },
  { "dimension_id": 125274, "dimension_code": "60SQFT", "uom": "BAG" }
]
```
For a PO line with UOM "BAG" → use `dimension_id: 125273`.

### UOM Mismatch Warning
If `unit_cost_uom` doesn't match the resolved `dimension_uom`, Plexxis may compute `total_cost: 0`. Always ensure `unit_cost_uom` matches the dimension's UOM.

---

## Step 4a — PO Header Creation

**Endpoint:** `POST /po_upsert`

The portal calls this first to create the PO header. Returns `po_id` (integer).

### Key Behavior
- If the portal already has a `plexxis_po_id` stored on the PO record, **skip header creation** and go straight to detail lines. This makes retries idempotent.
- `success` in the response is a **STRING** `"true"` / `"false"`, NOT a boolean. `if (response.success)` is **always truthy** including on failures. Must check `response.success === "true"`.

---

## Step 4b — PO Detail Lines

**Endpoint:** `POST /po_details_upsert`

### Required Fields for Insert
| Field | Type | Required | Example |
|-------|------|----------|---------|
| `po_id` | integer | **YES** | `159955` |
| `item_id` | integer | **YES** | `52399` |
| `dimension_id` | integer | **YES** | `125273` |
| `qty` | decimal | **YES** | `25` |

### Optional But Recommended
| Field | Type | Example | Notes |
|-------|------|---------|-------|
| `cost_code` | string (max 50) | `"07.20.02"` | Material cost codes end in `.02` |
| `expense_type` | string | `"Material"` | Derive from cost code suffix |
| `unit_cost` | decimal | `30.00` | Must pair with `unit_cost_uom` |
| `unit_cost_uom` | string (max 8) | `"BAG"` | **Must match dimension UOM** |
| `description` | string | `"EIFS - BASECOAT"` | Line description |
| `subsection_code` | string (max 30) | | Subsection/floor code |

### Batch Payload Shape
All lines go in **one POST**, not one call per line:
```json
{
  "data": [
    {
      "po_id": 159955,
      "item_id": 52399,
      "dimension_id": 125273,
      "qty": 25,
      "cost_code": "07.20.02",
      "expense_type": "Material",
      "unit_cost": 30.00,
      "unit_cost_uom": "BAG",
      "description": "EIFS - BASECOAT"
    },
    {
      "po_id": 159955,
      "item_id": 52403,
      "dimension_id": 125280,
      "qty": 25,
      "cost_code": "07.20.02",
      "expense_type": "Material",
      "unit_cost": 60.00,
      "unit_cost_uom": "PAIL",
      "description": "EIFS - FINISH COAT"
    }
  ]
}
```

### Response Shape
```json
{
  "errors": 0,
  "results": [
    { "action": "inserted", "po_detail_id": 396104, "po_id": 159955, "success": "true" },
    { "action": "inserted", "po_detail_id": 396105, "po_id": 159955, "success": "true" }
  ],
  "success": "true",
  "successful": 2,
  "total_processed": 2
}
```

**CRITICAL:** `success` is a STRING `"true"` / `"false"`, NOT a boolean. `if (response.success)` is always truthy — even on failures. Always use `response.success === "true"`.

---

## Live Lookup with DataVerse API Docs (Scalar)

**URL:** `https://jre.plexxis.software/dataverse-api/DB1/docs`

This is the fastest way to discover field names, test queries, and resolve IDs during development. Brian has direct access and can run lookups in real time during a build session. **Use this aggressively** — don't guess at field names or payload shapes. A 30-second Scalar query beats an hour of debugging a 502.

### How to Use
1. Open the DataVerse docs URL above
2. Authentication is pre-configured (OAuth client credentials)
3. Find the endpoint in the left sidebar (e.g., Items, Vendors, PO Details)
4. Set **Query Parameters:**
   - `limit` — always set (default is 10,000 which is too large for browsing)
   - `offset` — for pagination
   - `q` — JSON filter (see examples below)
5. Hit **Send** — results appear in the Body panel on the right

### Common Lookup Patterns

**Find a vendor by name:**
```
GET /vendors
q = {"name":{"$like":"%Sky Building%"}}
limit = 10
```

**Find an item by description:**
```
GET /items
q = {"description":{"$like":"%BASECOAT%"},"is_active":{"$eq":1}}
limit = 50
```

**Find an item by code:**
```
GET /items
q = {"code":{"$like":"%EIFS%"},"is_active":{"$eq":1}}
limit = 50
```

**Get dimensions for an item:**
```
GET /item_dimensions
q = {"item_id":{"$eq":52399}}
limit = 10
```

**Verify a PO landed:**
```
GET /purchase_orders
q = {"po_id":{"$eq":159955}}
```

**Check PO detail lines:**
```
GET /po_details
q = {"po_id":{"$eq":159955}}
```

### When to Ask Brian to Run a Scalar Query
- **Unknown field names** — Don't guess. Have Brian hit the GET endpoint with `limit=3` and paste back the first record. That gives you the exact field names.
- **Verifying a POST payload** — Before writing the push code, look at the POST endpoint's docs in Scalar. It shows required vs optional fields, types, and even example payloads.
- **Debugging a failed push** — After a 502/403/400, have Brian query the target record to see what (if anything) landed.
- **Resolving integer IDs** — Plexxis uses integer IDs for items, dimensions, POs, etc. The only way to get these is to query the API. Have Brian run the lookup and paste back the result.

### Gotcha: Field Name Mismatches
The GET (view) and POST (function) endpoints sometimes use **different field names** for the same concept:

| Context | GET endpoint returns | POST endpoint expects |
|---------|---------------------|----------------------|
| Items | `code`, `description` | (not used directly — need `item_id`) |
| Vendors | `code`, `name` | `vendor_code` |
| PO reference | `po_reference` | `reference` |

Always check both the GET and POST docs in Scalar before coding.

### Gotcha: 403 Forbidden = Bad Filter Field
If you get `403 Forbidden` with message "The request could not be processed because a function referenced...", it means the `q` parameter references a field name that doesn't exist on that endpoint. Check the actual field names by running the GET with no filter and `limit=3`.

---

## Critical Gotchas Summary

1. **Integer IDs, not string codes.** `item_id`, `dimension_id`, `po_id` are all integers. Sending strings causes silent failures or 502s.
2. **`success` is a string.** Always `=== "true"`, never `if (success)`.
3. **`is_active` is an integer.** Use `{"$eq": 1}` in queries, not boolean `true`.
4. **`active_flag` on vendors is a string.** `"Y"` / `"N"`, not boolean.
5. **Field names differ between endpoints.** `description` on `/items`, not `item_description`. `code` on `/vendors`, but `vendor_code` on PO headers. Always verify in Scalar.
6. **UOM mismatch kills total_cost.** If `unit_cost_uom` doesn't match the dimension's `uom`, Plexxis computes `total_cost: 0`. Always match them.
7. **Batch, don't loop.** `po_details_upsert` accepts an array of lines in one call. Don't POST one line at a time.
8. **Retry safety.** If `plexxis_po_id` already exists on the portal record, skip header creation and only push detail lines. If `plexxis_po_detail_id` exists on a line, skip that line.
9. **403 = wrong field name.** Not a permissions error — you're filtering on a field that doesn't exist on that endpoint.
10. **Render logs are your friend.** Always wrap Plexxis API calls in try/catch with structured `console.error` including the Plexxis response body. A silent 502 with no logs is unacceptable.