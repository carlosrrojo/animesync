const crypto = require('crypto');
const http = require('http');
const https = require('https');
const { validateAndResolveTargetUrl } = require('./utils/ssrfFilter');

// Deterministic or persistent secret for proxy token HMAC signing
const PROXY_SECRET = process.env.PROXY_SECRET || crypto.randomBytes(32).toString('hex');

/**
 * Sign an upstream URL and required headers into a time-limited proxy URL.
 * @param {string} targetUrl - Upstream media or playlist URL
 * @param {Record<string, string>} [headers] - Upstream headers to inject (e.g. Referer)
 * @param {number} [ttlSeconds=21600] - Token TTL in seconds (default 6 hours)
 * @returns {string} Relative proxy URL with signed token (/proxy/v1?t=...)
 */
function signProxyUrl(targetUrl, headers = {}, ttlSeconds = 21600) {
    const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
    const payload = {
        u: targetUrl,
        h: headers,
        e: exp,
    };

    const payloadB64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const signature = crypto.createHmac('sha256', PROXY_SECRET).update(payloadB64).digest('base64url');
    return `/proxy/v1?t=${payloadB64}.${signature}`;
}

/**
 * Verify and decode a proxy token.
 * @param {string} tokenString
 * @returns {{ targetUrl: string, headers: Record<string, string>, exp: number }}
 */
function verifyProxyToken(tokenString) {
    if (!tokenString || typeof tokenString !== 'string') {
        throw new Error('Missing token');
    }

    const dotIndex = tokenString.indexOf('.');
    if (dotIndex === -1) {
        throw new Error('Malformed token format');
    }

    const payloadB64 = tokenString.substring(0, dotIndex);
    const signature = tokenString.substring(dotIndex + 1);

    const expectedSig = crypto.createHmac('sha256', PROXY_SECRET).update(payloadB64).digest('base64url');
    if (!crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expectedSig))) {
        throw new Error('Invalid token signature');
    }

    let payload;
    try {
        payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    } catch {
        throw new Error('Failed to parse token payload');
    }

    const now = Math.floor(Date.now() / 1000);
    if (!payload.e || payload.e < now) {
        throw new Error('Token has expired');
    }

    if (!payload.u) {
        throw new Error('Token missing target URL');
    }

    return {
        targetUrl: payload.u,
        headers: payload.h || {},
        exp: payload.e,
    };
}

/**
 * Rewrite an M3U8 playlist content so that all relative and absolute
 * segment URLs, variant playlists, and key/map URIs are signed proxy URLs.
 * @param {string} m3u8Content - Raw M3U8 string
 * @param {string} playlistUrl - Absolute URL of the M3U8 playlist being parsed
 * @param {Record<string, string>} [headers] - Upstream headers to propagate to child URLs
 * @returns {string} Rewritten M3U8 content
 */
function rewriteM3u8(m3u8Content, playlistUrl, headers = {}) {
    if (!m3u8Content || !m3u8Content.includes('#EXTM3U')) {
        return m3u8Content;
    }

    const lines = m3u8Content.split('\n');
    const rewrittenLines = lines.map(line => {
        const trimmed = line.trim();

        // 1. Rewrite URI attributes inside tags like #EXT-X-KEY, #EXT-X-MAP, #EXT-X-MEDIA
        if (trimmed.startsWith('#')) {
            if (trimmed.includes('URI="')) {
                return line.replace(/URI="([^"]+)"/g, (match, uriValue) => {
                    try {
                        const resolved = new URL(uriValue, playlistUrl).toString();
                        return `URI="${signProxyUrl(resolved, headers)}"`;
                    } catch {
                        return match;
                    }
                });
            }
            return line;
        }

        // 2. Empty lines or whitespace
        if (!trimmed) {
            return line;
        }

        // 3. Segment or child playlist URI line
        try {
            const resolved = new URL(trimmed, playlistUrl).toString();
            return signProxyUrl(resolved, headers);
        } catch {
            return line;
        }
    });

    return rewrittenLines.join('\n');
}

/**
 * Express handler for /proxy/v1 requests.
 */
async function handleProxyRequest(req, res) {
    // 1. CORS Preflight
    if (req.method === 'OPTIONS') {
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept, Range');
        res.setHeader('Access-Control-Max-Age', '86400');
        return res.status(200).end();
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
        return res.status(405).send('Method Not Allowed');
    }

    // 2. Verify token
    const token = req.query.t;
    let decoded;
    try {
        decoded = verifyProxyToken(token);
    } catch (err) {
        return res.status(403).json({ error: `Forbidden: ${err.message}` });
    }

    const { targetUrl, headers } = decoded;

    // 3. Validate target URL and prevent SSRF
    let safeTarget;
    try {
        safeTarget = await validateAndResolveTargetUrl(targetUrl);
    } catch (err) {
        return res.status(403).json({ error: `SSRF Block: ${err.message}` });
    }

    // 4. Prepare upstream request
    const upstreamUrl = safeTarget.parsedUrl;
    const requestModule = upstreamUrl.protocol === 'https:' ? https : http;

    const outgoingHeaders = {
        'User-Agent': headers['User-Agent'] || 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:109.0) Gecko/20100101 Firefox/121.0',
        'Accept': '*/*',
    };

    // Inject required Referer or other custom headers
    if (headers.Referer) {
        outgoingHeaders['Referer'] = headers.Referer;
    }
    for (const [k, v] of Object.entries(headers)) {
        if (k.toLowerCase() !== 'host') {
            outgoingHeaders[k] = v;
        }
    }

    // Forward Range header if requested by client (essential for MP4 & video seeking)
    if (req.headers.range) {
        outgoingHeaders['Range'] = req.headers.range;
    }

    const requestOptions = {
        method: req.method,
        headers: outgoingHeaders,
        timeout: 10000,
    };

    const upstreamReq = requestModule.request(upstreamUrl.toString(), requestOptions, (upstreamRes) => {
        // Handle HTTP redirects (301, 302, 307, 308)
        if (upstreamRes.statusCode >= 300 && upstreamRes.statusCode < 400 && upstreamRes.headers.location) {
            let redirectLocation = upstreamRes.headers.location;
            try {
                const resolvedRedirect = new URL(redirectLocation, upstreamUrl).toString();
                // Issue a signed proxy URL for the redirect target
                const signedRedirect = signProxyUrl(resolvedRedirect, headers);
                res.setHeader('Location', signedRedirect);
                res.setHeader('Access-Control-Allow-Origin', '*');
                return res.status(upstreamRes.statusCode).end();
            } catch {
                return res.status(502).json({ error: 'Invalid upstream redirect URL' });
            }
        }

        // Set response CORS headers
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept, Range');
        res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Accept-Ranges, Content-Length, Content-Type');

        const contentType = upstreamRes.headers['content-type'] || '';
        const isM3u8 = contentType.includes('application/vnd.apple.mpegurl') ||
                       contentType.includes('application/x-mpegurl') ||
                       upstreamUrl.pathname.endsWith('.m3u8');
        const isVttPath = upstreamUrl.pathname.toLowerCase().endsWith('.vtt');

        // Forward status code
        res.status(upstreamRes.statusCode);

        // Copy upstream headers except hop-by-hop / CORS / CSP headers we control
        const excludeHeaders = [
            'access-control-allow-origin',
            'access-control-allow-methods',
            'access-control-allow-headers',
            'content-security-policy',
            'transfer-encoding',
            'connection',
            'keep-alive',
        ];
        for (const [hName, hVal] of Object.entries(upstreamRes.headers)) {
            if (!excludeHeaders.includes(hName.toLowerCase())) {
                res.setHeader(hName, hVal);
            }
        }

        if (isVttPath) {
            res.setHeader('Content-Type', 'text/vtt; charset=utf-8');
        }

        // If it's an M3U8 playlist and a GET request, buffer and rewrite child links
        if (isM3u8 && req.method === 'GET') {
            const chunks = [];
            upstreamRes.on('data', chunk => chunks.push(chunk));
            upstreamRes.on('end', () => {
                const bodyStr = Buffer.concat(chunks).toString('utf8');
                const rewritten = rewriteM3u8(bodyStr, upstreamUrl.toString(), headers);
                const rewrittenBuf = Buffer.from(rewritten, 'utf8');
                res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
                res.setHeader('Content-Length', rewrittenBuf.length);
                res.end(rewrittenBuf);
            });
            return;
        }

        // Sniff first chunk for WebVTT disguised as octet-stream/image (e.g. CDN subtitle tracks)
        const shouldSniffVtt = !isVttPath &&
            req.method === 'GET' &&
            upstreamRes.statusCode >= 200 &&
            upstreamRes.statusCode < 300 &&
            !contentType.includes('text/vtt') &&
            (contentType.includes('octet-stream') || contentType.includes('text/plain') || contentType.includes('image/') || !contentType);

        if (shouldSniffVtt) {
            let sentFirst = false;
            upstreamRes.once('data', (firstChunk) => {
                sentFirst = true;
                const head = firstChunk.subarray(0, 16).toString('utf8').replace(/^\uFEFF/, '');
                if (head.startsWith('WEBVTT')) {
                    res.setHeader('Content-Type', 'text/vtt; charset=utf-8');
                }
                res.write(firstChunk);
                upstreamRes.pipe(res);
            });
            upstreamRes.once('end', () => {
                if (!sentFirst && !res.writableEnded) {
                    res.end();
                }
            });
            return;
        }

        // Otherwise (segments, MP4 video chunks, keys), stream directly
        upstreamRes.pipe(res);
    });

    upstreamReq.on('timeout', () => {
        upstreamReq.destroy();
        if (!res.headersSent) {
            res.status(504).json({ error: 'Upstream gateway timeout' });
        }
    });

    upstreamReq.on('error', (err) => {
        console.error('[Proxy] Upstream error:', err.message);
        if (!res.headersSent) {
            res.status(502).json({ error: `Upstream request failed: ${err.message}` });
        }
    });

    upstreamReq.end();
}

module.exports = {
    PROXY_SECRET,
    signProxyUrl,
    verifyProxyToken,
    rewriteM3u8,
    handleProxyRequest,
};
