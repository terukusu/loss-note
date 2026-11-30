// 写真の「共有」から受け取った画像の受け箱（Issue #78・ADR-0030）。画像は記憶の中だけに置き、端末の保存先（ブラウザの保存の
// 仕組み）にもサーバーにも書かない。起動のとき（main.tsx が描く前に）receiveShare が API の差し込みを読んで要素を消し、
// 受け箱に置く。記録する画面（pages/Record.tsx の hook の層）が読み込みの後に 1 回だけ take して、1 段目でまとめて選んだのと
// 同じ流れ（controller の pickMany）に入れる。ログインしていなければ記録する画面が描かれないので、ログインの後に入る。
// ログアウト（App）で clear する。記録する画面を開かないまま SHARE_HOLD_MS が過ぎたら捨てる（使えないアカウント・ログインの後に
// 別の画面へ移ったときに、画像を記憶に持ち続けず、後で ［＋ 記録］ を開いたときに唐突に入らないように。#78 のレビュー N5）
import {
  parseSharePayload,
  SHARE_PATH,
  SHARE_PAYLOAD_ID,
  SHARE_TARGET_HREF,
  type SharePayload,
  shareNoticeOf,
} from './share-target';

export interface SharedDelivery {
  /** 受け取った画像（送られた順。1 枚目が明細） */
  readonly files: readonly Blob[];
  /** 入れなかった枚数（API が返さなかった 9 枚目から） */
  readonly dropped: number;
  /** 画像が 1 枚も無いときの 1 段目の 1 行 */
  readonly notice: string | null;
}

export interface ShareInbox {
  put(p: SharePayload): void;
  /** 受け取ったものを渡して空にする（無ければ null） */
  take(): SharedDelivery | null;
  has(): boolean;
  clear(): void;
}

/** 受け箱に持つ時間（起動からログイン・記録する画面の読み込みまでに足りる長さ） */
export const SHARE_HOLD_MS = 10 * 60 * 1000;

/** 時間で捨てる仕組み（テストは偽物を渡す） */
export interface ShareTimer {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

const windowTimer: ShareTimer = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

export function createShareInbox(timer: ShareTimer = windowTimer): ShareInbox {
  let held: SharedDelivery | null = null;
  let expiry: unknown = null;
  const drop = () => {
    if (expiry !== null) timer.clear(expiry);
    expiry = null;
    held = null;
  };
  return {
    put(p) {
      drop();
      held = {
        files: p.images.map((i) => new Blob([i.bytes.slice().buffer], { type: i.type })),
        dropped: p.dropped,
        notice: shareNoticeOf(p),
      };
      expiry = timer.set(drop, SHARE_HOLD_MS);
    },
    take() {
      const got = held;
      drop();
      return got;
    },
    has: () => held !== null,
    clear: drop,
  };
}

/** アプリに 1 つの受け箱（起動の糊・記録する画面・ログアウトが同じものを使う） */
export const shareInbox = createShareInbox();

/** receiveShare が使う窓の部分（テストは偽物を渡す） */
export interface ShareEnv {
  readonly document: Pick<Document, 'getElementById'>;
  readonly location: Pick<Location, 'pathname'>;
  readonly history: Pick<History, 'replaceState'>;
}

/**
 * 起動のとき（ナビゲーターを作る前）: API の差し込みを読んで要素を消し、受け箱に置く。受け口の URL（/share）で開いたら、
 * 差し込みの有無によらず記録する画面の URL に置き換える（読み直し・戻るで受け口を開き直さない）。受け取ったら true
 */
export function receiveShare(env: ShareEnv, inbox: ShareInbox = shareInbox): boolean {
  const el = env.document.getElementById(SHARE_PAYLOAD_ID);
  let got = false;
  if (el) {
    const payload = parseSharePayload(el.textContent ?? '');
    // 画像の文字を文書に残さない（記憶の中の受け箱だけに持つ）
    el.remove();
    if (payload) {
      inbox.put(payload);
      got = true;
    }
  }
  if (env.location.pathname === SHARE_PATH) env.history.replaceState(null, '', SHARE_TARGET_HREF);
  return got;
}

/** deliverShare が使う記録する画面の controller の部分 */
export interface ShareReceiver {
  getState(): { readonly phase: string };
  pickMany(files: readonly Blob[], dropped?: number): Promise<void>;
}

/**
 * 記録する画面（hook の層）: 読み込みが終わって入力中なら、受け箱から 1 回だけ取り、1 段目でまとめて選んだのと同じ流れへ渡す
 * （1 枚 = 明細の読み取り・2 枚以上 = 進み具合のシート。#232・#299）。受け取ったら 1 段目の 1 行（画像が無いときの知らせ・
 * 無ければ null）を返す。読み込み中・保存中・保存の後は渡さず受け箱に残す（undefined）
 */
export function deliverShare(
  c: ShareReceiver,
  inbox: ShareInbox = shareInbox,
): string | null | undefined {
  if (c.getState().phase !== 'editing' || !inbox.has()) return undefined;
  const got = inbox.take();
  if (!got) return undefined;
  if (got.files.length > 0) void c.pickMany(got.files, got.dropped);
  return got.notice;
}
