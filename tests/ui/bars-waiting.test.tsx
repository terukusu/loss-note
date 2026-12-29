// 待ちの見せ方（#431・ui-guidelines 10.7）: 作っている間の枠・結果の枠・できたチャートの現れ方の要素と、CSS の約束
// （動きは transform と opacity だけ・動きを減らす設定で止まる）。値はすべて架空
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BarsChartView } from '../../ui/src/components/BarsChart';
import { BarsRequestView, type BarsRequestViewProps } from '../../ui/src/components/BarsRequest';
import {
  BARS_ARRIVED,
  BARS_SOURCE_LABEL,
  BARS_UI_START,
  barsViewOf,
} from '../../ui/src/lib/bars-chart';
import { barsRequestIds } from '../../ui/src/lib/bars-request';
import { answeredPlain, BARS_DOC } from './helpers/bars-examples';
import { all, byId, type El, expand, hasClass, type Node, text } from './helpers/bars-tree';

const IDS = barsRequestIds('answer');
const render = (p: Partial<BarsRequestViewProps> & Pick<BarsRequestViewProps, 'state'>) =>
  expand(<BarsRequestView prefix="answer" busy={null} error={null} onPress={() => {}} {...p} />);
const count = (tree: Node[], c: string) => all(tree, hasClass(c)).length;

describe('作っている間（押した瞬間から）', () => {
  const tree = render({ state: { kind: 'ready' }, busy: 'request', making: true, framed: true });

  it('枠・ゆらぐ足の影・文と点 3 つ・回る印・aria-busy。ボタンは無い', () => {
    const sec = byId(tree, IDS.section) as El;
    expect(sec.props['aria-busy']).toBe('true');
    expect(count(tree, 'bars__frame--wait')).toBe(1);
    expect(count(tree, 'wait__candles--moving')).toBe(1);
    expect(count(tree, 'wait__candle')).toBeGreaterThan(12);
    expect(count(tree, 'wait__dot')).toBe(3);
    expect(count(tree, 'wait__spin')).toBe(1);
    const line = byId(tree, IDS.line) as El;
    expect(line.props.role).toBe('status');
    expect(text(line)).toBe('チャートを作っています');
    expect(byId(tree, IDS.action)).toBeUndefined();
  });

  it('答えの画面の枠は「足を押すと…」の行の分も含めた高さ（枠の外に空きを置かない）', () => {
    const cls = (t: Node[]) => String((all(t, (e) => e.type === 'section')[0] as El).props.class);
    expect(count(tree, 'bars__pickrow')).toBe(0);
    expect(cls(tree)).toContain('bars--pick');
    const detail = expand(
      <BarsRequestView
        prefix="detail"
        state={{ kind: 'ready' }}
        busy="request"
        making
        framed
        error={null}
        onPress={() => {}}
      />,
    );
    expect(cls(detail)).not.toContain('bars--pick');
  });
});

describe('結果は動かさない', () => {
  it.each([
    ['作れなかった', { kind: 'again', reason: 'unavailable' }, null, 'もう一度作る'],
    ['直す前', { kind: 'mismatch', reason: 'currencyMismatch' }, null, 'もう一度作る'],
    ['送れなかった', { kind: 'ready' }, 'E', 'チャートを作る'],
  ] as const)(
    '%s: 同じ枠のまま影を止め、文は枠の中・操作は見出しの行',
    (_n, state, error, label) => {
      const tree = render({ state, error, framed: true });
      expect(count(tree, 'bars__frame--wait')).toBe(1);
      expect(count(tree, 'wait__candles--still')).toBe(1);
      for (const c of ['wait__candles--moving', 'wait__spin', 'wait__dot'])
        expect(count(tree, c)).toBe(0);
      expect((byId(tree, IDS.section) as El).props['aria-busy']).toBeUndefined();
      const head = all(tree, hasClass('bars__reqhead'))[0] as El;
      expect(
        all([head], (e) => e.type === 'button' && e.props.id === IDS.action).map(text),
      ).toEqual([label]);
    },
  );

  it('価格が合わない: 直す場所が見出しの行・［もう一度作る］ なし・直すとどうなるかの 1 行', () => {
    const fix = { label: 'イン・決済を直す', press: () => {} };
    const tree = render({
      state: { kind: 'mismatch', reason: 'priceMismatch' },
      framed: true,
      fix,
    });
    expect(all(tree, (e) => e.type === 'button').map(text)).toContain('イン・決済を直す');
    expect(byId(tree, IDS.action)).toBeUndefined();
    expect(text(byId(tree, IDS.line) as El)).toBe(
      'このデータの価格は、イン・決済と合いません入力違いなら、直すとすぐ試せます',
    );
  });

  it('アプリでは作れない: 言い切る文と理由・［スクショを入れる］・待ちに見える印は無い（#441）', () => {
    const state = { kind: 'cannot', reason: 'noSymbol', product: 'option' } as const;
    const shot = { press: () => {} };
    for (const framed of [false, true]) {
      const t = render({ state, shot, framed });
      expect(count(t, 'bars__frame--wait')).toBe(framed ? 1 : 0);
      for (const c of ['wait__candles--moving', 'wait__spin', 'wait__dot', 'bars__reqbadge'])
        expect(count(t, c)).toBe(0);
      expect(text(byId(t, IDS.shot) as El)).toBe('スクショを入れる');
      expect(byId(t, IDS.action)).toBeUndefined();
      expect(text(byId(t, IDS.line) as El)).toBe(
        'この取引のチャートは、アプリでは作れませんこのオプションに対応する相場データがありません',
      );
    }
    // スクショがもうある取引は道を出さない
    expect(byId(render({ state }), IDS.shot)).toBeUndefined();
  });
});

describe('できたチャート', () => {
  const trade = answeredPlain('d1');
  const facts = { entries: [], exit: {}, side: 'L', option: false, lc: null } as const;
  const chart = (data: unknown, over: object = {}) => {
    const view = barsViewOf(
      trade.bars ?? null,
      { phase: 'ready', id: 'd1', data: data as never },
      { ...facts, entries: [{ time: (BARS_DOC.bars[0] as { time: number }).time }] },
    );
    if (!view) throw new Error('出ない');
    return expand(
      <BarsChartView
        view={view}
        ui={BARS_UI_START}
        scroll={0}
        width={320}
        onInput={() => {}}
        {...over}
      />,
    );
  };

  it('ここでできたときだけ、覆いが外れて現れる・知らせは見える 1 語と読み上げに 1 回ずつ', () => {
    const plain = chart(BARS_DOC);
    expect(count(plain, 'bars__reveal') + count(plain, 'bars__arrived')).toBe(0);
    const now = chart(BARS_DOC, { arriving: true, arrived: true });
    // 覆いは作っている間と同じ影を持つ（何も無いコマを作らない）・図の上に知らせを重ねない
    const cover = all(now, hasClass('bars__reveal'));
    expect(cover).toHaveLength(1);
    expect(all(cover, hasClass('wait__candles--still'))).toHaveLength(1);
    const headRow = all(now, hasClass('bars__head'))[0] as El;
    expect(all([headRow], hasClass('bars__arrived')).map(text)).toEqual(['できました']);
    expect(all(now, (e) => e.props.role === 'status' && text(e) === BARS_ARRIVED)).toHaveLength(1);
    expect(all(now, hasClass('bars__arrived')).map((e) => e.props['aria-hidden'])).toEqual([
      'true',
    ]);
    const later = chart(BARS_DOC, { arriving: true, arrived: false });
    expect(text(later)).not.toContain(BARS_ARRIVED);
    expect(count(later, 'bars__arrived')).toBe(0);
  });

  it('どの足のチャートにも「このチャートの値」の「i」が 1 つ。できた知らせの間は場所を譲る（#462）', () => {
    const info = (t: Node[]) =>
      all(t, (e) => String(e.props['aria-label']).includes(BARS_SOURCE_LABEL));
    expect(info(chart({ ...BARS_DOC, source: 'Hyperliquid' }))).toHaveLength(1);
    expect(info(chart({ ...BARS_DOC, source: 'Dukascopy' }))).toHaveLength(1);
    expect(info(chart(BARS_DOC))).toHaveLength(1);
    expect(info(chart(BARS_DOC, { arriving: true, arrived: true }))).toHaveLength(0);
  });
});

describe('動きの約束（CSS）', () => {
  const css = readFileSync(
    new URL('../../ui/src/styles/waiting.css', import.meta.url),
    'utf8',
  ).replace(/\/\*[\s\S]*?\*\//g, '');
  it('動かすのは transform と opacity だけ', () => {
    const frames = [...css.matchAll(/@keyframes [\w-]+ \{([\s\S]*?)\n\}/g)].map((m) => m[1] ?? '');
    expect(frames).toHaveLength(3);
    const props = new Set(
      frames.flatMap((f) => [...f.matchAll(/^\s+([a-z-]+):/gm)].map((m) => m[1])),
    );
    expect([...props].sort()).toEqual(['opacity', 'transform']);
  });
  it('動きを減らす設定では、動く 3 つをすべて止める', () => {
    const reduced = css.slice(css.indexOf('prefers-reduced-motion'));
    for (const c of ['.wait__candle', '.wait__dot', '.wait__spin']) expect(reduced).toContain(c);
    expect(reduced).toContain('animation: none');
  });
});
