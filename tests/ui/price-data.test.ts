// 価格のデータの取得元と画面の対応（#463・設計書 C141）。fixture は api/tests/test_price_sources.py が登録した取り出し元から作る
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { barsSourceBody, barsUnit, IV_SYMBOL, indexNameOf } from '../../ui/src/lib/bars-chart';
import {
  CHART_NO_SOURCE_TEXT,
  OPTION_PRICES_TEXT,
  VI_PRICES_TEXT,
} from '../../ui/src/lib/price-data';

const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const { charts } = JSON.parse(read('tests/fixtures/records/price-sources.json')) as {
  charts: { source: string; symbol: string; nikkei225: string | null }[];
};

describe('登録した足の取り出し元', () => {
  it.each(charts)('$source: 出どころの説明と、日経225 の値だと分かる記号がある', (c) => {
    expect(barsSourceBody({ source: c.source, symbol: c.symbol })).toContain(c.source);
    // 日経225 を扱わない取り出し元は null
    if (c.nikkei225 !== null) {
      expect(indexNameOf({ source: c.source, symbol: c.nikkei225 }, 'option')).toBe('日経225');
    }
  });

  it('IV の足（#484）: 記号が API と同じで、値は %。日経225 の値とは言わない', () => {
    const iv = charts.filter((c) => c.source === 'BigQuery');
    expect(iv.map((c) => c.symbol)).toEqual([IV_SYMBOL]);
    expect(charts.map((c) => barsUnit(c) === '%')).toEqual(charts.map((c) => iv.includes(c)));
    expect(indexNameOf({ source: 'BigQuery', symbol: IV_SYMBOL }, null)).toBe('日経225 の IV');
  });

  it('画面の知らない取り出し元は、名前を言わない一般の文になる（抜けると上の検査が失敗する）', () => {
    expect(barsSourceBody({ source: 'Example', symbol: 'X' })).not.toContain('Example');
  });
});

describe('文書（docs/data-sources.md）', () => {
  const doc = read('docs/data-sources.md');

  it('画面の文をそのまま書いている', () => {
    for (const t of [
      ...Object.values(OPTION_PRICES_TEXT),
      ...Object.values(CHART_NO_SOURCE_TEXT),
      VI_PRICES_TEXT,
    ]) {
      expect(doc).toContain(t);
    }
  });

  it('README から 1 本たどれる', () => {
    expect(read('README.md').match(/\]\(docs\/data-sources\.md\)/g)).toHaveLength(1);
  });
});
