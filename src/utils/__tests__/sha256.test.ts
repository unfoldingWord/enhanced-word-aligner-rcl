import { createHash } from 'crypto';
import { sha256Bytes, sha256Hex } from '@/utils/sha256';

const nodeSha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex').toUpperCase();
const toHex = (b: Uint8Array) => Array.from(b).map(x => x.toString(16).padStart(2, '0')).join('').toUpperCase();

describe('sha256', () => {
    // lengths around the 55/56/64-byte padding boundaries, plus multi-block and non-ASCII
    const inputs = [
        '', 'abc', '0',
        'a'.repeat(55), 'a'.repeat(56), 'a'.repeat(63), 'a'.repeat(64), 'a'.repeat(65),
        'abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq',
        'ἐν ἀρχῇ ἦν ὁ λόγος — בְּרֵאשִׁית בָּרָא — తెలుగు',
        '\\id 1JN\n\\c 1\n\\v 1 '.repeat(5000),
    ];

    test.each(inputs.map(s => [s.slice(0, 20), s]))('pure-JS matches node crypto: %j', (_label, s) => {
        expect(toHex(sha256Bytes(new TextEncoder().encode(s as string)))).toBe(nodeSha(s as string));
    });

    test('known vector', () => {
        expect(toHex(sha256Bytes(new TextEncoder().encode('abc'))))
            .toBe('BA7816BF8F01CFEA414140DE5DAE2223B00361A396177A9CB410FF61F20015AD');
    });

    test('sha256Hex uses fallback when crypto.subtle is missing', async () => {
        const original = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
        Object.defineProperty(globalThis, 'crypto', { value: {}, configurable: true });
        try {
            expect(await sha256Hex('hello')).toBe(nodeSha('hello'));
        } finally {
            if (original) Object.defineProperty(globalThis, 'crypto', original);
            else delete (globalThis as any).crypto;
        }
    });

    test('sha256Hex with crypto.subtle (if present) gives the same result', async () => {
        expect(await sha256Hex('hello')).toBe(nodeSha('hello'));
    });
});
