// 「数で見る」の指標のカード（Issue #48・設計書 6.1・C95）。PF・期待値・最大ドローダウン（R・資金の %）を「実際」と
// 「計画どおりだったら」の 2 列の表で、その下にサイズの妥当さ。数と文字は lib/metrics-view.ts。hook を持たない。
// 色を付けない（P3）。狭い幅でも 3 列の表のまま（名前の列は折り返す・数の列は折らない）
import type { MetricsModel } from '../lib/metrics-view';
import {
  METRICS_COLUMNS,
  METRICS_INFO,
  METRICS_TITLE,
  SIZING_EMPTY,
  SIZING_TITLE,
} from '../lib/metrics-view';
import { InfoTip } from './InfoTip';

const TITLE_ID = 'review-metrics-title';

/** 名前の折れる所を「（」の前と「だったら」の前だけにする（CSS の keep-all で語の途中では折らない） */
function breakable(label: string) {
  const i = label.indexOf('（') > 0 ? label.indexOf('（') : label.indexOf('だったら');
  if (i <= 0) return label;
  return (
    <>
      {label.slice(0, i)}
      <wbr />
      {label.slice(i)}
    </>
  );
}
const SIZING_ID = 'review-sizing-title';

export function MetricsCard({ m }: { readonly m: MetricsModel }) {
  return (
    <section class="card section review__card metrics" aria-labelledby={TITLE_ID}>
      <h2 class="review__label" id={TITLE_ID}>
        {METRICS_TITLE}
        <InfoTip label={METRICS_TITLE} body={METRICS_INFO} id="review-metrics-info" size="sm" />
      </h2>
      <table class="metrics__table" aria-labelledby={TITLE_ID}>
        <thead>
          <tr>
            <th scope="col">
              <span class="sr-only">指標</span>
            </th>
            <th scope="col">{METRICS_COLUMNS.actual}</th>
            <th scope="col">{breakable(METRICS_COLUMNS.planned)}</th>
          </tr>
        </thead>
        <tbody>
          {m.rows.map((r) => (
            <tr key={r.key}>
              <th scope="row">{breakable(r.label)}</th>
              <td class={r.few ? 'metrics__few' : 'num'}>{r.actual}</td>
              <td class={r.few ? 'metrics__few' : 'num'}>{r.planned}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {m.fewText === null ? null : <p class="review__note">{m.fewText}</p>}
      {m.notes.map((n) => (
        <p key={n} class="review__note">
          {n}
        </p>
      ))}
      <h3 class="review__label metrics__sub" id={SIZING_ID}>
        {SIZING_TITLE}
      </h3>
      {m.sizing === null ? (
        <p class="review__note">{SIZING_EMPTY}</p>
      ) : (
        <ul class="metrics__sizing" aria-labelledby={SIZING_ID}>
          <li>{m.sizing.lead}</li>
          <li>{m.sizing.over}</li>
        </ul>
      )}
    </section>
  );
}
