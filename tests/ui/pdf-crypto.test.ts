// PDF の標準の暗号化（#391）。MD5 は RFC 1321 の付録の 7 つの値、RC4 は広く知られた 3 つの値で固定する。
// 鍵の作りとオブジェクトの鍵は、合成の PDF（helpers/pdf-builder.ts。架空の値）を pypdf 6.19.0 で暗号化した写し
// （tests/fixtures/pdf/rc4-128-pypdf.pdf・rc4-40-pypdf.pdf。利用者のパスワード fake-user-pw・所有者 fake-owner-pw）を
// 本番の読みで開けることで、別の実装と突き合わせる。作り方: `PdfWriter(clone_from=PdfReader(plain)).encrypt(
// user_password=…, owner_password=…, algorithm="RC4-128" | "RC4-40")`（pypdf は依存に足さない）
import { describe, expect, it } from 'vitest';
import { authenticate, md5, objectKey, padPassword, rc4 } from '../../ui/src/lib/pdf-crypto';
import { isDict, isStr, parsePdf } from '../../ui/src/lib/pdf-parse';
import { buildPdf, closedDealsPages, deal } from './helpers/pdf-builder';

const node = (
  globalThis as unknown as {
    process: { getBuiltinModule(id: 'node:fs'): { readFileSync(p: URL): Uint8Array } };
  }
).process;
const fs = node.getBuiltinModule('node:fs');
const fixture = (name: string) =>
  new Uint8Array(fs.readFileSync(new URL(`../fixtures/pdf/${name}`, import.meta.url)));

const ascii = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

describe('md5（RFC 1321 の付録 A.5）', () => {
  it.each([
    ['', 'd41d8cd98f00b204e9800998ecf8427e'],
    ['a', '0cc175b9c0f1b6a831c399e269772661'],
    ['abc', '900150983cd24fb0d6963f7d28e17f72'],
    ['message digest', 'f96b697d7cb7938d525a2f31aaf161d0'],
    ['abcdefghijklmnopqrstuvwxyz', 'c3fcd3d76192e4007dfb496cca67e13b'],
    [
      'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789',
      'd174ab98d277d9f5a5611c2c9f419d9f',
    ],
    [
      '12345678901234567890123456789012345678901234567890123456789012345678901234567890',
      '57edf4a22be3c955ac49da2e2107b67a',
    ],
  ])('%j', (input, want) => {
    expect(hex(md5(ascii(input)))).toBe(want);
  });

  it('64 バイトの境目の前後でも決まった長さ', () => {
    for (const n of [55, 56, 63, 64, 65, 119, 120]) expect(md5(new Uint8Array(n))).toHaveLength(16);
  });
});

describe('rc4', () => {
  it.each([
    ['Key', 'Plaintext', 'bbf316e8d940af0ad3'],
    ['Wiki', 'pedia', '1021bf0420'],
    ['Secret', 'Attack at dawn', '45a01f645fc35b383552544b9bf5'],
  ])('%s / %s', (key, text, want) => {
    expect(hex(rc4(ascii(key), ascii(text)))).toBe(want);
    // 同じ操作で戻る
    expect(rc4(ascii(key), rc4(ascii(key), ascii(text)))).toEqual(ascii(text));
  });
});

describe('padPassword', () => {
  it('32 バイトに埋める・32 バイトで切る・0xFF を超える字は null', () => {
    expect(padPassword('')).toHaveLength(32);
    expect(hex(padPassword('') as Uint8Array).slice(0, 8)).toBe('28bf4e5e');
    expect((padPassword('ab') as Uint8Array).slice(0, 3)).toEqual(
      Uint8Array.from([0x61, 0x62, 0x28]),
    );
    expect(padPassword('x'.repeat(40))).toEqual(ascii('x'.repeat(32)));
    expect(padPassword('é')?.[0]).toBe(0xe9);
    expect(padPassword('あ')).toBeNull();
  });
});

describe('objectKey', () => {
  it('鍵の長さ + 5（16 まで）', () => {
    expect(objectKey(new Uint8Array(5), 1, 0)).toHaveLength(10);
    expect(objectKey(new Uint8Array(16), 1, 0)).toHaveLength(16);
  });
});

describe('authenticate（pypdf で暗号化した合成の PDF）', () => {
  it.each(['rc4-128-pypdf.pdf', 'rc4-40-pypdf.pdf'])('%s', (name) => {
    const doc = parsePdf(fixture(name));
    const e = doc.encryption;
    if (e === null || e === 'unsupported') throw new Error('暗号化');
    expect(e.revision).toBe(name.includes('128') ? 3 : 2);
    expect(authenticate('', e)).toBeNull();
    expect(authenticate('fake-user-pw!', e)).toBeNull();
    expect(authenticate('あ', e)).toBeNull();
    const user = authenticate('fake-user-pw', e);
    const owner = authenticate('fake-owner-pw', e);
    expect(user).not.toBeNull();
    // 所有者のパスワードからも同じ鍵（Algorithm 7）
    expect(owner).toEqual(user);
  });
});

describe('authenticate（組み立ての暗号化）', () => {
  it.each([
    { revision: 3 as const, bits: 128 },
    { revision: 3 as const, bits: 40 },
    { revision: 3 as const, bits: 64 },
    { revision: 2 as const },
  ])('%j', async (spec) => {
    const bytes = await buildPdf(closedDealsPages({ pages: [[deal()]] }), {
      encrypt: { user: 'fake-pass', owner: 'fake-owner', ...spec },
    });
    const doc = parsePdf(bytes);
    const e = doc.encryption;
    if (e === null || e === 'unsupported') throw new Error('暗号化');
    expect(authenticate('fake-pass', e)).not.toBeNull();
    expect(authenticate('fake-owner', e)).toEqual(authenticate('fake-pass', e));
    expect(authenticate('fake-pas', e)).toBeNull();
    // 文字列も解ける（/Info の /Title）
    const key = authenticate('fake-pass', e) as Uint8Array;
    const info = doc.withKey(key).resolve(doc.trailer.v.get('Info'));
    const title = isDict(info) ? info.v.get('Title') : undefined;
    expect(isStr(title) ? new TextDecoder().decode(title.v) : null).toBe('架空の決済済み取引');
  });

  it('空の利用者のパスワードは空で開く', async () => {
    const bytes = await buildPdf(closedDealsPages({ pages: [[deal()]] }), {
      encrypt: { user: '', owner: 'fake-owner' },
    });
    const e = parsePdf(bytes).encryption;
    if (e === null || e === 'unsupported') throw new Error('暗号化');
    expect(authenticate('', e)).not.toBeNull();
  });
});
