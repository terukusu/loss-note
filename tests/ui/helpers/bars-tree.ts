// 当時の足の画面のテスト（#387 の detail-bars・edit-bars）が共有する木の展開と操作。DOM のライブラリを使わず、hook を持たない View を
// 要素の木に展開する（answer-bars.test.tsx と同じ作り。スクロールを持つ BarsChart は BarsChartView のスクロール 0・幅 360 に置き換える）
import type { VNode } from 'preact';
import {
  BarsChart,
  type BarsChartProps,
  BarsChartView,
} from '../../../ui/src/components/BarsChart';
import {
  PremiumChart,
  type PremiumChartProps,
  PremiumChartView,
} from '../../../ui/src/components/PremiumChart';
import { Link } from '../../../ui/src/lib/router';
import { closedInfoTip } from './info-tip';

export interface El {
  readonly type: string;
  readonly props: Record<string, unknown>;
  readonly children: Node[];
}
export type Node = El | string;

export function expand(v: unknown): Node[] {
  if (v === null || v === undefined || typeof v === 'boolean') return [];
  if (typeof v === 'string' || typeof v === 'number') return [String(v)];
  if (Array.isArray(v)) return v.flatMap(expand);
  const vn = v as VNode<Record<string, unknown>>;
  const tip = closedInfoTip(vn);
  if (tip) return expand(tip);
  if (vn.type === (BarsChart as unknown)) {
    return expand(
      BarsChartView({
        ...(vn.props as unknown as BarsChartProps),
        scroll: 0,
        width: 360,
        // マウスで指している（クリックは十字線のあるときだけ。C164）。価格なし = 足を選んで読むだけ
        cross: { index: 0, price: null },
      }),
    );
  }
  if (vn.type === (PremiumChart as unknown)) {
    const props = vn.props as unknown as PremiumChartProps;
    return expand(PremiumChartView({ ...props, picked: null, hover: null }));
  }
  if (vn.type === (Link as unknown)) {
    const { children, ...props } = vn.props ?? {};
    return [{ type: 'a', props, children: expand(children) }];
  }
  if (typeof vn.type === 'function') return expand((vn.type as (p: unknown) => unknown)(vn.props));
  const { children, ...props } = vn.props ?? {};
  return [{ type: String(vn.type), props, children: expand(children) }];
}

export function all(nodes: Node[], pred: (e: El) => boolean, out: El[] = []): El[] {
  for (const n of nodes) {
    if (typeof n === 'string') continue;
    if (pred(n)) out.push(n);
    all(n.children, pred, out);
  }
  return out;
}

export const text = (n: Node | Node[]): string =>
  Array.isArray(n) ? n.map(text).join('') : typeof n === 'string' ? n : text(n.children);
export const byId = (tree: Node[], id: string) => all(tree, (e) => e.props.id === id)[0];
export const cls = (e: El) => String(e.props.class ?? '').split(' ');
export const hasClass = (c: string) => (e: El) => cls(e).includes(c);

/** 木の中の要素の現れる順（深さ優先の前順）の位置。無ければ -1 */
export const orderOf = (tree: Node[], pred: (e: El) => boolean): number =>
  all(tree, () => true).findIndex(pred);

/** 足の押す面をマウスで押す（View の onClick に合成のイベント。入れ物の左 0・スクロール 0） */
export function pressSurface(tree: Node[], surfaceId: string, index: number) {
  const surface = byId(tree, surfaceId) as El;
  (surface.props.onClick as (ev: unknown) => void)({
    clientX: index * 8 + 4,
    clientY: 100,
    currentTarget: { getBoundingClientRect: () => ({ left: 0, top: 0 }), scrollLeft: 0 },
  });
}

/** 押す面のキー（合成のイベント。preventDefault されたかを返す） */
export function keySurface(tree: Node[], surfaceId: string, key: string): boolean {
  const surface = byId(tree, surfaceId) as El;
  let prevented = false;
  (surface.props.onKeyDown as (ev: unknown) => void)({
    key,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    preventDefault: () => {
      prevented = true;
    },
  });
  return prevented;
}
