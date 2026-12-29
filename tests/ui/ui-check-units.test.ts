import { describe, expect, it } from 'vitest';
import { RECORD_STATES } from '../../scripts/ui-check/record-states.mjs';
import {
  coverageErrors,
  recordUnitOf,
  reviewUnitOf,
  UNIT_IDS,
  unitOfPath,
  unitsForChanges,
} from '../../scripts/ui-check/units.mjs';

/**
 * 画面の検査の単位への振り分け（#226）。全部の状態がちょうど 1 つの単位に入り、変えたファイルから流す単位が決まる
 */
describe('画面の検査の単位', () => {
  it('どの画面・状態も、ちょうど 1 つの知っている単位に入る', () => {
    expect(coverageErrors()).toEqual([]);
  });

  it('単位に振り分けていない状態を足すと、その名前が誤りに出る', () => {
    RECORD_STATES.push({ slug: 'record-99-new', name: '足した状態' });
    try {
      expect(coverageErrors()).toEqual([
        '記録する画面の状態 record-99-new の単位が無い（units.mjs の RECORD_UNIT）',
      ]);
    } finally {
      RECORD_STATES.pop();
    }
    expect(coverageErrors()).toEqual([]);
  });

  it('画面のパスから単位が決まる', () => {
    expect(unitOfPath('/')).toBe('home');
    expect(unitOfPath('/record')).toBe('record');
    expect(unitOfPath('/trades/x-d1')).toBe('detail');
    expect(unitOfPath('/trades/x-d1/edit')).toBe('edit');
    expect(unitOfPath('/review?period=7d')).toBe('review');
    expect(unitOfPath('/review/table?period=7d')).toBe('review-more');
    expect(unitOfPath('/settings/accounts')).toBe('settings-accounts');
    expect(unitOfPath('/settings/ai-usage')).toBe('settings');
    expect(unitOfPath('/no-such')).toBeNull();
  });

  it('状態の slug から単位が決まり、知らない slug は null', () => {
    expect(recordUnitOf('record-8-read')).toBe('record-read');
    expect(recordUnitOf('record-11-info-tap')).toBe('sheets');
    expect(recordUnitOf('record-no-such')).toBeNull();
    expect(reviewUnitOf('review-7d')).toBe('review');
    expect(reviewUnitOf('review-info')).toBe('review-more');
    expect(reviewUnitOf('review-insight')).toBe('review-insight');
    expect(reviewUnitOf('review-trades')).toBe('review-insight');
    expect(reviewUnitOf('review-no-such')).toBeNull();
  });

  it('変えたファイルから流す単位を選ぶ', () => {
    // 明細の時間帯の純関数 → 明細の単位だけ
    expect(unitsForChanges(['ui/src/lib/statement-tz.ts'])).toEqual({
      units: ['record-read', 'record-rows'],
      allBy: [],
    });
    // 振り返りの画面 → 振り返りの 3 つとホーム
    expect(unitsForChanges(['ui/src/pages/Review.tsx']).units).toEqual([
      'home',
      'review',
      'review-more',
      'review-insight',
    ]);
    // 設定の状態の一覧 → 設定の 2 つの単位（口座・銘柄の状態も入っている）
    expect(unitsForChanges(['scripts/ui-check/settings-states.mjs']).units).toEqual([
      'settings',
      'settings-accounts',
    ]);
    // 足の部品 → オプションの手順と、足の画面を測る記録する・詳細・編集の単位
    expect(unitsForChanges(['ui/src/components/LegList.tsx']).units).toEqual([
      'detail',
      'edit',
      'record',
      'option',
    ]);
    // 単位のファイル → その単位
    expect(unitsForChanges(['scripts/ui-check/screens/trades.mjs']).units).toEqual(['trades']);
    // API・文書だけ → 流す単位なし
    expect(unitsForChanges(['api/src/loss_note_api/routes.py', 'docs/design.md']).units).toEqual(
      [],
    );
  });

  it('共有の部品・トークン・検査の共有のファイル・どの規則にも当たらない画面のソースは全部の単位', () => {
    for (const f of [
      'ui/src/styles/tokens.css',
      'ui/src/components/Button.tsx',
      'ui/src/layout/Shell.tsx',
      'core/judge.ts',
      'scripts/ui-check/base.mjs',
      'scripts/ui-check.mjs',
    ]) {
      const got = unitsForChanges([f]);
      expect(got.units, f).toEqual(UNIT_IDS);
      expect(got.allBy, f).toEqual([f]);
    }
  });
});

describe('日付だけの時刻の変更で流す単位（#393）', () => {
  it('date-only-view・core の date-only は一覧・ホーム・詳細・編集・答え・形・会話・設定', () => {
    for (const f of ['ui/src/lib/date-only-view.ts', 'core/date-only.ts']) {
      const units = new Set(unitsForChanges([f]).units);
      for (const u of ['trades', 'home', 'detail', 'edit', 'answer', 'forms', 'chat', 'settings'])
        expect(units.has(u), `${f} ${u}`).toBe(true);
    }
  });
});

describe('戻るの仕組みの変更で流す単位（#323）', () => {
  it('back-stack・back-layers・router・tab-nav は shell・chat・sheets', () => {
    for (const f of [
      'ui/src/lib/back-stack.ts',
      'ui/src/lib/back-layers.ts',
      'ui/src/lib/router.tsx',
      'ui/src/lib/tab-nav.ts',
    ]) {
      const units = new Set(unitsForChanges([f]).units);
      for (const u of ['shell', 'chat', 'sheets']) expect(units.has(u)).toBe(true);
    }
  });

  it('router・tab-nav は detail も（1 つ下と同じ行き先へ戻る BK326。#326）', () => {
    for (const f of ['ui/src/lib/router.tsx', 'ui/src/lib/tab-nav.ts']) {
      expect(unitsForChanges([f]).units).toContain('detail');
    }
    expect(unitsForChanges(['ui/src/lib/back-layers.ts']).units).not.toContain('detail');
  });

  it('#325: 説明のシート・開き直しの控え・場所の登録・用語集の画面は chat・sheets', () => {
    for (const f of [
      'ui/src/components/InfoSheet.tsx',
      'ui/src/lib/info-resume.ts',
      'ui/src/lib/place-resume.ts',
      'ui/src/pages/Glossary.tsx',
    ]) {
      const units = new Set(unitsForChanges([f]).units);
      for (const u of ['chat', 'sheets']) expect(units.has(u)).toBe(true);
    }
  });
});

describe('振り返り待ちに答えを入れる画面の単位（#370）', () => {
  it('1 件の画面のパスは answer の単位', () => {
    expect(unitOfPath('/trades/px-1/answer')).toBe('answer');
    expect(unitOfPath('/trades/px-1/answer?done=2')).toBe('answer');
    expect(UNIT_IDS).toContain('answer');
  });

  it('1 件の画面・列の純関数はその単位とホーム・詳細、編集の画面の部品と記録する画面の部品は answer も', () => {
    // 横・広いの 2 列は形の単位の FF16（#370 のデザインレビュー 1）
    expect(unitsForChanges(['ui/src/pages/TradeAnswer.tsx']).units).toEqual([
      'home',
      'detail',
      'answer',
      'forms',
    ]);
    expect(unitsForChanges(['ui/src/lib/answer-queue.ts']).units).toEqual([
      'home',
      'detail',
      'answer',
      'forms',
    ]);
    expect(unitsForChanges(['ui/src/styles/record.css']).units).toContain('forms');
    // 足のデータから描いたチャート（#386・#387）: 答えの画面・取引の詳細・編集と形の単位
    for (const f of [
      'ui/src/components/BarsChart.tsx',
      'ui/src/lib/bars-chart.ts',
      'ui/src/lib/bars-controller.ts',
      'ui/src/styles/bars.css',
    ])
      expect(unitsForChanges([f]).units, f).toEqual(['detail', 'edit', 'answer', 'forms']);
    // 保有中の含み損益（#445・C138）: 取引の詳細と形の単位
    for (const f of ['ui/src/components/OpenPnl.tsx', 'core/open-pnl.ts'])
      expect(unitsForChanges([f]).units, f).toEqual(['detail', 'forms']);
    // 足の依頼（#404・C121）: 取引の詳細・答えの画面と形の単位（編集の画面には出さない）
    for (const f of [
      'ui/src/components/BarsRequest.tsx',
      'ui/src/lib/bars-request.ts',
      'ui/src/lib/bars-request-controller.ts',
    ])
      expect(unitsForChanges([f]).units, f).toEqual(['detail', 'answer', 'forms']);
    expect(unitsForChanges(['ui/src/lib/edit-controller.ts']).units).toContain('answer');
    expect(unitsForChanges(['ui/src/components/RecordParts.tsx']).units).toContain('answer');
    expect(unitsForChanges(['ui/src/components/HomeCards.tsx']).units).toEqual(['home', 'answer']);
    expect(unitsForChanges(['scripts/ui-check/screens/answer.mjs']).units).toEqual(['answer']);
  });
});

describe('約定の履歴から取り込む画面の単位（#364）', () => {
  it('/record/import は import の単位・組み方と画面の変更は import と形の単位', () => {
    expect(unitOfPath('/record/import')).toBe('import');
    expect(UNIT_IDS).toContain('import');
    expect(unitsForChanges(['ui/src/pages/RecordImport.tsx']).units).toEqual(
      expect.arrayContaining(['import', 'forms']),
    );
    expect(unitsForChanges(['ui/src/lib/fill-import.ts']).units).toEqual(['import', 'forms']);
    expect(unitsForChanges(['core/fill-match.ts']).units).toEqual(['import', 'forms']);
    expect(unitsForChanges(['ui/src/styles/import.css']).units).toEqual(['import', 'forms']);
    // 決済済み取引の PDF の読みと画面の検査の PDF（#391）
    expect(unitsForChanges(['ui/src/lib/fill-pdf.ts']).units).toEqual(['import', 'forms']);
    expect(unitsForChanges(['ui/src/lib/pdf-parse.ts']).units).toEqual(['import', 'forms']);
    expect(unitsForChanges(['tests/fixtures/pdf/ui-check-locked.pdf']).units).toEqual([
      'import',
      'forms',
    ]);
    expect(unitsForChanges(['ui/src/pages/Record.tsx']).units).toContain('import');
    expect(unitsForChanges(['scripts/ui-check/screens/import.mjs']).units).toEqual(['import']);
  });
});
