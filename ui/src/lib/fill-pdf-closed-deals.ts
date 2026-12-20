// PDF の形「決済済み取引」（#391・設計書 7.5・C107 の「#391 の追記」）: 1 行 = 1 取引（建てと決済）の表を、字の塊から行にする
// 純関数。DOM・通信・今の時刻なし。
// - 見出し（R3）: 9 の名前（取引番号・銘柄・方向・数量・成立値・注文日時・決済レート・決済日時・差損益）がそろう行を見出しに
//   する（NFKC・空白を外して当てる。「注文日時 (GMT)」が 1 つの塊でも 2 つでも）。見出しの 2 段目「(XXX)」か、差損益の見出しの
//   中の「(XXX)」を差損益の通貨にする。見出しはページごとに探し、列の位置もページごとに決める（見出しの無いページは読まない）
// - 行: 見出しの下で、取引番号の列に数字だけ（4 桁以上）の塊がある所を行の錨にし、錨の間の中点で行の帯を区切る（最後の錨の帯の
//   下の端は錨の間の幅（中央値）の半分まで = 下の注記・ページ番号は帯に入らない）。見出しの上（生成の日時・口座番号・期間）は
//   読まない。列は見出しの中心の中点で区切り、塊の中心で振り分ける
// - 値（R4・R5）: 日時は列の塊を上から順につなぎ、「DD/MM/YY」と「HH:MM:SS」を GMT（UTC + 0）として読む（年は 2000 + YY・
//   秒は捨てる・暦に無い日時は null）。数は「,」を外して読む（「-」は負）。差損益は同じ列の塊を上から区切り無しでつなぐ（セルの
//   中で折れた値）。差損益は小数 2 桁の形（「-12,345.67」）でなければ null（折れた 2 行目が帯から落ちて桁の足りない値を明細の
//   損益に入れないため。文字があって読めなかった行は deal.pnlUnread の印を残す）。負号は「-」のほか「−」（U+2212）も受け、先頭の「+」は外す。方向 買 = L・売 = S・ほかは null。空のセルは
//   null（0 にしない）
// - 口座番号・期間・生成の日時は読まない（どの型にも持たない）
import { csvNumber } from './fill-csv-derivatives';
import type { FillRow } from './fill-read';
import { type WorkBudget, workBudget } from './pdf-budget';
import { sortWork, type TextItem } from './pdf-text';
import { UNKNOWN_CURRENCY } from './statement-account';

/** 表の列（PDF に書かれた見出しの名前。画面の言葉ではない） */
const COLUMNS = [
  'id',
  'symbol',
  'side',
  'quantity',
  'entryPrice',
  'entryTime',
  'exitPrice',
  'exitTime',
  'pnl',
] as const;
// 予算の外（線形: 決まった短い文字を空白で分けるだけ・決まった 9 個）
const HEADER_NAMES = '取引番号 銘柄 方向 数量 成立値 注文日時 決済レート 決済日時 差損益'.split(
  ' ',
);
// 予算の外（決まった 9 個）
const HEADERS = COLUMNS.map((col, i) => [col, HEADER_NAMES[i] as string] as const);
type Column = (typeof COLUMNS)[number];

const NAME_MAX = 40;
const HOUR = 3_600_000;

// 予算の外（線形: NFKC と、空白の塊を外す曖昧さの無い正規表現。入力の長さは呼ぶ側が数える）
const norm = (s: string) => s.normalize('NFKC').replace(/\s+/g, '');
const center = (t: TextItem) => t.x + t.w / 2;

/** 字の塊 + 当てる文字（NFKC・空白を外したもの。塊ごとに 1 回だけ作る） */
interface Item extends TextItem {
  readonly n: string;
}

/** 見出しの名前に当たる塊か（名前そのもの・名前 +「(…)」） */
const isHeader = (t: Item, name: string) => t.n === name || t.n.startsWith(`${name}(`);

/** y の小さい順の並びで、y が v 以上の最初の位置 */
function lowerBound(list: readonly Item[], v: number, b: WorkBudget): number {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    b.tick('table');
    const mid = (lo + hi) >> 1;
    if ((list[mid] as Item).y < v) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * y の小さい順の並び（同じ y は左から）で、y がいちばん近い塊（tol の内。同じ近さなら上の塊・同じ y なら左の塊）。二分探索で
 * 探す（同じ名前の塊が多い PDF でも見出しの候補 × 塊の仕事にしない）
 */
function nearest(list: readonly Item[], y: number, tol: number, b: WorkBudget): Item | undefined {
  const i = lowerBound(list, y, b);
  const above = list[i];
  const j = i - 1;
  const below = j >= 0 ? list[lowerBound(list, (list[j] as Item).y, b)] : undefined;
  const da = above ? above.y - y : Number.POSITIVE_INFINITY;
  const db = below ? y - below.y : Number.POSITIVE_INFINITY;
  const hit = da <= db ? above : below;
  return hit !== undefined && Math.min(da, db) <= tol ? hit : undefined;
}

// 線形: 桁の決まった形（括弧の中の 3 字）
const CURRENCY = /\(([A-Z]{3})\)/;

interface Header {
  readonly cols: readonly { readonly col: Column; readonly cx: number }[];
  /** 見出しのいちばん下の基線 */
  readonly bottom: number;
  readonly size: number;
  readonly currency: string;
}

function findHeader(items: readonly Item[], b: WorkBudget): Header | null {
  // 名前ごとの塊（y の小さい順・同じ y は左から。items は上から = y の大きい順・同じ y は左から）
  // 予算の外（決まった 9 個。中の filter・sort を数える）
  const byName = HEADERS.map(([col, name]) => {
    b.tick('table', items.length);
    const list = items.filter((t) => isHeader(t, name));
    b.tick('table', sortWork(list.length));
    return { col, list: list.sort((p, q) => p.y - q.y || p.x - q.x) };
  });
  b.tick('table', items.length);
  const firsts = items.filter((t) => isHeader(t, '取引番号'));
  for (const first of firsts) {
    b.tick('table');
    const tol = 2 * first.size;
    const found: { col: Column; item: Item }[] = [];
    // 予算の外（決まった 9 個。nearest が数える）
    for (const { col, list } of byName) {
      const hit = nearest(list, first.y, tol, b);
      if (hit === undefined) break;
      found.push({ col, item: hit });
    }
    if (found.length !== HEADERS.length) continue;
    // 予算の外（決まった 9 個）
    const cols = found.map((f) => ({ col: f.col, cx: center(f.item) })).sort((p, q) => p.cx - q.cx);
    // 見出しの 2 段目（「(JPY)」「(GMT)」）: 見出しの帯の中の括弧だけの塊
    // 予算の外（決まった 9 個）
    const top = found.reduce((m, f) => Math.max(m, f.item.y), Number.NEGATIVE_INFINITY);
    b.tick('table', items.length);
    const sub = items.filter(
      // 線形: 両端を決めた括弧の中に括弧の無い形（曖昧さが無い）
      (t) => /^\([^()]*\)$/.test(t.n) && t.y < top + tol && t.y >= first.y - 2.5 * first.size,
    );
    // 塊の数に比例する並びを引数に広げない（引数が多すぎる誤りにしない）
    b.tick('table', sub.length);
    const bottom = sub.reduce(
      (m, t) => Math.min(m, t.y),
      // 予算の外（決まった 9 個）
      found.reduce((m, f) => Math.min(m, f.item.y), Number.POSITIVE_INFINITY),
    );
    const header: Header = { cols, bottom, size: first.size, currency: UNKNOWN_CURRENCY };
    // 予算の外（決まった 9 個）
    const pnl = (found.find((f) => f.col === 'pnl') as { item: Item }).item;
    b.tick('table', sub.length);
    const inPnl = sub.filter((t) => columnOf(header, center(t)) === 'pnl');
    b.tick('table', inPnl.length);
    // 線形: CURRENCY は桁の決まった形
    const m = CURRENCY.exec(pnl.n) ?? inPnl.map((t) => CURRENCY.exec(t.n)).find((x) => x);
    return { ...header, currency: m ? (m[1] as string) : UNKNOWN_CURRENCY };
  }
  return null;
}

function columnOf(h: Header, x: number): Column {
  const cols = h.cols;
  // 予算の外（決まった 9 列）
  for (let i = 0; i < cols.length - 1; i++) {
    const a = cols[i] as { col: Column; cx: number };
    const b = cols[i + 1] as { col: Column; cx: number };
    if (x < (a.cx + b.cx) / 2) return a.col;
  }
  return (cols[cols.length - 1] as { col: Column }).col;
}

const median = (xs: readonly number[], b: WorkBudget): number | null => {
  if (xs.length === 0) return null;
  b.tick('table', sortWork(xs.length));
  const s = [...xs].sort((p, q) => p - q);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1
    ? (s[mid] as number)
    : ((s[mid - 1] as number) + (s[mid] as number)) / 2;
};

const pad = (n: number) => String(n).padStart(2, '0');

/** 「DD/MM/YY」+「HH:MM(:SS)」（GMT）→ 時刻（分に切り捨て。読めなければ null） */
export function gmtTime(text: string): FillRow['time'] {
  // 線形: NFKC と、桁の数の決まった形（1〜2 桁・2 桁）だけの正規表現（入力の長さは呼ぶ側が数える）
  const s = text.normalize('NFKC');
  const d = /(\d{1,2})\/(\d{1,2})\/(\d{2})(?!\d)/.exec(s);
  const t = /(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(s);
  if (!d || !t) return null;
  const [day, mo, yy] = [Number(d[1]), Number(d[2]), Number(d[3])];
  const [h, mi] = [Number(t[1]), Number(t[2])];
  const sec = t[3] === undefined ? 0 : Number(t[3]);
  const y = 2000 + yy;
  if (h > 23 || mi > 59 || sec > 59) return null;
  const ms = Date.UTC(y, mo - 1, day, h, mi);
  const at = new Date(ms);
  if (at.getUTCFullYear() !== y || at.getUTCMonth() !== mo - 1 || at.getUTCDate() !== day)
    return null;
  const jst = new Date(ms + 9 * HOUR).toISOString().slice(0, 16);
  return {
    written: `${y}-${pad(mo)}-${pad(day)}T${pad(h)}:${pad(mi)}`,
    timeZone: 'GMT',
    jst,
    epochMs: ms,
  };
}

/** 数（「,」・空白を外す・「−」は「-」・先頭の「+」は外す。空は null） */
// 線形: 1 字の置き換え・先頭の 1 字。csvNumber の数の形 ^-?(\d+(\.\d*)?|\.\d+)$ は曖昧さが無い
const numberOf = (text: string): number | null =>
  csvNumber(
    norm(text)
      // 線形: 1 字の置き換え
      .replace(/\u2212/g, '-')
      // 線形: 先頭の 1 字
      .replace(/^\+/, ''),
  );

/** 差損益（小数 2 桁の形だけ） */
// 線形: 数字と「,」の塊の後に「.」と 2 桁（塊は「.」を含まないので分け方は 1 通り）
const PNL_FORM = /^[+-]?[\d,]+\.\d{2}$/;
const pnlOf = (text: string): number | null => {
  // 線形: 1 字の置き換えと PNL_FORM
  const t = norm(text).replace(/\u2212/g, '-');
  return PNL_FORM.test(t) ? numberOf(t) : null;
};

// 線形: 1 字だけの形
const ALNUM = /^[A-Za-z0-9]$/;

/** 銘柄の名前（折れた名前は英数字の間だけ空白でつなぐ） */
function nameOf(parts: readonly string[], b: WorkBudget): string | null {
  let s = '';
  // 予算の外（下の for が 1 部分ずつ数える）
  const kept = parts.map((x) => x.trim()).filter((x) => x !== '');
  for (const p of kept) {
    b.tick('table', 1 + p.length);
    // 線形: 1 字だけを見る（つないだ全体に末尾の正規表現を当てない）
    if (s !== '' && ALNUM.test(s.charAt(s.length - 1)) && ALNUM.test(p.charAt(0))) s += ' ';
    s += p;
  }
  // 線形: 1 字の文字の種類（上の tick が長さを数えた）
  if (s === '' || [...s].length > NAME_MAX || /[\p{Cc}]/u.test(s)) return null;
  return s;
}

/** ページごとの字の塊 → 行（見出しが 1 ページも見つからなければ notClosedDeals） */
export function readClosedDeals(
  pages: readonly (readonly TextItem[])[],
  b: WorkBudget = workBudget(),
):
  | { readonly kind: 'rows'; readonly rows: FillRow[]; readonly currency: string }
  | { readonly kind: 'notClosedDeals' } {
  // 塊を上から（y の大きい順・同じなら左から）並べ、当てる文字を 1 回だけ作る
  const found: { items: Item[]; header: Header | null }[] = [];
  for (const page of pages) {
    b.tick('table');
    const items: Item[] = [];
    for (const t of page) {
      b.tick('table', 1 + t.text.length);
      items.push({ ...t, n: norm(t.text) });
    }
    b.tick('table', sortWork(items.length));
    items.sort((p, q) => q.y - p.y || p.x - q.x);
    found.push({ items, header: findHeader(items, b) });
  }
  b.tick('table', found.length);
  const withHeader = found.filter((p): p is { items: Item[]; header: Header } => p.header !== null);
  const first = withHeader[0];
  if (first === undefined) return { kind: 'notClosedDeals' };
  // 錨（取引番号の列の数字だけの塊。上から）
  const anchorsOf = (items: readonly Item[], h: Header) => {
    b.tick('table', items.length);
    return items.filter(
      (t) =>
        // 線形: 両端を決めた数字だけの形
        t.y < h.bottom - 0.3 * h.size && columnOf(h, center(t)) === 'id' && /^\d{4,}$/.test(t.n),
    );
  };
  const gaps: number[] = [];
  for (const p of withHeader) {
    b.tick('table');
    const a = anchorsOf(p.items, p.header);
    for (let i = 1; i < a.length; i++) {
      b.tick('table');
      gaps.push((a[i - 1] as Item).y - (a[i] as Item).y);
    }
  }
  const gap0 = median(gaps, b);
  const rows: FillRow[] = [];
  for (const { items, header } of withHeader) {
    b.tick('table');
    const anchors = anchorsOf(items, header);
    const gap = gap0 ?? 3 * header.size;
    // 帯は上から重ならずに並ぶので、塊の並び（上から）の中の位置を前へ進めるだけで帯の塊を取る（塊 × 行の仕事にしない）
    let at = 0;
    for (const [i, anchor] of anchors.entries()) {
      b.tick('table');
      const prev = anchors[i - 1];
      const next = anchors[i + 1];
      const top = prev ? (prev.y + anchor.y) / 2 : header.bottom - 0.3 * header.size;
      const bottom = next ? (anchor.y + next.y) / 2 : anchor.y - gap / 2;
      while (at < items.length && (items[at] as Item).y >= top) {
        b.tick('table');
        at++;
      }
      const band: Item[] = [];
      for (let k = at; k < items.length && (items[k] as Item).y > bottom; k++) {
        b.tick('table');
        const t = items[k] as Item;
        if (t !== anchor) band.push(t);
      }
      const cell = (col: Column) => {
        b.tick('table', band.length);
        const texts = band.filter((t) => columnOf(header, center(t)) === col).map((t) => t.text);
        // つなぐ・正規化する・読む仕事（文字の長さ）
        b.tick(
          'table',
          texts.reduce((n, t) => n + 1 + t.length, 0),
        );
        return texts;
      };
      const sideText = norm(cell('side').join(''));
      const quantity = numberOf(cell('quantity').join(''));
      const pnlText = cell('pnl').join('');
      const pnl = pnlText.trim() === '' ? null : pnlOf(pnlText);
      rows.push({
        symbol: nameOf(cell('symbol'), b),
        action: 'close',
        side: sideText === '買' ? 'L' : sideText === '売' ? 'S' : null,
        time: gmtTime(cell('exitTime').join(' ')),
        price: numberOf(cell('exitPrice').join('')),
        quantity: quantity !== null && quantity > 0 ? quantity : null,
        feesTotal: null,
        pnl,
        pnlCurrency: header.currency,
        orderType: 'unknown',
        form: 'roundTrip',
        deal: {
          id: anchor.n,
          entry: {
            time: gmtTime(cell('entryTime').join(' ')),
            price: numberOf(cell('entryPrice').join('')),
          },
          ...(pnl === null && pnlText.trim() !== '' ? { pnlUnread: true as const } : {}),
        },
      });
    }
  }
  return { kind: 'rows', rows, currency: first.header.currency };
}
