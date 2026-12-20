// 約定の履歴から取り込む画面の controller の、パスワード付きの決済済み取引の PDF の段（#391 の R2・AC-7・AC-8・AC-11）。
// 偽の read ではなく本物の readFillFile（fill-csv.ts → fill-pdf.ts）と合成の PDF（helpers/pdf-builder.ts）で通す。
// 値・名前・パスワードはすべて架空（パスワードは目印の文字。実物のパスワードは使わない）
import { describe, expect, it } from 'vitest';
import type { InstrumentRecord } from '../../core/record';
import { createDrafts, IMPORT_KEY } from '../../ui/src/lib/drafts';
import {
  createImportController,
  type ImportController,
  importDraftStatus,
} from '../../ui/src/lib/fill-import-controller';
import { IMPORT_DRAFT_NOTE, unreadText } from '../../ui/src/lib/fill-import-view';
import { defaultAccount } from './helpers/accounts';
import { createFakeApi } from './helpers/fake-api';
import { csvFile, csvText, picked } from './helpers/fill-csv';
import { PDF_INSTRUMENTS } from './helpers/fill-pdf';
import { FILL_INSTRUMENTS } from './helpers/fill-rows';
import {
  buildPdf,
  closedDealsPages,
  type DealSpec,
  deal,
  FAKE_ACCOUNT_DIGITS,
} from './helpers/pdf-builder';

const INSTRUMENTS: readonly InstrumentRecord[] = [...PDF_INSTRUMENTS, ...FILL_INSTRUMENTS];
/** 目印のパスワード（AC-8 で、要求・端末の保存先・状態に現れないことを探す） */
const SECRET = 'fake-MARKER-pw-4417';

const pdf = async (rows: readonly DealSpec[], name: string, password?: string) =>
  picked(
    name,
    await buildPdf(
      closedDealsPages({ pages: [rows] }),
      password === undefined ? {} : { encrypt: { user: password, owner: `${password}-owner` } },
    ),
  );

const ex = (id: string, h: string) =>
  deal({ id, entryAt: ['03/12/26', `0${h}:00:00`], exitAt: ['03/12/26', `0${h}:30:00`] });

/** 先物A の取引 1 件の CSV（#392 の形） */
const csv = () =>
  csvFile(
    csvText([
      {
        at: '2026/12/03 10:00',
        symbol: '先物A',
        kind: '新規買',
        price: 380,
        qty: 1,
        fee: 11,
        tax: 1,
      },
      {
        at: '2026/12/03 12:00',
        symbol: '先物A',
        kind: '決済売',
        price: 381,
        qty: 1,
        fee: 11,
        tax: 1,
        lotDay: '2026/12/03',
        lotPrice: 380,
        lotFee: 11,
        lotTax: 1,
        pnl: -23,
      },
    ]),
    'fills.csv',
  );

/** 端末の保存先の代わり（localStorage・sessionStorage と同じ口。書いた値を探す） */
function fakeStorage() {
  const m = new Map<string, string>();
  return {
    m,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => {
      m.set(k, v);
    },
    removeItem: (k: string) => {
      m.delete(k);
    },
  };
}

async function setup() {
  const fake = createFakeApi({
    instruments: [...INSTRUMENTS],
    accounts: [defaultAccount(1_000_000)],
  });
  const store = fakeStorage();
  const c = createImportController({
    api: fake.api,
    zoneMemory: {
      read: () => (store.getItem('zone') as 'jst' | null) ?? 'jst',
      write: (id) => store.setItem('zone', id),
    },
  });
  /** 段に入った回数（パスワードを聞いた回数） */
  const asked: number[] = [];
  let prev = c.getState().phase;
  c.subscribe((s) => {
    if (s.phase === 'password' && prev !== 'password') asked.push(s.password?.files ?? 0);
    prev = s.phase;
  });
  await c.load();
  return { fake, c, store, asked };
}

const stateText = (c: ImportController) =>
  JSON.stringify(c.getState(), (_k, v) => (v instanceof Set ? [...v] : v));

describe('AC-7: パスワードの流れ（例 #13〜#15）', () => {
  it('#13 パスワード付き 2 つと鍵の無い 1 つ → 聞くのは 1 回・正しいパスワードで 3 つとも読む', async () => {
    const { c, asked } = await setup();
    await c.pick([
      await pdf([ex('100000011', '1')], 'a.pdf', SECRET),
      await pdf([ex('100000012', '2')], 'open.pdf'),
      await pdf([ex('100000013', '3')], 'b.pdf', SECRET),
    ]);
    expect(c.getState().phase).toBe('password');
    expect(c.getState().password).toEqual({
      files: 2,
      names: ['a.pdf', 'b.pdf'],
      wrong: false,
      busy: false,
    });
    expect(c.hasInput()).toBe(true);
    expect(importDraftStatus(c.getState(), c.hasInput())).toBe('input');
    await c.submitPassword(SECRET);
    const s = c.getState();
    expect(s.phase).toBe('confirm');
    expect(s.password).toBeUndefined();
    expect(s.unread).toEqual([]);
    expect(s.model?.candidates).toHaveLength(3);
    expect(asked).toEqual([2]);
  });

  it('#14 違うパスワード → 段のまま wrong・欄を聞き直す → 正しいパスワードで確認', async () => {
    const { c, asked } = await setup();
    await c.pick([await pdf([deal()], 'locked.pdf', SECRET)]);
    await c.submitPassword('fake-wrong-pw');
    expect(c.getState().phase).toBe('password');
    expect(c.getState().password).toEqual({
      files: 1,
      names: ['locked.pdf'],
      wrong: true,
      busy: false,
    });
    // もう一度違っても wrong のまま
    await c.submitPassword('');
    expect(c.getState().password?.wrong).toBe(true);
    await c.submitPassword(SECRET);
    expect(c.getState().phase).toBe('confirm');
    expect(c.getState().model?.candidates).toHaveLength(1);
    expect(asked).toEqual([1]);
  });

  it('所有者のパスワードでも開く', async () => {
    const { c } = await setup();
    await c.pick([await pdf([deal()], 'locked.pdf', SECRET)]);
    await c.submitPassword(`${SECRET}-owner`);
    expect(c.getState().model?.candidates).toHaveLength(1);
  });

  it('#15 聞くのをやめる（CSV も選んだ）→ CSV は読み、PDF は「パスワードを入れていない PDF」（何番目かつき）', async () => {
    const { c } = await setup();
    await c.pick([csv(), await pdf([deal()], 'locked.pdf', SECRET)]);
    expect(c.getState().phase).toBe('password');
    await c.skipPassword();
    const s = c.getState();
    expect(s.phase).toBe('confirm');
    expect(s.unread).toEqual([{ reason: 'pdfNoPassword', files: [2], names: ['locked.pdf'] }]);
    expect(s.unread.map(unreadText)).toEqual(['パスワードを入れていない PDF（locked.pdf） 1 件']);
    expect(s.model?.candidates.map((x) => x.instrumentId)).toEqual(['i-a']);
  });

  it('同じ回に、そのパスワードで開けた PDF があれば、開けない PDF は聞き直さずに「パスワードが違います」', async () => {
    const { c, asked } = await setup();
    await c.pick([
      await pdf([ex('100000021', '1')], 'mine.pdf', SECRET),
      await pdf([ex('100000022', '2')], 'other.pdf', 'fake-other-pw'),
    ]);
    await c.submitPassword(SECRET);
    const s = c.getState();
    expect(s.phase).toBe('confirm');
    expect(s.unread).toEqual([{ reason: 'pdfWrongPassword', files: [2], names: ['other.pdf'] }]);
    expect(s.unread.map(unreadText)).toEqual(['パスワードが違います（other.pdf） 1 件']);
    expect(s.model?.candidates).toHaveLength(1);
    expect(asked).toEqual([2]);
  });

  it('鍵の無い PDF だけなら聞かない', async () => {
    const { c, asked } = await setup();
    await c.pick([await pdf([deal()], 'open.pdf')]);
    expect(c.getState().phase).toBe('confirm');
    expect(asked).toEqual([]);
  });

  it('聞く段で ［キャンセル］（書きかけの stop）→ 選ぶ画面へ戻り、後からの操作は効かない', async () => {
    const { c } = await setup();
    await c.pick([await pdf([deal()], 'locked.pdf', SECRET)]);
    c.cancelRead();
    expect(c.getState().phase).toBe('pick');
    expect(c.getState().password).toBeUndefined();
    expect(c.hasInput()).toBe(false);
    await c.submitPassword(SECRET);
    await c.skipPassword();
    expect(c.getState().phase).toBe('pick');
  });

  it('開き直している間に ［読まない］ → 開き直しの結果を捨てて「パスワードを入れていない PDF」', async () => {
    const { c } = await setup();
    await c.pick([await pdf([deal()], 'locked.pdf', SECRET)]);
    const run = c.submitPassword(SECRET);
    expect(c.getState().password?.busy).toBe(true);
    // 開き直している間は誤りの 1 行を外す（次も違えば読み上げ直す。レビュー N3）
    expect(c.getState().password?.wrong).toBe(false);
    // 開き直している間は 2 回目を受けない
    await c.submitPassword(SECRET);
    await c.skipPassword();
    await run;
    const s = c.getState();
    expect(s.phase).toBe('confirm');
    expect(s.unread.map((g) => g.reason)).toEqual(['pdfNoPassword']);
    expect(s.model?.candidates ?? []).toHaveLength(0);
  });
});

describe('読まなかった PDF のパスワードを確認の段から聞き直す（#391 のデザインレビュー 1）', () => {
  it('読まない → askAgain → ［パスワードを入れる］ で聞き直し、確認の画面のまま開く → 読めたら候補に足す', async () => {
    const { c, asked } = await setup();
    await c.pick([csv(), await pdf([deal()], 'locked.pdf', SECRET)]);
    await c.skipPassword();
    expect(c.getState().askAgain).toBe(1);
    const id = c.getState().model?.candidates[0]?.id ?? '';
    c.toggle(id);
    c.askPassword();
    let s = c.getState();
    expect(s.phase).toBe('password');
    expect(s.password).toEqual({ files: 1, names: ['locked.pdf'], wrong: false, busy: false });
    expect(s.model).not.toBeNull(); // 後ろは確認の画面
    expect(s.askAgain).toBeUndefined();
    await c.submitPassword('fake-wrong-pw');
    expect(c.getState().password?.wrong).toBe(true);
    await c.submitPassword(SECRET);
    s = c.getState();
    expect(s.phase).toBe('confirm');
    expect(s.unread).toEqual([]);
    expect(s.askAgain).toBeUndefined();
    expect(s.model?.candidates).toHaveLength(2);
    // 外した取引の印は保つ（候補の ID はファイルの番号で決まり、前の PDF を開けてもずれない。再レビュー R1）・知らせなし
    expect([...s.excluded]).toEqual([id]);
    expect(s.restored).toBeUndefined();
    expect(asked).toEqual([1, 1]);
    expect(stateText(c)).not.toContain(SECRET);
  });

  it('聞き直しで ［読まない］ → 確認の画面へそのまま戻る（行・理由・取り込まないの印を保ち、もう一度聞ける）', async () => {
    const { c } = await setup();
    await c.pick([csv(), await pdf([deal()], 'locked.pdf', SECRET)]);
    await c.skipPassword();
    const id = c.getState().model?.candidates[0]?.id ?? '';
    c.toggle(id);
    const before = c.getState();
    c.askPassword();
    await c.skipPassword();
    const s = c.getState();
    expect(s.phase).toBe('confirm');
    expect(s.model).toBe(before.model);
    expect(s.unread).toEqual(before.unread);
    expect([...s.excluded]).toEqual([id]);
    expect(s.askAgain).toBe(1);
    expect(s.password).toBeUndefined();
  });

  it('別のパスワードの PDF（開かなかった分）も聞き直せる', async () => {
    const { c } = await setup();
    await c.pick([
      await pdf([ex('100000021', '1')], 'mine.pdf', SECRET),
      await pdf([ex('100000022', '2')], 'other.pdf', 'fake-other-pw'),
    ]);
    await c.submitPassword(SECRET);
    expect(c.getState().askAgain).toBe(1);
    c.askPassword();
    expect(c.getState().password?.names).toEqual(['other.pdf']);
    await c.submitPassword('fake-other-pw');
    expect(c.getState().unread).toEqual([]);
    expect(c.getState().model?.candidates).toHaveLength(2);
  });

  it('選び直す・保存に進むと聞き直せなくなる・聞き直せない段では何もしない', async () => {
    const { c } = await setup();
    await c.pick([csv(), await pdf([deal()], 'locked.pdf', SECRET)]);
    await c.skipPassword();
    await c.pick([csv()]);
    expect(c.getState().askAgain).toBeUndefined();
    c.askPassword();
    expect(c.getState().phase).toBe('confirm');
    await c.pick([csv(), await pdf([deal()], 'locked.pdf', SECRET)]);
    await c.skipPassword();
    await c.submit();
    expect(c.getState().phase).toBe('saved');
    expect(c.getState().askAgain).toBeUndefined();
    c.askPassword();
    expect(c.getState().phase).toBe('saved');
  });
});

describe('AC-8・AC-11: パスワードと口座番号を残さない・送らない', () => {
  it('読みから保存まで: 要求の本文・端末の保存先・状態・書きかけの置き場に目印の文字が無く、要求は記録済みの GET と保存の POST だけ', async () => {
    const { fake, c, store } = await setup();
    const local = fakeStorage();
    const session = fakeStorage();
    const drafts = createDrafts({ setTimer: () => 0, clearTimer: () => {} });
    drafts.acquire(IMPORT_KEY, () => ({
      controller: c,
      kind: 'import',
      href: '/record/import',
      status: () => importDraftStatus(c.getState(), c.hasInput()),
      subscribe: (fn) => c.subscribe(() => fn()),
      label: () => IMPORT_DRAFT_NOTE(c.getState().files),
      stop: () => c.cancelRead(),
      dispose: () => c.dispose(),
    }));
    const seen: string[] = [];
    c.subscribe(() => seen.push(stateText(c)));
    const before = fake.calls.length;
    await c.pick([await pdf([deal(), ex('100000002', '5')], 'locked.pdf', SECRET), csv()]);
    await c.submitPassword('fake-wrong-pw');
    await c.submitPassword(SECRET);
    expect(c.getState().model?.candidates).toHaveLength(3);
    // 画面を離れて書きかけに残す（知らせの文字も見る）
    drafts.release(IMPORT_KEY, c);
    const toast = JSON.stringify(drafts.getState().toast);
    await c.submit();
    expect(c.getState().phase).toBe('saved');
    expect(c.getState().saved?.saved).toBe(3);

    const after = fake.calls.slice(before);
    const kinds = new Set(after.map((x) => `${x.method} ${x.path.split('?')[0]}`));
    expect([...kinds].sort()).toEqual(['GET /api/trades', 'POST /api/trades']);
    // 保存の後の振り返り待ちの列（GET /api/trades?pending=true）も取引の GET
    expect(fake.calls.some((x) => x.path === '/api/fill-reads')).toBe(false);
    const posts = after.filter((x) => x.method === 'POST');
    expect(posts).toHaveLength(3);

    const haystacks = [
      JSON.stringify(after),
      JSON.stringify(fake.trades),
      JSON.stringify([...store.m, ...local.m, ...session.m]),
      stateText(c),
      ...seen,
      toast,
    ];
    for (const h of haystacks) {
      expect(h).not.toContain(SECRET);
      expect(h).not.toContain('fake-wrong-pw');
      expect(h).not.toContain(FAKE_ACCOUNT_DIGITS);
      expect(h).not.toContain('100000001'); // 取引番号も送らない・持たない（KEEP-2）
    }
    const g = globalThis as { localStorage?: Storage; sessionStorage?: Storage };
    for (const s of [g.localStorage, g.sessionStorage]) {
      if (!s) continue;
      for (let i = 0; i < s.length; i++) {
        const k = s.key(i) ?? '';
        expect(`${k}=${s.getItem(k)}`).not.toContain(SECRET);
      }
    }
  });
});
