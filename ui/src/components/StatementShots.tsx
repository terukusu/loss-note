// 明細の画像の並びと全画面で見る層（#339）。並び = 押すと全画面で見る小さな画像と、角の ✕（その明細を消す）。全画面で見る層 =
// 詳細のチャートと同じ Sheet の viewer。複数枚なら ‹ ›・左右の矢印キー・左右に払うで送る。拡大はブラウザのピンチ（画像は窓の幅
// いっぱいで、縦に長い明細は層の中でスクロール）。どちらも hook を持たない（開いている番号は画面の hook の層が持つ）

import {
  type StatementShot,
  shotOpenLabel,
  shotRemoveLabel,
  shotViewerTitle,
  stepShot,
  swipeOf,
} from '../lib/statement-shots';
import { Icon } from './Icon';
import { Sheet } from './Sheet';
import '../styles/shots.css';

/** 並びの 1 枚の押せる画像の id（全画面で見る層を閉じたらここへ戻る） */
export const shotOpenId = (prefix: string, shot: StatementShot) => `${prefix}-shot-${shot.key}`;
/** ✕ の id */
export const shotRemoveId = (prefix: string, shot: StatementShot) =>
  `${prefix}-shot-${shot.key}-remove`;

export interface StatementShotsProps {
  /** id の接頭辞（record-stage1・record-sheet・edit。同じ画面に 2 つ描くときは分ける） */
  readonly prefix: string;
  readonly shots: readonly StatementShot[];
  /** 並び全体のうち、この部分の先頭の番号と全体の枚数（1 段目は 1 枚目と 2 枚目からを分けて描く。省けば 0 と shots の数） */
  readonly offset?: number;
  readonly total?: number;
  /** 押すと全画面で見る（並び全体の番号） */
  readonly onOpen: (index: number) => void;
  /** ✕（省けば出さない） */
  readonly onRemove?: ((shot: StatementShot) => void) | undefined;
  /** ✕ を出す画像か（省けばすべて。1 枚目の明細は読めた後だけ = ［削除］ と同じ） */
  readonly removable?: ((shot: StatementShot) => boolean) | undefined;
  /** 先頭の 1 枚を大きく出す（取引の欄のシート）。省けば同じ大きさで並べる */
  readonly lead?: boolean;
  readonly class?: string;
}

/** 明細の画像の並び（画像が無ければ何も描かない） */
export function StatementShots(p: StatementShotsProps) {
  if (p.shots.length === 0) return null;
  const n = p.total ?? p.shots.length;
  const offset = p.offset ?? 0;
  const cls = ['shots', p.lead ? 'shots--lead' : '', p.class ?? ''].filter(Boolean).join(' ');
  return (
    <ul class={cls} aria-label="読み込んだ明細の画像">
      {p.shots.map((shot, i) => (
        <li class="shots__item" key={shot.key}>
          <button
            type="button"
            class="shots__open"
            id={shotOpenId(p.prefix, shot)}
            aria-label={shotOpenLabel(offset + i, n)}
            aria-haspopup="dialog"
            onClick={(ev) => {
              // Safari は押したボタンにフォーカスを移さない: 閉じたら戻る先（開いた要素）にする
              ev.currentTarget.focus();
              p.onOpen(offset + i);
            }}
          >
            <canvas
              class="shots__canvas"
              width={shot.preview.width}
              height={shot.preview.height}
              ref={(el: HTMLCanvasElement | null) => {
                if (el) shot.preview.draw(el);
              }}
            />
            <span class="shots__label" aria-hidden="true">
              {shot.label}
            </span>
          </button>
          {p.onRemove && (p.removable?.(shot) ?? true) ? (
            <button
              type="button"
              class="shots__remove"
              id={shotRemoveId(p.prefix, shot)}
              aria-label={shotRemoveLabel(shot)}
              onClick={() => p.onRemove?.(shot)}
            >
              <span class="shots__x" aria-hidden="true">
                <Icon name="close" />
              </span>
            </button>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

export interface ShotViewerProps {
  readonly id: string;
  readonly shots: readonly StatementShot[];
  /** 見ている番号（null = 閉じている） */
  readonly index: number | null;
  readonly onIndex: (index: number) => void;
  readonly onClose: () => void;
}

/** 払い始めの位置（要素の data に持つ。hook を持たないため） */
function down(el: HTMLElement, e: PointerEvent) {
  const n = Number(el.dataset.pointers ?? '0') + 1;
  el.dataset.pointers = String(n);
  if (n === 1) {
    el.dataset.x = String(e.clientX);
    el.dataset.y = String(e.clientY);
    delete el.dataset.multi;
  } else el.dataset.multi = '1';
}

/** 指を離した: 1 本の指で左右に払っていれば送る向き */
function up(el: HTMLElement, e: PointerEvent): -1 | 0 | 1 {
  const n = Math.max(0, Number(el.dataset.pointers ?? '1') - 1);
  el.dataset.pointers = String(n);
  if (el.dataset.multi || el.dataset.x === undefined) return 0;
  const dx = e.clientX - Number(el.dataset.x);
  const dy = e.clientY - Number(el.dataset.y);
  delete el.dataset.x;
  const scale = typeof window !== 'undefined' ? (window.visualViewport?.scale ?? 1) : 1;
  return swipeOf(dx, dy, scale);
}

/** 層（dialog）ごとの今の矢印キーの手（描き直しのたびに差し替え、受け口は 1 つだけ付ける） */
const keyHandlers = new WeakMap<HTMLDialogElement, (e: KeyboardEvent) => void>();
function listenKeys(d: HTMLDialogElement, fn: (e: KeyboardEvent) => void) {
  const had = keyHandlers.has(d);
  keyHandlers.set(d, fn);
  if (!had) d.addEventListener('keydown', (e) => keyHandlers.get(d)?.(e));
}

/** 全画面で見る層（詳細のチャートと同じ viewer。閉じると Sheet が開いた画像へフォーカスを戻す） */
export function ShotViewer(p: ShotViewerProps) {
  const n = p.shots.length;
  const i = p.index ?? 0;
  const shot = p.index === null ? undefined : p.shots[i];
  const go = (dir: -1 | 1) => {
    const next = stepShot(i, n, dir);
    if (next !== i) p.onIndex(next);
  };
  return (
    <Sheet
      id={p.id}
      open={shot !== undefined}
      kind="viewer"
      title={shotViewerTitle(p.shots, i)}
      onDismiss={() => p.onClose()}
    >
      {shot ? (
        <section
          class="shotview"
          aria-label="明細の画像（左右の矢印キーで送る）"
          ref={(el: HTMLElement | null) => {
            // 開いた直後のフォーカスは層の見出し（本文の外）なので、左右の矢印キーは層（dialog）で受ける
            const d = el?.closest('dialog');
            if (d)
              listenKeys(d, (e) => {
                if (n < 2 || e.altKey || e.ctrlKey || e.metaKey) return;
                if (e.key === 'ArrowLeft') go(-1);
                else if (e.key === 'ArrowRight') go(1);
                else return;
                e.preventDefault();
              });
          }}
        >
          <div
            class="shotview__stage"
            onPointerDown={(e) => down(e.currentTarget, e)}
            onPointerUp={(e) => {
              const dir = up(e.currentTarget, e);
              if (dir !== 0) go(dir);
            }}
            onPointerCancel={(e) => {
              const el = e.currentTarget;
              el.dataset.pointers = '0';
              delete el.dataset.x;
            }}
          >
            <canvas
              key={shot.key}
              class="shotview__canvas"
              width={shot.preview.width}
              height={shot.preview.height}
              role="img"
              aria-label={`${shot.label}の画像`}
              ref={(el: HTMLCanvasElement | null) => {
                if (el) shot.preview.draw(el);
              }}
            />
          </div>
          {/* 送ったときに今の番号を読み上げる（見出しへフォーカスを移さない = ‹ › を続けて押せる） */}
          <p class="sr-only" aria-live="polite">
            {n >= 2 ? shotViewerTitle(p.shots, i) : ''}
          </p>
          {n >= 2 ? (
            <div class="shotview__nav">
              <button
                type="button"
                class="shotview__step"
                aria-label="前の明細"
                onClick={() => go(-1)}
              >
                <Icon name="back" />
              </button>
              <span class="shotview__count" aria-hidden="true">
                {i + 1} / {n}
              </span>
              <button
                type="button"
                class="shotview__step"
                aria-label="次の明細"
                onClick={() => go(1)}
              >
                <Icon name="chevron" />
              </button>
            </div>
          ) : null}
        </section>
      ) : null}
    </Sheet>
  );
}
