// PDF の標準の暗号化（Standard security handler の RC4。V 1・2 / R 2・3・40〜128 ビット）を解く純関数（#391・設計書 C107 の
// 「#391 の追記」・ADR-0033 の「#391 の追記」）。DOM・通信なし。Web Crypto に MD5・RC4 が無いので自前で持つ。
// - 鍵: Algorithm 2（パスワード 32 バイト + O + P + ID の 1 つ目 → MD5。R3 は 50 回重ねる）
// - 利用者のパスワードの確かめ: Algorithm 4（R2）・Algorithm 5（R3）。所有者のパスワードは Algorithm 7 で利用者のパスワードに
//   戻してから同じ確かめ（オーナーが持つのがどちらでも開く）
// - オブジェクトごとの鍵: MD5(鍵 + オブジェクトの番号 3 バイト + 世代 2 バイト) の先頭 min(n + 5, 16) バイト
// - パスワードは PDFDocEncoding の範囲（0xFF 以下の字をそのまま 1 バイト）。ほかの字を含めば開かない（null = 違う）
// - パスワード・鍵を戻り値の外・例外の文・ログに出さない（呼ぶ側も局所変数だけで持つ）
// AES（V 4 以上）は扱わない（呼ぶ側が「読めない」にする）
// - 仕事の予算（pdf-budget.ts）を渡せば、MD5 の 1 ブロック・RC4 の 1 バイト・つなぐ 1 部分ごとに進める
import type { WorkBudget } from './pdf-budget';

/** 32 バイトに満たないパスワードを埋める決まった並び（PDF 1.4 の 3.5.2） */
// 予算の外（決まった 32 バイト）
const PAD = Uint8Array.from([
  0x28, 0xbf, 0x4e, 0x5e, 0x4e, 0x75, 0x8a, 0x41, 0x64, 0x00, 0x4e, 0x56, 0xff, 0xfa, 0x01, 0x08,
  0x2e, 0x2e, 0x00, 0xb6, 0xd0, 0x68, 0x3e, 0x80, 0x2f, 0x0c, 0xa9, 0xfe, 0x64, 0x53, 0x69, 0x7a,
]);

// --- MD5（RFC 1321） ---

const S = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14,
  20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10, 15, 21, 6,
  10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];
// 予算の外（決まった 64 個）
const K = Array.from(
  { length: 64 },
  (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) >>> 0,
);

/** MD5 の 16 バイト */
export function md5(data: Uint8Array, budget?: WorkBudget): Uint8Array {
  const len = data.length;
  const total = (((len + 8) >>> 6) + 1) << 6;
  const buf = new Uint8Array(total);
  buf.set(data);
  buf[len] = 0x80;
  const bits = len * 8;
  const view = new DataView(buf.buffer);
  view.setUint32(total - 8, bits >>> 0, true);
  view.setUint32(total - 4, Math.floor(bits / 2 ** 32) >>> 0, true);
  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;
  const m = new Uint32Array(16);
  for (let off = 0; off < total; off += 64) {
    budget?.tick('md5', 64);
    // 予算の外（16 語）
    for (let i = 0; i < 16; i++) m[i] = view.getUint32(off + i * 4, true);
    let a = a0;
    let b = b0;
    let c = c0;
    let d = d0;
    // 予算の外（64 段）
    for (let i = 0; i < 64; i++) {
      let f: number;
      let g: number;
      if (i < 16) {
        f = (b & c) | (~b & d);
        g = i;
      } else if (i < 32) {
        f = (d & b) | (~d & c);
        g = (5 * i + 1) % 16;
      } else if (i < 48) {
        f = b ^ c ^ d;
        g = (3 * i + 5) % 16;
      } else {
        f = c ^ (b | ~d);
        g = (7 * i) % 16;
      }
      const x = (a + f + (K[i] as number) + (m[g] as number)) >>> 0;
      const s = S[i] as number;
      a = d;
      d = c;
      c = b;
      b = (b + ((x << s) | (x >>> (32 - s)))) >>> 0;
    }
    a0 = (a0 + a) >>> 0;
    b0 = (b0 + b) >>> 0;
    c0 = (c0 + c) >>> 0;
    d0 = (d0 + d) >>> 0;
  }
  const out = new Uint8Array(16);
  const ov = new DataView(out.buffer);
  ov.setUint32(0, a0, true);
  ov.setUint32(4, b0, true);
  ov.setUint32(8, c0, true);
  ov.setUint32(12, d0, true);
  return out;
}

// --- RC4 ---

/** RC4 で暗号化 / 復号（同じ操作） */
export function rc4(key: Uint8Array, data: Uint8Array, budget?: WorkBudget): Uint8Array {
  const s = new Uint8Array(256);
  // 予算の外（256 個）
  for (let i = 0; i < 256; i++) s[i] = i;
  let j = 0;
  // 予算の外（256 個）
  for (let i = 0; i < 256; i++) {
    j = (j + (s[i] as number) + (key[i % key.length] as number)) & 0xff;
    const t = s[i] as number;
    s[i] = s[j] as number;
    s[j] = t;
  }
  const out = new Uint8Array(data.length);
  let i = 0;
  j = 0;
  for (let k = 0; k < data.length; k++) {
    budget?.tick('rc4');
    i = (i + 1) & 0xff;
    j = (j + (s[i] as number)) & 0xff;
    const t = s[i] as number;
    s[i] = s[j] as number;
    s[j] = t;
    out[k] = (data[k] as number) ^ (s[((s[i] as number) + (s[j] as number)) & 0xff] as number);
  }
  return out;
}

const concat = (...parts: readonly Uint8Array[]): Uint8Array => {
  // 予算の外（部分はどれも呼ぶ所で決まった 2〜4 個）
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  // 予算の外（同じ）
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

// 予算の外（鍵は 16 バイトまで）
const xorKey = (key: Uint8Array, n: number): Uint8Array => key.map((b) => b ^ n);

/** パスワード → 32 バイト（PDFDocEncoding。0xFF を超える字を含めば null） */
export function padPassword(password: string, budget?: WorkBudget): Uint8Array | null {
  const bytes: number[] = [];
  for (const ch of password) {
    budget?.tick('bytes');
    const c = ch.codePointAt(0) as number;
    if (c > 0xff) return null;
    bytes.push(c);
  }
  const head = bytes.slice(0, 32);
  // 予算の外（32 バイトまで）
  return concat(Uint8Array.from(head), PAD.subarray(0, 32 - head.length));
}

/** 標準の暗号化の辞書の値（O・U・P・R・鍵の長さ（バイト）・trailer の ID の 1 つ目） */
export interface StandardEncryption {
  readonly revision: 2 | 3;
  /** 鍵の長さ（バイト。5〜16） */
  readonly keyLength: number;
  readonly owner: Uint8Array;
  readonly user: Uint8Array;
  readonly permissions: number;
  readonly id: Uint8Array;
}

/** Algorithm 2: 32 バイトに埋めたパスワード → 文書の鍵 */
function documentKey(padded: Uint8Array, e: StandardEncryption, b?: WorkBudget): Uint8Array {
  const p = new Uint8Array(4);
  new DataView(p.buffer).setInt32(0, e.permissions | 0, true);
  let hash = md5(concat(padded, e.owner.subarray(0, 32), p, e.id), b);
  const n = e.keyLength;
  // 予算の外（50 回。md5 が数える）
  if (e.revision >= 3) for (let i = 0; i < 50; i++) hash = md5(hash.subarray(0, n), b);
  return hash.slice(0, n);
}

const sameBytes = (a: Uint8Array, b: Uint8Array, n: number): boolean => {
  if (a.length < n || b.length < n) return false;
  // 予算の外（32 バイトまで）
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return false;
  return true;
};

/** Algorithm 4 / 5: 鍵で U を作り直して確かめる */
function userKeyIfMatches(
  padded: Uint8Array,
  e: StandardEncryption,
  b?: WorkBudget,
): Uint8Array | null {
  const key = documentKey(padded, e, b);
  if (e.revision === 2) return sameBytes(rc4(key, PAD, b), e.user, 32) ? key : null;
  let x = rc4(key, md5(concat(PAD, e.id), b), b);
  // 予算の外（19 回。rc4 が数える）
  for (let i = 1; i <= 19; i++) x = rc4(xorKey(key, i), x, b);
  return sameBytes(x, e.user, 16) ? key : null;
}

/** Algorithm 7: 所有者のパスワード → 32 バイトの利用者のパスワード */
function userFromOwner(padded: Uint8Array, e: StandardEncryption, b?: WorkBudget): Uint8Array {
  let hash = md5(padded, b);
  // 予算の外（50 回。md5 が数える）
  if (e.revision >= 3) for (let i = 0; i < 50; i++) hash = md5(hash, b);
  const key = hash.slice(0, e.keyLength);
  const o = e.owner.subarray(0, 32);
  if (e.revision === 2) return rc4(key, o, b);
  let x: Uint8Array = o;
  // 予算の外（20 回。rc4 が数える）
  for (let i = 19; i >= 0; i--) x = rc4(xorKey(key, i), x, b);
  return x;
}

/**
 * パスワード → 文書の鍵（利用者のパスワードか所有者のパスワードで開けば鍵、違えば null）。空のパスワードも同じ道で確かめる
 * （利用者のパスワードが空の PDF は聞かずに開ける）
 */
export function authenticate(
  password: string,
  e: StandardEncryption,
  budget?: WorkBudget,
): Uint8Array | null {
  const padded = padPassword(password, budget);
  if (padded === null) return null;
  return (
    userKeyIfMatches(padded, e, budget) ??
    userKeyIfMatches(userFromOwner(padded, e, budget), e, budget)
  );
}

/** オブジェクトごとの鍵（RC4） */
export function objectKey(
  key: Uint8Array,
  num: number,
  gen: number,
  budget?: WorkBudget,
): Uint8Array {
  // 予算の外（決まった 5 バイト）
  const tail = Uint8Array.from([
    num & 0xff,
    (num >>> 8) & 0xff,
    (num >>> 16) & 0xff,
    gen & 0xff,
    (gen >>> 8) & 0xff,
  ]);
  return md5(concat(key, tail), budget).slice(0, Math.min(key.length + 5, 16));
}
