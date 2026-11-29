// まとめて読む間の進み具合のシート「読み取り中」（#299・設計書 C87・ui-guidelines 9.3）。記録する画面（1 段目でまとめて選んだ・
// ［スクショを変更］・［明細を追加］・［明細から追加］ で 2 枚以上）と編集の画面（［明細から追加］ で 2 枚以上）が使う。
// - 開くのは controller の状態 batch がある間だけ（読み取りが全部終わったら閉じ、画面に一度に反映する）
// - ［キャンセル］・✕・戻る・Esc は同じ = まとめて読むのをやめ、選ぶ前のまま閉じる。後ろの暗い面を押しても閉じない（指が触れた
//   だけで送った読み取りを捨てない。#299 のレビュー N1）
// - 読み上げの領域は終わった枚数の 1 行だけ（行の文は読み上げの領域に入れない = 状態の変わり目だけを知らせる）
// - 行と文の純関数は lib/batch-read.ts。BatchReadBody は hook を持たない
import {
  BATCH_TITLE,
  type BatchState,
  batchLead,
  batchProgress,
  batchRowView,
  batchWaitText,
} from '../lib/batch-read';
import { Button } from './Button';
import { Sheet } from './Sheet';
import '../styles/batch.css';

/** シートの中身（hook なし） */
export function BatchReadBody(p: {
  readonly id: string;
  readonly batch: BatchState;
  readonly onCancel: () => void;
}) {
  const rows = p.batch.rows;
  const finished = rows.filter((r) => r.phase === 'done' || r.phase === 'failed').length;
  return (
    <div class="batch">
      <p class="batch__lead">{batchLead(rows.length)}</p>
      {p.batch.wait ? <p class="batch__wait">{batchWaitText(p.batch.wait)}</p> : null}
      <progress class="batch__bar" value={finished} max={rows.length} aria-hidden="true" />
      {/* 読み上げは状態の変わり目だけ: 待っている間は待っている先、送り始めたら終わった枚数 */}
      <p class="sr-only" role="status">
        {p.batch.wait ? batchWaitText(p.batch.wait) : batchProgress(rows)}
      </p>
      <ol class="batch__rows">
        {rows.map((r, i) => {
          const v = batchRowView(r, i);
          return (
            <li key={i} class={`batch__row batch__row--${r.phase}`}>
              <span class="batch__no">{v.no}</span>
              <span class="batch__kind">{v.kind}</span>
              <span class="batch__result">{v.result}</span>
            </li>
          );
        })}
      </ol>
      <div class="batch__actions">
        <Button
          variant="secondary"
          id={`${p.id}-cancel`}
          label="読み取りをキャンセル"
          onClick={p.onCancel}
        >
          キャンセル
        </Button>
      </div>
    </div>
  );
}

/** 進み具合のシート（batch がある間だけ開く。閉じたい = キャンセル） */
export function BatchReadSheet(p: {
  readonly id: string;
  readonly batch: BatchState | undefined;
  readonly onCancel: () => void;
}) {
  return (
    <Sheet
      id={p.id}
      open={p.batch !== undefined}
      kind="form"
      title={BATCH_TITLE}
      closeLabel="読み取りをキャンセル"
      onDismiss={(reason) => {
        if (reason !== 'backdrop') p.onCancel();
      }}
    >
      {p.batch ? <BatchReadBody id={p.id} batch={p.batch} onCancel={p.onCancel} /> : null}
    </Sheet>
  );
}
