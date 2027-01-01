// 記録の API の偽物（記憶の中だけ。Issue #13 の controller のテスト用）。値はすべて架空。
// 本物（api/src/loss_note_api/routes.py）に合わせた所:
// - GET /api/trades = { items }（決済の時刻の新しい順、同じなら作った時刻の新しい順）。POST /api/trades = 201 + 取引
//   ページ分け（#87）: ?limit=1..100[&cursor=..][&order=created] = { items, next }（並びの鍵のカーソル。本物の trade_pages.py と
//   同じ並び: created は作った時刻の新しい順 → ID の降順）。形の違うパラメータは 400。fail / failOnce の鍵 'GET /api/trades' は
//   パラメータつきの読みにも効く
//   決済の時刻の範囲（#88）: ?exitFrom=<ms>&exitTo=<ms> = { items }（範囲の中の全件・一覧と同じ並び。本物の trade_range.py と
//   同じ検査: 両方そろう・整数・開始 < 終了・367 日まで・ページの引数と同時は 400）。失敗させる鍵は 'GET /api/trades?range'
//   （直近の判定の読みと分けて、振り返りだけを失敗させられる。KEEP-4）
//   （snapshot = 銘柄の 5 項目 + 資金 + 許容リスク。create_trade の build）。自分の銘柄に無い ID は 400
// - GET /api/instruments = { items }。POST /api/instruments = 201 + 銘柄（省いた欄は既定: other・spotCfd・通貨 null・
//   乗数 1・刻み 1）。名前が同じ（name_key）なら 409 { error: 'conflict', reason: 'duplicateName' }
// - GET /api/settings = { capitalYen, riskTolerancePct, performanceUnit, capitalHistory }（既定 null・1・R）
// - PUT /api/settings（#5）: 3 欄を丸ごと置き換える。資金が前と違うときだけ履歴（古い順）に { valueYen, at } を足す。
//   範囲外（資金が正でない・許容リスクが 0.5〜3 の外・performanceUnit が R / yen でない）は 400
// - PUT /api/instruments/<id>（#5）: 本文に無い欄は既定に戻す（原資産は消える）。名前が自分以外と同じなら 409、無い ID は 404。
//   直しても記録済みの取引の snapshot は変わらない（取引は記録したときの値を写して持つ。C36）
// - POST /api/statement-reads（#15）: opts.reads の台本を順に返す（無ければ 0 行の statement）。要求は calls に
//   Content-Type とバイト数だけを残す（画像のバイト列そのものは持たない）。holdReads / releaseReads で応答を止める
// - POST /api/trades の multipart（#12）: 部分 record（JSON の文字）+ entryChart / exitChart（画像）。チャートは charts に
//   形式と大きさだけを残す（バイト列は持たない）。チャートの無い枠に時間足 → 400 noChart（本物と同じ）。応答に charts の要約
// - GET /api/trades/<id>・PUT /api/trades/<id>・DELETE /api/trades/<id>・GET /api/trades/<id>/charts/<slot>（#9）: 無い ID は 404。
//   PUT は本文で record を置き換え、銘柄を別の銘柄に変えたときだけ snapshot の銘柄の値をその銘柄の今の値で写し直す
//   （?snapshot=current を付けたら、銘柄・口座が同じでも今の値で写し直す。#31）
//   （資金・許容リスクは変えない。C36）。チャートの無い枠に時間足 → 400 noChart。DELETE は取引と 2 枠のチャートを消して 204。
//   チャートの GET は opts.chartData（鍵 = 取引 ID-枠）のバイト列を返す（無ければ 404）
// - 口座（#47）: GET /api/accounts = { items }（名前の順）。既定の口座 default（「口座 1」）が無ければ、口座を読む・使う
//   入口（口座の GET・POST・PUT、取引の POST・PUT）で設定の資金・許容リスク・資金の履歴から 1 回だけ作る（本物の移し替え）。
//   POST /api/accounts = 201（資金を入れたら履歴 1 件）・名前が同じなら 409。PUT /api/accounts/<id> = 3 欄を置き換え、
//   資金が前と違うときだけ履歴に足す。無い ID は 404。取引の snapshot の資金・許容リスクは取引の口座（accountId。無い = 既定）
//   から写す。PUT で口座を付け替えたときだけ付け替え先の今の値で写し直す（本文に口座が無ければ前の口座を保つ）。無い口座は 400
// - PUT /api/trades/<id> の multipart（#89）: 部分 record + 差し替え・足す画像 {slot}Chart + 外す枠 removeChart。直した後の
//   チャートの枠で時間足を見て（無い枠に時間足 → 400 noChart）、charts の要約と charts の Map を直す（本物と同じ 1 回で）
// - POST /api/chart-reads（#27）: opts.chartReads の台本を順に返す（無ければ { kind: 'chart', timeframe: null } =
//   時間足を読めなかった）。要求は calls に Content-Type とバイト数だけを残す。holdChartReads / releaseChartReads で止める
// - POST /api/fill-reads（#364）: opts.fillReads の台本を順に返す（無ければ 0 行の fills）。要求は calls に Content-Type と
//   バイト数だけを残す。holdFillReads / releaseFillReads で止める。取引の作成の n 回目の振る舞いは opts.tradePost で差し替える
//   （失敗の状態・通信の失敗・保存した後に通信の失敗 = 届いたか分からない）
// - 口座の通貨（#47 PR-2）: 口座はいつも currency を返す（無い = JPY）。POST の currency は任意（既定 JPY）、PUT の currency は
//   任意（省くと今のまま）。形は英大文字 3 文字。取引のある口座の通貨を変える PUT は 409 currencyLocked。履歴の新しい行は
//   currency を持つ（通貨だけを変えても 1 行）。取引の snapshot に口座の通貨（accountCurrency）を写す
// - 明細の特徴の覚え（#66）: PUT /api/statement-profiles/<鍵> 本文 { accountId } = 204。鍵が 16 進 32 文字でなければ 404、
//   口座が無ければ 400 notFound。覚えは profiles（鍵 → 口座の ID）に残す
// - GET / PUT /api/settings/emotion-tags（#163）: 選択肢に出さないタグ { hidden }。本物と同じ検査の要点で 400
// - AI に聞く（#303）: GET / PUT /api/chat/consent（版 3。#306）・POST /api/chat（同意が無ければ 403 consent_required。本文は本物の
//   chat_request.parse_chat の要点で検査して 400。応答は opts.chats の台本を順に SSE で返す = 事象の並びを塊に分けて流す・
//   hang なら流した後に止めるまで待つ）。送った本文は chatBodies に残す。GET /api/ai-usage は opts.aiUsage（無ければ架空の既定）
// - 足のデータ（#365・#386）: GET /api/trades/<id>/bars = opts.bars の本文（鍵 = 取引の ID。本物の bars.bars_response の形）。無い取引・
//   足の無い取引は 404。失敗させる鍵は 'GET /api/trades/bars'（例: 409 = 知らない版・'throw'）。PUT などほかの方法は 405（calls に残る =
//   画面が足の入口へ書かないことの確かめ）
// - 足の依頼（#404・C120・C121）: PUT / DELETE /api/trades/<id>/bars-request（本物の順: 無い取引 404 → 要約あり 409
//   { error: 'conflict', reason: 'hasBars' } → 時刻のあるエントリーが無い 400 noEntryTime → 印 { requestedAt } を置いて 200 + 取引。
//   DELETE は印を外して 200 + 取引（印が無ければ何も変えない）。失敗させる鍵は 'PUT /api/trades/bars-request'・'DELETE /api/trades/bars-request'
// 本物との形のずれは api/tests/test_manual_entry_fixture.py・test_statement_entry_fixture.py（画面が作った本文を本物に通す）で塞ぐ

import { type ChartSettings, parseChartSettings } from '../../../core/chart-settings';
import {
  CALM,
  type EmotionTagId,
  isEmotionTagId,
  MAX_EMOTION_TRADES,
  normalizeEmotions,
  normalizeHidden,
} from '../../../core/emotion-tags';
import {
  type AccountBody,
  type AccountRecord,
  accountIdOf,
  type BarsSummary,
  type BarsTryReason,
  DEFAULT_ACCOUNT_ID,
  DEFAULT_ACCOUNT_NAME,
  type InstrumentBody,
  type InstrumentRecord,
  isPendingReview,
  type PerformanceUnit,
  type SettingsRecord,
  type StoredPositionGroup,
  type StoredTrade,
  type TradeRecord,
} from '../../../core/record';
import {
  isEmptyReflection,
  isTopicOf,
  MAX_REFLECTION_NOTES,
  normalizeReflection,
  noteIssue,
  type ReflectionSide,
} from '../../../core/reflection';
import { nameKey } from '../../../ui/src/lib/instrument-name';
import type { ApiFn } from '../../../ui/src/lib/request';

/** チャートの枠（エントリー時・決済時・付属。#89） */
const ALL_SLOTS = ['entry', 'exit', 'x1', 'x2', 'x3', 'x4', 'x5'] as const;
type Slot = (typeof ALL_SLOTS)[number];

export interface FakeCall {
  readonly method: string;
  readonly path: string;
  readonly body?: unknown;
  /** 読み取りの要求の Content-Type とバイト数 */
  readonly contentType?: string;
  readonly bytes?: number;
  /** multipart の部分の名前（取引の作成。#12） */
  readonly parts?: readonly string[];
}

/** 保存したチャート（形式と大きさだけ） */
export interface FakeChart {
  readonly contentType: string;
  readonly size: number;
}

/** 読み取りの応答の台本（状態と本文、または通信の失敗） */
export type ReadScript = { readonly status: number; readonly body?: unknown } | 'throw';

/** 会話の応答の台本（#303）。events = SSE の事象の並び（chunk の字数ごとに塊に分けて流す。hang = 流した後に止めるまで待つ） */
export type ChatScript =
  | { readonly status: number; readonly body?: unknown }
  | {
      readonly events: readonly (readonly [string, unknown])[];
      readonly chunk?: number;
      readonly hang?: boolean;
      /** Content-Type（既定 text/event-stream） */
      readonly contentType?: string;
    }
  | 'throw';

/** 会話の既定の答え（架空） */
export const CHAT_DEFAULT_EVENTS: readonly (readonly [string, unknown])[] = [
  ['accepted', { counted: true }],
  ['progress', { phase: 'writing' }],
  ['text', { text: 'テストの答え' }],
  ['done', { stop_reason: 'end_turn', content: [{ type: 'text', text: 'テストの答え' }] }],
];

/** SSE の本文（事象の並び → 文字） */
export const sseText = (events: readonly (readonly [string, unknown])[]): string =>
  events.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join('');

/** AI の利用状況の既定（架空。#62・#303） */
export const FAKE_USAGE = {
  today: { date: '2026-11-18', count: 3, microUsd: 120_000 },
  month: { month: '2026-11', count: 41, microUsd: 960_000 },
  limits: { count: 30, userMicroUsd: 3_000_000, dailyMicroUsd: 5_000_000 },
  bypass: false,
  blocked: { count: false, microUsd: false },
  chat: { today: 2, month: 9, limit: 50, blocked: false },
};

export interface FakeOptions {
  readonly instruments?: readonly InstrumentRecord[];
  readonly trades?: readonly StoredTrade[];
  readonly capitalYen?: number | null;
  readonly riskTolerancePct?: number;
  readonly performanceUnit?: PerformanceUnit;
  readonly capitalHistory?: SettingsRecord['capitalHistory'];
  /** パスと方法ごとに返す状態を差し替える（例: { 'POST /api/trades': 503 }） */
  readonly fail?: Readonly<Record<string, number | 'throw'>>;
  /** fail と同じだが 1 回だけ（2 回目からは普通に答える） */
  readonly failOnce?: Readonly<Record<string, number | 'throw'>>;
  /** 心理のタグの選択肢に出さないタグ（#163。GET / PUT /api/settings/emotion-tags。既定は空） */
  readonly emotionHidden?: readonly EmotionTagId[];
  /** 当時のチャートの指標の設定（#446。既定は未保存） */
  readonly chartSettings?: ChartSettings;
  /** POST /api/instruments を 1 回だけ 409 にする（ほかの端末が同じ名前を先に足した場面） */
  readonly conflictOnce?: InstrumentRecord;
  /** POST /api/statement-reads の応答（順に使う） */
  readonly reads?: readonly ReadScript[];
  /** チャートの GET が返すバイト列（鍵 = 取引 ID-枠。#9） */
  readonly chartData?: Readonly<Record<string, Uint8Array>>;
  /** 口座（#47。省けば既定の口座を設定から作る = 移し替え） */
  readonly accounts?: readonly AccountRecord[];
  /** POST /api/chart-reads の応答（順に使う。#27） */
  readonly chartReads?: readonly ReadScript[];
  /** POST /api/fill-reads の応答（順に使う。#364） */
  readonly fillReads?: readonly ReadScript[];
  /**
   * POST /api/trades の n 回目（1 から）の振る舞い（#364）。ok = 普通に保存 / 状態の数 = その状態で失敗（保存しない）/
   * throw = 通信の失敗（保存しない）/ saveThenThrow = 保存した後に通信の失敗（届いたか分からない）
   */
  readonly tradePost?: (n: number) => 'ok' | number | 'throw' | 'saveThenThrow';
  /** 両建てのまとまり（#266・#267。取引の positionGroupId はテストの側でそろえる） */
  readonly groups?: readonly StoredPositionGroup[];
  /** 会話の同意が済んでいるか（#303。既定 false） */
  readonly chatConsented?: boolean;
  /** 会話の応答の台本（#303。無ければ CHAT_DEFAULT_EVENTS） */
  readonly chats?: readonly ChatScript[];
  /** GET /api/ai-usage の本文（#303。無ければ FAKE_USAGE） */
  readonly aiUsage?: unknown;
  /** GET /api/trades/<id>/bars の本文（#386。鍵 = 取引の ID） */
  readonly bars?: Readonly<Record<string, unknown>>;
  /**
   * 時間足ごとの足（#441・C131）。無い取引は時間足を知らない API の形（frames なし）。docs = 保存してある / ready = 選ぶと make が答える /
   * none = 理由
   */
  readonly frames?: Readonly<Record<string, FakeFrames>>;
  /** ［チャートを作る］ でその場で作った結果（#431。無い・null = 出どころの設定なし = 印だけ） */
  readonly chartMake?: (
    id: string,
  ) => { readonly bars: BarsSummary } | { readonly reason: BarsTryReason } | null;
}

export interface FakeFrames {
  readonly docs: Readonly<Record<string, unknown>>;
  readonly none?: Readonly<Record<string, string>>;
  /** PUT …/bars-frames の結果（足の本文か理由）。無ければ unavailable */
  readonly make?: (tf: string) => { readonly doc: unknown } | { readonly reason: string };
}

const FRAME_TFS = ['5m', '15m', '1h', '4h', '1d'];
/** 今その場では取れないだけの理由（API の TEMPORARY と同じ。保存しない） */
const FRAME_TEMPORARY = ['forming', 'unavailable', 'busy', 'budget'];

export interface FakeApi {
  readonly api: ApiFn;
  readonly calls: FakeCall[];
  readonly instruments: InstrumentRecord[];
  readonly trades: StoredTrade[];
  /** 両建てのまとまり（#266。本物の入口と同じ検査の要点で書く） */
  readonly groups: StoredPositionGroup[];
  /** 口座（#47。既定の口座を作るのは最初に口座を読む・使うとき） */
  readonly accounts: AccountRecord[];
  /** 保存したチャート（鍵 = 取引 ID-枠）。枚数 = size */
  readonly charts: Map<string, FakeChart>;
  /** 明細の特徴の覚え（鍵 → 口座の ID。#66） */
  readonly profiles: Map<string, string>;
  /** 今の設定（PUT /api/settings で変わる） */
  settings(): SettingsRecord;
  /** 今の心理のタグの選択肢に出さないタグ（PUT /api/settings/emotion-tags で変わる。#163） */
  emotionHidden(): readonly EmotionTagId[];
  /** 待たせている要求を進める（delay を使うとき） */
  hold(): void;
  release(): void;
  /** 読み取りの応答だけを止める / 進める */
  holdReads(): void;
  releaseReads(): void;
  /** チャートの時間足の読み取りの応答だけを止める / 進める（#27） */
  holdChartReads(): void;
  releaseChartReads(): void;
  /** 約定の履歴の読み取りの応答だけを止める / 進める（#364） */
  holdFillReads(): void;
  releaseFillReads(): void;
  /** 会話の要求の本文（届いた順。#303） */
  readonly chatBodies: unknown[];
  /** 今の会話の同意（#303） */
  chatConsented(): boolean;
}

const CHAT_SCREENS = new Set([
  'home',
  'record',
  'trades',
  'review',
  'reviewTable',
  'reviewTrades',
  'reviewNotes',
  'trade',
  'tradeEdit',
  'tradeFields',
  'tradeComment',
  'tradeGroup',
  'settings',
  'settingsAccounts',
  'settingsInstruments',
  'settingsAiUsage',
  'settingsEmotions',
  'settingsChart',
  'settingsExport',
  'glossary',
]);
const CHAT_TRADE_SCREENS = new Set(['trade', 'tradeEdit', 'tradeFields', 'tradeComment']);
const CHAT_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** 会話の本文の検査（本物の chat_request.parse_chat の要点。#303）。通れば true */
export function chatBodyOk(b: unknown): boolean {
  if (typeof b !== 'object' || b === null) return false;
  const body = b as Record<string, unknown>;
  if (Object.keys(body).some((k) => k !== 'messages' && k !== 'context')) return false;
  if ('context' in body) {
    const c = body.context as Record<string, unknown> | null;
    if (typeof c !== 'object' || c === null || !CHAT_SCREENS.has(c.screen as string)) return false;
    for (const k of Object.keys(c)) {
      if (k === 'screen') continue;
      if (k === 'tradeId' && CHAT_TRADE_SCREENS.has(c.screen as string)) continue;
      if (k === 'groupId' && c.screen === 'tradeGroup') continue;
      // #305: 今日・聞き取りの印（取引の詳細だけ）・先に計算した道具の結果（1 つ。結果は JSON の文字）
      if (k === 'today' && /^\d{4}-\d{2}-\d{2}$/.test(String(c.today))) continue;
      if (k === 'mode' && c.mode === 'interview' && c.screen === 'trade' && 'tradeId' in c)
        continue;
      if (k === 'precomputed' && Array.isArray(c.precomputed) && c.precomputed.length === 1) {
        const p = c.precomputed[0] as Record<string, unknown>;
        if (
          Object.keys(p).sort().join() === 'input,name,result' &&
          [
            'review_period',
            'review_breakdown',
            'review_compare',
            'find_trades',
            'trade_detail',
          ].includes(String(p.name)) &&
          typeof p.result === 'string' &&
          new TextEncoder().encode(p.result).length <= 6 * 1024
        )
          continue;
      }
      // #306: 記録する・編集の画面の今の下書き（形は画面ごとに決まる。中身の検査は API の chat_fill.check_draft）
      if (k === 'draft') {
        const d = c.draft as { form?: unknown; fields?: unknown; missing?: unknown } | null;
        const form = c.screen === 'record' ? 'record' : c.screen === 'tradeEdit' ? 'edit' : null;
        if (
          d !== null &&
          typeof d === 'object' &&
          form !== null &&
          d.form === form &&
          Array.isArray(d.fields) &&
          Array.isArray(d.missing)
        )
          continue;
      }
      return false;
    }
    if ('tradeId' in c && !CHAT_ID.test(String(c.tradeId))) return false;
    if ('groupId' in c && !CHAT_ID.test(String(c.groupId))) return false;
  }
  const msgs = body.messages;
  if (!Array.isArray(msgs) || msgs.length < 1 || msgs.length > 40) return false;
  let toolIds: string[] = [];
  return (
    msgs.every((m, i) => {
      const r = m as { role?: unknown; content?: unknown };
      if (r.role !== (i % 2 === 0 ? 'user' : 'assistant')) return false;
      if (!Array.isArray(r.content) || r.content.length === 0) return false;
      if (r.role === 'assistant') {
        toolIds = (r.content as { type?: unknown; id?: unknown }[])
          .filter((b) => b.type === 'tool_use')
          .map((b) => String(b.id));
        return (r.content as { type?: unknown; text?: unknown }[]).every(
          (b) => b.type !== 'text' || (typeof b.text === 'string' && b.text.trim() !== ''),
        );
      }
      if (toolIds.length > 0) {
        // 道具の結果（#305）: 直前の AI の tool_use すべてに 1 つずつ・6 KiB まで
        const ids = (
          r.content as { type?: unknown; tool_use_id?: unknown; content?: unknown }[]
        ).map((b) =>
          b.type === 'tool_result' &&
          typeof b.content === 'string' &&
          new TextEncoder().encode(b.content).length <= 6 * 1024
            ? String(b.tool_use_id)
            : '',
        );
        const ok = ids.length === toolIds.length && ids.every((x) => toolIds.includes(x));
        toolIds = [];
        return ok;
      }
      if (r.role === 'user') {
        const t = r.content[0] as { type?: unknown; text?: unknown };
        return (
          r.content.length === 1 &&
          t.type === 'text' &&
          typeof t.text === 'string' &&
          t.text.trim() !== '' &&
          t.text.length <= 2000
        );
      }
      return true;
    }) && msgs.length % 2 === 1
  );
}

const cmpId = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
/** 決済の新しい順 → 作った時刻の新しい順 → ID の昇順（本物の trade_sort_key） */
const byExit = (a: StoredTrade, b: StoredTrade) =>
  b.record.exit.time - a.record.exit.time || b.createdAt - a.createdAt || cmpId(a.id, b.id);
/** 作った時刻の新しい順 → ID の降順（本物の order=created） */
const byCreated = (a: StoredTrade, b: StoredTrade) =>
  b.createdAt - a.createdAt || cmpId(b.id, a.id);

/** 取引の一覧の 1 ページ（#87。本物の trade_pages.py と同じ並びと切り出し）。形の違うパラメータは null（400） */
function tradesPage(
  trades: readonly StoredTrade[],
  q: URLSearchParams,
): { items: StoredTrade[]; next: string | null } | null {
  const limitText = q.get('limit') ?? '';
  if (!/^[1-9][0-9]{0,2}$/.test(limitText) || Number(limitText) > 100) return null;
  const limit = Number(limitText);
  const order = q.get('order') ?? 'exit';
  if (order !== 'exit' && order !== 'created') return null;
  const cmp = order === 'exit' ? byExit : byCreated;
  const sorted = [...trades].sort(cmp);
  let start = 0;
  const cursor = q.get('cursor');
  if (cursor !== null) {
    let key: { order: string; t: number; c: number; id: string };
    try {
      key = JSON.parse(atob(cursor)) as typeof key;
    } catch {
      return null;
    }
    if (key.order !== order) return null;
    const at = {
      id: key.id,
      createdAt: key.c,
      record: { exit: { time: key.t } },
    } as unknown as StoredTrade;
    start = sorted.findIndex((t) => cmp(t, at) > 0);
    if (start < 0) start = sorted.length;
  }
  const items = sorted.slice(start, start + limit);
  const last = items[items.length - 1];
  const more = start + limit < sorted.length;
  const next =
    more && last
      ? btoa(JSON.stringify({ order, t: last.record.exit.time, c: last.createdAt, id: last.id }))
      : null;
  return { items, next };
}

const DAY_MS = 86_400_000;
/** 範囲の応答の件数の上限（本物の trade_range.MAX_RANGE_ITEMS） */
export const RANGE_MAX = 2_000;

/** 決済の時刻の範囲の読み（#88。本物の trade_range.py と同じ検査）。範囲の引数が無ければ undefined、形の違いは null（400） */
function tradesInRange(
  trades: readonly StoredTrade[],
  q: URLSearchParams,
): { items: StoredTrade[]; truncated: boolean } | null | undefined {
  const a = q.get('exitFrom');
  const b = q.get('exitTo');
  if (a === null && b === null) return undefined;
  if (a === null || b === null || !/^[0-9]{1,15}$/.test(a) || !/^[0-9]{1,15}$/.test(b)) return null;
  const from = Number(a);
  const to = Number(b);
  if (from >= to || to - from > 367 * DAY_MS) return null;
  if (q.has('limit') || q.has('order') || q.has('cursor')) return null;
  const hit = trades
    .filter((t) => t.record.exit.time >= from && t.record.exit.time < to)
    .sort(byExit);
  // 件数の上限（本物の MAX_RANGE_ITEMS）。超えたら先頭と印
  return { items: hit.slice(0, RANGE_MAX), truncated: hit.length > RANGE_MAX };
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

export function createFakeApi(opts: FakeOptions = {}): FakeApi {
  const instruments: InstrumentRecord[] = [...(opts.instruments ?? [])];
  const trades: StoredTrade[] = [...(opts.trades ?? [])];
  /** 本人が取り消した振り返り待ち（自動で作らない。#439） */
  const madeFrames: Record<
    string,
    { docs: Record<string, unknown>; none: Record<string, string> }
  > = {};
  const frameResponse = (id: string, tf: string | null, base: unknown): unknown => {
    const f = opts.frames?.[id];
    if (!f || tf === null) return base;
    const docs = { ...f.docs, ...madeFrames[id]?.docs };
    const none = { ...f.none, ...madeFrames[id]?.none };
    const baseTf = (base as { timeframe: string }).timeframe;
    const frames = Object.fromEntries(
      FRAME_TFS.map((t) => [
        t,
        t === baseTf || docs[t] !== undefined
          ? { state: 'saved' }
          : none[t] !== undefined
            ? { state: 'none', reason: none[t] }
            : { state: 'ready' },
      ]),
    );
    return { ...((docs[tf] ?? base) as object), base: baseTf, frames };
  };
  const autoOff = new Set<string>();
  const groups: StoredPositionGroup[] = [...(opts.groups ?? [])];
  const calls: FakeCall[] = [];
  const charts = new Map<string, FakeChart>();
  const profiles = new Map<string, string>();
  let clock = 1_800_000_000_000;
  let seq = 0;
  let conflict = opts.conflictOnce;
  const once = new Map(Object.entries(opts.failOnce ?? {}));
  let chartSettings: ChartSettings | null = opts.chartSettings ?? null;
  let emotionHidden: readonly EmotionTagId[] = normalizeHidden(opts.emotionHidden ?? []);
  let gate: Promise<void> | null = null;
  let open: (() => void) | null = null;
  let readGate: Promise<void> | null = null;
  let readOpen: (() => void) | null = null;
  const reads = [...(opts.reads ?? [])];
  const chartReads = [...(opts.chartReads ?? [])];
  let chartReadGate: Promise<void> | null = null;
  let chartReadOpen: (() => void) | null = null;
  const fillReads = [...(opts.fillReads ?? [])];
  let fillReadGate: Promise<void> | null = null;
  let fillReadOpen: (() => void) | null = null;
  let tradePosts = 0;

  let current: SettingsRecord = {
    capitalYen: opts.capitalYen ?? null,
    riskTolerancePct: opts.riskTolerancePct ?? 1,
    performanceUnit: opts.performanceUnit ?? 'R',
    capitalHistory: [...(opts.capitalHistory ?? [])],
  };
  const settings = (): SettingsRecord => current;

  const accounts: AccountRecord[] = [...(opts.accounts ?? [])];
  /** 既定の口座が無ければ設定から作る（本物の移し替え。取引・設定は書かない） */
  const ensureDefault = () => {
    if (accounts.some((a) => a.id === DEFAULT_ACCOUNT_ID)) return;
    accounts.push({
      id: DEFAULT_ACCOUNT_ID,
      name: DEFAULT_ACCOUNT_NAME,
      currency: 'JPY',
      capitalYen: current.capitalYen,
      riskTolerancePct: current.riskTolerancePct,
      capitalHistory: [...current.capitalHistory],
      createdAt: clock,
      updatedAt: clock,
    });
  };
  const sortedAccounts = () => {
    const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
    return [...accounts].sort(
      (a, b) => cmp(nameKey(a.name), nameKey(b.name)) || cmp(a.name, b.name) || cmp(a.id, b.id),
    );
  };
  const okCapital = (cap: unknown) =>
    cap === null || (typeof cap === 'number' && cap > 0 && cap <= 1e12);
  const okRisk = (risk: unknown) => typeof risk === 'number' && risk >= 0.5 && risk <= 3;
  const okCurrency = (c: unknown) => typeof c === 'string' && /^[A-Z]{3}$/.test(c);
  const currencyOf = (a: Pick<AccountRecord, 'currency'>) => a.currency || 'JPY';
  const withCurrency = (a: AccountRecord): AccountRecord => ({ ...a, currency: currencyOf(a) });

  let chatConsent = opts.chatConsented ?? false;
  const chats = [...(opts.chats ?? [])];
  const chatBodies: unknown[] = [];

  const api: ApiFn = async (path, init = {}) => {
    const method = (init.method ?? 'GET').toUpperCase();
    const key = `${method} ${path}`;
    if (key === 'GET /api/ai-usage') return json(200, opts.aiUsage ?? FAKE_USAGE);
    if (key === 'GET /api/chat/consent') return json(200, { version: 3, consented: chatConsent });
    if (key === 'PUT /api/chat/consent') {
      const b = JSON.parse(String(init.body)) as unknown;
      if (JSON.stringify(b) !== '{"version":3}') return json(400, { error: 'invalid' });
      chatConsent = true;
      return json(200, { version: 3, consented: true });
    }
    if (key === 'POST /api/chat') {
      const b = JSON.parse(String(init.body)) as unknown;
      chatBodies.push(b);
      if (!chatBodyOk(b)) return json(400, { error: 'invalid', issues: [] });
      if (!chatConsent) return json(403, { error: 'consent_required' });
      const script = chats.shift() ?? { events: CHAT_DEFAULT_EVENTS };
      if (script === 'throw') throw new TypeError('会話の通信の誤り（偽物。SECRET-本文）');
      if ('status' in script) return json(script.status, script.body ?? { error: 'x' });
      const text = sseText(script.events);
      const size = script.chunk ?? text.length;
      const bytes = new TextEncoder().encode(text);
      const signal = init.signal;
      const stream = new ReadableStream<Uint8Array>({
        async start(ctl) {
          for (let i = 0; i < bytes.length; i += size) ctl.enqueue(bytes.slice(i, i + size));
          if (!script.hang) {
            ctl.close();
            return;
          }
          await new Promise<void>((ok) => {
            if (signal?.aborted) ok();
            signal?.addEventListener('abort', () => ok(), { once: true });
          });
          ctl.error(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { 'Content-Type': script.contentType ?? 'text/event-stream; charset=utf-8' },
      });
    }
    if (key === 'POST /api/statement-reads') {
      const raw = init.body;
      calls.push({
        method,
        path,
        contentType: new Headers(init.headers).get('Content-Type') ?? '',
        bytes: raw instanceof Uint8Array ? raw.length : -1,
      });
      if (readGate) await readGate;
      const script = reads.shift() ?? { status: 200, body: { kind: 'statement', rows: [] } };
      if (script === 'throw')
        throw new TypeError('読み取りの通信の誤り（偽物。SECRET-本文 は画面に出ないこと）');
      return json(script.status, script.body ?? { error: 'x', detail: 'SECRET-本文' });
    }
    if (key === 'POST /api/chart-reads') {
      const raw = init.body;
      calls.push({
        method,
        path,
        contentType: new Headers(init.headers).get('Content-Type') ?? '',
        bytes: raw instanceof Uint8Array ? raw.length : -1,
      });
      if (chartReadGate) await chartReadGate;
      const script = chartReads.shift() ?? {
        status: 200,
        body: { kind: 'chart', timeframe: null },
      };
      if (script === 'throw')
        throw new TypeError('チャートの読み取りの通信の誤り（偽物。SECRET-本文）');
      return json(script.status, script.body ?? { error: 'x', detail: 'SECRET-本文' });
    }
    if (key === 'POST /api/fill-reads') {
      const raw = init.body;
      calls.push({
        method,
        path,
        contentType: new Headers(init.headers).get('Content-Type') ?? '',
        bytes: raw instanceof Uint8Array ? raw.length : -1,
      });
      if (fillReadGate) await fillReadGate;
      const script = fillReads.shift() ?? {
        status: 200,
        body: { kind: 'fills', truncated: false, rows: [] },
      };
      if (script === 'throw')
        throw new TypeError('約定の履歴の読み取りの通信の誤り（偽物。SECRET-本文）');
      return json(script.status, script.body ?? { error: 'x', detail: 'SECRET-本文' });
    }
    const form = init.body instanceof FormData ? init.body : undefined;
    const formRecord = form?.get('record');
    const body =
      typeof init.body === 'string'
        ? (JSON.parse(init.body) as unknown)
        : typeof formRecord === 'string'
          ? (JSON.parse(formRecord) as unknown)
          : undefined;
    const partNames: string[] = [];
    form?.forEach((_v, k) => {
      partNames.push(k);
    });
    calls.push({
      method,
      path,
      ...(body === undefined ? {} : { body }),
      ...(form ? { parts: partNames } : {}),
    });
    if (gate) await gate;
    // 取引の一覧はパラメータつきでも同じ鍵で失敗させる（#87）
    const isRange = method === 'GET' && /^\/api\/trades\?(.*&)?exit(From|To)=/.test(path);
    // 振り返り待ちの列（#370）は別の鍵 'GET /api/trades?pending' で失敗させる
    const isPendingQueue = method === 'GET' && path === '/api/trades?pending=true';
    const barsPath = /^\/api\/trades\/([^/?]+)\/bars(?:\?timeframe=(\w+))?$/.exec(path);
    const framePath = /^\/api\/trades\/([^/?]+)\/bars-frames\?timeframe=(\w+)$/.exec(path);
    const barsRequestPath = /^\/api\/trades\/([^/?]+)\/bars-request(\?auto=true)?$/.exec(path);
    const failKey = isPendingQueue
      ? 'GET /api/trades?pending'
      : barsRequestPath
        ? `${method} /api/trades/bars-request`
        : framePath
          ? `${method} /api/trades/bars-frames`
          : barsPath && method === 'GET'
            ? 'GET /api/trades/bars'
            : isRange
              ? 'GET /api/trades?range'
              : method === 'GET' && path.startsWith('/api/trades?')
                ? 'GET /api/trades'
                : key;
    const f = opts.fail?.[failKey] ?? once.get(failKey);
    once.delete(failKey);
    if (f === 'throw')
      throw new TypeError('ネットワークの誤り（偽物。この文字列は画面に出ないこと）');
    if (typeof f === 'number')
      return json(f, { error: 'unavailable', secret: '応答の本文（偽物）' });

    // 心理のタグ（#156。本物の put_trade_emotions と同じ検査の要点: 一覧の ID・重複・平常心の排他・1 件でも無ければ 404）
    if (key === 'PUT /api/trade-emotions') {
      const b = (body ?? {}) as { tradeIds?: unknown; tags?: unknown };
      const ids = Array.isArray(b.tradeIds) ? (b.tradeIds as unknown[]) : null;
      const tags = Array.isArray(b.tags) ? (b.tags as unknown[]) : null;
      if (
        !ids ||
        !tags ||
        ids.length < 1 ||
        ids.length > MAX_EMOTION_TRADES ||
        new Set(ids).size !== ids.length ||
        tags.some((t) => !isEmotionTagId(t)) ||
        new Set(tags).size !== tags.length ||
        (tags.includes(CALM) && tags.length > 1)
      ) {
        return json(400, { error: 'invalid' });
      }
      const idx = ids.map((id) => trades.findIndex((t) => t.id === id));
      if (idx.some((i) => i < 0)) return json(404, { error: 'not_found' });
      const ordered = normalizeEmotions(tags);
      clock += 1;
      for (const i of idx) {
        const { emotionTags: _old, ...rest } = trades[i] as StoredTrade;
        trades[i] = {
          ...rest,
          ...(ordered.length > 0 ? { emotionTags: ordered } : {}),
          updatedAt: Math.max(clock, rest.updatedAt + 1),
        };
      }
      return json(200, { tags: ordered });
    }

    // Good / More（#123。本物の put_trade_reflections と同じ検査の要点: 両側の topics・notes が必須・その側の一覧の ID・
    // 重複なし・行は前後の空白を除いて 1〜100 字で改行なし・10 行まで・1 件でも無ければ 404。両側とも空なら鍵ごと消す）
    if (key === 'PUT /api/trade-reflections') {
      const b = (body ?? {}) as Record<string, unknown>;
      const ids = Array.isArray(b.tradeIds) ? (b.tradeIds as unknown[]) : null;
      const partOk = (side: ReflectionSide) => {
        const v = b[side] as { topics?: unknown; notes?: unknown } | undefined;
        if (!v || !Array.isArray(v.topics) || !Array.isArray(v.notes)) return false;
        const topics = v.topics as unknown[];
        const notes = v.notes as unknown[];
        return (
          topics.every((t) => isTopicOf(side, t)) &&
          new Set(topics).size === topics.length &&
          notes.length <= MAX_REFLECTION_NOTES &&
          notes.every((n) => typeof n === 'string' && noteIssue(n) === null)
        );
      };
      if (
        !ids ||
        ids.length < 1 ||
        ids.length > MAX_EMOTION_TRADES ||
        new Set(ids).size !== ids.length ||
        !partOk('good') ||
        !partOk('more')
      ) {
        return json(400, { error: 'invalid' });
      }
      const idx = ids.map((id) => trades.findIndex((t) => t.id === id));
      if (idx.some((i) => i < 0)) return json(404, { error: 'not_found' });
      const saved = normalizeReflection(b);
      clock += 1;
      for (const i of idx) {
        const { reflection: _old, ...rest } = trades[i] as StoredTrade;
        trades[i] = {
          ...rest,
          ...(isEmptyReflection(saved) ? {} : { reflection: saved }),
          updatedAt: Math.max(clock, rest.updatedAt + 1),
        };
      }
      return json(200, saved);
    }

    // 心理のタグの選択肢の設定（#163。本物と同じ検査の要点: 一覧の ID・重複・平常心を含まない・丸ごと置き換え）
    if (key === 'GET /api/settings/emotion-tags') return json(200, { hidden: emotionHidden });
    if (key === 'PUT /api/settings/emotion-tags') {
      const b = (body ?? {}) as { hidden?: unknown };
      const h = Array.isArray(b.hidden) ? (b.hidden as unknown[]) : null;
      if (
        !h ||
        h.some((t) => !isEmotionTagId(t)) ||
        new Set(h).size !== h.length ||
        h.includes(CALM)
      ) {
        return json(400, { error: 'invalid' });
      }
      emotionHidden = normalizeHidden(h);
      return json(200, { hidden: emotionHidden });
    }

    // 当時のチャートの指標の設定（#446。未保存は null・正しい形だけ丸ごと置き換え）
    if (key === 'GET /api/settings/chart') return json(200, { settings: chartSettings });
    if (key === 'PUT /api/settings/chart') {
      const sent = body as { settings?: unknown; base?: unknown } | undefined;
      const next = parseChartSettings(sent?.settings);
      if (!next || sent?.base === undefined) return json(400, { error: 'invalid' });
      const same = (v: unknown) => JSON.stringify(v) === JSON.stringify(chartSettings);
      if (!same(sent.base) && !same(next)) {
        return json(409, { error: 'conflict', settings: chartSettings });
      }
      chartSettings = next;
      return json(200, { settings: next });
    }

    const profilePath = /^\/api\/statement-profiles\/([^/]+)$/.exec(path);
    if (method === 'PUT' && profilePath) {
      const k = profilePath[1] ?? '';
      if (!/^[0-9a-f]{32}$/.test(k)) return json(404, { error: 'not_found' });
      ensureDefault();
      const id = (body as { accountId?: unknown } | undefined)?.accountId;
      if (typeof id !== 'string' || !accounts.some((a) => a.id === id)) {
        return json(400, { error: 'invalid', issues: [{ field: 'accountId', kind: 'notFound' }] });
      }
      profiles.set(k, id);
      return new Response(null, { status: 204 });
    }

    // 両建てのまとまり（#266。本物の position_groups の入口と同じ検査の要点: 形 400 → 無い取引 404 → 別のまとまり 409 →
    // 足・向き 400。メンバーの逆参照を同じ要求で付け外しする）
    if (key === 'GET /api/position-groups') {
      return json(200, {
        items: [...groups].sort((a, b) => b.createdAt - a.createdAt),
        truncated: false,
      });
    }
    const groupPath = /^\/api\/position-groups(?:\/([^/]+))?$/.exec(path);
    if (groupPath && (method === 'POST' || method === 'PUT' || method === 'DELETE')) {
      const gid = groupPath[1] === undefined ? undefined : decodeURIComponent(groupPath[1]);
      const gi = gid === undefined ? -1 : groups.findIndex((g) => g.id === gid);
      if (method !== 'POST' && gi < 0) return json(404, { error: 'not_found' });
      const relink = (before: readonly string[], after: readonly string[], to: string) => {
        for (const [i, t] of trades.entries()) {
          if (before.includes(t.id) && !after.includes(t.id) && t.positionGroupId === to) {
            const { positionGroupId: _g, ...rest } = t;
            trades[i] = rest;
          }
          if (after.includes(t.id)) trades[i] = { ...t, positionGroupId: to };
        }
      };
      const prevIds = gi < 0 ? [] : (groups[gi]?.members.map((m) => m.tradeId) ?? []);
      if (method === 'DELETE') {
        relink(prevIds, [], gid ?? '');
        groups.splice(gi, 1);
        return new Response(null, { status: 204 });
      }
      const b = (body ?? {}) as { members?: unknown; exit?: unknown };
      const members = Array.isArray(b.members)
        ? (b.members as { tradeId?: unknown; role?: unknown }[])
        : null;
      if (
        !members ||
        members.length < 2 ||
        members.length > 10 ||
        members.some(
          (m) => typeof m.tradeId !== 'string' || (m.role !== 'main' && m.role !== 'hedge'),
        ) ||
        new Set(members.map((m) => m.tradeId)).size !== members.length ||
        !members.some((m) => m.role === 'main') ||
        !members.some((m) => m.role === 'hedge')
      ) {
        return json(400, { error: 'invalid', issues: [{ field: 'members', kind: 'roles' }] });
      }
      const found = members.map((m) => trades.find((t) => t.id === m.tradeId));
      if (found.some((t) => t === undefined)) return json(404, { error: 'not_found' });
      const ts = found as StoredTrade[];
      if (ts.some((t) => t.positionGroupId !== undefined && t.positionGroupId !== gid)) {
        return json(409, { error: 'conflict', reason: 'inOtherGroup' });
      }
      // 振り返り待ちの取引はメンバーにできない（API と同じ順: inOtherGroup の後。#363・ADR-0032 の決定 10）
      if (ts.some((t) => (t.record as { pendingReview?: unknown }).pendingReview === true)) {
        return json(409, { error: 'conflict', reason: 'pendingReview' });
      }
      const mainSides = new Set(
        ts.filter((_, i) => members[i]?.role === 'main').map((t) => t.record.side),
      );
      if (
        ts.some((t) => t.record.legs !== undefined) ||
        mainSides.size !== 1 ||
        ts.some((t, i) => members[i]?.role === 'hedge' && mainSides.has(t.record.side))
      ) {
        return json(400, { error: 'invalid', issues: [{ field: 'members', kind: 'side' }] });
      }
      clock += 1;
      const id = gid ?? `g${++seq}`;
      const exit =
        b.exit && typeof b.exit === 'object' ? (b.exit as StoredPositionGroup['exit']) : undefined;
      const doc: StoredPositionGroup = {
        id,
        schemaVersion: 1,
        members: ts.map((t, i) => ({
          tradeId: t.id,
          role: members[i]?.role as 'main' | 'hedge',
          entryTime: t.record.entries[0].time ?? null,
          exitTime: t.record.exit.time,
        })),
        ...(exit ? { exit } : {}),
        createdAt: gi < 0 ? clock : (groups[gi]?.createdAt ?? clock),
        updatedAt: clock,
      };
      relink(
        prevIds,
        ts.map((t) => t.id),
        id,
      );
      if (gi < 0) groups.push(doc);
      else groups[gi] = doc;
      return json(gi < 0 ? 201 : 200, doc);
    }

    if (key === 'GET /api/trades') {
      return json(200, { items: [...trades].sort(byExit) });
    }
    // 振り返り待ちの列（#370・C106。本物の pending_queue と同じ形: ID・決済の時刻・最も早いエントリーの時刻・エントリーの数。
    // 決済の古い順 → エントリーの早い順（無ければ最後）→ ID の昇順。500 件まで）
    if (isPendingQueue) {
      const items = trades
        .filter((t) => (t.record as { pendingReview?: unknown }).pendingReview === true)
        .map((t) => {
          const times = t.record.entries
            .map((e) => (e as { time?: number }).time)
            .filter((x): x is number => typeof x === 'number');
          return {
            id: t.id,
            exitTime: t.record.exit.time,
            entryTime: times.length > 0 ? Math.min(...times) : null,
            entries: t.record.entries.length,
          };
        })
        .sort(
          (a, b) =>
            a.exitTime - b.exitTime ||
            (a.entryTime ?? Number.POSITIVE_INFINITY) - (b.entryTime ?? Number.POSITIVE_INFINITY) ||
            (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
        );
      return json(200, { items: items.slice(0, 500), truncated: items.length > 500 });
    }
    if (method === 'GET' && path.startsWith('/api/trades?')) {
      const q = new URLSearchParams(path.slice('/api/trades?'.length));
      const ranged = tradesInRange(trades, q);
      if (ranged !== undefined) return ranged ? json(200, ranged) : json(400, { error: 'invalid' });
      const page = tradesPage(trades, q);
      return page ? json(200, page) : json(400, { error: 'invalid' });
    }
    if (barsRequestPath && (method === 'PUT' || method === 'DELETE')) {
      const id = decodeURIComponent(barsRequestPath[1] ?? '');
      const i = trades.findIndex((x) => x.id === id);
      if (i < 0) return json(404, { error: 'not_found' });
      const t = trades[i] as StoredTrade;
      const { barsRequest: had, ...rest } = t;
      const auto = barsRequestPath[2] !== undefined;
      const settled = had !== undefined && had.tried?.reason !== 'busy';
      if (method === 'DELETE') {
        if (had === undefined) return json(200, t);
        clock += 1;
        trades[i] = { ...rest, updatedAt: Math.max(clock, t.updatedAt + 1) };
        if (isPendingReview(t.record)) autoOff.add(id);
        return json(200, trades[i]);
      }
      if (t.bars !== undefined) return json(409, { error: 'conflict', reason: 'hasBars' });
      if (!(t.record.entries ?? []).some((e) => typeof e.time === 'number'))
        return json(400, {
          error: 'invalid',
          issues: [{ field: 'barsRequest', kind: 'noEntryTime' }],
        });
      // 自動（#439）: 取得元なし・取り消した・結果が出ている取引は何も書かない
      if (auto && (!opts.chartMake || autoOff.has(id) || settled)) return json(200, t);
      autoOff.delete(id);
      clock += 1;
      // その場で作る（#431。形は chart_make.py）: 要約を付けて印を外すか、作成待ちの印に試した理由を書く
      const made = opts.chartMake?.(id);
      if (made && 'bars' in made) {
        trades[i] = { ...rest, bars: made.bars, updatedAt: Math.max(clock, t.updatedAt + 1) };
        return json(200, trades[i]);
      }
      trades[i] = {
        ...rest,
        barsRequest: {
          requestedAt: clock,
          ...(made ? { tried: { reason: made.reason, at: clock } } : {}),
        },
        updatedAt: Math.max(clock, t.updatedAt + 1),
      };
      return json(200, trades[i]);
    }
    if (barsPath) {
      if (method !== 'GET') return json(405, { error: 'method_not_allowed' });
      const id = decodeURIComponent(barsPath[1] ?? '');
      const doc = opts.bars?.[id];
      if (!trades.some((x) => x.id === id) || doc === undefined)
        return json(404, { error: 'not_found' });
      return json(200, frameResponse(id, barsPath[2] ?? null, doc));
    }
    if (framePath) {
      if (method !== 'PUT') return json(405, { error: 'method_not_allowed' });
      const id = decodeURIComponent(framePath[1] ?? '');
      const tf = framePath[2] ?? '';
      const doc = opts.bars?.[id];
      if (doc === undefined || !opts.frames?.[id]) return json(404, { error: 'not_found' });
      if (madeFrames[id]?.docs[tf] === undefined) {
        const made = opts.frames[id].make?.(tf) ?? { reason: 'unavailable' };
        const had = madeFrames[id] ?? { docs: {}, none: {} };
        if ('doc' in made) {
          madeFrames[id] = { ...had, docs: { ...had.docs, [tf]: made.doc } };
        } else if (FRAME_TEMPORARY.includes(made.reason)) {
          return json(200, { ...(frameResponse(id, tf, doc) as object), tried: made.reason });
        } else madeFrames[id] = { ...had, none: { ...had.none, [tf]: made.reason } };
      }
      return json(200, frameResponse(id, tf, doc));
    }
    const chartPath = /^\/api\/trades\/([^/]+)\/charts\/([^/]+)$/.exec(path);
    if (chartPath && method === 'GET') {
      const id = decodeURIComponent(chartPath[1] ?? '');
      const slot = chartPath[2] ?? '';
      const t = trades.find((x) => x.id === id);
      const data = opts.chartData?.[`${id}-${slot}`];
      const meta = t?.charts?.[slot as Slot];
      if (!t || !meta || !data) return json(404, { error: 'not_found' });
      return new Response(data as BodyInit, {
        status: 200,
        headers: { 'Content-Type': meta.contentType },
      });
    }
    // ?snapshot=current（#31）: PUT で銘柄・口座の今の値で写し直す（本物の update_trade と同じ）
    // ?expect=pending（#370）: 保存済みが振り返り待ちでなければ何も書かずに 409 notPending（本物の update_trade と同じ）
    const tradePath = /^\/api\/trades\/([^/?]+)(\?snapshot=current|\?expect=pending)?$/.exec(path);
    if (tradePath) {
      const resnap = tradePath[2] === '?snapshot=current';
      const expectPending = tradePath[2] === '?expect=pending';
      const id = decodeURIComponent(tradePath[1] ?? '');
      const idx = trades.findIndex((x) => x.id === id);
      if (idx < 0) return json(404, { error: 'not_found' });
      const prev = trades[idx] as StoredTrade;
      if (method === 'GET') {
        // 答えの画面を開いたら作り始めてよい取引（#439。chart_make.can_make_auto）
        const canAuto =
          opts.chartMake !== undefined &&
          isPendingReview(prev.record) &&
          !autoOff.has(id) &&
          prev.bars === undefined &&
          prev.barsRequest === undefined &&
          prev.record.entries.some((e) => typeof e.time === 'number');
        return json(200, canAuto ? { ...prev, chartAuto: true } : prev);
      }
      if (method === 'DELETE') {
        trades.splice(idx, 1);
        for (const slot of ALL_SLOTS) charts.delete(`${id}-${slot}`);
        return new Response(null, { status: 204 });
      }
      if (method === 'PUT') {
        if (expectPending && (prev.record as { pendingReview?: unknown }).pendingReview !== true) {
          return json(409, { error: 'conflict', reason: 'notPending' });
        }
        // 埋める本文の pendingReview: false は保存しない（本物と同じ。鍵の無い記録 = 答えのある取引）
        const { pendingReview: filled, ...rest } = body as TradeRecord & {
          pendingReview?: boolean;
        };
        const record = (filled === false ? rest : body) as TradeRecord;
        // 両建てのまとまりのメンバーの向きを変える PUT は 409（#266）
        if (
          prev.positionGroupId !== undefined &&
          groups.some(
            (g) => g.id === prev.positionGroupId && g.members.some((m) => m.tradeId === id),
          ) &&
          record.side !== prev.record.side
        ) {
          return json(409, { error: 'conflict', reason: 'inPositionGroup' });
        }
        const inst = instruments.find((i) => i.id === record.instrumentId);
        if (!inst) return json(400, { error: 'invalid', issues: [{ field: 'instrumentId' }] });
        // チャートの変更（#89）: 直した後の枠
        const removes = new Set(form?.getAll('removeChart').map(String) ?? []);
        const nextCharts: Partial<Record<Slot, FakeChart>> = {};
        for (const slot of ALL_SLOTS) {
          const f = form?.get(`${slot}Chart`);
          const old = prev.charts?.[slot];
          if (f instanceof Blob) nextCharts[slot] = { contentType: f.type, size: f.size };
          else if (old && !removes.has(slot)) nextCharts[slot] = old as FakeChart;
        }
        for (const slot of ['entry', 'exit'] as const) {
          if (record[`${slot}ChartTimeframe`] !== undefined && !nextCharts[slot]) {
            return json(400, {
              error: 'invalid',
              issues: [{ field: `${slot}ChartTimeframe`, kind: 'noChart' }],
            });
          }
        }
        if ((record.extraCharts ?? []).some((e) => !nextCharts[e.slot])) {
          return json(400, {
            error: 'invalid',
            issues: [{ field: 'extraCharts', kind: 'noChart' }],
          });
        }
        // 口座: 本文に無ければ前の口座のまま。付け替えたときだけ付け替え先の今の値で写し直す（#47 A4・B7）
        const target = record.accountId ?? accountIdOf(prev.record);
        const accountMoved = resnap || target !== accountIdOf(prev.record);
        let movedTo: AccountRecord | undefined;
        if (accountMoved) {
          ensureDefault();
          movedTo = accounts.find((a) => a.id === target);
          if (!movedTo) {
            return json(400, {
              error: 'invalid',
              issues: [{ field: 'accountId', kind: 'notFound' }],
            });
          }
        }
        clock += 1;
        const changed = resnap || inst.id !== prev.record.instrumentId;
        const snap0 = changed
          ? {
              ...prev.snapshot,
              instrument: {
                multiplier: inst.multiplier,
                quantityStep: inst.quantityStep,
                priceCurrency: inst.priceCurrency,
                underlyingKind: inst.underlyingKind,
                productForm: inst.productForm,
              },
            }
          : prev.snapshot;
        const { charts: _prevCharts, ...prevRest } = prev;
        if (form) {
          for (const slot of ALL_SLOTS) {
            const c = nextCharts[slot];
            if (c) charts.set(`${id}-${slot}`, c);
            else charts.delete(`${id}-${slot}`);
          }
        }
        const next: StoredTrade = {
          ...prevRest,
          ...(Object.keys(nextCharts).length > 0
            ? { charts: nextCharts as NonNullable<StoredTrade['charts']> }
            : {}),
          updatedAt: Math.max(clock, prev.updatedAt + 1),
          snapshot: movedTo
            ? {
                ...snap0,
                capitalYen: movedTo.capitalYen,
                riskTolerancePct: movedTo.riskTolerancePct,
                accountCurrency: currencyOf(movedTo),
              }
            : snap0,
          record: {
            ...(record.accountId === undefined && prev.record.accountId !== undefined
              ? { accountId: prev.record.accountId }
              : {}),
            ...record,
            lcBasis: record.lcBasis ?? 'chart',
            stopOrderPlaced: record.stopOrderPlaced ?? 'unanswered',
            fees: record.fees ?? [],
          },
        };
        trades[idx] = next;
        return json(200, next);
      }
    }
    if (key === 'GET /api/accounts') {
      ensureDefault();
      return json(200, { items: sortedAccounts().map(withCurrency) });
    }
    if (key === 'POST /api/accounts') {
      ensureDefault();
      const b = body as AccountBody;
      const name = typeof b.name === 'string' ? b.name.trim() : '';
      const cap = b.capitalYen ?? null;
      const risk = b.riskTolerancePct ?? 1;
      const currency = b.currency ?? 'JPY';
      const known = new Set(['name', 'currency', 'capitalYen', 'riskTolerancePct']);
      if (
        name === '' ||
        !okCapital(cap) ||
        !okRisk(risk) ||
        !okCurrency(currency) ||
        Object.keys(b).some((k) => !known.has(k))
      ) {
        return json(400, { error: 'invalid', issues: [{ field: 'account' }] });
      }
      if (accounts.some((a) => nameKey(a.name) === nameKey(name))) {
        return json(409, { error: 'conflict', reason: 'duplicateName' });
      }
      clock += 1;
      const created: AccountRecord = {
        id: `acc-new-${++seq}`,
        name,
        currency,
        capitalYen: cap,
        riskTolerancePct: risk,
        capitalHistory: cap === null ? [] : [{ valueYen: cap, at: clock, currency }],
        createdAt: clock,
        updatedAt: clock,
      };
      accounts.push(created);
      return json(201, created);
    }
    const accountPath = /^\/api\/accounts\/([^/]+)$/.exec(path);
    if (accountPath) {
      ensureDefault();
      const id = decodeURIComponent(accountPath[1] ?? '');
      const idx = accounts.findIndex((a) => a.id === id);
      if (idx < 0) return json(404, { error: 'not_found' });
      const prev = accounts[idx] as AccountRecord;
      if (method === 'GET') return json(200, withCurrency(prev));
      if (method === 'PUT') {
        const b = body as Record<string, unknown>;
        const name = typeof b.name === 'string' ? b.name.trim() : '';
        const cap = b.capitalYen;
        const risk = b.riskTolerancePct;
        const prevCurrency = currencyOf(prev);
        const currency = 'currency' in b ? b.currency : prevCurrency;
        if (
          name === '' ||
          !('capitalYen' in b) ||
          !okCapital(cap) ||
          !okRisk(risk) ||
          !okCurrency(currency)
        ) {
          return json(400, { error: 'invalid', issues: [{ field: 'account' }] });
        }
        if (currency !== prevCurrency && trades.some((t) => accountIdOf(t.record) === id)) {
          return json(409, { error: 'conflict', reason: 'currencyLocked' });
        }
        if (accounts.some((a) => a.id !== id && nameKey(a.name) === nameKey(name))) {
          return json(409, { error: 'conflict', reason: 'duplicateName' });
        }
        clock += 1;
        const next: AccountRecord = {
          id,
          name,
          currency: currency as string,
          capitalYen: cap as number | null,
          riskTolerancePct: risk as number,
          capitalHistory:
            cap === prev.capitalYen && currency === prevCurrency
              ? prev.capitalHistory
              : [
                  ...prev.capitalHistory,
                  { valueYen: cap as number | null, at: clock, currency: currency as string },
                ],
          createdAt: prev.createdAt,
          updatedAt: Math.max(clock, prev.updatedAt + 1),
        };
        accounts[idx] = next;
        return json(200, next);
      }
    }
    if (key === 'GET /api/instruments') return json(200, { items: instruments });
    if (key === 'GET /api/settings') return json(200, settings());
    if (key === 'PUT /api/settings') {
      const b = body as Record<string, unknown>;
      const cap = b.capitalYen;
      const risk = b.riskTolerancePct;
      const unit = b.performanceUnit;
      const okCap = cap === null || (typeof cap === 'number' && cap > 0 && cap <= 1e12);
      const okRisk = typeof risk === 'number' && risk >= 0.5 && risk <= 3;
      if (!okCap || !okRisk || (unit !== 'R' && unit !== 'yen')) {
        return json(400, { error: 'invalid', issues: [{ field: 'settings' }] });
      }
      clock += 1;
      const history =
        cap === current.capitalYen
          ? current.capitalHistory
          : [...current.capitalHistory, { valueYen: cap as number | null, at: clock }];
      current = {
        capitalYen: cap as number | null,
        riskTolerancePct: risk,
        performanceUnit: unit,
        capitalHistory: history,
      };
      return json(200, current);
    }
    if (method === 'PUT' && path.startsWith('/api/instruments/')) {
      const id = path.slice('/api/instruments/'.length);
      const b = body as InstrumentBody;
      const idx = instruments.findIndex((i) => i.id === id);
      if (idx < 0) return json(404, { error: 'not_found' });
      if (instruments.some((i) => i.id !== id && nameKey(i.name) === nameKey(b.name))) {
        return json(409, { error: 'conflict', reason: 'duplicateName' });
      }
      const prev = instruments[idx] as InstrumentRecord;
      clock += 1;
      const next: InstrumentRecord = {
        id,
        name: b.name.trim(),
        ...(b.underlying === undefined ? {} : { underlying: b.underlying }),
        underlyingKind: b.underlyingKind ?? 'other',
        productForm: b.productForm ?? 'spotCfd',
        priceCurrency: b.priceCurrency ?? null,
        multiplier: b.multiplier ?? 1,
        quantityStep: b.quantityStep ?? 1,
        createdAt: prev.createdAt,
        updatedAt: clock,
      };
      instruments[idx] = next;
      return json(200, next);
    }
    if (key === 'POST /api/instruments') {
      const b = body as InstrumentBody;
      if (conflict) {
        instruments.push(conflict);
        conflict = undefined;
        return json(409, { error: 'conflict', reason: 'duplicateName' });
      }
      if (instruments.some((i) => nameKey(i.name) === nameKey(b.name))) {
        return json(409, { error: 'conflict', reason: 'duplicateName' });
      }
      clock += 1;
      const inst: InstrumentRecord = {
        id: `inst-new-${++seq}`,
        name: b.name.trim(),
        underlyingKind: b.underlyingKind ?? 'other',
        productForm: b.productForm ?? 'spotCfd',
        priceCurrency: b.priceCurrency ?? null,
        multiplier: b.multiplier ?? 1,
        quantityStep: b.quantityStep ?? 1,
        createdAt: clock,
        updatedAt: clock,
      };
      instruments.push(inst);
      return json(201, inst);
    }
    if (key === 'POST /api/trades') {
      tradePosts += 1;
      const plan = opts.tradePost?.(tradePosts) ?? 'ok';
      if (plan === 'throw')
        throw new TypeError('ネットワークの誤り（偽物。この文字列は画面に出ないこと）');
      if (typeof plan === 'number') return json(plan, { error: 'unavailable' });
      const record = body as TradeRecord;
      const inst = instruments.find((i) => i.id === record.instrumentId);
      if (!inst) return json(400, { error: 'invalid', issues: [{ field: 'instrumentId' }] });
      const parts: Partial<Record<Slot, FakeChart>> = {};
      for (const slot of ALL_SLOTS) {
        const f = form?.get(`${slot}Chart`);
        if (f instanceof Blob) parts[slot] = { contentType: f.type, size: f.size };
      }
      for (const slot of ['entry', 'exit'] as const) {
        if (record[`${slot}ChartTimeframe`] !== undefined && !parts[slot]) {
          return json(400, {
            error: 'invalid',
            issues: [{ field: `${slot}ChartTimeframe`, kind: 'noChart' }],
          });
        }
      }
      ensureDefault();
      const acc = accounts.find((a) => a.id === accountIdOf(record));
      if (!acc) {
        return json(400, { error: 'invalid', issues: [{ field: 'accountId', kind: 'notFound' }] });
      }
      clock += 1;
      const s = { capitalYen: acc.capitalYen, riskTolerancePct: acc.riskTolerancePct };
      const stored: StoredTrade = {
        id: `trade-${++seq}`,
        schemaVersion: 1,
        createdAt: clock,
        updatedAt: clock,
        snapshot: {
          instrument: {
            multiplier: inst.multiplier,
            quantityStep: inst.quantityStep,
            priceCurrency: inst.priceCurrency,
            underlyingKind: inst.underlyingKind,
            productForm: inst.productForm,
          },
          capitalYen: s.capitalYen,
          riskTolerancePct: s.riskTolerancePct,
          accountCurrency: currencyOf(acc),
        },
        // API が既定を埋める欄（本文にあれば同じ値）
        record: {
          ...record,
          lcBasis: record.lcBasis ?? 'chart',
          stopOrderPlaced: record.stopOrderPlaced ?? 'unanswered',
          fees: record.fees ?? [],
        },
        ...(Object.keys(parts).length > 0
          ? { charts: parts as NonNullable<StoredTrade['charts']> }
          : {}),
      };
      for (const [slot, c] of Object.entries(parts)) charts.set(`${stored.id}-${slot}`, c);
      trades.push(stored);
      if (opts.chartMake) return json(201, { ...stored, chartSources: true });
      if (plan === 'saveThenThrow') throw new TypeError('ネットワークの誤り（偽物。保存の後）');
      return json(201, stored);
    }
    return json(404, { error: 'not_found' });
  };

  return {
    api,
    calls,
    instruments,
    trades,
    groups,
    accounts,
    chatBodies,
    chatConsented: () => chatConsent,

    charts,
    profiles,
    settings,
    emotionHidden: () => emotionHidden,
    hold() {
      gate = new Promise((ok) => {
        open = ok;
      });
    },
    release() {
      const o = open;
      gate = null;
      open = null;
      o?.();
    },
    holdReads() {
      readGate = new Promise((ok) => {
        readOpen = ok;
      });
    },
    releaseReads() {
      const o = readOpen;
      readGate = null;
      readOpen = null;
      o?.();
    },
    holdChartReads() {
      chartReadGate = new Promise((ok) => {
        chartReadOpen = ok;
      });
    },
    releaseChartReads() {
      const o = chartReadOpen;
      chartReadGate = null;
      chartReadOpen = null;
      o?.();
    },
    holdFillReads() {
      fillReadGate = new Promise((ok) => {
        fillReadOpen = ok;
      });
    },
    releaseFillReads() {
      const o = fillReadOpen;
      fillReadGate = null;
      fillReadOpen = null;
      o?.();
    },
  };
}
