// 理由の無い disabled が 0 件であること（docs/ui-guidelines.md 10.4。Issue #213）。
// 画面のソース（開発の時だけの部品の見本を除く）の `disabled`・`aria-disabled`・`cancelDisabled`（属性と、部品へ渡す
// オブジェクトの欄）を TypeScript の構文木から拾い、次のどれかと結ばれているかを見る。
// 1. 理由の文: 同じ要素に `aria-describedby` か部品の `describedBy`（条件つきの展開を含む）
// 2. 処理中の文字: 同じ要素の中身が、押せなくする条件で文字を替える（`saving ? '保存しています…' : '保存'`）か「…」の文字を持つ
// 3. 処理の間だけ止める: 条件が処理中の状態（saving・busy など）だけで、同じファイルが処理中の文字（「…」）を出す
//    （押したボタンが「…」に替わる間、ほかの欄・ボタンを止める。10.4 の表の 3）
// 4. 受け渡し: 部品が受けた押せなくする値をそのまま渡す（`disabled={p.disabled}`・`disabled: p.cancelDisabled`）。理由は呼ぶ側で見る
// 5. 理由を中身に書いた選択肢: 下の `REASONED`（要素の文字そのものが理由）
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const sources = import.meta.glob('../../ui/src/**/*.tsx', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

/** 押せなくする名前（属性・部品へ渡す欄） */
const DISABLE_NAMES = new Set(['disabled', 'aria-disabled', 'cancelDisabled']);

/** 処理中の状態の名前（3 の判定に使う） */
const PROCESSING = /^(saving|busy|adding|sending|loading|turn)$|(Saving|Busy|Sending)$/;

/** 要素の文字そのものが理由の選択肢（「ファイル|要素|条件」→ 理由） */
const REASONED: Readonly<Record<string, string>> = {
  // 閉じた一覧の先頭の見出しの行（選べない行の決まった作り。押すボタンではない）
  'pages/Record.tsx|option|true': '「ほかのタイムゾーンを選ぶ」の見出しの行',
  // 夏時間の切り替えで存在しない時刻: 選択肢の文字が「この時刻はありません（夏時間の切り替え）」（statement-tz.ts の gapOption）
  'pages/Record.tsx|option|isGap(z.id)': '選択肢の文字に理由を書く',
};

interface DisabledSite {
  readonly file: string;
  readonly line: number;
  readonly tag: string;
  readonly name: string;
  readonly expr: string;
  /** 結ばれている理由（null = 理由が無い） */
  readonly reason: 'described' | 'busyText' | 'whileBusy' | 'passThrough' | 'reasoned' | null;
}

/** 条件の葉（識別子と、プロパティの最後の名前。リテラルは除く） */
function leavesOf(e: ts.Expression): string[] {
  const out: string[] = [];
  const visit = (n: ts.Node): void => {
    if (ts.isPropertyAccessExpression(n)) {
      out.push(n.name.text);
      return;
    }
    if (ts.isIdentifier(n)) {
      if (n.text !== 'undefined') out.push(n.text);
      return;
    }
    ts.forEachChild(n, visit);
  };
  visit(e);
  return out;
}

/** `=== true`・`?? false` を外した式 */
function core(e: ts.Expression): ts.Expression {
  let x = e;
  for (;;) {
    if (ts.isParenthesizedExpression(x)) x = x.expression;
    else if (
      ts.isBinaryExpression(x) &&
      (x.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken ||
        x.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) &&
      (x.right.kind === ts.SyntaxKind.TrueKeyword || x.right.kind === ts.SyntaxKind.FalseKeyword)
    )
      x = x.left;
    else return x;
  }
}

function jsxParts(n: ts.Node): {
  readonly open: ts.JsxOpeningElement | ts.JsxSelfClosingElement;
  readonly whole: ts.Node;
} | null {
  let x: ts.Node | undefined = n;
  while (x && !ts.isJsxOpeningElement(x) && !ts.isJsxSelfClosingElement(x)) x = x.parent;
  if (!x) return null;
  const open = x as ts.JsxOpeningElement | ts.JsxSelfClosingElement;
  return { open, whole: ts.isJsxOpeningElement(open) ? open.parent : open };
}

/** 1 つのファイルの押せなくする所（ファイルの名前は ui/src からの相対） */
function disabledSites(file: string, src: string): DisabledSite[] {
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const fileBusyText = src.includes('…');
  const out: DisabledSite[] = [];
  const check = (node: ts.Node, name: string, init: ts.Expression | null) => {
    const parts = jsxParts(node);
    if (!parts) return;
    const { open, whole } = parts;
    const tag = open.tagName.getText(sf);
    const expr = init ? init.getText(sf) : 'true';
    const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
    const attrs = open.attributes.properties.map((a) => a.getText(sf));
    const leaves = init ? leavesOf(init) : [];
    const c = init ? core(init) : null;
    let reason: DisabledSite['reason'] = null;
    if (REASONED[`${file}|${tag}|${expr}`] !== undefined) reason = 'reasoned';
    else if (c && ts.isPropertyAccessExpression(c) && /[dD]isabled$/.test(c.name.text))
      reason = 'passThrough';
    else if (attrs.some((a) => /aria-describedby|describedBy/.test(a))) reason = 'described';
    else if (busyTextIn(whole, leaves, sf)) reason = 'busyText';
    else if (fileBusyText && leaves.length > 0 && leaves.every((l) => PROCESSING.test(l)))
      reason = 'whileBusy';
    out.push({ file, line, tag, name, expr, reason });
  };
  const visit = (n: ts.Node): void => {
    if (ts.isJsxAttribute(n) && DISABLE_NAMES.has(n.name.getText(sf))) {
      const init = n.initializer;
      const e =
        init === undefined
          ? null
          : ts.isJsxExpression(init)
            ? (init.expression ?? null)
            : (init as ts.Expression);
      check(n, n.name.getText(sf), e);
    } else if (
      ts.isPropertyAssignment(n) &&
      DISABLE_NAMES.has(n.name.getText(sf).replace(/^'|'$/g, ''))
    ) {
      check(n, n.name.getText(sf).replace(/^'|'$/g, ''), n.initializer);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

/** 要素の中身が処理中の文字に替わるか（条件の葉で分ける三項か、「…」の文字） */
function busyTextIn(whole: ts.Node, leaves: readonly string[], sf: ts.SourceFile): boolean {
  let found = false;
  const visit = (n: ts.Node): void => {
    if (found) return;
    if (ts.isConditionalExpression(n)) {
      const cond = leavesOf(n.condition);
      if (cond.some((l) => leaves.includes(l) && PROCESSING.test(l))) found = true;
    }
    if (
      (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isJsxText(n)) &&
      n.getText(sf).includes('…')
    )
      found = true;
    ts.forEachChild(n, visit);
  };
  visit(whole);
  return found;
}

const SCREEN = Object.entries(sources)
  .filter(([p]) => !p.includes('/pages/dev/'))
  .map(([p, src]) => [p.replace(/^.*\/ui\/src\//, ''), src] as const);

const ALL = SCREEN.flatMap(([f, src]) => disabledSites(f, src));

describe('理由の無い disabled（ui-guidelines 10.4・#213）', () => {
  it('画面のソースの押せなくする所を拾えている（0 件で通らない）', () => {
    expect(ALL.length).toBeGreaterThanOrEqual(40);
    // 属性・部品へ渡す欄の両方を拾う
    expect(ALL.some((s) => s.name === 'aria-disabled')).toBe(true);
    expect(ALL.some((s) => s.name === 'cancelDisabled')).toBe(true);
  });

  it('理由と結ばれていない disabled が 0 件', () => {
    const bad = ALL.filter((s) => s.reason === null).map(
      (s) => `${s.file}:${s.line} <${s.tag}> ${s.name}={${s.expr}}`,
    );
    expect(bad).toEqual([]);
  });

  it('例外の表の項目はどれもソースにある（消えた項目を残さない）', () => {
    for (const key of Object.keys(REASONED)) {
      const [file, tag, expr] = key.split('|');
      expect(
        ALL.some((s) => s.file === file && s.tag === tag && s.expr === expr),
        key,
      ).toBe(true);
    }
  });

  describe('判定の例', () => {
    const one = (body: string) => disabledSites('x.tsx', body);
    it('理由も処理中の文字も無い条件は外れ', () => {
      const [s] = one('const a = <Button disabled={full}>追加</Button>;');
      expect(s?.reason).toBeNull();
    });
    it('aria-describedby・describedBy（条件つきの展開を含む）は理由あり', () => {
      expect(
        one('const a = <button disabled={full} aria-describedby="w">x</button>;')[0]?.reason,
      ).toBe('described');
      expect(
        one(
          "const a = <Button disabled={full} {...(full ? { describedBy: 'w' } : {})}>x</Button>;",
        )[0]?.reason,
      ).toBe('described');
    });
    it('押せなくする条件で文字が替わるのは処理中の文字', () => {
      expect(
        one('const a = <Button disabled={saving}>{saving ? SAVING : SAVE}</Button>;')[0]?.reason,
      ).toBe('busyText');
    });
    it('処理中の文字の無いファイルでは、処理中の状態だけの条件も外れ', () => {
      expect(one('const a = <input disabled={saving} />;')[0]?.reason).toBeNull();
      expect(
        one("const a = <><input disabled={saving} /><b>{'保存しています…'}</b></>;")[0]?.reason,
      ).toBe('whileBusy');
    });
    it('部品の受け渡しは呼ぶ側で見る / 部品へ渡す欄も拾う', () => {
      expect(one('const a = <button disabled={p.disabled} />;')[0]?.reason).toBe('passThrough');
      const [s] = one('const a = <Segment options={[{ ...o, disabled: true }]} />;');
      expect(s?.name).toBe('disabled');
      expect(s?.reason).toBeNull();
    });
  });
});
