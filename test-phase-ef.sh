#!/bin/bash
# ═══════════════════════════════════════════════════════════
# JRE Production Board — Phase E/F Smoke Test
# Run from project root:  bash test-phase-ef.sh
# ═══════════════════════════════════════════════════════════

cd "$(dirname "$0")"

echo ""
echo "═══════════════════════════════════════════════════"
echo "  JRE Phase E/F Smoke Test"
echo "═══════════════════════════════════════════════════"
echo ""

# 1. Seed a test user + get a token via a small Node script
echo "[1] Seeding test user and generating token..."
SETUP=$(JWT_SECRET=test_secret_ef node -e "
  process.env.JWT_SECRET = 'test_secret_ef';
  const { db, stmts } = require('./db');
  const { hashPassword, generateToken } = require('./auth');
  // Create test user if needed
  var u = stmts.getUserByUsername.get('eftest');
  if (!u) {
    var hash = hashPassword('eftest123');
    stmts.createUser.run('eftest', hash, 'EF Tester', 'admin');
    u = stmts.getUserByUsername.get('eftest');
  }
  var token = generateToken(u);
  // Create a test job
  var job = db.prepare(\"SELECT id FROM jobs LIMIT 1\").get();
  var jobId = job ? job.id : null;
  if (!jobId) {
    var r = db.prepare(\"INSERT INTO jobs (name,division,pm,status,start_date,end_date) VALUES ('EF Test Job','EIFS','EF Tester','active','2026-04-01','2026-12-31')\").run();
    jobId = r.lastInsertRowid;
  }
  console.log(JSON.stringify({token:token, job_id:jobId}));
" 2>/dev/null)

TOKEN=$(echo "$SETUP" | grep -o '"token":"[^"]*"' | cut -d'"' -f4)
JOB_ID=$(echo "$SETUP" | grep -o '"job_id":[0-9]*' | cut -d: -f2)

if [ -z "$TOKEN" ]; then
  echo "  FAIL: Could not generate token"
  echo "  Output: $SETUP"
  exit 1
fi
echo "  OK: Token ready, Job ID: $JOB_ID"

# 2. Start server with same JWT_SECRET
echo ""
echo "[2] Starting server..."
JWT_SECRET=test_secret_ef node server.js > /tmp/jre-test-server.log 2>&1 &
SERVER_PID=$!
sleep 3

if ! kill -0 $SERVER_PID 2>/dev/null; then
  echo "  FAIL: Server did not start. Check /tmp/jre-test-server.log"
  cat /tmp/jre-test-server.log | tail -20
  exit 1
fi
echo "  OK: Server running (PID $SERVER_PID)"

cleanup() {
  echo ""
  echo "Shutting down server..."
  kill $SERVER_PID 2>/dev/null || true
  wait $SERVER_PID 2>/dev/null || true
}
trap cleanup EXIT

BASE="http://localhost:3000"
AUTH="Authorization: Bearer $TOKEN"
PASS=0
FAIL=0

test_ep() {
  local label="$1" method="$2" url="$3" body="$4" expect="${5:-200}"
  if [ "$method" = "GET" ]; then
    RESP=$(curl -s -o /tmp/jre-test-body.txt -w "%{http_code}" "$BASE$url" -H "$AUTH" 2>/dev/null)
  else
    RESP=$(curl -s -o /tmp/jre-test-body.txt -w "%{http_code}" -X "$method" "$BASE$url" -H "$AUTH" -H "Content-Type: application/json" -d "$body" 2>/dev/null)
  fi
  if [ "$RESP" = "$expect" ]; then
    echo "  PASS  $label"
    PASS=$((PASS+1))
  else
    BODY=$(cat /tmp/jre-test-body.txt | head -c 150)
    echo "  FAIL  $label (got $RESP, expected $expect) $BODY"
    FAIL=$((FAIL+1))
  fi
}

# ── 3. MANUFACTURERS ADMIN (Fix 1) ──
echo ""
echo "[3] Manufacturers Admin..."
test_ep "List manufacturers" GET "/api/manufacturers"
test_ep "Create manufacturer" POST "/api/manufacturers" '{"name":"TestMFR","lead_time_days":3,"ships_to_sky":true}'

# ── 4. SKY LOGISTICS (Phase E) ──
echo ""
echo "[4] Sky Logistics Engine..."
test_ep "Sky zones" GET "/api/sky/zones"
test_ep "Sky dashboard" GET "/api/sky/dashboard"
test_ep "Sky capacity" GET "/api/sky/capacity"
test_ep "Sky inventory" GET "/api/sky/inventory"
test_ep "Sky inventory summary" GET "/api/sky/inventory/summary"
test_ep "Sky orders list" GET "/api/sky/orders"
test_ep "Delivery requests" GET "/api/sky/delivery-requests"
test_ep "Cross-job view" GET "/api/sky/cross-job"

# ── 5. BUILD TRUCK ORDER FLOW ──
echo ""
echo "[5] Sky Build Order Flow..."
SKY_BODY="{\"manufacturer_name\":\"Masterwall\",\"items\":[{\"description\":\"Test EPS Board 4x8\",\"qty\":100,\"unit\":\"EA\",\"unit_cost\":5.50,\"sky_zone\":\"Z1\",\"job_id\":$JOB_ID}]}"
test_ep "Build truck order" POST "/api/sky/build-order" "$SKY_BODY"

# Get the sky PO ID
SKY_PO_ID=$(cat /tmp/jre-test-body.txt | grep -o '"id":[0-9]*' | head -1 | cut -d: -f2)
if [ -n "$SKY_PO_ID" ]; then
  test_ep "Get sky order" GET "/api/sky/orders/$SKY_PO_ID"
  test_ep "Release sky order" POST "/api/sky/orders/$SKY_PO_ID/release" "{}"

  # Get item ID for receiving
  SKY_ITEM_ID=$(cat /tmp/jre-test-body.txt | grep -o '"items":\[{"id":[0-9]*' | grep -o '[0-9]*$')
  if [ -n "$SKY_ITEM_ID" ]; then
    test_ep "Receive at Sky" POST "/api/sky/orders/$SKY_PO_ID/receive" "{\"items\":[{\"sky_po_item_id\":$SKY_ITEM_ID,\"received_qty\":100,\"sky_zone\":\"Z1\"}]}"
  fi
fi

# ── 6. DELIVERY REQUEST FLOW ──
echo ""
echo "[6] PM Delivery Request..."
test_ep "Request delivery" POST "/api/sky/delivery-requests" "{\"job_id\":$JOB_ID,\"delivery_date\":\"2026-04-20\",\"delivery_method\":\"moffett\",\"destination\":\"Job Site\"}"

DR_ID=$(cat /tmp/jre-test-body.txt | grep -o '"id":[0-9]*' | head -1 | cut -d: -f2)
if [ -n "$DR_ID" ]; then
  test_ep "Dispatch delivery" PATCH "/api/sky/delivery-requests/$DR_ID/dispatch" "{\"assigned_driver\":\"Sean\"}"
  test_ep "Complete delivery" PATCH "/api/sky/delivery-requests/$DR_ID/deliver" "{}"
fi

test_ep "Billing window" GET "/api/sky/billing-window/$JOB_ID"

# ── 7. RECEIVING & SIGNOUT FIXES ──
echo ""
echo "[7] Receiving & Signout Fixes..."
test_ep "Receiving status (Fix 4)" GET "/api/jobs/$JOB_ID/receiving-status"
test_ep "Available for signout (Fix 6)" GET "/api/jobs/$JOB_ID/available-for-signout"

# ── 8. BILLING ENGINE (Phase F) ──
echo ""
echo "[8] Billing Engine..."
test_ep "SOV mapping (F1/F2)" GET "/api/billing-engine/$JOB_ID/sov-map"
test_ep "Pull-forward optimizer (F3)" GET "/api/billing-engine/$JOB_ID/optimizer"
test_ep "Gate check (F4)" GET "/api/billing-engine/$JOB_ID/gate-check"
test_ep "Pull trigger (F5)" POST "/api/billing-engine/$JOB_ID/pull-trigger" "{}"
test_ep "Billing targets" GET "/api/billing-engine/$JOB_ID/targets"

# ── 9. QTY TRACKING FIX ──
echo ""
echo "[9] Qty Tracking Fix..."
test_ep "Quantity tracking" GET "/api/jobs/$JOB_ID/quantity-tracking"

# ═══════════════════════════════════════════════════════════
echo ""
echo "═══════════════════════════════════════════════════"
if [ $FAIL -eq 0 ]; then
  echo "  ALL $PASS TESTS PASSED"
else
  echo "  $PASS passed, $FAIL failed"
fi
echo "═══════════════════════════════════════════════════"
echo ""
