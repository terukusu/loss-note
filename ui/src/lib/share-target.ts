// 写真の「共有」から受け取った画像（Issue #78・ADR-0030。純関数。DOM・通信に触れない）。
// Android の Chrome でホーム画面に入れたアプリは、manifest の share_target で共有の行き先に出る。選んだ画像は POST /share で
// API に届き、API が index.html の </body> の前に <script type="application/json" id="shared-images"> を差し込んで同じ応答で
// 返す（サービスワーカーは置かない。ADR-0018）。画面は描く前にそれを読み（share-inbox.ts）、記録する画面の 1 段目で
// まとめて選んだのと同じ流れに入れる（#232・#299）。形は API の share_target.py の payload_json と同じ

/** manifest の share_target.action と同じ（API の SHARE_PATH） */
export const SHARE_PATH = '/share';
/** 受け取った後に移る記録する画面 */
export const SHARE_TARGET_HREF = '/record';
/** API が差し込む要素の id（API の PAYLOAD_ID） */
export const SHARE_PAYLOAD_ID = 'shared-images';
/** 1 回に受け取る枚数（API の MAX_IMAGES = 明細 1 + チャート 7） */
export const SHARE_MAX_IMAGES = 8;

/** 受け取った画像の形式（API の sniff_type。知らない形式は application/octet-stream のまま渡し、描き直しが断る） */
const TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'application/octet-stream',
]);

/** API の誤りの語（share_target.py の ERRORS）: 大きすぎた / 同時の本数の上限で受け取らなかった */
export type ShareError = 'tooLarge' | 'busy';

export interface SharedImage {
  readonly type: string;
  readonly bytes: Uint8Array;
}

export interface SharePayload {
  readonly images: readonly SharedImage[];
  /** API が返さなかった枚数（9 枚目から） */
  readonly dropped: number;
  readonly error: ShareError | null;
}

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

function decodeBase64(s: string): Uint8Array | null {
  if (s.length % 4 !== 0 || !BASE64.test(s)) return null;
  try {
    const bin = atob(s);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * 差し込みの文字 → 受け取った画像。形が違えば null（受け取らなかったのと同じ）。空の画像・読めない base64 は捨てる。
 * 枚数は SHARE_MAX_IMAGES まで（超えた分は dropped に足す）
 */
export function parseSharePayload(text: string): SharePayload | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(raw) || !Array.isArray(raw.images)) return null;
  const error = raw.error === 'tooLarge' || raw.error === 'busy' ? raw.error : null;
  if (raw.error !== null && raw.error !== undefined && error === null) return null;
  const given = raw.dropped;
  let dropped = typeof given === 'number' && Number.isInteger(given) && given >= 0 ? given : 0;
  const images: SharedImage[] = [];
  for (const item of raw.images) {
    if (!isRecord(item) || typeof item.data !== 'string' || typeof item.type !== 'string') continue;
    if (!TYPES.has(item.type)) continue;
    const bytes = decodeBase64(item.data);
    if (!bytes || bytes.length === 0) continue;
    if (images.length >= SHARE_MAX_IMAGES) {
      dropped++;
      continue;
    }
    images.push({ type: item.type, bytes });
  }
  return { images, dropped, error };
}

/** 1 段目に出す受け取れなかった 1 行（画像が 1 枚も無いときだけ） */
export function shareNoticeOf(p: SharePayload): string | null {
  if (p.images.length > 0) return null;
  if (p.error === 'tooLarge') return SHARE_NOTICE.tooLarge;
  if (p.error === 'busy') return SHARE_NOTICE.busy;
  return SHARE_NOTICE.empty;
}

export const SHARE_NOTICE = {
  tooLarge: '共有した画像が大きすぎて受け取れませんでした。［スクショを選ぶ］ から選んでください。',
  empty: '共有から画像を受け取れませんでした。［スクショを選ぶ］ から選んでください。',
  busy: '混み合っていて共有の画像を受け取れませんでした。［スクショを選ぶ］ から選んでください。',
} as const;
