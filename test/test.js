/**
 * Rate Limiter Test Suite
 * Run with: node test/test.js
 * Requires Redis on localhost:6379
 */

const SlidingWindowRateLimiter = require("../src/rateLimiter");

let passed = 0;
let failed = 0;

function assert(condition, message) {
  if (condition) {
    console.log(`  ✅  ${message}`);
    passed++;
  } else {
    console.error(`  ❌  ${message}`);
    failed++;
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function run() {
  console.log("\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
  console.log("  Sliding Window Rate Limiter — Test Suite");
  console.log("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n");

  const limiter = new SlidingWindowRateLimiter({
    windowMs: 2000,  // 2s window for fast tests
    max: 5,
    keyPrefix: "test:",
  });

  const testIp = `test-${Date.now()}`;

  // ── Test 1: Allow requests under limit ──────────────────────────────────
  console.log("Test 1 — Requests under the limit are allowed");
  await limiter.reset(testIp);

  for (let i = 1; i <= 5; i++) {
    const result = await limiter.check(testIp);
    assert(result.allowed, `Request ${i} allowed (count=${result.count})`);
    assert(result.count === i, `Count is ${i}`);
    assert(result.remaining === 5 - i, `Remaining is ${5 - i}`);
  }

  // ── Test 2: Block request over limit ────────────────────────────────────
  console.log("\nTest 2 — Request over the limit is blocked");
  const over = await limiter.check(testIp);
  assert(!over.allowed, "6th request is blocked");
  assert(over.remaining === 0, "Remaining is 0");

  // ── Test 3: Reset clears the limit ──────────────────────────────────────
  console.log("\nTest 3 — Reset clears the counter");
  await limiter.reset(testIp);
  const afterReset = await limiter.check(testIp);
  assert(afterReset.allowed, "Request allowed after reset");
  assert(afterReset.count === 1, "Count is 1 after reset");

  // ── Test 4: Window expiry allows new requests ────────────────────────────
  console.log("\nTest 4 — Sliding window expires old entries");
  await limiter.reset(testIp);

  // Fill to limit
  for (let i = 0; i < 5; i++) await limiter.check(testIp);
  const full = await limiter.check(testIp);
  assert(!full.allowed, "Blocked when full");

  // Wait for window to pass
  console.log("  ⏳  Waiting 2.1s for window to slide…");
  await sleep(2100);

  const afterSlide = await limiter.check(testIp);
  assert(afterSlide.allowed, "Allowed after window slides");

  // ── Test 5: Stats endpoint ────────────────────────────────────────────────
  console.log("\nTest 5 — Stats without incrementing count");
  await limiter.reset(testIp);
  await limiter.check(testIp);
  await limiter.check(testIp);

  const stats = await limiter.stats(testIp);
  assert(stats.count === 2, `Stats count is 2 (got ${stats.count})`);
  assert(stats.remaining === 3, `Stats remaining is 3 (got ${stats.remaining})`);
  assert(stats.limit === 5, "Stats limit is 5");

  // ── Test 6: resetAfter is positive and within window ─────────────────────
  console.log("\nTest 6 — resetAfter is within the window");
  assert(
    stats.resetAfter > 0 && stats.resetAfter <= 2000,
    `resetAfter=${stats.resetAfter}ms is within 0–2000ms`
  );

  // ── Test 7: Independent keys don't interfere ──────────────────────────────
  console.log("\nTest 7 — Different IPs are independent");
  const ipA = `test-A-${Date.now()}`;
  const ipB = `test-B-${Date.now()}`;
  await limiter.reset(ipA);
  await limiter.reset(ipB);

  for (let i = 0; i < 5; i++) await limiter.check(ipA);
  const blockedA = await limiter.check(ipA);
  const allowedB = await limiter.check(ipB);

  assert(!blockedA.allowed, "IP A is blocked");
  assert(allowedB.allowed, "IP B is still allowed independently");

  // ── Cleanup ───────────────────────────────────────────────────────────────
  await limiter.reset(testIp);
  await limiter.reset(ipA);
  await limiter.reset(ipB);
  await limiter.close();

  // ── Summary ───────────────────────────────────────────────────────────────
  console.log("\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
  console.log(`  Results: ${passed} passed, ${failed} failed`);
  console.log("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n");

  process.exit(failed > 0 ? 1 : 0);
}

run().catch((err) => {
  console.error("Test runner error:", err);
  process.exit(1);
});
