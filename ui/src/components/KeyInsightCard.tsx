// 振り返りの「規律コストが集まっている所」（#502・C158）。hook を持たない。文 1 つと、押せる「取引を見る」「AI に聞く」
import {
  KEY_INSIGHT_ASK,
  KEY_INSIGHT_INFO,
  KEY_INSIGHT_TITLE,
  KEY_INSIGHT_TRADES,
  type KeyInsightModel,
} from '../lib/key-insight-view';
import type { TrailFilter } from '../lib/review-trades';
import { Button, RowLink } from './Button';
import { InfoTip } from './InfoTip';

export function KeyInsightCard({
  k,
  trailHref,
  onAsk,
}: {
  readonly k: KeyInsightModel;
  readonly trailHref?: ((filter: TrailFilter) => string) | undefined;
  readonly onAsk?: ((question: string) => void) | undefined;
}) {
  return (
    <section class="card section review__card keyin" aria-labelledby="keyin-title">
      <h2 class="review__label" id="keyin-title">
        {KEY_INSIGHT_TITLE}
        <InfoTip
          label={KEY_INSIGHT_INFO.label}
          body={KEY_INSIGHT_INFO.body}
          id={KEY_INSIGHT_INFO.id}
          size="sm"
        />
      </h2>
      <p class="keyin__text">{k.text}</p>
      {k.trail && trailHref ? (
        <RowLink href={trailHref(k.trail)}>{KEY_INSIGHT_TRADES}</RowLink>
      ) : null}
      {onAsk ? (
        <div>
          <Button
            variant="secondary"
            size="sm"
            icon="sparkle"
            onClick={() => onAsk(k.question)}
            label={`${KEY_INSIGHT_TITLE}を ${KEY_INSIGHT_ASK}`}
          >
            {KEY_INSIGHT_ASK}
          </Button>
        </div>
      ) : null}
    </section>
  );
}
