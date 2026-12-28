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
  enterTimeHref,
  FAILURE_FIX,
  FAILURE_NEXT,
  FAILURE_TEXT,
  FAILURE_UNKNOWN,
  failureFixHrefs,
  failureFixOf,
  hasEntryTime,
  parseBarsRequest,
  TIMES_SAVED_TEXT,
  TRY_TEXT,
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
      next: null,
      action: { label: T.request, op: 'request', busy: false },
      error: null,
    });
  });
  it('依頼中: 札「依頼中」+「チャートができたら、ここに表示します」・［取り消す］（読み上げは「チャートの作成を取り消す」）', () => {
    expect(barsRequestView({ kind: 'requested' }, idle)).toEqual({
      line: 'チャートができたら、ここに表示します',
      tone: 'hint',
      badge: '作成待ち',
      next: null,
      action: {
        label: '取り消す',
        name: 'チャートの作成を取り消す',
        op: 'cancel',
        busy: false,
        quiet: true,
      },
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
      badge: null,
      next: null,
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

// #417 AC-2: 4 つの状態の見出しの行の右端の操作と状態の行（表 2-1〜2-3・出せないの文）。部品の分岐（リンク / 同じ画面の欄へ / なし）は
// 部品のテスト（detail-bars-request・answer-bars-request）
describe('barsRequestView（#417 AC-2 の表）', () => {
  const idle = { busy: null, error: null } as const;
  it.each([
    ['2-1 出せる', { kind: 'ready' }, '［チャートを作る］', null, null, null],
    [
      '2-2 依頼中',
      { kind: 'requested' },
      '［取り消す］',
      '作成待ち',
      'チャートができたら、ここに表示します',
      null,
    ],
    [
      '2-3 付けられなかった（priceMismatch）',
      { kind: 'failed', reason: 'priceMismatch' },
      '［もう一度作る］',
      null,
      'チャートの価格がイン・決済と合いませんでした',
      'イン・決済を確認してから、もう一度作れます',
    ],
    ['2-4〜2-6 出せない', { kind: 'noTime' }, null, null, '時刻を入れるとチャートを作れます', null],
  ] as const)('%s', (_n, state, action, badge, line, next) => {
    const v = barsRequestView(state, idle);
    expect(v.action ? `［${v.action.label}］` : null).toBe(action);
    expect(v.badge).toBe(badge);
    expect(v.line).toBe(line);
    expect(v.next).toBe(next);
  });
  it('依頼中の取り消しは 1 段軽い重さ・読み上げ「チャートの作成を取り消す」', () => {
    const a = barsRequestView({ kind: 'requested' }, idle).action;
    expect(a?.quiet).toBe(true);
    expect(a?.name).toBe('チャートの作成を取り消す');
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
      kind: 'requested',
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
    for (const st of [{ kind: 'ready' }, { kind: 'requested' }, { kind: 'noTime' }] as const)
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
describe('作っている間・作成待ちの理由（#431）', () => {
  const idle = { busy: null, error: null } as const;

  it('作っている間は文だけ（4 秒を過ぎたら替わる）・操作なし・前の誤りや理由を残さない', () => {
    for (const st of [
      { kind: 'ready' },
      { kind: 'requested', tried: 'unavailable' },
      { kind: 'failed', reason: 'priceMismatch' },
    ] as const) {
      const v = barsRequestView(st, { busy: 'request', error: 'E', making: true });
      expect(v).toEqual({
        line: 'チャートを作っています',
        tone: 'hint',
        badge: null,
        next: null,
        action: null,
        error: null,
      });
      expect(
        barsRequestView(st, { busy: 'request', error: null, making: true, slow: true }).line,
      ).toBe('時間がかかっています。お待ちください');
    }
  });

  it('理由とこの後は 1 行に収まる長さ。待つ理由（札と ［取り消す］）と押す理由（［もう一度作る］ だけ）のどちらか 1 つ', () => {
    const kinds: Record<string, string> = {};
    for (const [reason, text] of Object.entries(TRY_TEXT)) {
      expect([...text].length, text).toBeLessThanOrEqual(21);
      const v = barsRequestView({ kind: 'requested', tried: reason as BarsTryReason }, idle);
      expect(v.line).toBe(text);
      if (v.badge === null) {
        expect([...(v.next ?? '')].length).toBeLessThanOrEqual(21);
        expect([v.action?.label, v.second]).toEqual(['もう一度作る', undefined]);
        kinds[reason] = '押す';
      } else {
        expect(v.badge).toBe('作成待ち');
        const other = ['priceMismatch', 'currencyMismatch', 'noBarAtTime'].includes(reason);
        expect(v.next).toBe(
          other
            ? '別のデータで作り、できたらここに表示します'
            : 'チャートができたら、ここに表示します',
        );
        expect(v.action?.label).toBe('取り消す');
        kinds[reason] = v.second ? `待つ + ${v.second.label}` : '待つ';
      }
    }
    expect(kinds).toEqual({
      noSymbol: '待つ',
      noBars: '待つ',
      priceMismatch: '待つ',
      currencyMismatch: '待つ + もう一度作る',
      noBarAtTime: '待つ',
      forming: '押す',
      unavailable: '押す',
      busy: '押す',
    });
  });

  it('取ったデータが合わないときの直す場所: 詳細は編集の画面へ・答えの画面は取引の欄のシート。ほかの待つ理由には無い', () => {
    const st = (tried: BarsTryReason) => ({ kind: 'requested', tried }) as const;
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
    expect(failureFixOf(st('noSymbol'), { hrefs })).toBeNull();
    expect(failureFixOf(st('unavailable'), { hrefs })).toBeNull();
    expect(
      failureFixOf({ kind: 'failed', reason: 'priceMismatch' }, { onRecord: open }),
    ).toBeNull();
  });

  it('まだ試していない作成待ちで、今その場で作れる銘柄（chartNow）は ［今すぐ作る］', () => {
    const t = { ...plain({ barsRequest: { requestedAt: 1 } }), chartNow: true };
    const st = barsRequestState(t);
    expect(st).toEqual({ kind: 'requested', now: true });
    if (!st) return;
    const v = barsRequestView(st, idle);
    expect(v.second).toMatchObject({ label: '今すぐ作る', op: 'request' });
    expect([v.action?.label, v.badge]).toEqual(['取り消す', '作成待ち']);
    const tried = plain({ barsRequest: { requestedAt: 1, tried: { reason: 'busy', at: 2 } } });
    expect(barsRequestState({ ...tried, chartNow: true })).toEqual({
      kind: 'requested',
      tried: 'busy',
    });
    // 試した後に取得元が増えた（#432）: 古い理由は出さず ［今すぐ作る］
    for (const reason of ['noSymbol', 'noBars']) {
      const old = plain({ barsRequest: { requestedAt: 1, tried: { reason, at: 2 } } });
      expect(barsRequestState(old)).toEqual({ kind: 'requested', tried: reason });
      expect(barsRequestState({ ...old, chartNow: true })).toEqual({
        kind: 'requested',
        now: true,
      });
    }
  });

  it('知らない理由・崩れた形は理由なしの作成待ち', () => {
    for (const tried of [{ reason: 'novel', at: 1 }, null, 'x', { reason: 3 }])
      expect(parseBarsRequest({ requestedAt: 1, tried })).toEqual({ requestedAt: 1 });
  });
});
