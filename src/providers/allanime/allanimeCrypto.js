const crypto = require('crypto');
const { ALLANIME_DEFAULT_PASSPHRASE, HEX_MAP } = require('./allanimeConstants');

/**
 * Derives the AES-256-CTR key from the passphrase using SHA-256.
 * @param {string} [passphrase]
 * @returns {Buffer}
 */
function deriveKey(passphrase = process.env.ALLANIME_PASSPHRASE || ALLANIME_DEFAULT_PASSPHRASE) {
    return crypto.createHash('sha256').update(passphrase).digest();
}

/**
 * Decode the obfuscated hex URL (from ani-cli provider_init).
 * Each pair of hex digits maps through HEX_MAP.
 * @param {string} hex
 * @returns {string}
 */
function decodeHexUrl(hex) {
    if (!hex || typeof hex !== 'string') return '';
    let result = '';
    for (let i = 0; i < hex.length; i += 2) {
        const pair = hex.substring(i, i + 2).toLowerCase();
        result += HEX_MAP[pair] || '';
    }
    // The /clock path needs .json appended
    return result.replace(/\/clock$/, '/clock.json');
}

/**
 * Decrypt the "tobeparsed" blob (AES-256-CTR, from ani-cli).
 * @param {string} base64Blob
 * @param {Buffer} [key]
 * @returns {Array<{ name: string, url: string }>}
 */
function decodeTobeParsed(base64Blob, key = deriveKey()) {
    if (!base64Blob || typeof base64Blob !== 'string') return [];

    try {
        const buf = Buffer.from(base64Blob, 'base64');
        if (buf.length <= 12) return [];

        const iv = buf.subarray(0, 12);
        // AES-256-CTR with counter starting at 2 (matches ani-cli)
        const ctrIv = Buffer.concat([iv, Buffer.from('00000002', 'hex')]);
        const decipher = crypto.createDecipheriv('aes-256-ctr', key, ctrIv);
        const plainBuf = Buffer.concat([decipher.update(buf.subarray(12)), decipher.final()]);
        const plain = plainBuf.toString('utf8');

        // Parse "sourceUrl":"--<hex>" and "sourceName":"<name>" pairs
        const results = [];
        const re = /"sourceUrl":"--([^"]*)".*?"sourceName":"([^"]*)"/g;
        let m;
        while ((m = re.exec(plain)) !== null) {
            results.push({
                name: m[2],
                url: decodeHexUrl(m[1]),
            });
        }
        return results;
    } catch (err) {
        console.error('[AllAnimeCrypto] Failed to decrypt tobeparsed blob:', err.message);
        return [];
    }
}

module.exports = {
    deriveKey,
    decodeHexUrl,
    decodeTobeParsed,
};
