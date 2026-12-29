// 振り返りのタブの規律の振り返り（Issue #88 AC-7・AC-8・AC-10・KEEP-4。#128 でホームから `/review` へ移して作り直した =
// AC-7・AC-8）と、次の画面「数で見る」。部品は関数として展開する（DOM を使わない）。値はすべて架空
import type { VNode } from 'preact';
import { describe, expect, it } from 'vitest';
import type { StoredTrade } from '../../core/record';
import type { ReviewSlot } from '../../ui/src/components/ReviewSummary';
import {
  monthSelection,
  type PeriodKey,
  type PeriodSelection,
  parsePeriod,
  periodActions,
  periodRange,
  reviewHref,
  reviewTableHref,
} from '../../ui/src/lib/period';
import {
  createReviewController,
  REVIEW_LOAD_FAILED,
  type ReviewState,
} from '../../ui/src/lib/review-controller';
import { REVIEW_ONLY_PENDING, reviewModelFor } from '../../ui/src/lib/review-view';
import { createNavigator, Link, type NavEnv } from '../../ui/src/lib/router';
import { HOME_LIMIT } from '../../ui/src/lib/trade-pages';
import { createTradesController, type TradesState } from '../../ui/src/lib/trades-controller';
import { HomeView } from '../../ui/src/pages/Home';
import { ReviewTableView, ReviewView } from '../../ui/src/pages/Review';
import { createFakeApi } from './helpers/fake-api';
import { closedInfoTip } from './helpers/info-tip';
import { REVIEW_NOW, S1, S4_IMPORTS } from './helpers/review-examples';
import { H1, INSTRUMENTS, pendingOf, US30 } from './helpers/trade-examples';

interface El {
  readonly type: string;
  readonly props: Record<string, unknown>;
  readonly children: Node[];
}
type Node = El | string;

function expand(v: unknown): Node[] {
  if (v === null || v === undefined || typeof v === 'boolean') return [];
  if (typeof v === 'string' || typeof v === 'number') return [String(v)];
  if (Array.isArray(v)) return v.flatMap(expand);
  const vn = v as VNode<Record<string, unknown>>;
  const tip = closedInfoTip(vn);
  if (tip) return expand(tip);
  if (vn.type === (Link as unknown)) {
    const { children, ...props } = vn.props ?? {};
    return [{ type: 'a', props, children: expand(children) }];
  }
  if (typeof vn.type === 'function') return expand((vn.type as (p: unknown) => unknown)(vn.props));
  const { children, ...props } = vn.props ?? {};
  return [{ type: String(vn.type), props, children: expand(children) }];
}

function all(nodes: Node[], pred: (e: El) => boolean, out: El[] = []): El[] {
  for (const n of nodes) {
    if (typeof n === 'string') continue;
    if (pred(n)) out.push(n);
    all(n.children, pred, out);
  }
  return out;
}
const text = (n: Node | Node[]): string =>
  Array.isArray(n) ? n.map(text).join('') : typeof n === 'string' ? n : text(n.children);
const hasClass = (c: string) => (e: El) =>
  String(e.props.class ?? '')
    .split(' ')
    .includes(c);
const noop = () => {};
const NONE = new Set<string>();
const emptyEl = <p>空</p>;

const tradesReady = (trades: readonly StoredTrade[]): TradesState => ({
  phase: 'ready',
  trades,
  instruments: INSTRUMENTS,
  accounts: [],
  more: 'done',
});

function slot(sel: PeriodSelection, state: ReviewState): ReviewSlot {
  const range = periodRange(sel, REVIEW_NOW);
  return {
    selection: sel,
    range,
    state,
    model: reviewModelFor(state, range, {
      hidden: NONE,
      includeImports: sel.imports,
      instruments: INSTRUMENTS,
      now: REVIEW_NOW,
    }),
    tableHref: reviewTableHref(sel),
    onKey: noop,
    period: { draft: null, options: [], onOpen: noop, onEdit: noop, onApply: noop, onClose: noop },
    onReload: noop,
    onRelogin: noop,
  };
}

const SEVEN: PeriodSelection = { key: '7d', imports: false };
const range7 = periodRange(SEVEN, REVIEW_NOW);
const R7 = range7.ok ? { from: range7.from, to: range7.to } : { from: 0, to: 1 };

function home(review: ReviewSlot, recent: TradesState = tradesReady(H1)) {
  return expand(
    <ReviewView
      state={recent}
      hidden={NONE}
      empty={emptyEl}
      onReload={noop}
      onRelogin={noop}
      review={review}
    />,
  );
}

const reviewOf = (tree: Node[]) => all(tree, hasClass('review'))[0] as El;

describe('振り返りの段の並びと中身（S1）', () => {
  const tree = home(slot(SEVEN, { phase: 'ready', range: R7, trades: S1, truncated: false }));
  const r = reviewOf(tree);

  it('期間 → 範囲と件数 → 1 枚目（規律コスト）→ 2 枚目（計画どおり率）→「数で見る ›」（#128。設計書 9.2）', () => {
    const KINDS = [
      'review__period-bar',
      'review__meta',
      'review__costcard',
      'review__ratecard',
      'review__more',
    ] as const;
    const order = all([r], (e) => KINDS.some((k) => hasClass(k)(e))).map((e) =>
      KINDS.find((k) => hasClass(k)(e)),
    );
    // 流れの最後に期間によらない「気づき ›」（#86）
    expect(order).toEqual([...KINDS, 'review__more']);
    // 期間の選択肢の最後は「指定」（設計書 9.2）
    expect(text(all([r], hasClass('review__period-bar')))).toContain('指定');
    // ホームの部品（直近の取引・直近の流れ）は置かない
    expect(all(tree, hasClass('traderow'))).toEqual([]);
    expect(all(tree, hasClass('streak'))).toEqual([]);
  });

  it('期間の 5 つの選択肢（radio）・範囲と件数の行（aria-live）・数字の段', () => {
    const radios = all([r], (e) => e.type === 'input' && e.props.type === 'radio');
    expect(radios.map((e) => e.props.value)).toEqual(['1d', '7d', '1m', '3m', 'custom']);
    expect(radios.find((e) => e.props.checked)?.props.value).toBe('7d');
    const meta = all([r], hasClass('review__meta'))[0] as El;
    expect(text(meta)).toBe('11/13〜11/19 · 7 件');
    expect(meta.props['aria-live']).toBe('polite');
    const s = text(r);
    for (const w of [
      '57%',
      '4 / 7 件',
      '規律コスト',
      '−0.6R',
      '期間の合計 +0.3R（すべて LC を守っていれば +0.9R）',
    ]) {
      expect(s).toContain(w);
    }
    // 円を出さない（6.3）
    expect(s).not.toMatch(/円/);
  });

  it('計画どおり率・規律コストの横に「i」（用語集の言葉）', () => {
    const names = all(
      [r],
      (e) => e.type === 'button' && /の説明$/.test(String(e.props['aria-label'] ?? '')),
    ).map((e) => e.props['aria-label']);
    // 並びの組み替え（デザインレビュー 1）: 一言の見出しの規律コスト → 曲線 → 計画どおり率
    expect(names).toEqual(['「規律コスト」の説明', '「計画どおり率」の説明']);
  });

  it('内訳: 帯は読み上げから外し、凡例は記号・名前・件数', () => {
    const bar = all([r], hasClass('review__bar'))[0] as El;
    expect(bar.props['aria-hidden']).toBe('true');
    expect(all([bar], (e) => e.type === 'rect').map((e) => e.props.class)).toEqual([
      'review__seg review__seg--plan',
      'review__seg review__seg--plan',
      'review__seg review__seg--break',
      'review__seg review__seg--break',
      'review__seg review__seg--worst',
    ]);
    const items = all([r], hasClass('review__legend-item')).map(text);
    expect(items).toEqual([
      'A いい損失2',
      '計画どおりの勝ち2',
      'B 悪い損失1',
      '危ない勝ち1',
      'C 極悪な損失1',
    ]);
  });

  it('AC-10: 曲線は読み上げから外し、「数で見る ›」は同じ期間の次の画面（押せる行。その場で開く表は置かない）', () => {
    const curve = all([r], hasClass('curve'))[0] as El;
    expect(curve.props['aria-hidden']).toBe('true');
    for (const svg of all([r], (e) => e.type === 'svg')) {
      // 図の SVG は自分か祖先で aria-hidden（読み上げの名前を持たない）
      expect(svg.props['aria-label']).toBeUndefined();
    }
    expect(all([r], (e) => e.type === 'details' || e.type === 'table')).toEqual([]);
    const more = all([r], (e) => e.type === 'a' && hasClass('rowlink')(e));
    expect(more.map((a) => [a.props.href, text(a)])).toEqual([
      ['/review/table?period=7d', '数で見る'],
      ['/review/notes', '気づき'],
    ]);
    const s = text(r);
    expect(s).toContain('危ない勝ち 1 件 +0.5R は運です');
    expect(s).toContain('LC が無い 1 件は R が出ないので入っていません');
  });

  it('AC-10: 「数で見る」の画面の表は R の出た 6 行（日付・銘柄・判定・R・2 つの累積 + 差）。上の帯は「‹ 振り返り」', () => {
    const t = expand(
      <ReviewTableView
        review={slot(SEVEN, { phase: 'ready', range: R7, trades: S1, truncated: false })}
      />,
    );
    expect(text(all(t, (e) => e.type === 'h1'))).toBe('数で見る');
    expect(text(all(t, hasClass('appbar__back')))).toContain('振り返り');
    expect(all(t, hasClass('appbar__back'))[0]?.props.href).toBe('/review?period=7d');
    expect(text(all(t, hasClass('review__meta')))).toBe('11/13〜11/19 · 7 件');
    // 表の箱の中だけを見る（上の指標のカード（#48）にも表がある）
    const table = all(t, hasClass('review__table'));
    const head = all(table, (e) => e.type === 'th').map(text);
    expect(head).toEqual(['日付', '銘柄', '判定', 'R', '実際の累積', '計画どおりの累積', '差']);
    const rows = all(table, (e) => e.type === 'tbody')
      .flatMap((b) => all([b], (e) => e.type === 'tr'))
      .map((tr) => all([tr], (e) => e.type === 'td').map(text));
    expect(rows).toHaveLength(6);
    expect(rows.every((cells) => cells.length === 7)).toBe(true);
    expect(rows[2]).toEqual(['11/15', 'US30', 'B 悪い損失', '−1.6R', '−0.6R', '±0.0R', '−0.6R']);
    // 横に送る箱はキーボードでも送れる（tabindex・名前つきの region）
    const box = all(t, hasClass('review__scroll'))[0] as El;
    expect([box.type, box.props.tabIndex]).toEqual(['section', 0]);
    expect(box.props['aria-labelledby']).toBe('review-table-caption');
    expect(text(all(t, (e) => e.type === 'caption'))).toContain('決済の古い順');
    // 表の上に指標のカード（#48・C95）
    expect(text(all(t, hasClass('metrics')))).toContain('PF1.091.32');
    // 0 件・読み込み中・失敗は短い文
    const empty = expand(
      <ReviewTableView
        review={slot(SEVEN, { phase: 'ready', range: R7, trades: [], truncated: false })}
      />,
    );
    expect(text(empty)).toContain('この期間に決済した取引はありません');
    const failed = expand(
      <ReviewTableView
        review={slot(SEVEN, {
          phase: 'failed',
          range: R7,
          error: REVIEW_LOAD_FAILED,
          errorKind: 'network',
        })}
      />,
    );
    expect(text(failed)).toContain(REVIEW_LOAD_FAILED);
    expect(text(failed)).toContain('再読み込み');
  });
});

describe('AC-7: 取り込んだ取引の切り替え（S4）', () => {
  const box = (tree: Node[]) =>
    all(reviewOf(tree).children, (e) => e.type === 'input' && e.props.type === 'checkbox');

  it('取り込みが無ければ切り替えは出ない', () => {
    expect(
      box(home(slot(SEVEN, { phase: 'ready', range: R7, trades: S1, truncated: false }))),
    ).toEqual([]);
  });

  it('既定は外して件数の 1 行と ［変更］（切り替えは期間のシートの中。#142）、含めると 9 件・56%（5 / 9 件）', () => {
    const off = home(
      slot(SEVEN, { phase: 'ready', range: R7, trades: [...S1, ...S4_IMPORTS], truncated: false }),
    );
    expect(box(off)).toEqual([]);
    const line = all([reviewOf(off)], hasClass('review__change'));
    expect(line).toHaveLength(1);
    expect(text(line)).toBe('取り込んだ取引 2 件は集計に含めていません変更');
    const s = text(reviewOf(off));
    expect(s).toContain('取り込んだ取引 2 件は集計に含めていません');
    expect(s).toContain('4 / 7 件');
    const on = home(
      slot(
        { ...SEVEN, imports: true },
        { phase: 'ready', range: R7, trades: [...S1, ...S4_IMPORTS], truncated: false },
      ),
    );
    expect(text(all([reviewOf(on)], hasClass('review__change')))).toContain(
      '取り込んだ取引 2 件を含めています',
    );
    const t = text(reviewOf(on));
    expect(t).toContain('· 9 件');
    expect(t).toContain('56%');
    expect(t).toContain('5 / 9 件');
    expect(t).not.toContain('は集計に含めていません');
  });
});

describe('件数が少ない・0 件・期間の誤り', () => {
  it('S3: 0 件は文だけ（数字・内訳・曲線を出さない）。期間の選択は残る', () => {
    const tree = home(slot(SEVEN, { phase: 'ready', range: R7, trades: [], truncated: false }));
    const r = reviewOf(tree);
    expect(text(r)).toContain('この期間に決済した取引はありません');
    expect(all([r], hasClass('review__stats'))).toEqual([]);
    expect(all([r], hasClass('curve'))).toEqual([]);
    expect(all([r], (e) => e.type === 'input' && e.props.type === 'radio')).toHaveLength(5);
  });

  it('P7・#142 の AC-6: URL で開いた任意の誤りは画面に誤りの 1 行と ［変更］、読まない（範囲の行も日付の欄も出さない）', () => {
    const sel: PeriodSelection = {
      key: 'custom',
      from: '2026-11-10',
      to: '2026-11-01',
      imports: false,
    };
    const tree = home(slot(sel, { phase: 'idle' }));
    const r = reviewOf(tree);
    expect(all([r], (e) => e.type === 'input' && e.props.type === 'date')).toEqual([]);
    const err = all([r], (e) => e.props.id === 'review-period-error');
    expect(text(err)).toBe('開始日は終了日より前にしてください');
    expect(all([r], hasClass('review__meta'))).toEqual([]);
    // 読み上げの位置（#142 のレビュー 5）: 誤りの 1 行は期間の帯のすぐ後（前の欄の下の文と同じく、帯の次に読まれる）
    const kids = r.children.filter((c): c is El => typeof c !== 'string');
    const bar = kids.findIndex(hasClass('review__period-bar'));
    expect(text(kids[bar + 1] as El)).toContain('開始日は終了日より前にしてください');
  });
});

describe('振り返り待ち（#369 の AC-3・AC-7・設計書 C105）', () => {
  const pend = [pendingOf(S1[0] as StoredTrade, 'p-1'), pendingOf(S1[1] as StoredTrade, 'p-2')];
  const ready = (trades: readonly StoredTrade[]): ReviewState => ({
    phase: 'ready',
    range: R7,
    trades,
    truncated: false,
  });

  it('E14: 振り返りのタブの範囲の行の下に「振り返り待ち 2 件は数えていません」。数字は振り返り待ちを除いた期間と同じ', () => {
    const r = reviewOf(home(slot(SEVEN, ready([...S1, ...pend]))));
    expect(text(all([r], hasClass('review__pending')))).toBe('振り返り待ち 2 件は数えていません');
    const base = reviewOf(home(slot(SEVEN, ready(S1))));
    expect(all([base], hasClass('review__pending'))).toEqual([]);
    expect(text(all([r], hasClass('review__costcard')))).toBe(
      text(all([base], hasClass('review__costcard'))),
    );
    expect(text(all([r], hasClass('review__ratecard')))).toBe(
      text(all([base], hasClass('review__ratecard'))),
    );
  });

  it('E16: 振り返り待ちだけの期間は空の文と 1 行', () => {
    const r = reviewOf(home(slot(SEVEN, ready(pend))));
    expect(text(r)).toContain(REVIEW_ONLY_PENDING);
    expect(text(all([r], hasClass('review__pending')))).toBe('振り返り待ち 2 件は数えていません');
  });

  it('「数で見る」の画面にも同じ 1 行。表に振り返り待ちの行は無い', () => {
    const t = expand(<ReviewTableView review={slot(SEVEN, ready([...S1, ...pend]))} />);
    expect(text(all(t, hasClass('review__pending')))).toBe('振り返り待ち 2 件は数えていません');
    const table = all(t, hasClass('review__table'));
    const rows = all(table, (e) => e.type === 'tbody').flatMap((b) =>
      all([b], (e) => e.type === 'tr'),
    );
    expect(rows).toHaveLength(6);
  });

  it('E9: ホームの直近の取引の詰めた行は「振り返り待ち · 日付」・R もリスクも無い', () => {
    const p = pendingOf(H1[0] as StoredTrade, 'p-h');
    const homeTree = expand(
      <HomeView
        state={tradesReady([p, ...H1.slice(1)])}
        hidden={NONE}
        empty={emptyEl}
        onReload={noop}
        onRelogin={noop}
        month={{ state: { phase: 'idle' }, card: null, onReload: noop, onRelogin: noop }}
        monthHref={reviewHref(monthSelection())}
      />,
    );
    const row = all(homeTree, hasClass('homerow'))[0] as El;
    expect(text(row)).toContain('振り返り待ち · ');
    expect(text(row)).not.toMatch(/R|%|判定なし|—/);
  });
});

describe('KEEP-4: 振り返りだけ失敗しても直近の取引は出る', () => {
  it('偽の API で範囲つきの GET だけ 503 → 振り返りのタブは決まった文言と [再読み込み]、ホームは直近 3 件と今月の規律の失敗', async () => {
    const fake = createFakeApi({
      trades: H1,
      instruments: [US30],
      fail: { 'GET /api/trades?range': 503 },
    });
    const recent = createTradesController({ api: fake.api, pageSize: HOME_LIMIT });
    const review = createReviewController({ api: fake.api });
    await Promise.all([recent.load(), review.load(R7)]);
    expect(recent.getState().phase).toBe('ready');
    const tree = home(slot(SEVEN, review.getState()), recent.getState());
    const r = reviewOf(tree);
    expect(text(r)).toContain(REVIEW_LOAD_FAILED);
    expect(text(all([r], (e) => e.type === 'button'))).toContain('再読み込み');
    // 応答の本文を出さない
    expect(text(r)).not.toContain('偽物');
    // ホーム: 今月の規律だけ失敗し、直近の取引は出る
    const month = monthSelection();
    const homeTree = expand(
      <HomeView
        state={recent.getState()}
        hidden={NONE}
        empty={emptyEl}
        onReload={noop}
        onRelogin={noop}
        month={{ state: review.getState(), card: null, onReload: noop, onRelogin: noop }}
        monthHref={reviewHref(month)}
      />,
    );
    expect(all(homeTree, hasClass('homerow'))).toHaveLength(3);
    expect(text(all(homeTree, hasClass('homemonth')))).toContain(REVIEW_LOAD_FAILED);
  });
});

/** URL を持つ偽の履歴（置き換え・積むの呼び出しを数える） */
class FakeEnv implements NavEnv {
  url: string;
  pushes: string[] = [];
  replaces: string[] = [];
  constructor(url: string) {
    this.url = url;
  }
  location() {
    const i = this.url.indexOf('?');
    return i < 0
      ? { pathname: this.url, search: '' }
      : { pathname: this.url.slice(0, i), search: this.url.slice(i) };
  }
  pushState(url: string) {
    this.pushes.push(url);
    this.url = url;
  }
  replaceState(url: string) {
    this.replaces.push(url);
    this.url = url;
  }
  onPopState() {
    return noop;
  }
}

describe('AC-8: 期間と取り込みの切り替えは URL の置き換え（履歴を積まない）・開き直すと同じ表示', () => {
  const keys: readonly PeriodKey[] = ['1d', '7d', 'month', '1m', '3m', 'custom'];
  for (const key of keys) {
    for (const imports of [false, true]) {
      it(`${key} × 取り込み ${imports ? '含める' : '外す'}`, () => {
        const env = new FakeEnv('/review');
        const nav = createNavigator(env, { dev: false });
        const act = () =>
          periodActions(
            parsePeriod(nav.current.search),
            () => REVIEW_NOW,
            (n) => nav.replace(reviewHref(n)),
          );
        if (key !== '7d') act().onKey(key);
        if (imports) act().onApply({ ...parsePeriod(nav.current.search), imports: true });
        expect(env.pushes).toEqual([]);
        expect(env.replaces.length).toBe((key !== '7d' ? 1 : 0) + (imports ? 1 : 0));
        expect(nav.current.route).toEqual({ name: 'review' });
        expect(nav.current.via).toBe(env.replaces.length > 0 ? 'replace' : 'init');
        const shown = parsePeriod(nav.current.search);
        expect(shown.key).toBe(key);
        expect(shown.imports).toBe(imports);
        // 開き直す（同じ URL で作り直す）→ 同じ期間・切り替え・範囲
        const again = createNavigator(new FakeEnv(env.url), { dev: false });
        const reopened = parsePeriod(again.current.search);
        expect(reopened).toEqual(shown);
        expect(periodRange(reopened, REVIEW_NOW)).toEqual(periodRange(shown, REVIEW_NOW));
        if (key === 'custom') {
          // 任意を選んだ最初の日付は 7 日と同じ範囲
          const r = periodRange(reopened, REVIEW_NOW);
          expect(r.ok && [r.from, r.to]).toEqual([R7.from, R7.to]);
        }
      });
    }
  }

  it('任意の日付を変えると URL の from / to が変わる', () => {
    const env = new FakeEnv('/review?period=custom&from=2026-11-13&to=2026-11-19');
    const nav = createNavigator(env, { dev: false });
    periodActions(
      parsePeriod(nav.current.search),
      () => REVIEW_NOW,
      (n) => nav.replace(reviewHref(n)),
    ).onApply({ key: 'custom', from: '2026-11-01', to: '2026-11-10', imports: false });
    expect(env.url).toBe('/review?period=custom&from=2026-11-01&to=2026-11-10');
    const r = periodRange(parsePeriod(nav.current.search), REVIEW_NOW);
    expect(r.ok && r.label).toBe('11/1〜11/10');
    expect(env.pushes).toEqual([]);
  });

  it('同じ期間を押しても URL を変えない', () => {
    const env = new FakeEnv('/review?period=1d');
    const nav = createNavigator(env, { dev: false });
    periodActions(
      parsePeriod(nav.current.search),
      () => REVIEW_NOW,
      (n) => nav.replace(reviewHref(n)),
    ).onKey('1d');
    expect(env.replaces).toEqual([]);
  });
});

describe('レビュー後の修正（#88 Phase 4・4b）', () => {
  const ready = (trades: readonly StoredTrade[], truncated = false): ReviewState => ({
    phase: 'ready',
    range: R7,
    trades,
    truncated,
  });

  it('期間を変えた直後（読み終えた範囲が 7 日・今の期間が 1 日）は前の件数を出さず、読み込み中', () => {
    const r = reviewOf(home(slot({ key: '1d', imports: false }, ready(S1))));
    expect(text(all([r], hasClass('review__meta')))).toBe('11/19');
    expect(text(r)).toContain('読み込んでいます');
    expect(all([r], hasClass('curve'))).toEqual([]);
  });

  it('期間の切り替えの途中は前の図を薄く残す（aria-busy・中は読み上げから外す）。最初の読み込みは高さを取る骨組み', () => {
    const before = slot(SEVEN, ready(S1));
    const one: PeriodSelection = { key: '1m', imports: false };
    const loading = slot(one, { phase: 'loading', range: R7 });
    const r = reviewOf(home({ ...loading, previous: before.model }));
    const busy = all([r], hasClass('review__body--busy'))[0] as El;
    expect(busy.props['aria-busy']).toBe('true');
    expect(
      all([busy], (e) => e.props['aria-hidden'] === 'true' && e.props.inert === true),
    ).toHaveLength(1);
    expect(all([busy], hasClass('curve'))).toHaveLength(1);
    // 範囲の行に前の件数を出さない
    expect(text(all([r], hasClass('review__meta')))).not.toContain('件');
    const first = reviewOf(home(slot(SEVEN, { phase: 'loading', range: R7 })));
    expect(all([first], hasClass('review__skeleton'))).toHaveLength(1);
  });

  it('件数の上限で切れた応答は 1 行の注記（C44）', () => {
    const r = reviewOf(home(slot(SEVEN, ready(S1, true))));
    expect(text(r)).toContain('期間の取引が多いので先頭の 2,000 件で集計しています');
  });

  it('並び: 1 枚目（一言の見出し → 曲線）→ 2 枚目（計画どおり率 → 内訳）→「数で見る ›」。数字の段 display（num--display）は規律コストだけ・率は title（num--title。#228・#236）', () => {
    const r = reviewOf(home(slot(SEVEN, ready(S1))));
    const cost = all([r], hasClass('review__costcard'))[0] as El;
    const order = all([cost], (e) => ['review__head', 'curve'].some((c) => hasClass(c)(e))).map(
      (e) => String(e.props.class).split(' ')[0],
    );
    expect(order).toEqual(['review__head', 'curve']);
    const head = all([r], hasClass('review__headline'))[0] as El;
    expect(text(head)).toBe('−0.6R');
    expect(all([head], hasClass('num--display')).map(text)).toEqual(['−0.6']);
    expect(all([head], hasClass('num-unit')).map(text)).toEqual(['R']);
    expect(text(all([r], hasClass('review__subline')))).toBe(
      '期間の合計 +0.3R（すべて LC を守っていれば +0.9R）',
    );
    const rate = all([r], hasClass('review__ratecard'))[0] as El;
    // 率は title（いちばん大きい段は規律コストだけ。#228・C60・#236・C62）・単位は数の外の別の塊（ホームと同じ形）
    expect(all([rate], hasClass('num--display'))).toEqual([]);
    expect(all([rate], hasClass('num--title')).map(text)).toEqual(['57']);
    expect(all([rate], hasClass('num-unit')).map(text)).toEqual(['%']);
    expect(text(rate)).toContain('4 / 7 件');
  });

  it('0 件の期間は「3か月で見る」で次の 1 手（押すと 3 か月）', () => {
    let pressed: string | null = null;
    const base = slot(SEVEN, ready([]));
    const r = reviewOf(
      home({
        ...base,
        onKey: (k) => {
          pressed = k;
        },
      }),
    );
    const btn = all([r], (e) => e.type === 'button' && text(e) === '3か月で見る')[0] as El;
    (btn.props.onClick as () => void)();
    expect(pressed).toBe('3m');
  });

  it('件数が少ない（判定の出た取引 3 件）は率の場所に「件数が少ない」と、あと何件で出るか', () => {
    const r = reviewOf(home(slot(SEVEN, ready(S1.slice(0, 3)))));
    expect(text(all([r], hasClass('review__missing')))).toBe('件数が少ない');
    expect(text(r)).toContain('あと 2 件で表示されます（判定の出た取引 3 件）');
  });

  it('差が無い期間は凡例に「差」を出さない。0 は大きい数字・記号を出さず「なし」で、R の出ない取引の件数は同じカードに 1 回だけ（#470・C144）', () => {
    const r = reviewOf(home(slot(SEVEN, ready(S1.filter((t) => t.id !== 's1-3')))));
    expect(text(all([r], hasClass('curve__legend')))).not.toContain('差');
    expect(all([r], hasClass('num--display'))).toEqual([]);
    expect(all([r], hasClass('review__headmark'))).toEqual([]);
    const card = text(all([r], hasClass('review__costcard')));
    const noR = 'LC が無い 1 件は R が出ないので入っていません';
    expect(card).toContain('規律コスト');
    expect(text(all([r], hasClass('review__zero')))).toBe('なし');
    expect(
      all([r], hasClass('review__costcard')).flatMap((c) =>
        all([c], (e) => e.props['aria-label'] === '「規律コスト」の説明'),
      ),
    ).toHaveLength(1);
    expect(card).toContain(noR);
    expect(text(r).split(noR)).toHaveLength(2);
    expect(text(all([r], hasClass('review__subline')))).toBe('期間の合計 +1.9R');
    const clean = reviewOf(
      home(slot(SEVEN, ready(S1.filter((t) => t.id !== 's1-3' && t.id !== 's1-5')))),
    );
    expect(text(all([clean], hasClass('review__zero')))).toBe('なし');
    expect(all([clean], hasClass('num--display'))).toEqual([]);
    // 見出しが失った分は無いと言うので、曲線の下は線が 1 本に見える理由だけ（#254・C70）
    expect(text(clean)).toContain('2 本の線は重なっています');
  });
});
