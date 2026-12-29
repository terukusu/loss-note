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

// 先物・オプションの名前（#443・C137。API は日経225 だけ指数の足で代用する）。core の読みと違ってよい名前は API のテストが理由つきで持つ
const DERIVATIVES = [
  '日経225先物',
  '日経225先物 27/03',
  '日経225先物(2703)',
  '日経225先物 2027年3月限',
  '日経225先物 2027年6月限 ラージ',
  '日経225mini',
  '日経225 mini 2703',
  '日経225mini 27年3月限',
  '日経225ミニ 3月限',
  '日経225マイクロ先物',
  'マイクロ日経225',
  '日経平均先物',
  'JP225 FUT MAR27',
  'Nikkei 225 Futures Mar 2027',
  '日経225オプション',
  '日経225ミニオプション',
  '日経225OP',
  '日経225オプ',
  '日経VI先物',
  '日経平均VI先物 27/03',
  '日経300先物',
  '日経平均配当指数先物',
  '日経225ドル建て先物',
  'JPX日経400先物',
  'TOPIX先物',
  'グロース250先物 27/03',
  'NYダウ先物',
  'S&P500先物',
  'E-mini S&P500 27/03',
  'ナスダック100先物',
  '金先物',
  'WTI原油先物 27/03',
  '架空指数X先物',
];

const REF = { year: 2027, month: 1 };

describe('公開の相場データの記号の fixture', () => {
  it('core の読みと別名の表と同じ（ずれたら UPDATE_FIXTURES=1 で書き直す）', () => {
    const built = {
      groups: Object.fromEntries(
        [...ALIAS_GROUPS, ...CRYPTO_GROUPS].map((g) => [g.id, { kind: g.kind, names: g.aliases }]),
      ),
      derivatives: DERIVATIVES.map((name) => {
        const r = readInstrumentName(name, REF);
        return { name, id: r.identity?.id ?? null, option: r.option };
      }),
      cases: NAMES.map((name) => {
        const r = readInstrumentName(name, REF);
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
