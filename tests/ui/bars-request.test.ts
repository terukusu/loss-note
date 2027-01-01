// 足の依頼の純関数（#404・設計書 C121）: 段の状態（保存した取引だけで決める）・見え方・応答の印の検査・理由の文。値はすべて架空
import { describe, expect, it } from 'vitest';
import type { BarsTryReason, StoredTrade } from '../../core/record';
import {
  answerBarsRequestState,
  answerTimesSavedText,
  BARS_REQUEST_TEXT,
  barsRequestIds,
  barsRequestPath,
  barsRequestState,
  barsRequestView,
  cannotText,
  chartStatusText,
  enterTimeHref,
  FAILURE_FIX,
  FAILURE_NEXT,
  FAILURE_TEXT,
  FAILURE_UNKNOWN,
  failureFixHrefs,
  failureFixOf,
  hasEntryTime,
  parseBarsRequest,
  shotHref,
  TIMES_SAVED_TEXT,
  TRY_REASONS,
  TRY_TEXT,
} from '../../ui/src/lib/bars-request';
import { answeredPlain, at, plainPending } from './helpers/bars-examples';

const DAY = '2026-01-15';
const NO_SOURCE = { kind: 'cannot', reason: 'noSource', product: 'other' } as const;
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

  it('時刻あり・印だけ（アプリに取得元が無い）→ cannot', () => {
    expect(barsRequestState(plain({ barsRequest: { requestedAt: 1_800_000_000_000 } }))).toEqual({
      ...NO_SOURCE,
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

describe('chartStatusText（AI に聞くへ渡す文。#504）', () => {
  it('どの理由でも文があり、道具の上限（120 字・60 字）に収まる', () => {
    const at = 1;
    const reasons = [
      ...TRY_REASONS.map((reason) => ({ requestedAt: at, tried: { reason, at } })),
      ...Object.keys(FAILURE_TEXT).map((reason) => ({ requestedAt: at, failure: { reason, at } })),
      { requestedAt: at },
      undefined,
    ];
    for (const barsRequest of reasons) {
      const t = plain(barsRequest ? { barsRequest } : {});
      const c = chartStatusText(t);
      expect(c.text.length).toBeGreaterThan(5);
      expect(c.text.length).toBeLessThanOrEqual(120);
      expect((c.next ?? '').length).toBeLessThanOrEqual(60);
    }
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
      ...NO_SOURCE,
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
      next: null,
      action: { label: T.request, op: 'request', busy: false },
      shot: false,
      error: null,
    });
  });
  it('アプリでは作れない: 言い切る文と理由・スクショの道・［もう一度作る］ も ［取り消す］ も無い（#441）', () => {
    expect(barsRequestView(NO_SOURCE, idle)).toEqual({
      line: 'チャートの作成は、利用できません',
      tone: 'hint',
      next: '相場データの取得元がありません',
      action: null,
      shot: true,
      error: null,
    });
  });
  it('付けられなかった: 理由の文・［もう一度依頼する］', () => {
    const v = barsRequestView({ kind: 'failed', reason: 'priceMismatch' }, idle);
    expect(v.line).toBe('チャートの価格がイン・決済と合いませんでした');
    expect(v.action).toEqual({ label: 'もう一度作る', op: 'request', busy: false });
    expect(v.tone).toBe('failed');
    expect(v.next).toBe('イン・決済を確認してから、もう一度作れます');
  });
  it('出せない: 文だけ・ボタンなし（誤りも出さない）', () => {
    expect(barsRequestView({ kind: 'noTime' }, { busy: 'request', error: 'x' })).toEqual({
      line: '時刻を入れるとチャートを作れます',
      tone: 'hint',
      next: null,
      action: null,
      shot: false,
      error: null,
    });
  });
  it('送っている間: ボタンは残したまま busy・誤りの文はそのまま出す', () => {
    expect(barsRequestView({ kind: 'ready' }, { busy: 'request', error: null }).action?.busy).toBe(
      true,
    );
    expect(barsRequestView(NO_SOURCE, { busy: null, error: 'E' }).error).toBe('E');
  });
});

// #417 AC-2: 4 つの状態の見出しの行の右端の操作と状態の行（表 2-1〜2-3・出せないの文）。部品の分岐（リンク / 同じ画面の欄へ / なし）は
// 部品のテスト（detail-bars-request・answer-bars-request）
describe('barsRequestView（#417 AC-2 の表）', () => {
  const idle = { busy: null, error: null } as const;
  it.each([
    ['2-1 出せる', { kind: 'ready' }, '［チャートを作る］', null, null],
    [
      '2-2 アプリでは作れない',
      { kind: 'cannot', reason: 'noSymbol', product: 'option' },
      null,
      'この取引のチャートは、アプリでは作れません',
      'このオプションに対応する相場データがありません',
    ],
    [
      '2-3 付けられなかった（priceMismatch）',
      { kind: 'failed', reason: 'priceMismatch' },
      '［もう一度作る］',
      'チャートの価格がイン・決済と合いませんでした',
      'イン・決済を確認してから、もう一度作れます',
    ],
    ['2-4〜2-6 出せない', { kind: 'noTime' }, null, '時刻を入れるとチャートを作れます', null],
  ] as const)('%s', (_n, state, action, line, next) => {
    const v = barsRequestView(state, idle);
    expect(v.action ? `［${v.action.label}］` : null).toBe(action);
    expect(v.line).toBe(line);
    expect(v.next).toBe(next);
  });
});

// #417 AC-7: 付けられなかった理由ごとの次にすること（6 つの理由と知らない理由の 7 通り）
describe('次にすること（#417 AC-7）', () => {
  const idle = { busy: null, error: null } as const;
  it.each([
    ['priceMismatch', 'イン・決済を確認してから、もう一度作れます'],
    ['currencyMismatch', '価格の通貨を確認してから、もう一度作れます'],
    ['noBarAtTime', '時刻を確認してから、もう一度作れます'],
    ['noSymbol', null],
    ['noBars', null],
    ['writeRejected', null],
    [null, null],
  ] as const)('理由 %s → %s', (reason, next) => {
    const v = barsRequestView({ kind: 'failed', reason }, idle);
    expect(v.next).toBe(next);
    // 理由の 1 行は今のまま（知らない理由は汎用の文）
    expect(v.line).toBe(reason === null ? FAILURE_UNKNOWN : FAILURE_TEXT[reason]);
  });
  it('表は本人が直せる 3 つの理由だけ', () => {
    expect(Object.keys(FAILURE_NEXT).sort()).toEqual(
      ['currencyMismatch', 'noBarAtTime', 'priceMismatch'].sort(),
    );
  });
});

// #417 AC-6: ［時刻だけ先に保存］ の後の結果の 1 行
describe('answerTimesSavedText（#417 AC-6）', () => {
  it.each([
    [
      '4-1 全部日付だけで開き・保存の後 出せる',
      { entries: ['2026-11-02'] },
      'ready',
      TIMES_SAVED_TEXT.toRequest,
    ],
    [
      '4-2 全部日付だけで開き・決済だけ入れた（出せないのまま）',
      { entries: ['2026-11-02'], exit: '2026-11-03' },
      'noTime',
      TIMES_SAVED_TEXT.plain,
    ],
    [
      '一部だけ日付だけ（開いたときから出せた）',
      { entries: [undefined, '2026-11-02'] },
      'ready',
      TIMES_SAVED_TEXT.plain,
    ],
    [
      '決済だけ日付だけ',
      { entries: [undefined], exit: '2026-11-03' },
      'ready',
      TIMES_SAVED_TEXT.plain,
    ],
    ['日付だけの欄なし', undefined, 'ready', TIMES_SAVED_TEXT.plain],
    ['段なし', { entries: ['2026-11-02'] }, null, TIMES_SAVED_TEXT.plain],
    ['エントリー 0（空の配列）', { entries: [] }, 'ready', TIMES_SAVED_TEXT.plain],
  ] as const)('%s', (_n, days, kind, text) => {
    expect(answerTimesSavedText(days, kind)).toBe(text);
  });
  it('文', () => {
    expect(TIMES_SAVED_TEXT).toEqual({
      plain: '時刻を保存しました',
      toRequest: '時刻を保存しました。上の「当時のチャート」からチャートを作れます',
    });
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
      noSymbol: 'この銘柄のチャートが見つかりませんでした',
      noBars: '保有した期間の足が見つかりませんでした',
      priceMismatch: 'チャートの価格がイン・決済と合いませんでした',
      currencyMismatch: 'チャートの通貨が価格の通貨と合いませんでした',
      noBarAtTime: 'エントリー・決済の時刻の足が見つかりませんでした',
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

// #417 のデザインレビュー 1: 答えの画面で日付だけのエントリーに時・分を入れて保存する前
describe('answerBarsRequestState の unsavedTime（#417 のデザインレビュー 1）', () => {
  it('出せないの取引で時・分を入れた間 → unsavedTime・文だけ・操作なし', () => {
    const t = plain({ entries: dayOnly });
    expect(answerBarsRequestState(t, true)).toEqual({ kind: 'unsavedTime' });
    expect(answerBarsRequestState(t, false)).toEqual({ kind: 'noTime' });
    const v = barsRequestView({ kind: 'unsavedTime' }, { busy: null, error: null });
    expect(v.line).toBe('時刻を保存するとチャートを作れます');
    expect(v.action).toBeNull();
  });
  it('出せないでない取引（出せる・依頼中・時刻も日付も無い）は替えない', () => {
    expect(answerBarsRequestState(plain(), true)).toEqual({ kind: 'ready' });
    expect(answerBarsRequestState(plain({ barsRequest: { requestedAt: 1 } }), true)).toEqual({
      ...NO_SOURCE,
    });
    expect(
      answerBarsRequestState(plain({ entries: [{ price: 1, quantity: 1 }] }), true),
    ).toBeNull();
  });
});

// #417 のデザインレビュー 2: 付けられなかったの直す場所への道
describe('failureFixOf・failureFixHrefs（#417 のデザインレビュー 2）', () => {
  const failed = (reason: keyof typeof FAILURE_TEXT | null) =>
    ({ kind: 'failed', reason }) as const;
  const hrefs = {
    record: '/trades/r1/edit',
    time: '/trades/r1/edit',
    instrument: '/settings/instruments',
  };
  it.each([
    ['priceMismatch', { label: 'イン・決済を直す', href: '/trades/r1/edit' }],
    ['currencyMismatch', { label: '銘柄の設定', href: '/settings/instruments' }],
    ['noBarAtTime', { label: '時刻を直す', href: '/trades/r1/edit' }],
    ['noSymbol', null],
    ['noBars', null],
    ['writeRejected', null],
    [null, null],
  ] as const)('詳細: %s → %j', (reason, want) => {
    expect(failureFixOf(failed(reason), { hrefs })).toEqual(want);
  });
  it('答えの画面: 時刻だけ同じ画面の欄へ・ほかの理由は文だけ', () => {
    const onTime = () => {};
    expect(failureFixOf(failed('noBarAtTime'), { onTime })).toEqual({
      label: '時刻を直す',
      press: onTime,
    });
    expect(failureFixOf(failed('priceMismatch'), { onTime })).toBeNull();
    expect(failureFixOf(failed('currencyMismatch'), { onTime })).toBeNull();
    expect(failureFixOf(failed('noBarAtTime'), {})).toBeNull();
  });
  it('付けられなかった以外の状態は null', () => {
    for (const st of [{ kind: 'ready' }, NO_SOURCE, { kind: 'noTime' }] as const)
      expect(failureFixOf(st, { hrefs })).toBeNull();
  });
  it('行き先: 答えのある直せる取引 = 編集・直せない = なし・振り返り待ち = 答えの画面・銘柄は設定', () => {
    expect(failureFixHrefs(plain(), true)).toEqual(hrefs);
    expect(failureFixHrefs(plain(), false)).toEqual({
      record: null,
      time: null,
      instrument: '/settings/instruments',
    });
    const p = plainPending('p9', { summary: null });
    expect(failureFixHrefs(p, false).record).toBe('/trades/p9/answer');
  });
  it('直す道は次にすることのある理由と同じ 3 つ・次にすることは 21 字まで（幅 360px で 1 行）', () => {
    expect(Object.keys(FAILURE_FIX).sort()).toEqual(Object.keys(FAILURE_NEXT).sort());
    for (const t of Object.values(FAILURE_NEXT))
      expect([...(t ?? '')].length).toBeLessThanOrEqual(21);
  });
});

// ［チャートを作る］ でその場で作る（#431・設計書 C128）
describe('作っている間・作れなかった理由（#431・#441）', () => {
  const idle = { busy: null, error: null } as const;

  it('作っている間は文だけ（4 秒を過ぎたら替わる）・操作なし・前の誤りや理由を残さない', () => {
    for (const st of [
      { kind: 'ready' },
      { kind: 'again', reason: 'unavailable' },
      { kind: 'failed', reason: 'priceMismatch' },
    ] as const) {
      const v = barsRequestView(st, { busy: 'request', error: 'E', making: true });
      expect(v).toEqual({
        line: 'チャートを作っています',
        tone: 'hint',
        next: null,
        action: null,
        shot: false,
        error: null,
      });
      expect(
        barsRequestView(st, { busy: 'request', error: null, making: true, slow: true }).line,
      ).toBe('時間がかかっています。お待ちください');
    }
  });

  const triedOf = (tried: BarsTryReason, over: Partial<StoredTrade> = {}) =>
    barsRequestState({
      ...plain({ barsRequest: { requestedAt: 1, tried: { reason: tried, at: 2 } } }),
      ...over,
    });

  it('理由は「作れない」「もう一度作れる」「直すと作れる」のどれか 1 つ。待てばできるとは言わない（#441）', () => {
    const kinds: Record<string, string> = {};
    for (const reason of ['noSymbol', 'noBars', ...Object.keys(TRY_TEXT)] as BarsTryReason[]) {
      const st = triedOf(reason);
      if (!st) throw new Error('段が無い');
      const v = barsRequestView(st, idle);
      expect([...(v.next ?? '')].length, v.next ?? '').toBeLessThanOrEqual(21);
      expect(`${v.line}${v.next}`).not.toMatch(/待ち|できたら|表示します/);
      kinds[reason] = `${st.kind}:${v.action?.label ?? (v.shot ? 'スクショ' : 'なし')}`;
    }
    expect(kinds).toEqual({
      noSymbol: 'cannot:スクショ',
      noBars: 'cannot:スクショ',
      priceMismatch: 'mismatch:なし',
      currencyMismatch: 'mismatch:もう一度作る',
      noBarAtTime: 'mismatch:なし',
      forming: 'again:もう一度作る',
      unavailable: 'again:もう一度作る',
      busy: 'again:もう一度作る',
      budget: 'again:もう一度作る',
    });
  });

  it('作れない理由は商品の形で言い分ける（オプション・限月つきの先物・ほか・時期・取得元なし）', () => {
    const texts = [
      cannotText('noSymbol', 'option'),
      cannotText('noSymbol', 'future'),
      cannotText('noSymbol', 'other'),
      cannotText('noBars', 'option'),
      cannotText('noSource', 'other'),
    ];
    expect(new Set(texts).size).toBe(5);
    const snap = plain().snapshot;
    const as = (productForm: string) =>
      triedOf('noSymbol', {
        snapshot: { ...snap, instrument: { ...snap.instrument, productForm } },
      } as never);
    expect(as('option')).toMatchObject({ kind: 'cannot', product: 'option' });
    expect(as('future')).toMatchObject({ kind: 'cannot', product: 'future' });
  });

  it('まだ試していない印は、取得元の有無で「利用できない」と「この銘柄は作れない」を分ける（#463）', () => {
    const mark = plain({ barsRequest: { requestedAt: 1 } });
    expect(barsRequestState(mark)).toEqual(NO_SOURCE);
    const st = barsRequestState({ ...mark, chartSources: true });
    expect(st).toEqual({ kind: 'cannot', reason: 'noSymbol', product: 'other' });
    if (st) expect(barsRequestView(st, idle).line).toBe(BARS_REQUEST_TEXT.cannot);
  });

  it('スクショの道: 振り返り待ち = 答えの画面・答えのある取引 = 編集のチャート・もうあれば出さない', () => {
    expect(shotHref(plain(), true)).toEqual({ href: '/trades/r1/edit?part=charts' });
    expect(shotHref(plain(), false)).toBeNull();
    expect(shotHref(plainPending('p9', { summary: null }), false)).toEqual({
      href: '/trades/p9/answer',
    });
    const shot = { ...plain(), charts: { entry: { mediaType: 'image/png', size: 1 } } };
    expect(shotHref(shot as never, true)).toBeNull();
  });

  it('取ったデータが合わないときの直す場所: 詳細は編集の画面へ・答えの画面は取引の欄のシート。ほかの状態には無い', () => {
    const st = (reason: BarsTryReason) => ({ kind: 'mismatch', reason }) as const;
    const hrefs = { record: '/r', time: '/t', instrument: '/i' };
    expect(failureFixOf(st('priceMismatch'), { hrefs })).toEqual({
      label: 'イン・決済を直す',
      href: '/r',
    });
    const open = () => {};
    expect(failureFixOf(st('priceMismatch'), { onRecord: open })).toEqual({
      label: 'イン・決済を直す',
      press: open,
    });
    expect(failureFixOf(st('currencyMismatch'), { onRecord: open })).toBeNull();
    expect(failureFixOf(NO_SOURCE, { hrefs })).toBeNull();
    expect(failureFixOf({ kind: 'again', reason: 'unavailable' }, { hrefs })).toBeNull();
    expect(
      failureFixOf({ kind: 'failed', reason: 'priceMismatch' }, { onRecord: open }),
    ).toBeNull();
  });

  it('今その場で作れる取引（chartNow）は、古い理由を出さずに ［チャートを作る］ へ戻す', () => {
    const mark = plain({ barsRequest: { requestedAt: 1 } });
    expect(barsRequestState({ ...mark, chartNow: true })).toEqual({ kind: 'ready' });
    for (const reason of ['noSymbol', 'noBars'] as const) {
      expect(triedOf(reason)).toMatchObject({ kind: 'cannot', reason });
      expect(triedOf(reason, { chartNow: true })).toEqual({ kind: 'ready' });
      // 手元の道具が書いた理由（failure）も同じ
      const t = plain({ barsRequest: { requestedAt: 1, failure: { reason, at: 2 } } });
      expect(barsRequestState(t)).toMatchObject({ kind: 'cannot', reason });
      expect(barsRequestState({ ...t, chartNow: true })).toEqual({ kind: 'ready' });
    }
    expect(triedOf('busy', { chartNow: true })).toEqual({ kind: 'again', reason: 'busy' });
  });

  it('知らない理由・崩れた形は理由なし', () => {
    for (const tried of [{ reason: 'novel', at: 1 }, null, 'x', { reason: 3 }])
      expect(parseBarsRequest({ requestedAt: 1, tried })).toEqual({ requestedAt: 1 });
  });
});
