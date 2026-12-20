// PDF の読みの仕事の予算（#391・ADR-0033 の「#391 の追記」）。DOM・通信なし。
// 1 つの PDF の読み（パスワードで開き直すときはその 1 回ごと）に 1 つ作り、バイトを走査する・オブジェクト / 字 / 範囲 / 塊を
// 回すすべてのループ（pdf-parse・pdf-crypto・pdf-text・fill-pdf・fill-pdf-closed-deals）が 1 回ごと（バイトの走査は 1 バイト
// ごと）に tick で進める。合計が上限を超えるか、時計の締め切りを過ぎたら PdfError の tooLarge（大きすぎて読めない）で打ち切る。
// まだ見つかっていない形の PDF でも、読みは上限の仕事か締め切りの内に必ず終わる（個々の上限は、その前に分かりやすい理由で
// 止めるためのもの）。
// - 上限 PDF_WORK_LIMIT: 1 億。合成の決済済み取引の PDF（2 ページ・行 36・RC4 の暗号化・圧縮）の読みが約 22 万（開く 1.3 万 +
//   パスワードで開き直す 21 万）なので、その 450 倍ほど。ファイルの上限（5 MiB）の字句と復号（各 1 バイト 1）・展開の合計の
//   上限（64 MiB）・内容の上限（8 MiB）を合わせても 8 千万ほどで、ふつうは個々の上限が先に分かる理由で止める
// - 締め切り PDF_DEADLINE_MS: 5 秒（主のスレッドを止める長さの上限。合成の 36 行の読みは 20 ms ほど）。時計は 4,096 回の
//   tick ごとに見る
// - どのループで止まったか（site）を持つ（テストが、各段に tick があることを確かめるのに使う）

/** 読めない PDF（unsupported = 作り・作りの上限 / tooLarge = 大きさ・仕事の上限 / unavailable = 展開の部品が無い端末） */
export class PdfError extends Error {
  constructor(readonly kind: 'unsupported' | 'tooLarge' | 'unavailable') {
    super(
      kind === 'unsupported'
        ? 'PDF の作りを読めません'
        : kind === 'tooLarge'
          ? 'PDF が大きすぎます'
          : 'PDF を展開できません',
    );
    this.name = 'PdfError';
  }
}

/** tick を進めるループの名前（テストがすべての名前を通ることを確かめる） */
export const PDF_WORK_SITES = [
  // pdf-parse.ts
  'lex',
  'object',
  'latin1',
  'search',
  'xref',
  'scan',
  'endstream',
  'decrypt',
  'filter',
  'inflate',
  // pdf-crypto.ts
  'md5',
  'rc4',
  'bytes',
  // pdf-text.ts
  'cmap',
  'widths',
  'codes',
  'codespace',
  'glyph',
  'content',
  'inline',
  'pages',
  'join',
  'group',
  // fill-pdf.ts
  'format',
  // fill-pdf-closed-deals.ts
  'table',
] as const;
export type WorkSite = (typeof PDF_WORK_SITES)[number];

export const PDF_WORK_LIMIT = 100_000_000;
export const PDF_DEADLINE_MS = 5_000;
const CLOCK_EVERY = 4_096;

export interface WorkBudget {
  /** n だけ仕事を進める（上限・締め切りを超えたら PdfError の tooLarge） */
  tick(site: WorkSite, n?: number): void;
  /** 進めた仕事の合計 */
  readonly used: number;
  /** 打ち切ったループ（打ち切っていなければ null） */
  readonly stoppedAt: WorkSite | null;
}

export interface WorkBudgetOptions {
  readonly limit?: number;
  readonly deadlineMs?: number;
  readonly now?: () => number;
  /** テストだけ: tick のたびに呼ぶ（名前と進めた後の合計） */
  readonly onTick?: (site: WorkSite, used: number) => void;
}

/** 1 回の読みの予算 */
export function workBudget(o: WorkBudgetOptions = {}): WorkBudget {
  const limit = o.limit ?? PDF_WORK_LIMIT;
  const now = o.now ?? Date.now;
  const deadline = now() + (o.deadlineMs ?? PDF_DEADLINE_MS);
  const onTick = o.onTick;
  let used = 0;
  let calls = 0;
  let stoppedAt: WorkSite | null = null;
  const stop = (site: WorkSite): never => {
    stoppedAt = site;
    throw new PdfError('tooLarge');
  };
  return {
    tick(site, n = 1) {
      if (stoppedAt !== null) stop(site);
      used += n;
      onTick?.(site, used);
      if (used > limit) stop(site);
      if (++calls >= CLOCK_EVERY) {
        calls = 0;
        if (now() > deadline) stop(site);
      }
    },
    get used() {
      return used;
    },
    get stoppedAt() {
      return stoppedAt;
    },
  };
}
