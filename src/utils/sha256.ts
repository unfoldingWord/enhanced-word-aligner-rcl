/**
 * SHA-256 that works outside secure contexts.
 *
 * Browsers expose `crypto.subtle` only over HTTPS or on localhost. When the host app
 * is opened over plain HTTP from another machine (e.g. http://192.168.x.x:3000),
 * `crypto.subtle` is undefined. In that case we fall back to a pure-JS SHA-256 that
 * produces the identical digest, so SHAs already saved in IndexedDB stay valid.
 */

const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/**
 * Pure-JS SHA-256 of a byte array.
 * @param {Uint8Array} bytes - data to hash
 * @returns {Uint8Array} 32-byte digest
 */
export function sha256Bytes(bytes: Uint8Array): Uint8Array {
    const bitLength = bytes.length * 8;
    // message + 0x80 + zero padding + 8-byte length, rounded up to a multiple of 64
    const paddedLength = Math.ceil((bytes.length + 9) / 64) * 64;
    const padded = new Uint8Array(paddedLength);
    padded.set(bytes);
    padded[bytes.length] = 0x80;
    const view = new DataView(padded.buffer);
    // 64-bit big-endian length; split since bitLength can exceed 2^32
    view.setUint32(paddedLength - 8, Math.floor(bitLength / 0x100000000));
    view.setUint32(paddedLength - 4, bitLength >>> 0);

    const H = new Uint32Array([
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
    ]);
    const W = new Uint32Array(64);

    for (let offset = 0; offset < paddedLength; offset += 64) {
        for (let t = 0; t < 16; t++) {
            W[t] = view.getUint32(offset + t * 4);
        }
        for (let t = 16; t < 64; t++) {
            const w15 = W[t - 15];
            const w2 = W[t - 2];
            const s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3);
            const s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
            W[t] = (W[t - 16] + s0 + W[t - 7] + s1) | 0;
        }

        let a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
        for (let t = 0; t < 64; t++) {
            const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
            const ch = (e & f) ^ (~e & g);
            const temp1 = (h + S1 + ch + K[t] + W[t]) | 0;
            const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
            const maj = (a & b) ^ (a & c) ^ (b & c);
            const temp2 = (S0 + maj) | 0;
            h = g;
            g = f;
            f = e;
            e = (d + temp1) | 0;
            d = c;
            c = b;
            b = a;
            a = (temp1 + temp2) | 0;
        }
        H[0] += a; H[1] += b; H[2] += c; H[3] += d;
        H[4] += e; H[5] += f; H[6] += g; H[7] += h;
    }

    const out = new Uint8Array(32);
    const outView = new DataView(out.buffer);
    for (let i = 0; i < 8; i++) {
        outView.setUint32(i * 4, H[i]);
    }
    return out;
}

/**
 * SHA-256 of a string as uppercase hex. Uses `crypto.subtle` when available,
 * otherwise the pure-JS implementation (same result).
 * @param {string} data - text to hash (UTF-8 encoded)
 * @returns {Promise<string>} uppercase hex digest
 */
export async function sha256Hex(data: string): Promise<string> {
    const buffer = new TextEncoder().encode(data);
    let digest: Uint8Array;
    const subtle = (globalThis as any)?.crypto?.subtle;
    if (subtle?.digest) {
        try {
            digest = new Uint8Array(await subtle.digest('SHA-256', buffer));
        } catch (e) {
            digest = sha256Bytes(buffer);
        }
    } else {
        digest = sha256Bytes(buffer);
    }
    return Array.from(digest).map(b => b.toString(16).padStart(2, '0')).join('').toUpperCase();
}
