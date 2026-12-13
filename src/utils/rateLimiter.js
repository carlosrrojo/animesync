/**
 * Lightweight in-memory sliding window rate limiter middleware for Express.
 *
 * @param {object} options
 * @param {number} options.windowMs - Time window in milliseconds
 * @param {number} options.max - Maximum requests allowed per window
 * @param {string} [options.message] - Error message on limit exceeded
 */
function createRateLimiter({ windowMs, max, message = 'Too many requests, please try again later.' }) {
    const hits = new Map();

    // Clean up expired entries every minute
    const interval = setInterval(() => {
        const now = Date.now();
        for (const [ip, records] of hits.entries()) {
            const valid = records.filter(timestamp => now - timestamp < windowMs);
            if (valid.length === 0) {
                hits.delete(ip);
            } else {
                hits.set(ip, valid);
            }
        }
    }, 60000);
    interval.unref();

    return function rateLimitMiddleware(req, res, next) {
        const ip = req.headers['x-forwarded-for']?.split(',')[0].trim() || req.socket.remoteAddress || 'unknown';
        const now = Date.now();

        const timestamps = hits.get(ip) || [];
        const recent = timestamps.filter(t => now - t < windowMs);

        if (recent.length >= max) {
            res.setHeader('Retry-After', Math.ceil(windowMs / 1000));
            return res.status(429).json({ error: message });
        }

        recent.push(now);
        hits.set(ip, recent);
        next();
    };
}

module.exports = createRateLimiter;
