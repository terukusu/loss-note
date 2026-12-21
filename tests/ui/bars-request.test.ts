// 足の依頼の純関数（#404・設計書 C121）: 段の状態（保存した取引だけで決める）・見え方・応答の印の検査・理由の文。値はすべて架空
import { describe, expect, it } from 'vitest';
import type { StoredTrade } from '../../core/record';
import {
  answerBarsRequestState,
  BARS_REQUEST_TEXT,
  barsRequestIds,
  barsRequestPath,
  barsRequestState,
  barsRequestView,
  enterTimeHref,
  FAILURE_TEXT,
  FAILURE_UNKNOWN,
  hasEntryTime,
  parseBarsRequest,
} from '../../ui/src/lib/bars-request';
import { answeredPlain, at, plainPending } from './helpers/bars-examples';

const DAY = '2026-01-15';
/** 要約の無い答えのある取引（エントリーの形と印を差し替える） */
function plain(
  over: { entries?: readonly Record<string, unknown>[]; barsRequest?: unknown } = {},
): StoredTrade {
  const t = answeredPlain('r1', { summary: null });
  const record = over.entries
    ? ({ ...t.record, entries: over.entries } as unknown as StoredTrade['record'])
    : t.record;
  return {
    ...t,
    record,
    ...(over.barsRequest === undefined ? {} : { barsRequest: over.barsRequest }),
  } as StoredTrade;
}
const dayOnly = [{ price: 100.6, quantity: 1, day: DAY }];
const mixed = [
  { price: 100.6, quantity: 1, day: DAY },
  { price: 100.8, quantity: 1, time: at(9, 30) },
];

describe('barsRequestState（契約の表）', () => {
  it('取引が無い → null', () => {
    expect(barsRequestState(null)).toBeNull();
  });

  it('要約 bars の鍵がある → 印・エントリーの時刻によらず null', () => {
    const withBars = answeredPlain('r2');
    expect(barsRequestState(withBars)).toBeNull();
    expect(barsRequestState({ ...withBars, barsRequest: { requestedAt: 1 } })).toBeNull();
    const day = plain({ entries: dayOnly });
    expect(
      barsRequestState({ ...day, bars: (withBars as { bars: unknown }).bars } as StoredTrade),
    ).toBeNull();
  });

  it('日付だけのエントリー → noTime（印があっても）', () => {
    expect(barsRequestState(plain({ entries: dayOnly }))).toEqual({ kind: 'noTime' });
    expect(barsRequestState(plain({ entries: dayOnly, barsRequest: { requestedAt: 5 } }))).toEqual({
      kind: 'noTime',
    });
  });

  it('日付だけと時刻の混ざったエントリー・印なし → ready', () => {
    expect(barsRequestState(plain({ entries: mixed }))).toEqual({ kind: 'ready' });
  });

  it('時刻あり・印 {requestedAt} → requested', () => {
    expect(barsRequestState(plain({ barsRequest: { requestedAt: 1_800_000_000_000 } }))).toEqual({
      kind: 'requested',
    });
  });

  it('時刻あり・印に理由 → failed（理由つき）', () => {
    const t = plain({
      barsRequest: { requestedAt: 1, failure: { reason: 'priceMismatch', at: 2 } },
    });
    expect(barsRequestState(t)).toEqual({ kind: 'failed', reason: 'priceMismatch' });
  });

  it('知らない理由の文字 → failed・reason null（文は汎用）', () => {
    const t = plain({
      barsRequest: { requestedAt: 1, failure: { reason: 'somethingNew', at: 2 } },
    });
    const s = barsRequestState(t);
    expect(s).toEqual({ kind: 'failed', reason: null });
    expect(barsRequestView(s as never, { busy: null, error: null }).line).toBe(FAILURE_UNKNOWN);
  });

  it('崩れた印（数でない時刻）→ 印なしと同じ ready', () => {
    expect(barsRequestState(plain({ barsRequest: { requestedAt: 'x' } }))).toEqual({
      kind: 'ready',
    });
  });

  it('振り返り待ち（要約なし・時刻あり）→ ready', () => {
    expect(barsRequestState(plainPending('p1', { summary: null }))).toEqual({ kind: 'ready' });
  });

  it('原資産の価格の無い振り返り待ち（C108。価格なし・時刻あり）→ ready', () => {
    const t = plainPending('p2', { summary: null });
    const { side: _s, ...rec } = t.record as unknown as Record<string, unknown>;
    const noPrice = {
      ...t,
      record: { ...rec, entries: [{ quantity: 1, time: at(9, 12) }] },
    } as unknown as StoredTrade;
    expect(barsRequestState(noPrice)).toEqual({ kind: 'ready' });
  });

  it('入力を書き換えない', () => {
    const t = plain({ barsRequest: { requestedAt: 1, failure: { reason: 'noBars', at: 2 } } });
    const before = JSON.stringify(t);
    barsRequestState(t);
    expect(JSON.stringify(t)).toBe(before);
  });
});

describe('answerBarsRequestState（答えの画面）', () => {
  it('出せないは日付だけのエントリーがある取引だけ（時刻も日付も無い取引は段なし）', () => {
    expect(answerBarsRequestState(plain({ entries: dayOnly }))).toEqual({ kind: 'noTime' });
    expect(answerBarsRequestState(plain({ entries: [{ price: 100.6, quantity: 1 }] }))).toBeNull();
    // 詳細では出す（編集の画面で時刻を入れられる）
    expect(barsRequestState(plain({ entries: [{ price: 100.6, quantity: 1 }] }))).toEqual({
      kind: 'noTime',
    });
  });
  it('ほかの状態は詳細と同じ', () => {
    expect(answerBarsRequestState(plain())).toEqual({ kind: 'ready' });
    expect(answerBarsRequestState(plain({ barsRequest: { requestedAt: 1 } }))).toEqual({
      kind: 'requested',
    });
    expect(answerBarsRequestState(answeredPlain('r9'))).toBeNull();
    expect(answerBarsRequestState(null)).toBeNull();
  });
});

describe('hasEntryTime', () => {
  it('時刻のあるエントリーが 1 つでもあれば true', () => {
    expect(hasEntryTime(plain().record)).toBe(true);
    expect(hasEntryTime(plain({ entries: mixed }).record)).toBe(true);
    expect(hasEntryTime(plain({ entries: dayOnly }).record)).toBe(false);
    expect(hasEntryTime(plain({ entries: [] }).record)).toBe(false);
  });
});

describe('barsRequestView（4 つの状態 × 送っている間・誤り）', () => {
  const T = BARS_REQUEST_TEXT;
  const idle = { busy: null, error: null } as const;
  it('出せる: 文なし・［チャートを作る］', () => {
    expect(barsRequestView({ kind: 'ready' }, idle)).toEqual({
      line: null,
      tone: 'hint',
      badge: null,
      action: { label: T.request, op: 'request', busy: false },
      error: null,
    });
  });
  it('依頼中: 「チャートを依頼中」・［取り消す］（読み上げは「チャートの依頼を取り消す」）', () => {
    expect(barsRequestView({ kind: 'requested' }, idle)).toEqual({
      line: 'チャートを依頼中です。付くとここに表示されます',
      tone: 'hint',
      badge: '依頼中',
      action: {
        label: '依頼を取り消す',
        name: 'チャートの依頼を取り消す',
        op: 'cancel',
        busy: false,
        quiet: true,
      },
      error: null,
    });
  });
  it('付けられなかった: 理由の文・［もう一度依頼する］', () => {
    const v = barsRequestView({ kind: 'failed', reason: 'priceMismatch' }, idle);
    expect(v.line).toBe('足の価格が記録と合いませんでした');
    expect(v.action).toEqual({ label: 'もう一度依頼する', op: 'request', busy: false });
    expect(v.tone).toBe('failed');
  });
  it('出せない: 文だけ・ボタンなし（誤りも出さない）', () => {
    expect(barsRequestView({ kind: 'noTime' }, { busy: 'request', error: 'x' })).toEqual({
      line: 'エントリーの時刻を入れるとチャートを作れます',
      tone: 'hint',
      badge: null,
      action: null,
      error: null,
    });
  });
  it('送っている間: ボタンは残したまま busy・誤りの文はそのまま出す', () => {
    expect(barsRequestView({ kind: 'ready' }, { busy: 'request', error: null }).action?.busy).toBe(
      true,
    );
    expect(barsRequestView({ kind: 'requested' }, { busy: null, error: 'E' }).error).toBe('E');
  });
});

describe('parseBarsRequest', () => {
  it.each([
    [null],
    [undefined],
    ['x'],
    [{}],
    [{ requestedAt: Number.NaN }],
    [{ requestedAt: Number.POSITIVE_INFINITY }],
    [{ requestedAt: 1, failure: null }],
    [{ requestedAt: 1, failure: { reason: 3, at: 1 } }],
    [{ requestedAt: 1, failure: { reason: 'noBars', at: 'x' } }],
  ])('崩れた形 %j → null', (v) => {
    expect(parseBarsRequest(v)).toBeNull();
  });
  it('理由なし・既知の理由・知らない理由', () => {
    expect(parseBarsRequest({ requestedAt: 1 })).toEqual({ requestedAt: 1 });
    expect(parseBarsRequest({ requestedAt: 1, failure: { reason: 'noBars', at: 2 } })).toEqual({
      requestedAt: 1,
      failure: { reason: 'noBars', at: 2 },
    });
    expect(parseBarsRequest({ requestedAt: 1, failure: { reason: 'zzz', at: 2 } })).toEqual({
      requestedAt: 1,
      failure: { reason: null, at: 2 },
    });
  });
});

describe('enterTimeHref（詳細の出せないから時刻を入れに行く先）', () => {
  it('答えのある取引: 直せれば編集の画面・直せなければ null', () => {
    const t = plain({ entries: dayOnly });
    expect(enterTimeHref(t, true)).toBe('/trades/r1/edit');
    expect(enterTimeHref(t, false)).toBeNull();
  });
  it('振り返り待ち: 日付だけのエントリーがあれば答えの画面・無ければ null', () => {
    const p = plainPending('p9', { summary: null });
    const withDay = {
      ...p,
      record: { ...p.record, entries: dayOnly },
    } as unknown as StoredTrade;
    expect(enterTimeHref(withDay, false)).toBe('/trades/p9/answer');
    const noDay = {
      ...p,
      record: { ...p.record, entries: [{ price: 1, quantity: 1 }] },
    } as unknown as StoredTrade;
    expect(enterTimeHref(noDay, true)).toBeNull();
  });
});

describe('理由の文・経路・id', () => {
  it('6 つの理由すべてに決まった文', () => {
    expect(FAILURE_TEXT).toEqual({
      noSymbol: '銘柄に合うチャートが見つかりませんでした',
      noBars: 'その期間の足がありませんでした',
      priceMismatch: '足の価格が記録と合いませんでした',
      currencyMismatch: '足の通貨が記録と合いませんでした',
      noBarAtTime: '取引の時刻の足がありませんでした',
      writeRejected: 'チャートを保存できませんでした',
    });
  });
  it('経路は ID を encode する', () => {
    expect(barsRequestPath('a/b')).toBe('/api/trades/a%2Fb/bars-request');
  });
  it('id は当時の足の <prefix>-bars と重ならない', () => {
    const d = barsRequestIds('detail');
    expect(d.section).toBe('detail-bars-request');
    expect(Object.values(d)).not.toContain('detail-bars');
    expect(barsRequestIds('answer').action).toBe('answer-bars-request-action');
  });
});
