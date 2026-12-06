/**
 * XXH64, which Substrate's `Twox64Concat` and `Twox128` hashers are made of.
 * A small version over `bigint`, for the few short keys a light client builds;
 * no package in the dependency tree has one.
 */
const MASK = (1n << 64n) - 1n;
const PRIME_1 = 11400714785074694791n;
const PRIME_2 = 14029467366897019727n;
const PRIME_3 = 1609587929392839161n;
const PRIME_4 = 9650029242287828579n;
const PRIME_5 = 2870177450012600261n;

function rotateLeft(value: bigint, bits: bigint): bigint {
    return ((value << bits) | (value >> (64n - bits))) & MASK;
}

function readLittleEndian(bytes: Uint8Array, offset: number, length: number) {
    let value = 0n;
    for (let index = length - 1; index >= 0; index--)
        value = (value << 8n) | BigInt(bytes[offset + index]);
    return value;
}

function round(accumulator: bigint, input: bigint): bigint {
    return (
        (rotateLeft((accumulator + input * PRIME_2) & MASK, 31n) * PRIME_1) &
        MASK
    );
}

function mergeRound(hash: bigint, value: bigint): bigint {
    return ((hash ^ round(0n, value)) * PRIME_1 + PRIME_4) & MASK;
}

/** XXH64 of `bytes` under `seed`. */
export function xxhash64(bytes: Uint8Array, seed: bigint): bigint {
    const length = bytes.length;
    let offset = 0;
    let hash: bigint;
    if (length >= 32) {
        let v1 = (seed + PRIME_1 + PRIME_2) & MASK;
        let v2 = (seed + PRIME_2) & MASK;
        let v3 = seed;
        let v4 = (seed - PRIME_1) & MASK;
        for (; offset <= length - 32; offset += 32) {
            v1 = round(v1, readLittleEndian(bytes, offset, 8));
            v2 = round(v2, readLittleEndian(bytes, offset + 8, 8));
            v3 = round(v3, readLittleEndian(bytes, offset + 16, 8));
            v4 = round(v4, readLittleEndian(bytes, offset + 24, 8));
        }
        hash =
            (rotateLeft(v1, 1n) +
                rotateLeft(v2, 7n) +
                rotateLeft(v3, 12n) +
                rotateLeft(v4, 18n)) &
            MASK;
        for (const value of [v1, v2, v3, v4]) hash = mergeRound(hash, value);
    } else hash = (seed + PRIME_5) & MASK;
    hash = (hash + BigInt(length)) & MASK;
    for (; offset <= length - 8; offset += 8) {
        hash ^= round(0n, readLittleEndian(bytes, offset, 8));
        hash = (rotateLeft(hash, 27n) * PRIME_1 + PRIME_4) & MASK;
    }
    if (offset <= length - 4) {
        hash ^= (readLittleEndian(bytes, offset, 4) * PRIME_1) & MASK;
        hash = (rotateLeft(hash, 23n) * PRIME_2 + PRIME_3) & MASK;
        offset += 4;
    }
    for (; offset < length; offset++) {
        hash ^= (BigInt(bytes[offset]) * PRIME_5) & MASK;
        hash = (rotateLeft(hash, 11n) * PRIME_1) & MASK;
    }
    hash ^= hash >> 33n;
    hash = (hash * PRIME_2) & MASK;
    hash ^= hash >> 29n;
    hash = (hash * PRIME_3) & MASK;
    hash ^= hash >> 32n;
    return hash;
}

/** The 8 bytes of `value`, little endian. */
function littleEndianBytes(value: bigint): Uint8Array {
    const bytes = new Uint8Array(8);
    for (let index = 0; index < 8; index++)
        bytes[index] = Number((value >> BigInt(8 * index)) & 0xffn);
    return bytes;
}

/** Substrate's `Twox128` of `text`: XXH64 under seeds 0 and 1, each little endian. */
export function twox128(text: string): Uint8Array {
    const bytes = new TextEncoder().encode(text);
    return Uint8Array.from([
        ...littleEndianBytes(xxhash64(bytes, 0n)),
        ...littleEndianBytes(xxhash64(bytes, 1n))
    ]);
}

/** Substrate's `Twox64Concat` of `key`: its XXH64 little endian, then the key itself. */
export function twox64Concat(key: Uint8Array): Uint8Array {
    return Uint8Array.from([...littleEndianBytes(xxhash64(key, 0n)), ...key]);
}
