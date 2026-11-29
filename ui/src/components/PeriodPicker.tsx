// 振り返りの期間の帯と期間のシート（Issue #88 契約 U-1・#142。設計書 9.2・C44・ui-guidelines 9.3）。hook を持たない。
// - 帯: 1日・7日・1か月・3か月・5 つ目（今月なら「今月」・ほかは「指定」）の Segment（radio。1 タップ・矢印キー）。4 つは押すと
//   すぐ URL を置き換え、5 つ目は（選ばれていてももう一度押しても）期間のシートを開く。選んだ期間は親が URL に入れる（P6）
// - 期間のシート（下のシート `Sheet` の form）: 6 つの期間（範囲の文字つき）・日付を指定のときだけ開始日・終了日・期間に取り込んだ
//   取引があるときだけ取り込みの切り替え・下に貼り付く ［適用］。✕・Esc・戻る・外を押すは何も変えずに閉じる。中身は開いている間だけ描く
// 純関数は lib/period-sheet.ts、下書きの状態は hook の層（pages/Review.tsx の useReview）
import type { PeriodKey, PeriodSelection } from '../lib/period';
import {
  barOptions,
  IMPORTS_LABEL,
  isSheetKey,
  PERIOD_APPLY,
  PERIOD_FROM_ID,
  PERIOD_SHEET_GROUP,
  PERIOD_SHEET_ID,
  PERIOD_SHEET_TITLE,
  PERIOD_TO_ID,
  type PeriodDraft,
  type SheetOption,
} from '../lib/period-sheet';
import { Button } from './Button';
import { Icon } from './Icon';
import { Segment } from './Segment';
import { Sheet } from './Sheet';
import { TextField } from './TextField';

/** 期間のシートの窓口（hook の層が作る。draft が null = 閉じている） */
export interface PeriodSheetSlot {
  readonly draft: PeriodDraft | null;
  /** シートの 6 つ（範囲の文字は開いた時点の今日で） */
  readonly options: readonly SheetOption[];
  /** 開く（slot = 帯の 5 つ目・change = ［変更］） */
  readonly onOpen: (via: 'slot' | 'change') => void;
  readonly onEdit: (patch: Partial<Pick<PeriodDraft, 'key' | 'from' | 'to' | 'imports'>>) => void;
  readonly onApply: () => void;
  readonly onClose: () => void;
}

export interface PeriodSegmentProps {
  readonly selection: PeriodSelection;
  /** 帯の 4 つを押した */
  readonly onKey: (key: PeriodKey) => void;
  /** 5 つ目を押した（期間のシートを開く） */
  readonly onOpenSheet: () => void;
}

/** 期間の 5 つの選択肢（振り返りのタブ・期間の取引の画面では上に貼り付く帯の中。#128・#142） */
export function PeriodSegment(p: PeriodSegmentProps) {
  return (
    <div class="review__period">
      <Segment
        label="期間"
        name="review-period"
        showLabel={false}
        options={barOptions(p.selection)}
        value={p.selection.key}
        onChange={(k) => (isSheetKey(k) ? p.onOpenSheet() : p.onKey(k))}
        onReselect={(k) => {
          if (isSheetKey(k)) p.onOpenSheet();
        }}
      />
    </div>
  );
}

export interface PeriodSheetProps {
  readonly sheet: PeriodSheetSlot;
  /** 取り込みの切り替えを出すか（期間に取り込んだ取引がある・今含めている） */
  readonly showImports: boolean;
}

/** 期間のシート（題「期間」） */
export function PeriodSheet(p: PeriodSheetProps) {
  const d = p.sheet.draft;
  return (
    <Sheet
      id={PERIOD_SHEET_ID}
      open={d !== null}
      kind="form"
      title={PERIOD_SHEET_TITLE}
      onDismiss={() => p.sheet.onClose()}
    >
      {d !== null ? <PeriodSheetBody {...p} draft={d} /> : null}
    </Sheet>
  );
}

/** シートの中身（hook なし。テストはこれを関数として呼ぶ） */
export function PeriodSheetBody(p: PeriodSheetProps & { readonly draft: PeriodDraft }) {
  const d = p.draft;
  const s = p.sheet;
  return (
    <form
      class="psheet"
      onSubmit={(e) => {
        e.preventDefault();
        s.onApply();
      }}
    >
      <div class="tzopts" role="radiogroup" aria-label={PERIOD_SHEET_GROUP}>
        {s.options.map((o) => {
          const checked = d.key === o.value;
          return (
            <label key={o.value} class="seg__item tzopt">
              <input
                class="seg__input"
                type="radio"
                name="period-sheet-key"
                value={o.value}
                checked={checked}
                onChange={() => s.onEdit({ key: o.value })}
              />
              {checked ? <Icon name="check" class="seg__check" /> : null}
              <span class="tzopt__name">{o.label}</span>
              <span class="tzopt__result psheet__range">{o.range}</span>
            </label>
          );
        })}
      </div>
      {d.key === 'custom' ? (
        <div class="review__dates">
          <TextField
            id={PERIOD_FROM_ID}
            label="開始日"
            type="date"
            value={d.from}
            onInput={(v) => s.onEdit({ from: v })}
          />
          <TextField
            id={PERIOD_TO_ID}
            label="終了日"
            type="date"
            value={d.to}
            onInput={(v) => s.onEdit({ to: v })}
            {...(d.error === null ? {} : { error: d.error })}
          />
        </div>
      ) : null}
      {p.showImports ? (
        <label class="review__toggle">
          {/* checkbox は行の全面に透明で重ね（当たり = 行。44px 以上）、見た目は SVG の四角とチェックの記号 */}
          <input
            type="checkbox"
            class="review__check"
            checked={d.imports}
            onChange={(e) => s.onEdit({ imports: e.currentTarget.checked })}
          />
          <svg class="review__box" viewBox="0 0 20 20" aria-hidden="true" focusable="false">
            <rect class="review__box-frame" x="1" y="1" width="18" height="18" rx="4" />
            {d.imports ? <path class="review__box-check" d="M5 10.5l3.2 3.2L15 6.8" /> : null}
          </svg>
          <span class="review__toggle-text">{IMPORTS_LABEL}</span>
        </label>
      ) : null}
      <div class="psheet__actions">
        <Button type="submit" block>
          {PERIOD_APPLY}
        </Button>
      </div>
    </form>
  );
}
