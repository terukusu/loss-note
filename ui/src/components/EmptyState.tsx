// 空の状態（場面の絵・見出し・説明・任意の動作）。絵は場面ごとの小さな線の絵（EmptyArt。#351・設計書 C101）
import type { ComponentChildren } from 'preact';
import { EmptyArt, type EmptyArtName } from './EmptyArt';

export interface EmptyStateProps {
  /** 場面の絵（最初の記録・取引 0 件・振り返り 0 件・見つからない） */
  readonly art: EmptyArtName;
  readonly title: string;
  readonly description?: ComponentChildren;
  readonly children?: ComponentChildren;
}

export function EmptyState(p: EmptyStateProps) {
  return (
    <section class="empty card">
      <div class="empty__art">
        <EmptyArt name={p.art} />
      </div>
      <h2 class="empty__title">{p.title}</h2>
      {p.description ? <p class="empty__desc">{p.description}</p> : null}
      {p.children ? <div class="empty__actions">{p.children}</div> : null}
    </section>
  );
}
