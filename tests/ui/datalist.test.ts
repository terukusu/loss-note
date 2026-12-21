// 候補（datalist）を置ける欄の検査（Issue #428 の AC-12・docs/ui-guidelines.md P1・設計書 C127）。
// 決まった選択肢から選ぶ欄は select / Segment にし、datalist は自由に打てる欄の候補の補助だけに使う（携帯のブラウザでは候補が
// 出ないことがあり、ソフトキーボードで画面が動くと欄から離れた所に出る）。datalist の ID と、欄の list= に渡す ID を画面の
// ソースから拾い、許可の一覧の外を 0 件にする。足すときは、その欄が自由に打てる欄であることをレビューで見てから一覧に足す
import { describe, expect, it } from 'vitest';

const sources = import.meta.glob('../../ui/src/**/*.tsx', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

/** datalist を置いてよい欄（自由に打てる欄の候補の補助）: 記録する画面の銘柄の名前（新しい名前で追加する）・設定の銘柄の原資産 */
const ALLOWED: Readonly<Record<string, string>> = {
  INSTRUMENT_LIST_ID: '記録する・編集の画面の銘柄の名前（新しい名前を打てば追加）',
  UNDERLYING_LIST_ID: '設定の銘柄の原資産（任意の名前）',
};

/** ソースの中の datalist の id と欄の list= の値（式の名前か文字） */
function datalistRefs(src: string): string[] {
  const out: string[] = [];
  for (const m of src.matchAll(/<datalist\b[^>]*\bid=\{?\s*['"]?([\w.-]+)/g)) out.push(m[1] ?? '');
  for (const m of src.matchAll(/\blist=\{?\s*['"]?([\w.-]+)/g)) out.push(m[1] ?? '');
  return out;
}

/** 許可の一覧の外の参照（「ファイル: 名前」）。部品の中で受けた値を渡すだけの p.list は数えない */
function outside(files: Readonly<Record<string, string>>): string[] {
  return Object.entries(files)
    .filter(([p]) => !p.includes('/pages/dev/'))
    .flatMap(([p, src]) =>
      datalistRefs(src)
        .filter((id) => id !== 'p.list' && !(id in ALLOWED))
        .map((id) => `${p.replace(/^.*\/ui\/src\//, '')}: ${id}`),
    );
}

describe('datalist は自由に打てる欄の補助だけ（#428 の AC-12）', () => {
  it('検査そのものの自己テスト: datalist の id と list= を拾い、許可の外を数える', () => {
    const sample = {
      'x/ui/src/a.tsx':
        "const A = () => <><input list={CUR_LIST} /><datalist id={CUR_LIST}><option value='JPY' /></datalist></>;",
      'x/ui/src/b.tsx': "const B = () => <datalist id='raw-list'></datalist>;",
      'x/ui/src/c.tsx': 'const C = () => <><input list={INSTRUMENT_LIST_ID} /></>;',
      'x/ui/src/d.tsx': 'const D = (p) => <input list={p.list} />;',
    };
    expect(outside(sample)).toEqual(['a.tsx: CUR_LIST', 'a.tsx: CUR_LIST', 'b.tsx: raw-list']);
  });

  it('画面のソースで datalist を使うのは許可した欄だけ（取り込みの価格の通貨は選ぶ欄）', () => {
    expect(outside(sources)).toEqual([]);
    const used = new Set(Object.values(sources).flatMap(datalistRefs));
    for (const id of Object.keys(ALLOWED)) expect(used.has(id), id).toBe(true);
  });
});
