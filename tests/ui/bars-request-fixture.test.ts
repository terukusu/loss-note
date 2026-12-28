// 足の依頼の理由の一覧と印の形の fixture（#404・設計書 C120・C121）。API のテスト（api/tests/test_bars_request_fixture.py）が
// 同じ fixture を Python の一覧（loss_note_api.bars_request.FAILURE_REASONS）と印の形（request_of）に突き合わせ、画面の型・文の鍵と
// API の列挙のずれを塞ぐ。変わったら `UPDATE_FIXTURES=1 npx vitest run tests/ui/bars-request-fixture.test.ts` で書き直す。値は架空
import { describe, expect, it } from 'vitest';
import { FAILURE_TEXT, parseBarsRequest, TRY_TEXT } from '../../ui/src/lib/bars-request';
import { CHART_FREE_TRIES } from '../../ui/src/lib/chart-queue';

const node = (
  globalThis as unknown as {
    process: {
      env: Record<string, string | undefined>;
      getBuiltinModule(id: 'node:fs'): {
        readFileSync(p: URL, enc: 'utf8'): string;
        writeFileSync(p: URL, data: string): void;
      };
    };
  }
).process;
const fs = node.getBuiltinModule('node:fs');
const FIXTURE = new URL('../fixtures/records/bars-request.json', import.meta.url);

const REQUESTED_AT = 1_800_000_000_000;

describe('足の依頼の fixture', () => {
  it('fixture は画面の理由の文の鍵と同じ（ずれたら UPDATE_FIXTURES=1 で書き直す）', () => {
    const built = {
      failureReasons: Object.keys(FAILURE_TEXT),
      // その場で作れなかった理由（#431・C128。API の bars_request.TRY_REASONS）
      tryReasons: Object.keys(TRY_TEXT),
      // API が歯止めに数えない理由（#439。chart_make が歯止めの前に返すもの）
      freeTries: [...CHART_FREE_TRIES],
      responses: {
        requested: { requestedAt: REQUESTED_AT },
        failed: {
          requestedAt: REQUESTED_AT,
          failure: { reason: 'priceMismatch', at: REQUESTED_AT + 60_000 },
        },
        tried: {
          requestedAt: REQUESTED_AT,
          tried: { reason: 'unavailable', at: REQUESTED_AT + 5_000 },
        },
      },
    };
    const json = `${JSON.stringify(built, null, 2)}\n`;
    if (node.env.UPDATE_FIXTURES === '1') fs.writeFileSync(FIXTURE, json);
    expect(JSON.parse(fs.readFileSync(FIXTURE, 'utf8'))).toEqual(built);
  });

  it('fixture の印は画面の検査を通る（理由は既知の理由のまま）', () => {
    const f = JSON.parse(fs.readFileSync(FIXTURE, 'utf8')) as {
      responses: { requested: unknown; failed: unknown; tried: unknown };
    };
    expect(parseBarsRequest(f.responses.requested)).toEqual(f.responses.requested);
    expect(parseBarsRequest(f.responses.failed)).toEqual(f.responses.failed);
    expect(parseBarsRequest(f.responses.tried)).toEqual({
      requestedAt: REQUESTED_AT,
      tried: 'unavailable',
    });
  });
});
