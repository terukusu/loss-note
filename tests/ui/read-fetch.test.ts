// 読み取りの要求 1 つを結果の種類で返す（#299）: やめた要求の後は読み取りの準備を立て直さない（レビュー N3）
import { describe, expect, it } from 'vitest';
import { CANCELLED_REASON } from '../../ui/src/lib/batch-runner';
import { fatalRead, fetchStatementRead } from '../../ui/src/lib/read-fetch';
import { createRequest } from '../../ui/src/lib/request';
import { READ_MSG } from '../../ui/src/lib/statement-fill';

const upload = { bytes: new Uint8Array([1, 2]), contentType: 'image/png' as const };

describe('fetchStatementRead', () => {
  it('やめた（止めた）要求は失敗で返し、準備を立て直さない。時間切れなら立て直す', async () => {
    const hang = () => new Promise<Response>(() => {});
    let sent = 0;
    const ctl = new AbortController();
    const p = fetchStatementRead(createRequest(hang), upload, { ms: 10_000, ctl }, () => sent++);
    ctl.abort(CANCELLED_REASON);
    expect(await p).toEqual({ kind: 'failed', message: READ_MSG.failed });
    expect(sent).toBe(0);
    const late = fetchStatementRead(
      createRequest(hang),
      upload,
      { ms: 5, ctl: new AbortController() },
      () => sent++,
    );
    expect(await late).toEqual({ kind: 'failed', message: READ_MSG.failed });
    expect(sent).toBe(1);
  });

  it('上限・ログイン切れは fatal', () => {
    expect(fatalRead({ kind: 'auth' })).toBe(true);
    expect(fatalRead({ kind: 'failed', message: READ_MSG.limited })).toBe(true);
    expect(fatalRead({ kind: 'failed', message: READ_MSG.failed })).toBe(false);
    expect(fatalRead({ kind: 'failed', note: 'x', limited: true })).toBe(true);
  });
});
