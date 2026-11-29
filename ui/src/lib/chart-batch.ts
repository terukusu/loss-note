// チャートの枠の選び直し・追加で複数枚を選ぶ（#301・設計書 C87 の (1)・7.5）。記録する画面と編集の画面の controller が共有する
// （二重に作らない）。DOM を持たない。
// - 1 枚目 = 押した枠（チャートがあれば差し替え）、2 枚目から = 空いている枠をエントリー時 → 決済時 → 追加の空の行（並びの順）
//   → 新しい追加の行（追加は 5 枚まで）の順。入れられる枚数を超えた分は読み取りに送らず、枚数を知らせる（bulkDroppedText）
// - 空いている = チャートが無い・描き直せなかった枠。描き直し中・保存済み（読み戻せなかったものを含む）・保存で削除した枠は
//   空いていない（削除した枠を黙って埋めると ［元に戻す］ が消える）。押した枠そのものは今の 1 枚と同じく入れる
// - 時間足の読み取りは進み具合のシート（#299）で見せ、同時に BATCH_PARALLEL 本まで（batch-runner.ts）。全部終わるまで枠を変えず、
//   終わったら呼ぶ側が一度に chart-slots.ts の place で置く。描き直せなかった画像は枠を取らない（次の画像がその枠に入る）
// - 上限・ログイン切れで止めた残りの画像は入れずに枚数を知らせる（時間足が空のまま黙って入れない。#301 のレビュー N4）
// - ほかの読み取り（明細・足の追加の 1 枚）が走っている間は送り始めない（呼ぶ側が待つ。同時は全体で BATCH_PARALLEL 本まで =
//   KEEP-4。#301 のレビュー B1）
// - チャートでないと読めた画像も枠に入れる（今の 1 枚の知らせのまま。足に入れるのは 1 段目のまとめて選ぶだけ = C84）
import { BATCH_RESULT, type BatchRow, chartDoneText } from './batch-read';
import { type BatchRunner, STOPPED } from './batch-runner';
import { bulkDroppedText } from './bulk-pick';
import { type AnySlot, CHART_SLOTS, EXTRA_SLOTS, type ExtraEntry } from './charts';
import { type ChartFetch, fatalRead, fetchChartRead } from './read-fetch';
import type { RequestFn } from './request';
import type { PrepareResult, PreviewHandle } from './statement-image';

/** 入れる先: 今ある枠（エントリー時・決済時・追加の行）/ 新しい追加の行（ID は置くときに chart-slots.ts が決める） */
export type FillTarget =
  | { readonly kind: 'slot'; readonly slot: AnySlot }
  | { readonly kind: 'extra' };

/** 枠の状態のうち、空いているかを決める所だけ */
export interface FillChartLike {
  readonly phase: string;
  readonly stored?: true | undefined;
}

/** 空いている枠か（チャートが無い・新しく入れて描き直せなかった） */
export function isFreeSlot(c: FillChartLike | undefined): boolean {
  return c === undefined || (c.phase === 'failed' && c.stored !== true);
}

/**
 * 押した枠から入れる先の順（#301 の R3）。長さが入れられる枚数（最大 7）
 */
export function chartFillTargets(
  start: AnySlot,
  input: {
    readonly charts: Readonly<Partial<Record<AnySlot, FillChartLike>>>;
    readonly extras: readonly Pick<ExtraEntry, 'slot'>[];
  },
): FillTarget[] {
  const out: FillTarget[] = [{ kind: 'slot', slot: start }];
  for (const slot of CHART_SLOTS) {
    if (slot !== start && isFreeSlot(input.charts[slot])) out.push({ kind: 'slot', slot });
  }
  for (const e of input.extras) {
    if (e.slot !== start && isFreeSlot(input.charts[e.slot])) {
      out.push({ kind: 'slot', slot: e.slot });
    }
  }
  // 押した枠が並びに無い追加の枠（行を足してから入れる）なら、その 1 行も数える
  const startIsNewRow =
    !(CHART_SLOTS as readonly AnySlot[]).includes(start) &&
    !input.extras.some((e) => e.slot === start);
  const rows = EXTRA_SLOTS.length - input.extras.length - (startIsNewRow ? 1 : 0);
  for (let i = 0; i < rows; i++) out.push({ kind: 'extra' });
  return out;
}

/** 選んだ画像 → 読む画像と、入れられずに捨てる枚数（読み取りに送らない。#301 の R4） */
export function splitByCapacity<T>(
  files: readonly T[],
  targets: readonly FillTarget[],
): { readonly sent: readonly T[]; readonly dropped: number } {
  const sent = files.slice(0, targets.length);
  return { sent, dropped: files.length - sent.length };
}

/** チャートの場所の知らせ（送れない知らせが先。無ければ入れなかった枚数） */
export function chartNoticeOf(
  blocked: string | null | undefined,
  dropped: number | undefined,
  unread?: number,
) {
  if (blocked) return blocked;
  const lines = [
    ...(dropped !== undefined && dropped > 0 ? [bulkDroppedText(dropped)] : []),
    ...(unread !== undefined && unread > 0 ? [unreadChartsText(unread)] : []),
  ];
  return lines.length > 0 ? lines.join('') : null;
}

/** チャートの時間足の読み取りの結果 → 進み具合のシートの行（#299 と同じ文言） */
export function chartReadRow(read: ChartFetch): Partial<BatchRow> {
  if (read.kind === 'auth') return { phase: 'failed', result: BATCH_RESULT.auth };
  if (read.kind === 'failed') {
    return { phase: 'failed', result: read.limited ? BATCH_RESULT.limited : BATCH_RESULT.failed };
  }
  if (read.result.kind === 'chart') {
    return { phase: 'done', result: chartDoneText(read.result.timeframe) };
  }
  return { phase: 'done', result: BATCH_RESULT.notChart };
}

type PreparedImage = Extract<PrepareResult, { ok: true }>['image'];

/** 読んだ 1 枚（image = null は描き直せなかった、read = null は送らなかった。stopped = 上限・ログイン切れで送らなかった） */
export interface ChartBatchItem {
  readonly image: (PreparedImage & { readonly preview: PreviewHandle }) | null;
  readonly read: ChartFetch | null;
  readonly stopped?: true;
}

/**
 * 読み終えた画像のうち枠に入れるもの（描き直せた・止めずに読んだ）と、上限・ログイン切れで読まずに入れない枚数（#301 のレビュー N4。
 * 時間足が空のまま黙って入れない）
 */
export function placeable(items: readonly (ChartBatchItem | null)[]): {
  readonly items: readonly (ChartBatchItem & {
    readonly image: NonNullable<ChartBatchItem['image']>;
  })[];
  readonly unread: number;
} {
  const live = items.filter(
    (x): x is ChartBatchItem & { image: NonNullable<ChartBatchItem['image']> } =>
      x !== null && x.image !== null,
  );
  return {
    items: live.filter((x) => x.stopped !== true),
    unread: live.filter((x) => x.stopped === true).length,
  };
}

/** 上限・ログイン切れで読まずに入れなかった枚数の 1 行 */
export function unreadChartsText(n: number): string {
  return `読み取りを止めたため、選んだ画像のうち ${n} 枚は入れていません。もう一度選んでください。`;
}

/**
 * 選んだ画像を描き直し、時間足の読み取りを同時に（runner の本数まで）送る。行は row で書き換える。hold が false を返したら
 * （やめた後）その画像は捨てる（null）。呼ぶ側は全部そろってから一度に置く
 */
export async function readChartBatch(p: {
  readonly files: readonly Blob[];
  readonly prepare: (file: Blob) => Promise<PrepareResult>;
  readonly request: RequestFn;
  readonly readTimeoutMs: number;
  readonly runner: BatchRunner;
  readonly row: (i: number, patch: Partial<BatchRow>) => void;
  readonly hold: (prepared: PrepareResult) => boolean;
}): Promise<(ChartBatchItem | null)[]> {
  return Promise.all(
    p.files.map(async (file, i): Promise<ChartBatchItem | null> => {
      let prepared: PrepareResult;
      try {
        prepared = await p.prepare(file);
      } catch {
        prepared = { ok: false, error: 'not_image' };
      }
      if (!p.hold(prepared)) return null;
      if (!prepared.ok) {
        p.row(i, { phase: 'failed', result: BATCH_RESULT.notImage });
        return { image: null, read: null };
      }
      const image = prepared.image;
      const read = await p.runner.run((ctl) => {
        p.row(i, { phase: 'reading' });
        return fetchChartRead(p.request, image, { ms: p.readTimeoutMs, ctl });
      }, fatalRead);
      if (read === STOPPED) {
        p.row(i, { phase: 'skipped' });
        return { image, read: null, stopped: true };
      }
      p.row(i, chartReadRow(read));
      return { image, read };
    }),
  );
}
