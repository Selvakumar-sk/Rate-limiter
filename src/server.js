const express = require("express");
const path = require("path");
const SlidingWindowRateLimiter = require("./rateLimiter");

const app = express();
app.use(express.json());

// ── Rate limiter instances ───────────────────────────────────────────────────

/** Global limiter: 100 req / 60s per IP */
const globalLimiter = new SlidingWindowRateLimiter({
  windowMs: 60_000,
  max: 100,
  keyPrefix: "rl:global:",
  message: "Global rate limit exceeded. Max 100 requests per minute.",
  onLimitReached: (req, _res, info) => {
    console.warn(
      `[LIMIT] IP ${req.rateLimit && req.socket?.remoteAddress} hit global limit. ` +
      `Retry in ${Math.ceil(info.resetAfter / 1000)}s`
    );
  },
});

/** Auth limiter: strict — 10 req / 15 min (brute-force protection) */
const authLimiter = new SlidingWindowRateLimiter({
  windowMs: 15 * 60_000,
  max: 10,
  keyPrefix: "rl:auth:",
  message: "Too many auth attempts. Please wait 15 minutes.",
});

/** API limiter: 30 req / 60s — typical REST API throttle */
const apiLimiter = new SlidingWindowRateLimiter({
  windowMs: 60_000,
  max: 30,
  keyPrefix: "rl:api:",
  message: "API rate limit exceeded. Max 30 requests per minute.",
});

/** Strict limiter: 5 req / 60s — e.g. password reset, OTP */
const strictLimiter = new SlidingWindowRateLimiter({
  windowMs: 60_000,
  max: 5,
  keyPrefix: "rl:strict:",
  message: "Too many requests on this sensitive endpoint.",
});

// ── Dashboard static files ───────────────────────────────────────────────────
app.use("/dashboard", express.static(path.join(__dirname, "../dashboard/public")));

// ── Apply global limiter to all routes ──────────────────────────────────────
app.use(globalLimiter.middleware());

// ── Routes ───────────────────────────────────────────────────────────────────

/** Public endpoint — only global limit applies */
app.get("/", (req, res) => {
  res.json({
    message: "Welcome to the IP Rate Limiter demo!",
    endpoints: {
      "GET /":                "Public endpoint (100 req/min global)",
      "POST /auth/login":     "Auth endpoint (10 req/15min)",
      "GET /api/data":        "API endpoint (30 req/min)",
      "POST /api/reset":      "Sensitive endpoint (5 req/min)",
      "GET /status":          "Your current rate limit status",
      "GET /admin/stats/:ip": "Stats for a given IP (admin)",
      "DELETE /admin/reset/:ip": "Reset limits for an IP (admin)",
      "GET /dashboard":       "Visual dashboard",
    },
  });
});

/** Auth route — strict brute-force protection */
app.post("/auth/login", authLimiter.middleware(), (req, res) => {
  const { username, password } = req.body;
  // Simulate auth (always succeeds in demo)
  res.json({
    success: true,
    message: `Authenticated as ${username ?? "demo"}`,
    rateLimit: req.rateLimit,
  });
});

/** General API endpoint */
app.get("/api/data", apiLimiter.middleware(), (req, res) => {
  res.json({
    data: Array.from({ length: 5 }, (_, i) => ({
      id: i + 1,
      value: Math.random().toFixed(4),
      timestamp: new Date().toISOString(),
    })),
    rateLimit: req.rateLimit,
  });
});

/** Sensitive endpoint with strict limit */
app.post("/api/reset", strictLimiter.middleware(), (req, res) => {
  res.json({
    success: true,
    message: "Password reset email sent (demo)",
    rateLimit: req.rateLimit,
  });
});

/** Show current rate limit status for the calling IP */
app.get("/status", async (req, res) => {
  const ip =
    (req.headers["x-forwarded-for"] || "").split(",")[0].trim() ||
    req.socket?.remoteAddress ||
    "unknown";

  const [global, auth, api, strict] = await Promise.all([
    globalLimiter.stats(ip),
    authLimiter.stats(ip),
    apiLimiter.stats(ip),
    strictLimiter.stats(ip),
  ]);

  res.json({
    ip,
    limiters: { global, auth, api, strict },
  });
});

/** Admin: fetch stats for any IP */
app.get("/admin/stats/:ip", async (req, res) => {
  const ip = req.params.ip;
  const [global, auth, api, strict] = await Promise.all([
    globalLimiter.stats(ip),
    authLimiter.stats(ip),
    apiLimiter.stats(ip),
    strictLimiter.stats(ip),
  ]);
  res.json({ ip, limiters: { global, auth, api, strict } });
});

/** Admin: reset all limits for an IP */
app.delete("/admin/reset/:ip", async (req, res) => {
  const ip = req.params.ip;
  await Promise.all([
    globalLimiter.reset(ip),
    authLimiter.reset(ip),
    apiLimiter.reset(ip),
    strictLimiter.reset(ip),
  ]);
  res.json({ message: `Rate limits cleared for ${ip}` });
});

// ── Error handler ────────────────────────────────────────────────────────────
app.use((err, req, res, _next) => {
  console.error(err);
  res.status(500).json({ error: "Internal server error" });
});

// ── Start ────────────────────────────────────────────────────────────────────
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`\n  Rate Limiter Demo running at http://localhost:${PORT}`);
  console.log(`  Dashboard:           http://localhost:${PORT}/dashboard`);
  console.log(`  Your status:         http://localhost:${PORT}/status`);
  console.log(`\n  Make sure Redis is running on localhost:6379\n`);
});

module.exports = app;
