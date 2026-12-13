const dns = require('dns').promises;
const net = require('net');

/**
 * Checks whether an IPv4 address is in a private, loopback, or reserved range.
 * @param {string} ip
 * @returns {boolean}
 */
function isPrivateIPv4(ip) {
    const parts = ip.split('.').map(p => parseInt(p, 10));
    if (parts.length !== 4 || parts.some(isNaN)) return true;

    const [a, b, c, d] = parts;

    // 0.0.0.0/8 - Current network
    if (a === 0) return true;

    // 10.0.0.0/8 - Private
    if (a === 10) return true;

    // 100.64.0.0/10 - Shared address space (Carrier-grade NAT)
    if (a === 100 && b >= 64 && b <= 127) return true;

    // 127.0.0.0/8 - Loopback
    if (a === 127) return true;

    // 169.254.0.0/16 - Link-local / AWS/GCP/Azure metadata
    if (a === 169 && b === 254) return true;

    // 172.16.0.0/12 - Private
    if (a === 172 && b >= 16 && b <= 31) return true;

    // 192.0.0.0/24 - IETF Protocol Assignments
    if (a === 192 && b === 0 && c === 0) return true;

    // 192.0.2.0/24 - TEST-NET-1
    if (a === 192 && b === 0 && c === 2) return true;

    // 192.168.0.0/16 - Private
    if (a === 192 && b === 168) return true;

    // 198.18.0.0/15 - Benchmark testing
    if (a === 198 && (b === 18 || b === 19)) return true;

    // 198.51.100.0/24 - TEST-NET-2
    if (a === 198 && b === 51 && c === 100) return true;

    // 203.0.113.0/24 - TEST-NET-3
    if (a === 203 && b === 0 && c === 113) return true;

    // 224.0.0.0/4 - Multicast
    if (a >= 224 && a <= 239) return true;

    // 240.0.0.0/4 - Reserved (includes 255.255.255.255 broadcast)
    if (a >= 240) return true;

    return false;
}

/**
 * Checks whether an IPv6 address is private, loopback, or mapped.
 * @param {string} ip
 * @returns {boolean}
 */
function isPrivateIPv6(ip) {
    const lower = ip.toLowerCase();

    // Loopback
    if (lower === '::1' || lower === '0000:0000:0000:0000:0000:0000:0000:0001') return true;
    // Unspecified
    if (lower === '::') return true;

    // IPv4-mapped IPv6 (::ffff:127.0.0.1)
    if (lower.startsWith('::ffff:')) {
        const ipv4Part = lower.substring(7);
        if (net.isIPv4(ipv4Part)) {
            return isPrivateIPv4(ipv4Part);
        }
        return true;
    }

    // Link-local unicast (fe80::/10)
    if (lower.startsWith('fe8') || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb')) {
        return true;
    }

    // Unique local address (fc00::/7 -> fc00:: or fd00::)
    if (lower.startsWith('fc') || lower.startsWith('fd')) {
        return true;
    }

    return false;
}

/**
 * Validate that a given IP is safe and public.
 * @param {string} ip
 * @returns {boolean} true if safe, false if private/loopback/reserved
 */
function isSafeIP(ip) {
    if (net.isIPv4(ip)) {
        return !isPrivateIPv4(ip);
    }
    if (net.isIPv6(ip)) {
        return !isPrivateIPv6(ip);
    }
    return false;
}

/**
 * Validate a target URL and resolve its DNS to ensure it is not targeting internal resources.
 * Returns the resolved safe IP address and parsed URL, or throws an Error.
 * @param {string} urlStr
 * @returns {Promise<{ parsedUrl: URL, safeIp: string }>}
 */
async function validateAndResolveTargetUrl(urlStr) {
    if (!urlStr || typeof urlStr !== 'string') {
        throw new Error('Missing or invalid URL string');
    }

    let parsedUrl;
    try {
        parsedUrl = new URL(urlStr);
    } catch {
        throw new Error('Malformed URL format');
    }

    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
        throw new Error(`Invalid protocol "${parsedUrl.protocol}". Only HTTP and HTTPS are permitted.`);
    }

    const hostname = parsedUrl.hostname;
    if (!hostname) {
        throw new Error('URL has no hostname');
    }

    // If hostname is directly an IP literal
    if (net.isIP(hostname)) {
        if (!isSafeIP(hostname)) {
            throw new Error(`Access to private/loopback IP ${hostname} is blocked.`);
        }
        return { parsedUrl, safeIp: hostname };
    }

    // Block common localhost aliases directly
    const lowerHost = hostname.toLowerCase();
    if (lowerHost === 'localhost' || lowerHost.endsWith('.localhost') || lowerHost.endsWith('.local')) {
        throw new Error(`Access to ${hostname} is blocked.`);
    }

    // Resolve hostname DNS records
    let records;
    try {
        records = await dns.lookup(hostname, { all: true });
    } catch (err) {
        throw new Error(`Failed to resolve host ${hostname}: ${err.message}`);
    }

    if (!records || records.length === 0) {
        throw new Error(`Host ${hostname} resolved to no IP addresses.`);
    }

    // Verify all resolved IPs are safe
    for (const rec of records) {
        if (!isSafeIP(rec.address)) {
            throw new Error(`Host ${hostname} resolved to forbidden private IP ${rec.address}.`);
        }
    }

    return { parsedUrl, safeIp: records[0].address };
}

module.exports = {
    isPrivateIPv4,
    isPrivateIPv6,
    isSafeIP,
    validateAndResolveTargetUrl,
};
