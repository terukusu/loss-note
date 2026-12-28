// 公開の相場データの記号の表（API の chart_symbols.py。#431・設計書 C128）と core の「同じ物」の読み（C93）を突き合わせる fixture。
// API のテスト（api/tests/test_chart_symbols.py）が同じ例を通す。変わったら
// `UPDATE_FIXTURES=1 npx vitest run tests/core/chart-symbols-fixture.test.ts` で書き直す。名前は架空の登録の例
import { describe, expect, it } from 'vitest';
import { ALIAS_GROUPS, CRYPTO_GROUPS, readInstrumentName } from '../../core/instrument-guess';

const node = (
  globalThis as unknown as {
    process: {
      env: Record<string, string | undefined>;
      getBuiltinModule(id: 'node:fs'): {
        readFileSync(p: URL, enc: 'utf8'): string;
        writeFileSync(p: URL, data: string): void;
      };
    };
  }
).process;
const fs = node.getBuiltinModule('node:fs');
const FIXTURE = new URL('../fixtures/records/chart-symbols.json', import.meta.url);

const NAMES = [
  '日本225',
  '日本225円',
  '日本225ドル',
  'NKY',
  '日本225 CFD',
  '日本225（CFD）',
  '日経 225',
  'ＪＰ２２５',
  'JP225',
  '日経225先物',
  '日経225先物 27/03',
  '日経225mini',
  '日経225オプション',
  '米国500',
  'S&P500',
  'US500',
  'ナスダック100',
  '米国ナスダック100',
  'US100',
  'ドル円',
  '米ドル/円',
  'USD/JPY',
  'USDJPY',
  'ユーロ/米ドル',
  'ユーロドル',
  'EUR/USD',
  'ポンド/米ドル',
  '英ポンド/米ドル',
  'GBPUSD',
  'ユーロ/円',
  'EUR/JPY',
  'ポンド/円',
  '豪ドル/円',
  '円ドル',
  '金',
  '金スポット',
  'XAUUSD',
  '銀',
  'WTI原油',
  '原油',
  'ブレント原油',
  'ビットコイン',
  'BTCUSD',
  'BTC/USD',
  'BTC/JPY',
  'BTC円',
  'イーサリアム',
  'NYダウ',
  '米国30',
  'VIX',
  'ドイツ40',
  'TOPIX',
  '架空指数X',
  '',
];

describe('公開の相場データの記号の fixture', () => {
  it('core の読みと別名の表と同じ（ずれたら UPDATE_FIXTURES=1 で書き直す）', () => {
    const built = {
      groups: Object.fromEntries(
        [...ALIAS_GROUPS, ...CRYPTO_GROUPS].map((g) => [g.id, { kind: g.kind, names: g.aliases }]),
      ),
      cases: NAMES.map((name) => {
        const r = readInstrumentName(name, { year: 2027, month: 1 });
        return {
          name,
          id: r.identity?.id ?? null,
          derivative: r.option || r.form === 'future' || r.contractMonth !== undefined,
        };
      }),
    };
    const json = `${JSON.stringify(built, null, 2)}\n`;
    if (node.env.UPDATE_FIXTURES === '1') fs.writeFileSync(FIXTURE, json);
    expect(JSON.parse(fs.readFileSync(FIXTURE, 'utf8'))).toEqual(built);
  });
});
