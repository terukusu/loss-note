// 待ちの見せ方（#431・ui-guidelines 10.7）: 作っている間の枠・結果の枠・作成待ち・できたチャートの現れ方の要素と、CSS の約束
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

describe('結果と作成待ちは動かさない', () => {
  it.each([
    ['作れなかった', { kind: 'requested', tried: 'unavailable' }, null, 'still', 0, 'もう一度作る'],
    ['作成待ち', { kind: 'requested', tried: 'noSymbol' }, null, 'outline', 1, '取り消す'],
    ['送れなかった', { kind: 'ready' }, 'E', 'still', 0, 'チャートを作る'],
  ] as const)(
    '%s: 同じ枠のまま影を止め、文は枠の中・操作は見出しの行',
    (_n, state, error, look, queue, label) => {
      const tree = render({ state, error, framed: true });
      expect(count(tree, 'bars__frame--wait')).toBe(1);
      expect(count(tree, `wait__candles--${look}`)).toBe(1);
      for (const c of ['wait__candles--moving', 'wait__spin', 'wait__dot'])
        expect(count(tree, c)).toBe(0);
      expect(count(tree, 'wait__queue')).toBe(queue);
      expect((byId(tree, IDS.section) as El).props['aria-busy']).toBeUndefined();
      const head = all(tree, hasClass('bars__reqhead'))[0] as El;
      expect(
        all([head], (e) => e.type === 'button' && e.props.id === IDS.action).map(text),
      ).toEqual([label]);
    },
  );

  it('価格が合わない: 直す場所が主の操作・［取り消す］ は見出しの行・［もう一度作る］ なし', () => {
    const fix = { label: 'イン・決済を直す', press: () => {} };
    const tree = render({
      state: { kind: 'requested', tried: 'priceMismatch' },
      framed: true,
      fix,
    });
    const acts = all(tree, hasClass('bars__waitacts'))[0] as El;
    expect(all([acts], (e) => e.type === 'button').map(text)).toEqual(['イン・決済を直す']);
    expect(text(byId(tree, IDS.action) as El)).toBe('取り消す');
    expect(text(byId(tree, IDS.line) as El)).toBe(
      '作成待ち、このデータの価格は、イン・決済と合いません別のデータで作り、できたらここに表示します入力違いなら、直すとすぐ試せます',
    );
  });

  it('開き直した作成待ちは行だけ（枠なし）・札と点は題の横（押した直後と同じ）', () => {
    const state = { kind: 'requested', tried: 'noSymbol' } as const;
    const tree = render({ state });
    expect(count(tree, 'bars__frame--wait')).toBe(0);
    for (const t of [tree, render({ state, framed: true })]) {
      const head = all(t, hasClass('bars__reqhead'))[0] as El;
      expect(all([head], hasClass('bars__reqbadge')).map(text)).toEqual(['作成待ち']);
      expect(all([head], hasClass('wait__queue'))).toHaveLength(1);
    }
    expect(text(byId(tree, IDS.line) as El)).toBe(
      '作成待ち、この銘柄のチャートは、すぐには作れませんあとで作り、できたらここに表示します',
    );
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

  it('公開の相場データで描いたチャートだけ「このチャートの値」の「i」', () => {
    const info = (t: Node[]) =>
      all(t, (e) => String(e.props['aria-label']).includes(BARS_SOURCE_LABEL));
    expect(info(chart({ ...BARS_DOC, source: 'Hyperliquid' }))).toHaveLength(1);
    expect(info(chart({ ...BARS_DOC, source: 'Dukascopy' }))).toHaveLength(1);
    expect(info(chart(BARS_DOC))).toHaveLength(0);
  });
});

describe('動きの約束（CSS）', () => {
  const css = readFileSync(
    new URL('../../ui/src/styles/waiting.css', import.meta.url),
    'utf8',
  ).replace(/\/\*[\s\S]*?\*\//g, '');
  it('動かすのは transform と opacity だけ', () => {
    const frames = [...css.matchAll(/@keyframes [\w-]+ \{([\s\S]*?)\n\}/g)].map((m) => m[1] ?? '');
    expect(frames).toHaveLength(4);
    const props = new Set(
      frames.flatMap((f) => [...f.matchAll(/^\s+([a-z-]+):/gm)].map((m) => m[1])),
    );
    expect([...props].sort()).toEqual(['opacity', 'transform']);
  });
  it('動きを減らす設定では、動く 4 つをすべて止める', () => {
    const reduced = css.slice(css.indexOf('prefers-reduced-motion'));
    for (const c of ['.wait__candle', '.wait__dot', '.wait__spin', '.wait__queue'])
      expect(reduced).toContain(c);
    expect(reduced).toContain('animation: none');
  });
});
