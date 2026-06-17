# IP Rate Limiter — Sliding Window + Redis

A production-ready **IP-based rate limiter** for Express.js using the **Sliding Window** algorithm, backed by **Redis** for distributed accuracy. Includes a live dashboard, per-route limits, admin endpoints, and a full test suite.

---

## Algorithm: Sliding Window

Unlike a Fixed Window counter (which resets at a hard boundary and can allow double the limit at reset edges), the Sliding Window tracks **actual request timestamps** in a Redis Sorted Set:

```
Time →     |------- 60s window -------|
           ↑                          ↑
     oldest request              now

On each request:
  1. Remove timestamps older than (now - windowMs)
  2. Count remaining entries
  3. If count >= max → 429 Too Many Requests
  4. Else → record current timestamp, allow
```

**Why it's better:** No burst at window reset. Every request is evaluated against a rolling window of the last N seconds.

---

## Features

- ✅ True sliding window (no reset-edge burst)
- ✅ Atomic Redis Lua script (no race conditions)
- ✅ Standard rate limit headers (`X-RateLimit-*`, `Retry-After`)
- ✅ Configurable per-route limits
- ✅ `skip()` and `keyGenerator()` hooks
- ✅ `onLimitReached` callback
- ✅ Admin endpoints (stats, reset)
- ✅ Fail-open on Redis outage
- ✅ Live dashboard at `/dashboard`
- ✅ Docker Compose setup
- ✅ Test suite (no test framework needed)

---

## Project Structure

```
ip-rate-limiter/
├── src/
│   ├── rateLimiter.js      # Core SlidingWindowRateLimiter class
│   └── server.js           # Express demo with 4 route limiters
├── dashboard/
│   └── public/
│       └── index.html      # Live monitoring dashboard
├── test/
│   └── test.js             # Test suite (requires Redis)
├── docker-compose.yml
├── Dockerfile
├── package.json
└── README.md
```

---

## Getting Started

### Option A — Docker (recommended)

```bash
git clone <your-repo-url>
cd ip-rate-limiter
docker-compose up
```

App at `http://localhost:3000` · Dashboard at `http://localhost:3000/dashboard`

### Option B — Local

**Prerequisites:** Node.js ≥16, Redis running on `localhost:6379`

```bash
npm install
npm run dev          # nodemon hot-reload
# or
npm start            # production start
```

---

## Usage

### As standalone middleware

```js
const SlidingWindowRateLimiter = require('./src/rateLimiter');

const limiter = new SlidingWindowRateLimiter({
  windowMs: 60_000,   // 1 minute
  max: 100,           // 100 requests per minute per IP
  keyPrefix: 'rl:',
});

app.use(limiter.middleware());
```

### Per-route limits

```js
const authLimiter = new SlidingWindowRateLimiter({ windowMs: 15 * 60_000, max: 10 });
const apiLimiter  = new SlidingWindowRateLimiter({ windowMs: 60_000, max: 30 });

app.post('/auth/login', authLimiter.middleware(), loginHandler);
app.get('/api/data',    apiLimiter.middleware(),  dataHandler);
```

### All options

| Option | Type | Default | Description |
|---|---|---|---|
| `windowMs` | number | `60000` | Rolling window in milliseconds |
| `max` | number | `100` | Max requests per window |
| `keyPrefix` | string | `"rl:"` | Redis key namespace |
| `redisOptions` | object | `{}` | ioredis constructor options |
| `redisClient` | Redis | — | Existing ioredis instance |
| `message` | string | see code | 429 response message |
| `headers` | boolean | `true` | Send `X-RateLimit-*` headers |
| `keyGenerator` | function | IP extractor | `(req) => string` |
| `skip` | function | `() => false` | `(req) => bool` — bypass check |
| `onLimitReached` | function | — | `(req, res, info) => void` |

---

## Response Headers

Every response includes:

```
X-RateLimit-Limit:      100       ← max requests per window
X-RateLimit-Remaining:  73        ← requests left in window
X-RateLimit-Reset:      1718123456 ← Unix timestamp of window reset
X-RateLimit-Window:     60000     ← window size in ms
Retry-After:            12        ← seconds until retry (only on 429)
```

## 429 Response Body

```json
{
  "error": "Too many requests, please try again later.",
  "retryAfter": 12,
  "limit": 100,
  "windowMs": 60000
}
```

---

## API Endpoints (Demo Server)

| Method | Path | Limiter |
|---|---|---|
| `GET` | `/` | Global (100/min) |
| `POST` | `/auth/login` | Auth (10/15min) |
| `GET` | `/api/data` | API (30/min) |
| `POST` | `/api/reset` | Strict (5/min) |
| `GET` | `/status` | — (your IP stats) |
| `GET` | `/admin/stats/:ip` | — (admin stats) |
| `DELETE` | `/admin/reset/:ip` | — (admin reset) |
| `GET` | `/dashboard` | — (UI) |

---

## Running Tests

```bash
# Requires Redis on localhost:6379
npm test
```

Tests cover: allow under limit, block over limit, reset, sliding window expiry, stats accuracy, independent keys.

---

## Production Notes

- Use a **Redis cluster or sentinel** for HA
- Add **authentication** to admin endpoints
- Tune `windowMs` / `max` per route based on your traffic profile
- For multi-instance Node apps, Redis ensures consistency across all instances

---

## License

MIT
