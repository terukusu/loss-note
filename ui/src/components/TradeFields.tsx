// 取引の欄（記録する画面 #13 と直す画面 #9 が共有する。Issue #9 で Record.tsx から出した。id・クラス・文言・順は同じ）。
// TradeCoreFields = 「取引」の欄（取引の欄のシートの中）、LcFields = LC と一言、TapFields = 決済までの行動のタップ、TradeMoreBody = ほかの欄（任意。
// 取引の欄のシートの次の段。記録する画面だけ。編集の画面は割った部品 MoneyFields・LcBasisField・ExitReasonField を部分ごとに置く。#282）。
// 記録する・編集の画面は 1 画面の形に並べる（#130・#131）。
// 「取引」の並び（#58）: 銘柄 | 数量（通貨が違うときは銘柄だけ・数量は為替と並ぶ）/ L / S / イン | 決済 / エントリーの時刻（任意）| 決済の時刻
// hook を持たない（テストは関数を呼んで木にする）。値はテキストのノードだけ（HTML の文字列を DOM に入れない）
// 口座（#47）: 「取引」の先頭（銘柄の上）に口座の欄（口座が 2 つ以上のとき）。記録する画面は見出しの行の右端に
// [＋ 口座を足す]（accountAction）と、開いたときの 2 欄（accountAdd。開いている間は口座の欄を隠す）を渡す
// 通貨と為替（#47 PR-2・U22〜U28・U33）: 銘柄の下の 1 行（建ての通貨）、通貨が違うときだけ「数量 | 為替」の 2 列と、
// その下に通しの 1 行（1 USD = ? 円）。損益・手数料（記録する画面は「ほかの欄」、編集の画面は取引のシート。#282）の単位は口座の通貨、その下に注記（外貨の口座・付け替え）
import type { ComponentChildren } from 'preact';
import type { AccountRecord, InstrumentRecord, RecordEntry } from '../../../core/record';
import type { ExitReason, TimeframeChange } from '../../../core/trade';
import { CHART_PRICE_INFO, CHART_PRICE_NOTE, CHART_PRICE_NOTE_ID } from '../lib/chart-price';
import { clockFieldDescription, type DayFields, slashDay } from '../lib/date-only-view';
import { ENTER_DONE, type EnterProps, enterChain, enterPropsOf } from '../lib/enter-chain';
import { lcMovePicto, timeframePicto } from '../lib/pictogram';
import {
  type Draft,
  type DraftAction,
  type DraftField,
  type DraftReading,
  FIELD_LABEL,
  type LcLock,
  type LcMoveKind,
  lcLockOf,
  lcMoveLabel,
  lcUnlockAction,
  OPTION_LABEL,
  type ReadingOption,
  UNDERLYING_LABEL,
} from '../lib/record-form';
import { fixedEntriesTitle, fixedEntryRows } from '../lib/record-screen';
import { MARK_LABEL, type Marks } from '../lib/statement-fill';
import { ENTRY_CLOCK_ID } from '../lib/submit-check';
import { AccountField } from './AccountField';
import { FieldLabelText } from './FieldLabelText';
import { Icon } from './Icon';
import { InfoTip } from './InfoTip';
import { type LegAddView, LegList, type NextPosition } from './LegList';
import { NumberField } from './NumberField';
import { Segment, type SegmentOption } from './Segment';
import { TextField } from './TextField';

export interface TradeFieldsProps {
  readonly draft: Draft;
  readonly errors: DraftReading['errors'];
  readonly instruments: readonly InstrumentRecord[];
  /** 明細の読み取りの印（記録する画面だけ。#15） */
  readonly marks: Marks;
  /** 原資産の価格にチャートの値が入っていた取引（#459）: 2 欄の下に「チャートの値（おおよそ）」の 1 行 */
  readonly chartNote?: boolean;
  readonly onUpdate: (action: DraftAction) => void;
  /** 口座（名前の順。#47。2 つ以上で欄を出す） */
  readonly accounts?: readonly AccountRecord[];
  /** 選んでいる口座の ID（空の下書きは既定の口座 / 元の口座に読み替えた値） */
  readonly accountId?: string;
  /** 口座の欄の下の 1 行（直す画面で口座を替えたとき。U19） */
  readonly accountHint?: string | null;
  /** 「取引」の見出しの行の右端（記録する画面の [＋ 口座を足す]） */
  readonly accountAction?: ComponentChildren;
  /** 見出しの下に開く口座を足す欄（開いている間は口座の欄を隠す） */
  readonly accountAdd?: ComponentChildren;
  /**
   * 「LC を入る前に決めていたか」を LC の行の下で聞く（編集の画面で、前からの「価格あり・決めていなかった」の取引だけ。
   * edit-form の asksLcDecided。記録する画面は渡さない = 聞かず LC の欄から決める。C57・#202）
   */
  readonly askLcDecided?: boolean;
  /** 時間足を変えたかの下に添える 1 行（チャートの時間足の違いと食い違うとき。記録する画面だけ。#27） */
  readonly timeframeHint?: string | null;
  /**
   * 「狭めた = …」の 1 行を出さず、「i」の説明（用語集の lcMove の先頭の文）に任せる（記録する画面の 1 画面の高さ。#130）。
   * 直す画面は今のまま 1 行を出す
   */
  readonly moveHintInInfo?: boolean;
  /** 通貨と為替（#47 PR-2）。省けば円の口座・円建てと同じ（欄も文言も増えない） */
  readonly currency?: CurrencyView;
  /**
   * オプションのポジション（#117。readDraft の option があるときだけ画面が渡す）。渡すと数量の欄を出さず、L / S は自動の向きが
   * 出ないときだけ、イン / 決済 / LC は原資産の言葉、イン | 決済の下に足の一覧、LC に「最大損失まで」を出す
   */
  readonly option?: OptionFields;
  /**
   * 足の一覧を TradeCoreFields の中（取引の欄のシート）に出さない。編集の画面は画面の足のカード（LegFields）に置く（#281・C83）。
   * 省けば記録する画面の今の形（取引の欄のシートの中）
   */
  readonly legsOnPage?: boolean;
  /**
   * L / S（自動の向きが出ないとき）と建てたとき / 決済したときの原資産の 2 欄を TradeCoreFields の中（取引の欄のシート）に出さない。
   * 答えの画面で原資産の価格の無い振り返り待ちを開いたとき、画面の LC の枠の UnderlyingFields に置く（#377・C108）
   */
  readonly pricesOnPage?: boolean;
  /**
   * LC での損失の見込みを、売りの裸で LC の枠に上げたときに限らず LC の後に置く（編集の画面の計画のカード。「ほかの欄」の段が
   * 無い。#282・設計書 C83）。「i」は上げたときだけ。省けば記録する画面の今の形（上げないときはほかの欄）
   */
  readonly lossPlanInPlan?: boolean;
  /**
   * 保存済みのエントリー（#378。答えの画面でエントリーが 2 つ以上の振り返り待ち = readDraft の fixedEntries）。渡すと数量・イン・
   * エントリーの時刻の欄を出さず、読むだけのエントリーの一覧を置く（この画面では直せない）。省けば今の形
   */
  readonly fixedEntries?: readonly RecordEntry[];
  /**
   * 開いたときに日付だけだった欄（#393・C116。答え・編集の controller の dayFields）。その欄は日時の欄の代わりに、日付の文字 + 時・分の
   * 欄（DayClockField）を置く（日付を打ち直させない）。省けば今の形
   */
  readonly dayFields?: DayFields;
  /**
   * 日付だけだった欄の時・分の欄を取引の欄のシートに出さない（答えの画面は画面の「時刻」の段 DayClockFields に置く。#377 の
   * pricesOnPage と同じ形）
   */
  readonly timesOnPage?: boolean;
  /** 時・分の誤りのあるエントリーの位置（readDraft の dayFields.errorAt。#393・C116） */
  readonly errorAt?: number;
}

/** 読むだけのエントリーの一覧の見出しの ID（#378） */
export const FIXED_ENTRIES_ID = 'record-fixed-entries';
/** 読むだけのエントリーの一覧の見出しの右の添え（直せない理由。#378 のデザインレビュー 4） */
export const FIXED_ENTRIES_NOTE = '明細のとおり';

export interface OptionFields {
  readonly reading: ReadingOption;
  /** 足の行を押した（その足の欄を開く。同時に開くのは 1 本） */
  readonly onOpenLeg: (index: number) => void;
  /** [＋ 足]（直前の足を写した行を追加して開く） */
  readonly onAddLeg: () => void;
  /** 直前に消した足の 1 行と ［元に戻す］（P4。省けば出さない） */
  readonly removed?: string | null;
  readonly onUndoRemove?: () => void;
  /** 明細の次のポジションと ［このポジションに入れる］（記録する画面だけ。#118） */
  readonly nextPosition?: NextPosition | null;
  readonly onMergeNext?: () => void;
  /** 一覧の直前の操作の知らせ（［別のポジションにする］ の後。#118） */
  readonly legNotice?: string | null;
  /** ［明細から追加］（記録する画面と編集の画面） */
  readonly fromStatement?: LegAddView;
  /** 足の一覧の誤りの 1 行が指す先（submit-check の legFixOf。足の行の番号・［＋ 足］ = 'add'。#290） */
  readonly legErrorAt?: number | 'add' | null;
}

/** 明細のポジションで足すオプションの銘柄の乗数の欄（#118） */
export const NEW_MULTIPLIER_ID = 'record-new-multiplier';
export const newInstrumentText = (name: string, currency: string) =>
  `「${name}」をオプションの銘柄（価格の通貨 ${currency}）として追加します`;

/** 「最大損失まで」の押す形の名前（C50） */
export const MAX_LOSS_LABEL = '最大損失まで';
export const LOSS_PLAN_LABEL = 'LC での損失の見込み（任意）';
/**
 * 売りの裸で 1R が出ないときに LC の枠へ出した見込みの欄の名前の横の「i」の中身（オーナーの決定 2026-11-21。欄の下の 1 行
 * から「i」へ移した。#251・設計書 C70）。説明のシートの ID は `record-` で始めない（ui:check が記録する画面のシートと分ける）
 */
export const LOSS_PLAN_INFO = {
  label: 'LC での損失の見込み',
  body: '売りの裸は 1R が表示されないことがあります。入力すると R とリスクが表示されます。',
  id: 'info-loss-plan',
} as const;

/** 通貨と為替の見せ方（画面が lib/currency.ts の純関数で作る） */
export interface CurrencyView {
  /** 銘柄の下の 1 行（「USD 建て」「価格の通貨 未設定」。U22） */
  readonly instrumentHint?: string;
  /** 為替の欄（通貨が違うときだけ。unit = 口座の通貨の単位、line = 欄の下の 1 行。U23・U24） */
  readonly fx?: { readonly unit: string; readonly line: string };
  /** 損益・手数料の単位（「円」/「USD」。U27） */
  readonly moneyUnit: string;
  /** 損益・手数料の下の 1 行（明細の損益の通貨が口座と合わない・読めない（#66・R6）・通貨の違う口座へ替えた。U33） */
  readonly moneyNote?: string;
}

/** 為替の欄の下の 1 行の ID（為替の欄の読み上げの説明） */
export const FX_LINE_ID = 'record-fx-line';

export const INSTRUMENT_LIST_ID = 'record-instruments';
/** 損益・手数料の下の 1 行の ID */
export const MONEY_NOTE_ID = 'record-money-note';

export const EXIT_REASONS: readonly { value: ExitReason; label: string }[] = [
  { value: 'lc', label: 'LC（根拠が崩れる条件に達した）' },
  { value: 'gapSlip', label: '窓・滑り' },
  { value: 'tp', label: 'TP' },
  { value: 'brokeManual', label: '根拠が崩れたので手動で' },
  { value: 'fearEarly', label: '崩れる前に怖くなって' },
  { value: 'satisfied', label: 'TP の前に満足して' },
  { value: 'timeout', label: '時間切れ' },
  { value: 'other', label: 'その他' },
];

/** LC を動かしたかの 3 択の下の 1 行（どちらに当たるかの手がかり。L / S で同じ。#56 デザインレビュー 4） */
export const LC_MOVE_HINT =
  '狭めた = インに近づけた、広げた = 遠ざけた、取消 = 持っている間に逆指値の注文を取消';
/**
 * LC の行の下の添え（C57・#202）。LC を入る前に決めていたかは聞かず、この欄から決めるので、後付けの価格を入れさせない言い方に
 * する（してはいけないことを先に言い、押す先のボタンの名前「LC なし」を太字で結ぶ。色だけに頼らない）。「LC なし」を選んだ後は
 * 出さない（押した結果は下の帯の判定が示す。同じことを 2 回言わない。#251・C70）
 */
export const LC_LATE_NOTE = {
  before: 'エントリー後に決めた価格は入れず',
  key: '「LC なし」',
  after: 'へ',
} as const;
export const LC_LATE_TEXT = `${LC_LATE_NOTE.before}${LC_LATE_NOTE.key}${LC_LATE_NOTE.after}`;
export const LC_LATE_ID = 'record-lc-late';
export const LC_MOVE_HINT_ID = 'record-lc-move-hint';

/** 逆指値の未設定の切り替えの読み上げの名前（C56・#165） */
export const STOP_NOT_PLACED_NAME = '逆指値 未設定（逆指値を置いていなかった）';

/** 逆指値が未設定の間、4 択の「取消」を選べない理由の 1 行（#165 のデザインレビュー 3） */
export const STOP_NOT_PLACED_MOVE_NOTE = '逆指値が未設定のため「取消」は選べません';
export const STOP_NOT_PLACED_MOVE_NOTE_ID = 'record-lc-move-stop-note';

/** LC を動かしたかの選択肢（L / S で同じ言葉。#56。取消 = 持っている間に逆指値の注文を取消。C56・#165） */
// 選択肢の絵は取引の詳細の答えの札と同じ（lib/pictogram.ts。#68・#351・設計書 C97・C101）
export const MOVE_OPTIONS: readonly SegmentOption<LcMoveKind>[] = (
  ['none', 'tightened', 'widened', 'cancelled'] as const
).map((k) => ({ value: k, label: lcMoveLabel(k), icon: lcMovePicto(k) }));

export const TIMEFRAME_OPTIONS: readonly SegmentOption<TimeframeChange>[] = (
  [
    ['none', 'そのまま'],
    ['longer', '長い足へ'],
    ['shorter', '短い足へ'],
  ] as const
).map(([value, label]) => ({ value, label, icon: timeframePicto(value) }));

/**
 * 止まった LC の欄の読み上げの説明（ラベル「入る前に決めた LC」に続けて読む。#171）。「押す」= タップ・ダブルタップ・Enter
 * （数字を打ち始めても外れる。フォーカスだけでは外れない）
 */
export function lcLockNote(lock: LcLock): string {
  return `${lock === 'none' ? 'なし' : MAX_LOSS_LABEL} を選んでいます。押すと価格を入れられます`;
}

function fieldHelpers(p: TradeFieldsProps) {
  const d = p.draft;
  const set =
    <K extends keyof Draft>(field: K) =>
    (value: Draft[K]) =>
      p.onUpdate({ type: 'set', field, value } as DraftAction);
  const mark = (f: DraftField): { mark?: string } => {
    const m = p.marks[f];
    return m ? { mark: MARK_LABEL[m] } : {};
  };
  return { d, e: p.errors, set, mark, onUpdate: p.onUpdate, marks: p.marks };
}

/** 「取引」の欄の中身（口座・銘柄 | 数量・L / S・イン | 決済・為替・時刻）。記録する画面は取引の欄のシートに、直す画面は枠に置く */
export function TradeCoreFields(p: TradeFieldsProps) {
  const { d, e, set, mark } = fieldHelpers(p);
  const fx = p.currency?.fx;
  // 決定キーの並び（#174。表の例 #1〜#3）: 銘柄 → 数量 → イン → 決済 →（為替）。オプションは数量の代わりに足す銘柄の乗数。
  // 口座（選ぶ欄）・L / S（選ぶ欄）・時刻（日時の欄）は飛ばす。時刻の Enter はフォーカスを外すだけ（フォームを送らない）
  const fixed = p.fixedEntries !== undefined && p.fixedEntries.length >= 2 ? p.fixedEntries : null;
  const chain = enterChain([
    'record-instrument',
    !p.option && !fixed && 'record-quantity',
    p.option?.reading.newInstrument !== undefined && NEW_MULTIPLIER_ID,
    !fixed && 'record-entry',
    'record-exit',
    fx !== undefined && 'record-fx',
  ]);
  const enter = (id: string) => enterPropsOf(chain, id);
  const quantity = (
    <NumberField
      id="record-quantity"
      label="数量"
      value={d.quantity}
      onInput={set('quantity')}
      {...enter('record-quantity')}
      {...mark('quantity')}
      {...(e.quantity ? { error: e.quantity } : {})}
    />
  );
  const instrument = (
    <TextField
      id="record-instrument"
      label="銘柄"
      value={d.instrumentName}
      onInput={set('instrumentName')}
      list={INSTRUMENT_LIST_ID}
      placeholder="例: 架空指数A"
      {...enter('record-instrument')}
      {...(p.currency?.instrumentHint ? { hint: p.currency.instrumentHint } : {})}
      {...mark('instrumentName')}
      {...(e.instrumentName ? { error: e.instrumentName } : {})}
    />
  );
  // 日付だけだった欄（#393・C116）は日付の文字 + 時・分の欄。答えの画面は画面の「時刻」の段に置く（timesOnPage）
  const days = p.dayFields;
  const exitDay = days?.exit;
  const entryDay = fixed ? undefined : days?.entries[0];
  const exitTime =
    exitDay !== undefined ? (
      p.timesOnPage ? null : (
        <ExitClockField {...p} day={exitDay} />
      )
    ) : (
      <TextField
        id="record-exit-time"
        label={FIELD_LABEL.exitTime}
        type="datetime-local"
        value={d.exitTime}
        onInput={set('exitTime')}
        {...ENTER_DONE}
        {...mark('exitTime')}
        {...(e.exitTime ? { error: e.exitTime } : {})}
      />
    );
  const entryTime =
    entryDay !== undefined ? (
      p.timesOnPage ? null : (
        <EntryClockField {...p} day={entryDay} index={0} />
      )
    ) : (
      <TextField
        id="record-entry-time"
        label={`${FIELD_LABEL.entryTime}（任意）`}
        type="datetime-local"
        value={d.entryTime}
        onInput={set('entryTime')}
        {...ENTER_DONE}
        {...mark('entryTime')}
        {...(e.entryTime ? { error: e.entryTime } : {})}
      />
    );
  // エントリーの時刻（任意）と決済の時刻を並べる（エントリー → 決済の順。左右はイン / 決済の列とそろう。#58）。保存済みの
  // エントリー（#378）は決済の時刻を決済の価格の隣に置くので、ここには出さない
  const times =
    fixed || (entryTime === null && exitTime === null) ? null : (
      <div class="record__pair">
        {entryTime}
        {exitTime}
      </div>
    );
  return (
    <>
      {p.accountAdd ? (
        p.accountAdd
      ) : p.accounts && p.accountId !== undefined ? (
        <AccountField
          accounts={p.accounts}
          value={p.accountId}
          onChange={set('accountId')}
          {...(p.accountHint ? { hint: p.accountHint } : {})}
          {...mark('accountId')}
        />
      ) : null}
      {/* 銘柄と数量は前の取引から入る既定の値の対なので、幅 360px でも 2 列に並べて画面の全長を詰める（#58。R12）。
        通貨が違っても同じ段に置き、欄の位置を変えない（為替は価格の下に段を足す。#58 デザインレビュー 1） */}
      {p.option ? (
        <>
          {instrument}
          {p.option.reading.newInstrument !== undefined ? (
            // 明細のポジションでオプションの銘柄が一覧に無い: この名前・取引の形態 オプションで足す。乗数は推さない（#118 の B1）
            // 乗数は 2 列の 1 列目（価格と同じ幅）、案内の 1 行は全幅
            <>
              <div class="record__pair record__pair--prices">
                <NumberField
                  id={NEW_MULTIPLIER_ID}
                  label="乗数"
                  value={d.instrumentMultiplier}
                  onInput={set('instrumentMultiplier')}
                  placeholder="例: 1000"
                  describedBy={`${NEW_MULTIPLIER_ID}-what`}
                  {...enter(NEW_MULTIPLIER_ID)}
                  {...(e.instrumentMultiplier ? { error: e.instrumentMultiplier } : {})}
                />
              </div>
              <p id={`${NEW_MULTIPLIER_ID}-what`} class="field__hint record__movehint">
                {newInstrumentText(
                  p.option.reading.newInstrument,
                  p.option.reading.newInstrumentCurrency ?? 'JPY',
                )}
              </p>
            </>
          ) : null}
        </>
      ) : fixed ? (
        instrument
      ) : (
        <div class="record__pair record__pair--prices">
          {instrument}
          {quantity}
        </div>
      )}
      <datalist id={INSTRUMENT_LIST_ID}>
        {p.instruments.map((i) => (
          <option key={i.id} value={i.name} />
        ))}
      </datalist>
      {p.pricesOnPage ? null : fixed ? (
        // 保存済みのエントリー（#378 のデザインレビュー 3）: 時刻の順に L / S → エントリーの一覧 → 決済 | 決済の時刻
        <SideAndPrices {...p} enter={enter} fixed={{ entries: fixed, exitTime }} />
      ) : (
        <SideAndPrices {...p} enter={enter} />
      )}
      {fx ? (
        // 通貨が違うときだけ「為替 | 1 USD = ? 円」の段を足す（どの幅でも 2 列。右の 1 行は為替の欄の読み上げの説明）
        <div class="record__pair record__pair--prices">
          <NumberField
            id="record-fx"
            label="為替"
            value={d.fxRate}
            onInput={set('fxRate')}
            unit={fx.unit}
            describedBy={FX_LINE_ID}
            {...enter('record-fx')}
            {...(e.fxRate ? { error: e.fxRate } : {})}
          />
          <p id={FX_LINE_ID} class="field__hint record__fxline">
            {fx.line}
          </p>
        </div>
      ) : null}
      {p.option && !p.legsOnPage ? <LegFields {...p} /> : null}
      {times}
    </>
  );
}

/** L / S（オプションは自動の向きが出ないときだけ）とイン | 決済（オプションは原資産）の 2 欄 */
function SideAndPrices(
  p: TradeFieldsProps & {
    readonly enter: (id: string) => ReturnType<typeof enterPropsOf>;
    /**
     * 答えの画面の LC の枠（#377）: 欄の名前を詳細と同じ「イン（原資産）」「決済（原資産）」にし、L / S は 2 欄の後ろ（LC の前）に
     * 置く（自動の向きが出ないと後から出るので、入力の途中で 2 欄を下へずらさない）
     */
    readonly onPage?: boolean;
    /**
     * 保存済みのエントリー（#378）: イン の欄の代わりに、L / S の後に読むだけのエントリーの一覧を置き、決済の価格の隣に決済の時刻
     * （TradeCoreFields が作る欄）を並べる
     */
    readonly fixed?: {
      readonly entries: readonly RecordEntry[];
      readonly exitTime: ComponentChildren;
    };
  },
) {
  const { d, e, set, mark } = fieldHelpers(p);
  const enter = p.enter;
  const labels = p.onPage ? UNDERLYING_LABEL : p.option ? OPTION_LABEL : null;
  const side =
    p.option && !p.option.reading.askSide ? null : (
      <Segment
        label="L / S"
        id="record-side"
        groupId="record-side"
        {...mark('side')}
        error={e.side}
        value={d.side}
        onChange={set('side')}
        options={[
          { value: 'L', label: 'L' },
          { value: 'S', label: 'S' },
        ]}
      />
    );
  const exitField = (
    <NumberField
      id="record-exit"
      label={labels ? labels.exitPrice : '決済'}
      size="lg"
      value={d.exitPrice}
      onInput={set('exitPrice')}
      placeholder="0.00"
      {...enter('record-exit')}
      {...mark('exitPrice')}
      {...(e.exitPrice ? { error: e.exitPrice } : {})}
      {...(p.marks.exitPrice === 'chart' ? { describedBy: CHART_PRICE_NOTE_ID } : {})}
    />
  );
  if (p.fixed) {
    // 決済 | 決済の時刻は記録する画面のイン | 決済と同じ 2 列の格子（列の幅 448px 未満は 1 列 = 日時の欄を狭くしない）
    return (
      <>
        {side}
        <FixedEntries entries={p.fixed.entries} />
        <div class="record__pair record__pair--exit">
          {exitField}
          {p.fixed.exitTime}
        </div>
      </>
    );
  }
  return (
    <>
      {p.onPage ? null : side}
      <div class="record__pair record__pair--prices">
        <NumberField
          id="record-entry"
          label={labels ? labels.entryPrice : 'イン'}
          size="lg"
          value={d.entryPrice}
          onInput={set('entryPrice')}
          placeholder="0.00"
          {...enter('record-entry')}
          {...mark('entryPrice')}
          {...(e.entryPrice ? { error: e.entryPrice } : {})}
          {...(p.marks.entryPrice === 'chart' ? { describedBy: CHART_PRICE_NOTE_ID } : {})}
        />
        {exitField}
      </div>
      {p.chartNote ? (
        // 両方を直した後も行の高さは残す（入力の途中で下の欄を動かさない）
        <p
          class={`field__hint record__pairnote record__chartnote${
            p.marks.entryPrice === 'chart' || p.marks.exitPrice === 'chart'
              ? ''
              : ' record__chartnote--off'
          }`}
        >
          <span id={CHART_PRICE_NOTE_ID}>{CHART_PRICE_NOTE}</span>
          <InfoTip {...CHART_PRICE_INFO} />
        </p>
      ) : null}
      {p.onPage ? side : null}
    </>
  );
}

/**
 * 保存済みのエントリーの読むだけの一覧（#378。答えの画面のエントリーが 2 つ以上の振り返り待ち）。入力の欄に見えない形（枠線なし・
 * 押せない。面はシートから 1 段ずらした地）で、エントリーごとに 1 行。列（番号・イン・数量・時刻）を格子でそろえ、狭い列では塊ごとに折る。
 * 見出しの右に直せない理由の短い添え（デザインレビュー 4）。見出しの段はシートの題（h2）の下の h3
 */
function FixedEntries(p: { readonly entries: readonly RecordEntry[] }) {
  return (
    <section class="record__fixed" aria-labelledby={FIXED_ENTRIES_ID}>
      <div class="record__fixedhead">
        <h3 id={FIXED_ENTRIES_ID} class="field__label">
          {fixedEntriesTitle(p.entries)}
        </h3>
        <span class="record__fixednote">{FIXED_ENTRIES_NOTE}</span>
      </div>
      <ul class="record__fixedlist">
        {fixedEntryRows(p.entries).map((row) => (
          <li key={row.label} class="record__fixedrow">
            <span class="record__fixedname">{row.label}</span>
            {/* 列をそろえるため、時刻の無いエントリーも時刻の列の空の塊を置く */}
            {[0, 1, 2].map((i) => (
              <span key={i} class="record__fixedpart">
                {row.parts[i] ?? ''}
              </span>
            ))}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** 時・分の欄の「i」の中身（日本時間で保存する。P1 = 常には出さない。#393・C116） */
/** 答えの画面の「時刻（任意）」の段の欄の名前（日付の文字が隣にあるので「の時刻」を付けない。#393 のデザインレビュー 2） */
export const DAY_CLOCK_SHORT = { entry: 'エントリー', exit: '決済' } as const;

export const DAY_CLOCK_INFO = {
  label: '時刻',
  body: '時・分は日本時間で保存します。空のままなら日付だけのまま保存します（判定は時刻を使いません）。',
  id: 'info-day-clock',
} as const;

/**
 * 日付だけだった時刻の時・分の欄（#393・C116）: 欄の名前の下に保存した日付の文字（日本時間）と、時・分だけの欄（type=time・分まで）を
 * 1 行に並べる（列の幅 320px 未満は 2 行）。日付を打つ欄は無い（日付を打ち直させない）。読み上げの説明に日付と「日本時間」。
 * Enter はフォーカスを外すだけ（決定キーの並びに入れない = 日時の欄と同じ。#174）
 */
export function DayClockField(p: {
  readonly id: string;
  readonly label: string;
  readonly day: string;
  readonly value: string;
  readonly onInput: (raw: string) => void;
  readonly error?: string | undefined;
  /** 欄の名前の横の「i」（日本時間の説明）。同じ段に 2 つ以上あるときは先頭だけ */
  readonly info?: boolean;
  /** 欄の名前に「（任意）」を付けない（答えの画面の「時刻（任意）」の段の中 = 見出しに 1 回だけ。#393 のデザインレビュー 2） */
  readonly bare?: boolean;
}) {
  const dayId = `${p.id}-day`;
  const errorId = `${p.id}-error`;
  return (
    <div class={p.error ? 'field field--error dayclock' : 'field dayclock'}>
      <div class="field__head">
        <label class="field__label" for={p.id}>
          <FieldLabelText text={p.bare ? p.label : `${p.label}（任意）`} />
        </label>
        {p.info ? (
          <InfoTip label={DAY_CLOCK_INFO.label} body={DAY_CLOCK_INFO.body} id={DAY_CLOCK_INFO.id} />
        ) : null}
      </div>
      <div class="dayclock__row">
        <span id={dayId} class="dayclock__day">
          <span class="sr-only">{clockFieldDescription(p.day)}</span>
          <span aria-hidden="true">{slashDay(p.day)}</span>
        </span>
        <div class="numfield textfield dayclock__field">
          <input
            id={p.id}
            class={
              p.value === ''
                ? 'numfield__input textfield__input textfield__input--empty'
                : 'numfield__input textfield__input'
            }
            type="time"
            step={60}
            autoComplete="off"
            value={p.value}
            aria-invalid={p.error ? 'true' : undefined}
            aria-describedby={p.error ? `${dayId} ${errorId}` : dayId}
            onInput={(ev) => p.onInput(ev.currentTarget.value)}
            enterKeyHint={ENTER_DONE.enterKeyHint}
            onKeyDown={(ev) => {
              if (ev.key !== 'Enter' || ev.isComposing) return;
              ev.preventDefault();
              ev.currentTarget.blur();
            }}
          />
        </div>
      </div>
      {p.error ? (
        <p id={errorId} class="field__error">
          {p.error}
        </p>
      ) : null}
    </div>
  );
}

/** 日付だけだったエントリーの時・分の欄（index = エントリーの位置。2 つ以上なら「1 つ目の…」） */
function EntryClockField(
  p: TradeFieldsProps & {
    readonly day: string;
    readonly index: number;
    readonly info?: boolean;
    /** 答えの画面の「時刻」の段: 欄の名前を「エントリー」に縮め「（任意）」を付けない（見出しが「時刻（任意）」） */
    readonly compact?: boolean;
  },
) {
  const clocks = p.draft.entryClocks ?? [];
  const many = (p.dayFields?.entries.length ?? 0) >= 2;
  const errorAt = p.errors.entryTime === undefined ? undefined : (p.errorAt ?? 0);
  return (
    <DayClockField
      id={ENTRY_CLOCK_ID(p.index)}
      label={
        p.compact
          ? many
            ? `${p.index + 1} つ目のエントリー`
            : DAY_CLOCK_SHORT.entry
          : many
            ? `${p.index + 1} つ目のエントリーの時刻`
            : FIELD_LABEL.entryTime
      }
      day={p.day}
      value={clocks[p.index] ?? ''}
      onInput={(raw) => {
        const next = [...clocks];
        while (next.length <= p.index) next.push('');
        next[p.index] = raw;
        p.onUpdate({ type: 'set', field: 'entryClocks', value: next });
      }}
      error={errorAt === p.index ? p.errors.entryTime : undefined}
      {...(p.info ? { info: true } : {})}
      {...(p.compact ? { bare: true } : {})}
    />
  );
}

/** 日付だけだった決済の時・分の欄 */
function ExitClockField(
  p: TradeFieldsProps & {
    readonly day: string;
    readonly info?: boolean;
    readonly compact?: boolean;
  },
) {
  return (
    <DayClockField
      id="record-exit-time"
      label={p.compact ? DAY_CLOCK_SHORT.exit : FIELD_LABEL.exitTime}
      day={p.day}
      value={p.draft.exitClock ?? ''}
      onInput={(raw) => p.onUpdate({ type: 'set', field: 'exitClock', value: raw })}
      error={p.errors.exitTime}
      {...(p.info ? { info: true } : {})}
      {...(p.compact ? { bare: true } : {})}
    />
  );
}

/**
 * 答えの画面の「時刻」の段の欄（#393・C116。timesOnPage）: 日付だけだったエントリー（順に）→ 決済の時・分の欄。日付だけの欄が無ければ
 * 何も出さない
 */
export function DayClockFields(p: TradeFieldsProps) {
  const days = p.dayFields;
  if (days === undefined) return null;
  const items: ComponentChildren[] = [];
  days.entries.forEach((day, i) => {
    if (day === undefined) return;
    items.push(<EntryClockField key={`e${i}`} {...p} day={day} index={i} compact />);
  });
  if (days.exit !== undefined) {
    items.push(<ExitClockField key="x" {...p} day={days.exit} compact />);
  }
  return items.length === 0 ? null : <div class="record__clocks">{items}</div>;
}

/**
 * 原資産の価格の無い振り返り待ち（#377・C108）の答えの画面で、LC の枠の LC の上に置く「イン（原資産）」「決済（原資産）」の 2 欄
 * （自動の向きが出ないときは、その後ろに L / S）。取引の欄のシートからは外す（TradeCoreFields の pricesOnPage）。決定キーは
 * イン（原資産）→ 決済（原資産）→ LC
 */
export function UnderlyingFields(p: TradeFieldsProps) {
  const chain = enterChain(['record-entry', 'record-exit', 'record-lc']);
  return <SideAndPrices {...p} onPage enter={(id) => enterPropsOf(chain, id)} />;
}

/**
 * オプションのポジションの足の一覧（option があるときだけ）。記録する画面は TradeCoreFields の中（取引の欄のシート）、
 * 編集の画面は画面の足のカード（legsOnPage。見出しは部分の見出し。#281・C83）
 */
export function LegFields(p: TradeFieldsProps & { readonly partTitle?: boolean }) {
  if (!p.option) return null;
  const e = p.errors;
  return (
    <LegList
      legs={p.draft.legs}
      errors={p.option.reading.legErrors}
      onOpen={p.option.onOpenLeg}
      onAdd={p.option.onAddLeg}
      removed={p.option.removed ?? null}
      {...(p.option.onUndoRemove ? { onUndo: p.option.onUndoRemove } : {})}
      {...(p.option.nextPosition ? { nextPosition: p.option.nextPosition } : {})}
      {...(p.option.onMergeNext ? { onMergeNext: p.option.onMergeNext } : {})}
      {...(p.option.legNotice ? { notice: p.option.legNotice } : {})}
      {...(p.option.fromStatement ? { fromStatement: p.option.fromStatement } : {})}
      {...(e.legs ? { error: e.legs } : {})}
      errorAt={p.option.legErrorAt ?? null}
      {...(p.partTitle ? { partTitle: true } : {})}
    />
  );
}

/** 入る前に決めた LC（+ なし。オプションは + 最大損失まで・見込み）と崩れの条件の一言 */
export function LcFields(p: TradeFieldsProps) {
  const { d, e, set, onUpdate } = fieldHelpers(p);
  const o = p.option;
  // 「最大損失まで」は最大損失が定まるときだけ出す（選んだ後に足を変えて定まらなくなっても、外せるよう出したまま）
  const maxLossShown = o !== undefined && (o.reading.maxLossSelectable || d.lcMaxLoss);
  const maxLossOn = o !== undefined && d.lcMaxLoss;
  // 「なし」「最大損失まで」で止まった価格の欄は薄いまま押せ、押すとその選択を外して価格を入れられる（#171）
  const lock = lcLockOf(d, o !== undefined);
  const lossPlanUp = o?.reading.lossPlanUp === true;
  const lossPlanAfterLc =
    o !== undefined && !maxLossOn && (lossPlanUp || p.lossPlanInPlan === true);
  // 決定キーの並び（#172。#174 で並びの宣言にそろえた）: LC →（オプションの損失の見込み）→ 根拠が崩れる条件（完了）
  const chain = enterChain(['record-lc', lossPlanAfterLc && 'record-loss-plan', 'record-broken']);
  // 逆指値の未設定の切り替え（と、その意味の「i」）は LC の価格を置く計画のときだけ（C56・#165・#201）
  const stopShown = !d.lcNone && !maxLossOn;
  // 編集の画面の前からの「価格あり・決めていなかった」の取引だけ、LC の行の下で LC を入る前に決めていたかを問う（#202）
  const askDecided = p.askLcDecided === true && !d.lcNone;
  // LC の行の下の添えは、価格を入れる間だけ（「LC なし」の後は出さない。#251）。LC の欄に誤りがある間も出さず、誤りの 1 行を欄の
  // すぐ下に置く（いま決める 1 行を 1 つに。P1・#378 のデザインレビュー 2）
  const lateShown = !askDecided && !d.lcNone && !e.lc;
  return (
    <>
      <div class={o ? 'lcrow lcrow--option' : 'lcrow'}>
        <NumberField
          id="record-lc"
          label={o ? '入る前に決めた LC（原資産）' : '入る前に決めた LC'}
          size="lg"
          value={d.lc}
          onInput={set('lc')}
          placeholder={d.lcNone ? 'なし' : maxLossOn ? MAX_LOSS_LABEL : '0.00'}
          {...(lock
            ? {
                locked: {
                  note: lcLockNote(lock),
                  onUnlock: () => onUpdate(lcUnlockAction(lock)),
                },
              }
            : {})}
          // 「逆指値 未設定」の意味の「i」は切り替えの隣でなく欄の名前の横（LC の価格の欄の幅を保つ）。切り替えを出している
          // 間だけ（「LC なし」「最大損失まで」で切り替えが隠れている間は、名前の言葉が画面に無いので出さない。#201）
          {...(stopShown ? { info: <InfoTip term="stopNotPlaced" /> } : {})}
          hint="思惑が外れたと確認できる価格"
          {...(lateShown ? { describedBy: LC_LATE_ID } : {})}
          {...enterPropsOf(chain, 'record-lc')}
          {...(e.lc ? { error: e.lc } : {})}
        />
        <button
          type="button"
          class="lcnone"
          aria-pressed={d.lcNone ? 'true' : 'false'}
          aria-label="LC なし（LC を決めていなかった）"
          onClick={() => onUpdate({ type: 'set', field: 'lcNone', value: !d.lcNone })}
        >
          {d.lcNone ? <Icon name="check" /> : null}
          <span>LC なし</span>
        </button>
        {/* 逆指値を置いていなかった（任意。判定に効かない。LC の価格を置く計画のときだけ。C56・#165） */}
        {!stopShown ? null : (
          // 「LC なし」（欄を止めるボタン）と形を分け、チェックの四角 + 2 行の文字にする（押す前は空の四角 = 選べる印。#165 のデザインレビュー 1・2）
          <button
            type="button"
            class="lcstop"
            id="record-stop-not-placed"
            aria-pressed={d.stopNotPlaced ? 'true' : 'false'}
            aria-label={STOP_NOT_PLACED_NAME}
            onClick={() =>
              onUpdate({
                type: 'set',
                field: 'stopNotPlaced',
                value: !d.stopNotPlaced,
              })
            }
          >
            {/* チェックの四角（押す前は空 = 選べる印、押したら塗りとチェック）。色は CSS のトークン */}
            <svg class="lcstop__box" viewBox="0 0 16 16" aria-hidden="true">
              <rect x="1" y="1" width="14" height="14" />
              {d.stopNotPlaced ? <path d="M4 8.3l2.6 2.6L12 5.4" /> : null}
            </svg>
            <span class="lcstop__text" aria-hidden="true">
              <span>逆指値</span>
              <span>未設定</span>
            </span>
          </button>
        )}
        {/* 欄の名前の「入る前に」の添え（LC を入る前に決めていたかは聞かず、この欄から決める。C57・#202）。LC の行のすぐ下の 1 行 */}
        {lateShown ? (
          <p id={LC_LATE_ID} class="field__hint lcrow__late">
            {LC_LATE_NOTE.before}
            <strong class="lcrow__key">{LC_LATE_NOTE.key}</strong>
            {LC_LATE_NOTE.after}
          </p>
        ) : null}
      </div>
      {/* 前からの「価格あり・決めていなかった」の取引（編集の画面だけ）: 添えの代わりに、LC の行のすぐ下で問う（C57・#202）。
          なぜ聞くかの 1 行は置かない（問いと「i」で足りる。#251） */}
      {askDecided ? (
        <div class="lcdecided">
          <Segment
            label="LC を入る前に決めていたか"
            id="record-lc-decided"
            groupId="record-lc-decided"
            error={e.lcDecided}
            info={<InfoTip term="lcDecided" prefer="above" />}
            value={d.lcDecided === null ? null : d.lcDecided ? 'yes' : 'no'}
            onChange={(v) => onUpdate({ type: 'set', field: 'lcDecided', value: v === 'yes' })}
            options={[
              { value: 'yes', label: '決めていた' },
              { value: 'no', label: '決めていない' },
            ]}
          />
        </div>
      ) : null}
      {maxLossShown ? (
        <div class="lcmaxloss">
          <button
            type="button"
            class="lcnone lcmaxloss__toggle"
            id="record-lc-maxloss"
            aria-pressed={maxLossOn ? 'true' : 'false'}
            onClick={() => onUpdate({ type: 'set', field: 'lcMaxLoss', value: !maxLossOn })}
          >
            {maxLossOn ? <Icon name="check" /> : null}
            <span>{MAX_LOSS_LABEL}</span>
          </button>
          <InfoTip term="maxLoss" size="sm" />
        </div>
      ) : null}
      {lossPlanAfterLc ? (
        <LossPlanField
          {...p}
          {...(lossPlanUp ? { info: true } : {})}
          enter={enterPropsOf(chain, 'record-loss-plan')}
        />
      ) : null}
      <TextField
        id="record-broken"
        label="根拠が崩れる条件（任意）"
        value={d.brokenCondition}
        onInput={set('brokenCondition')}
        placeholder="例: 押し目の安値を割ったら"
        {...enterPropsOf(chain, 'record-broken')}
        {...(e.brokenCondition ? { error: e.brokenCondition } : {})}
      />
    </>
  );
}

/** LC での損失の見込み（任意。K15。口座の通貨） */
export function LossPlanField(
  p: TradeFieldsProps & {
    /** 欄の名前の横の「i」（売りの裸で LC の枠に上げたとき。#251） */
    readonly info?: boolean;
    /** 決定キー（置き場の並びが決める。LC の次 = 次へ、ほかの欄の最後 = 完了。#172・#174） */
    readonly enter?: EnterProps | Record<string, never>;
  },
) {
  const { d, e, set } = fieldHelpers(p);
  return (
    <NumberField
      id="record-loss-plan"
      label={LOSS_PLAN_LABEL}
      value={d.lcLossPlan}
      onInput={set('lcLossPlan')}
      unit={p.currency?.moneyUnit ?? '円'}
      {...(p.enter ?? {})}
      {...(p.info
        ? {
            info: (
              <InfoTip
                label={LOSS_PLAN_INFO.label}
                body={LOSS_PLAN_INFO.body}
                id={LOSS_PLAN_INFO.id}
              />
            ),
          }
        : {})}
      {...(e.lcLossPlan ? { error: e.lcLossPlan } : {})}
    />
  );
}

/** 決済までの行動のタップ（LC を動かしたか・時間足を変えたか。広げた後の LC・チャートとの食い違いの 1 行） */
export function TapFields(p: TradeFieldsProps) {
  const { d, e, set } = fieldHelpers(p);
  return (
    <>
      {/* LC なしは LC を動かしたかを聞かない（本文は「そのまま」。説明の 1 行は置かない。#251） */}
      {d.lcNone ? null : (
        <>
          {/* 「最大損失まで」は LC を動かしたかを聞かない（5.7 の 5。本文は none。#114 の 1） */}
          {p.option && d.lcMaxLoss ? null : (
            <>
              <Segment
                label="LC を動かしたか"
                groupId="record-lc-move"
                error={e.lcMove}
                info={<InfoTip term="lcMove" prefer="above" />}
                stack
                value={d.lcMove}
                onChange={set('lcMove')}
                options={
                  d.stopNotPlaced
                    ? MOVE_OPTIONS.map((o) =>
                        o.value === 'cancelled' ? { ...o, disabled: true } : o,
                      )
                    : MOVE_OPTIONS
                }
                describedBy={
                  [
                    p.moveHintInInfo ? null : LC_MOVE_HINT_ID,
                    d.stopNotPlaced ? STOP_NOT_PLACED_MOVE_NOTE_ID : null,
                  ]
                    .filter(Boolean)
                    .join(' ') || undefined
                }
              />
              {/* 逆指値が未設定の間は「取消」を選べない。黙って外さず、その場で理由を言う（#165 のデザインレビュー 3） */}
              <p
                id={STOP_NOT_PLACED_MOVE_NOTE_ID}
                class="field__hint record__movenote"
                aria-live="polite"
              >
                {d.stopNotPlaced ? STOP_NOT_PLACED_MOVE_NOTE : null}
              </p>
              {p.moveHintInInfo ? null : (
                <p id={LC_MOVE_HINT_ID} class="field__hint record__movehint">
                  {LC_MOVE_HINT}
                </p>
              )}
            </>
          )}
          {d.lcMove === 'widened' && !(p.option && d.lcMaxLoss) ? (
            <NumberField
              id="record-lc-after"
              label={`${FIELD_LABEL.lcAfter}（任意）`}
              value={d.lcAfter}
              onInput={set('lcAfter')}
              // 1 つだけの並び（#174。表の例 #6）: 完了でフォーカスを外す
              {...ENTER_DONE}
              {...(e.lcAfter ? { error: e.lcAfter } : {})}
            />
          ) : null}
        </>
      )}
      <Segment
        label="時間足を変えたか"
        groupId="record-timeframe-change"
        error={e.timeframeChange}
        info={<InfoTip term="timeframeChange" prefer="above" />}
        stack
        value={d.timeframeChange}
        onChange={set('timeframeChange')}
        options={TIMEFRAME_OPTIONS}
      />
      {p.timeframeHint ? <p class="field__hint">{p.timeframeHint}</p> : null}
    </>
  );
}

/**
 * ほかの欄（任意）の中身（損益・手数料・LC の根拠・決済の理由）。記録する画面は取引の欄のシートの次の段に置く（#130）。
 * 編集の画面は段を持たず、割った部品を部分ごとに置く（損益・手数料 = 取引のシート MoneyFields、LC の根拠 = 計画 LcBasisField、
 * 決済の理由 = 実行 ExitReasonField、損失の見込み = 計画の LC の後 = LcFields の lossPlanInPlan。#282・設計書 C83）
 */
export function TradeMoreBody(p: TradeFieldsProps) {
  const { d } = fieldHelpers(p);
  const lossPlanHere = p.option !== undefined && !p.option.reading.lossPlanUp && !d.lcMaxLoss;
  // 決定キーの並び（#174。表の例 #4）: 損益 → 手数料 →（損失の見込み）。LC の根拠・決済の理由（選ぶ欄）は飛ばす
  const chain = enterChain(['record-pnl', 'record-fee', lossPlanHere && 'record-loss-plan']);
  return (
    <div class="more__body">
      <MoneyFields {...p} chain={chain} />
      {/* LC での損失の見込み（K15。売りの裸で 1R が出ないときは LC の枠に出す。「最大損失まで」とは同時に持たない） */}
      {lossPlanHere ? (
        <LossPlanField {...p} enter={enterPropsOf(chain, 'record-loss-plan')} />
      ) : null}
      <LcBasisField {...p} />
      <ExitReasonField {...p} />
    </div>
  );
}

/**
 * 損益（明細の値）と手数料（口座の通貨）と、外貨の口座の注記。決定キーの並びは置き場が渡す（省けば 損益 → 手数料 = 完了。
 * 編集の画面の取引のシートの決済の時刻の後。#282）
 */
export function MoneyFields(
  p: TradeFieldsProps & { readonly chain?: ReturnType<typeof enterChain> },
) {
  const { d, e, set, mark } = fieldHelpers(p);
  const unit = p.currency?.moneyUnit ?? '円';
  const note = p.currency?.moneyNote;
  const chain = p.chain ?? enterChain(['record-pnl', 'record-fee']);
  return (
    <>
      <div class="record__pair">
        <NumberField
          id="record-pnl"
          label="損益（明細の値）"
          inputMode="text"
          value={d.pnlYen}
          onInput={set('pnlYen')}
          unit={unit}
          {...(note ? { describedBy: MONEY_NOTE_ID } : {})}
          {...enterPropsOf(chain, 'record-pnl')}
          {...mark('pnlYen')}
          {...(e.pnlYen ? { error: e.pnlYen } : {})}
        />
        <NumberField
          id="record-fee"
          label="手数料"
          value={d.feeYen}
          onInput={set('feeYen')}
          unit={unit}
          {...(note ? { describedBy: MONEY_NOTE_ID } : {})}
          {...enterPropsOf(chain, 'record-fee')}
          {...mark('feeYen')}
          {...(e.feeYen ? { error: e.feeYen } : {})}
        />
      </div>
      {note ? (
        <p id={MONEY_NOTE_ID} class="field__hint record__pairnote">
          {note}
        </p>
      ) : null}
    </>
  );
}

/** LC の根拠（チャート / 金額。編集の画面は計画のカードの根拠が崩れる条件の後。#282） */
export function LcBasisField(p: TradeFieldsProps) {
  const { d, set } = fieldHelpers(p);
  return (
    <Segment
      label="LC の根拠"
      value={d.lcBasis}
      onChange={set('lcBasis')}
      options={[
        { value: 'chart', label: 'チャート' },
        { value: 'amount', label: '金額' },
      ]}
    />
  );
}

/** 決済の理由（編集の画面は実行のカードのタップの後。#282） */
export function ExitReasonField(p: TradeFieldsProps) {
  const { d, onUpdate, marks } = fieldHelpers(p);
  return (
    <div class="field">
      {/* 名前の段は印の有無にかかわらず同じ形（#210） */}
      <div class="field__head">
        <label class="field__label" for="record-exit-reason">
          決済の理由
        </label>
        {marks.exitReason ? (
          <span id="record-exit-reason-mark" class="field__mark">
            {MARK_LABEL[marks.exitReason]}
          </span>
        ) : null}
      </div>
      <select
        id="record-exit-reason"
        class="select"
        aria-describedby={marks.exitReason ? 'record-exit-reason-mark' : undefined}
        value={d.exitReason}
        onChange={(ev) =>
          onUpdate({
            type: 'set',
            field: 'exitReason',
            value: ev.currentTarget.value as ExitReason,
          })
        }
      >
        {EXIT_REASONS.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </div>
  );
}
