// 進み具合のシートの中身（#299・設計書 C87・ui-guidelines 9.3）: 行・読み上げの領域・［キャンセル］
import type { VNode } from 'preact';
import { describe, expect, it } from 'vitest';
import { BatchReadBody } from '../../ui/src/components/BatchRead';
import type { BatchState } from '../../ui/src/lib/batch-read';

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

const BATCH: BatchState = {
  source: 'pick',
  rows: [
    { kind: 'statement', phase: 'done', result: '足 2 本' },
    { kind: 'judging', phase: 'waiting', result: null },
    { kind: 'chart', phase: 'reading', result: null },
  ],
};

describe('進み具合のシートの中身（AC-7・AC-12）', () => {
  it('先頭の 1 行・1 枚ずつの行・終わった枚数の読み上げの領域', () => {
    const tree = expand(<BatchReadBody id="t" batch={BATCH} onCancel={() => {}} />);
    expect(text(all(tree, (e) => e.props.class === 'batch__lead'))).toBe('3 枚を読み取っています');
    const rows = all(tree, (e) => e.type === 'li').map((e) =>
      all([e], (x) => x.type === 'span').map((x) => text(x)),
    );
    expect(rows).toEqual([
      ['1 枚目', '明細', '足 2 本'],
      ['2 枚目', '判定中…', '待っています'],
      ['3 枚目', 'チャート', '読み取り中…'],
    ]);
    // 読み上げの領域は終わった枚数の 1 行だけ（行の文は入れない = 状態の変わり目だけ）
    const status = all(tree, (e) => e.props.role === 'status');
    expect(status).toHaveLength(1);
    expect(text(status)).toBe('1 / 3 枚が終わりました');
    const bar = all(tree, (e) => e.type === 'progress')[0];
    expect(bar?.props.value).toBe(1);
    expect(bar?.props.max).toBe(3);
  });

  it('［キャンセル］ は type="button" で onCancel を呼ぶ（読み上げ「読み取りをキャンセル」）', () => {
    let n = 0;
    const tree = expand(
      <BatchReadBody
        id="t"
        batch={BATCH}
        onCancel={() => {
          n++;
        }}
      />,
    );
    const btn = all(tree, (e) => e.type === 'button')[0] as El;
    expect(btn.props.type).toBe('button');
    expect(btn.props['aria-label']).toBe('読み取りをキャンセル');
    expect(text(btn)).toContain('キャンセル');
    (btn.props.onClick as () => void)();
    expect(n).toBe(1);
  });
});

describe('進み具合のシートの閉じ方（#299 のレビュー N1）', () => {
  it('✕・Esc・戻る・close watcher はキャンセル、後ろの暗い面を押しても閉じない', async () => {
    const { BatchReadSheet } = await import('../../ui/src/components/BatchRead');
    let n = 0;
    const vn = BatchReadSheet({ id: 't', batch: BATCH, onCancel: () => n++ }) as VNode<{
      onDismiss: (r: string) => void;
      open: boolean;
    }>;
    expect(vn.props.open).toBe(true);
    vn.props.onDismiss('backdrop');
    expect(n).toBe(0);
    for (const r of ['button', 'escape', 'back', 'native']) vn.props.onDismiss(r);
    expect(n).toBe(4);
  });
});

describe('#301 R2: ほかの読み取りを待っている間の 1 行', () => {
  it('先頭の下に待っている先と読み取り中を出し、読み上げの領域もその 1 行（変わり目だけ）', () => {
    const waiting: BatchState = {
      source: 'charts',
      wait: 'statement',
      rows: [
        { kind: 'chart', phase: 'waiting', result: null },
        { kind: 'chart', phase: 'waiting', result: null },
      ],
    };
    const tree = expand(<BatchReadBody id="t" batch={waiting} onCancel={() => {}} />);
    const line = '明細の読み取りが終わってから読みます（明細を読み取り中…）';
    expect(text(all(tree, (e) => e.props.class === 'batch__wait'))).toBe(line);
    const status = all(tree, (e) => e.props.role === 'status');
    expect(status).toHaveLength(1);
    expect(text(status)).toBe(line);
    const { wait: _w, ...started } = waiting;
    const sent = expand(<BatchReadBody id="t" batch={started} onCancel={() => {}} />);
    expect(all(sent, (e) => e.props.class === 'batch__wait')).toEqual([]);
    expect(text(all(sent, (e) => e.props.role === 'status'))).toBe('0 / 2 枚が終わりました');
  });
});
