/**
 * SlidingWindowRateLimiter
 *
 * Uses a Redis Sorted Set per IP to store request timestamps.
 * On each request:
 *   1. Remove all timestamps older than (now - windowMs)
 *   2. Count remaining entries (requests in the current window)
 *   3. If count >= limit → reject (429)
 *   4. Otherwise → add current timestamp, set key TTL, allow
 *
 * This is a true sliding window — no fixed boundaries, no burst
 * at window reset. Accuracy: millisecond-level.
 */

const Redis = require("ioredis");

class SlidingWindowRateLimiter {
  /**
   * @param {object} options
   * @param {number}  options.windowMs       - Window size in milliseconds (default: 60_000)
   * @param {number}  options.max            - Max requests per window (default: 100)
   * @param {string}  options.keyPrefix      - Redis key prefix (default: "rl:")
   * @param {object}  [options.redisOptions] - ioredis constructor options
   * @param {object}  [options.redisClient]  - Existing ioredis client (overrides redisOptions)
   * @param {string}  [options.message]      - Custom rejection message
   * @param {boolean} [options.headers]      - Send rate-limit headers (default: true)
   * @param {function} [options.keyGenerator] - Custom key fn: (req) => string
   * @param {function} [options.skip]         - Skip fn: (req) => bool — bypass limiter
   * @param {function} [options.onLimitReached] - Hook called when limit hit: (req, res, info) => void
   */
  constructor(options = {}) {
    this.windowMs = options.windowMs ?? 60_000;
    this.max = options.max ?? 100;
    this.keyPrefix = options.keyPrefix ?? "rl:";
    this.message = options.message ?? "Too many requests, please try again later.";
    this.headers = options.headers !== false;
    this.keyGenerator = options.keyGenerator ?? this._defaultKeyGenerator;
    this.skip = options.skip ?? (() => false);
    this.onLimitReached = options.onLimitReached ?? null;

    // Redis client
    if (options.redisClient) {
      this.redis = options.redisClient;
    } else {
      this.redis = new Redis({
        host: options.redisOptions?.host ?? "127.0.0.1",
        port: options.redisOptions?.port ?? 6379,
        password: options.redisOptions?.password,
        db: options.redisOptions?.db ?? 0,
        lazyConnect: true,
        ...options.redisOptions,
      });
    }

    this.redis.on("error", (err) => {
      console.error("[RateLimiter] Redis error:", err.message);
    });

    // Lua script for atomic sliding window check + record
    // Returns: [current_count, reset_after_ms]
    this._luaScript = `
      local key        = KEYS[1]
      local now        = tonumber(ARGV[1])
      local windowMs   = tonumber(ARGV[2])
      local max        = tonumber(ARGV[3])
      local windowSecs = math.ceil(windowMs / 1000)

      -- Remove timestamps outside the window
      redis.call('ZREMRANGEBYSCORE', key, '-inf', now - windowMs)

      -- Count requests in the window
      local count = redis.call('ZCARD', key)

      if count < max then
        -- Add this request with score = timestamp (use nano-unique member)
        local member = now .. ':' .. redis.call('INCR', key .. ':seq')
        redis.call('ZADD', key, now, member)
        redis.call('EXPIRE', key, windowSecs + 1)
        count = count + 1
      end

      -- Oldest entry in window = when the window started for this IP
      local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
      local resetAfter = windowMs
      if #oldest > 0 then
        resetAfter = windowMs - (now - tonumber(oldest[2]))
      end

      return {count, resetAfter}
    `;
  }

  /** Extract real client IP, respecting common proxy headers */
  _defaultKeyGenerator(req) {
    const forwarded = req.headers["x-forwarded-for"];
    const ip = forwarded
      ? forwarded.split(",")[0].trim()
      : req.socket?.remoteAddress ?? "unknown";
    return ip;
  }

  /**
   * Core check: returns rate limit info for a given key.
   * @param {string} rawKey - usually the client IP
   * @returns {Promise<{allowed: boolean, count: number, remaining: number, resetAfter: number, limit: number}>}
   */
  async check(rawKey) {
    const key = this.keyPrefix + rawKey;
    const now = Date.now();

    try {
      const [count, resetAfter] = await this.redis.eval(
        this._luaScript,
        1,
        key,
        now,
        this.windowMs,
        this.max
      );

      const intCount = parseInt(count, 10);
      const intReset = parseInt(resetAfter, 10);
      const allowed = intCount <= this.max;

      return {
        allowed,
        count: intCount,
        remaining: Math.max(0, this.max - intCount),
        resetAfter: intReset,        // ms until oldest request leaves window
        resetAt: now + intReset,     // absolute epoch ms
        limit: this.max,
      };
    } catch (err) {
      console.error("[RateLimiter] check() failed:", err.message);
      // Fail open: if Redis is unreachable, let the request through
      return {
        allowed: true,
        count: 0,
        remaining: this.max,
        resetAfter: this.windowMs,
        resetAt: now + this.windowMs,
        limit: this.max,
      };
    }
  }

  /**
   * Express middleware factory.
   * Usage: app.use(limiter.middleware())
   */
  middleware() {
    return async (req, res, next) => {
      // Skip check if configured
      if (await this.skip(req)) return next();

      const key = this.keyGenerator(req);
      const info = await this.check(key);

      // Attach info to request for downstream handlers
      req.rateLimit = info;

      // Set standard rate-limit headers
      if (this.headers) {
        res.setHeader("X-RateLimit-Limit", info.limit);
        res.setHeader("X-RateLimit-Remaining", info.remaining);
        res.setHeader("X-RateLimit-Reset", Math.ceil(info.resetAt / 1000)); // Unix seconds
        res.setHeader("X-RateLimit-Window", this.windowMs);
        if (!info.allowed) {
          res.setHeader("Retry-After", Math.ceil(info.resetAfter / 1000));
        }
      }

      if (!info.allowed) {
        if (this.onLimitReached) {
          this.onLimitReached(req, res, info);
        }
        return res.status(429).json({
          error: this.message,
          retryAfter: Math.ceil(info.resetAfter / 1000),
          limit: info.limit,
          windowMs: this.windowMs,
        });
      }

      next();
    };
  }

  /**
   * Manually reset the rate limit for a given IP / key.
   * Useful for admin routes or test teardown.
   */
  async reset(rawKey) {
    const key = this.keyPrefix + rawKey;
    await this.redis.del(key);
    await this.redis.del(key + ":seq");
  }

  /**
   * Fetch current stats for a key without counting a new request.
   */
  async stats(rawKey) {
    const key = this.keyPrefix + rawKey;
    const now = Date.now();

    try {
      await this.redis.zremrangebyscore(key, "-inf", now - this.windowMs);
      const count = await this.redis.zcard(key);
      const oldest = await this.redis.zrange(key, 0, 0, "WITHSCORES");
      const resetAfter =
        oldest.length > 1
          ? this.windowMs - (now - parseInt(oldest[1], 10))
          : this.windowMs;

      return {
        key: rawKey,
        count,
        remaining: Math.max(0, this.max - count),
        resetAfter,
        limit: this.max,
        windowMs: this.windowMs,
      };
    } catch (err) {
      return null;
    }
  }

  /** Gracefully close the Redis connection */
  async close() {
    await this.redis.quit();
  }
}

module.exports = SlidingWindowRateLimiter;
