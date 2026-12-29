// 取引のタブの一覧と詳細の分割（#135。ui/src/lib/split-view.ts）。例は Issue #135 の例の表（取引は架空の ID）
import { describe, expect, it } from 'vitest';
import type { FormFactor } from '../../ui/src/lib/form-factor';
import type { Route } from '../../ui/src/lib/routes';
import {
  contextRoute,
  isPaneChange,
  isSettingsPane,
  isSettingsPaneChange,
  isSettingsPaneHref,
  isSplitForm,
  isSplitRoute,
  settingsRowNav,
  settingsSplitOf,
  splitDeleteNav,
  splitFormOf,
  splitOf,
  splitRowNav,
  splitSelection,
} from '../../ui/src/lib/split-view';
import { rng } from '../core/helpers/prng';

const LIST: Route = { name: 'trades' };
const A: Route = { name: 'trade', id: 'a' };
const B: Route = { name: 'trade', id: 'b' };
const OTHERS: Route[] = [
  { name: 'home' },
  { name: 'record' },
  { name: 'review' },
  { name: 'settings' },
  { name: 'tradeEdit', id: 'a' },
  { name: 'tradeFields', id: 'a' },
  { name: 'tradeComment', id: 'a' },
  { name: 'tradeGroup', id: 'g' },
];
const FORMS: FormFactor[] = ['compact', 'landscape', 'wide'];

describe('splitOf（R1・R3）', () => {
  it('例 5: 広いの /trades は分割・選んだ取引なし', () => {
    expect(splitOf('wide', LIST)).toEqual({ id: null });
  });
  it('例 8: 横の /trades/b（直接開いて [/, /trades, /trades/b] に組み直した）は分割・b', () => {
    expect(splitOf('landscape', B, ['/', '/trades', '/trades/b'])).toEqual({ id: 'b' });
  });
  it('例 9: 縦は分割しない', () => {
    expect(splitOf('compact', B)).toBeNull();
    expect(splitOf('compact', LIST)).toBeNull();
  });
  it('属性が無い（描く前・テスト）は分割しない', () => {
    expect(splitOf(null, LIST)).toBeNull();
    expect(splitOf(undefined, A)).toBeNull();
  });
  it('KEEP-4: 詳細の次の画面・編集・ほかのタブは分割しない', () => {
    for (const f of FORMS) for (const r of OTHERS) expect(splitOf(f, r)).toBeNull();
  });
  it('isSplitForm・isSplitRoute', () => {
    expect(FORMS.map(isSplitForm)).toEqual([false, true, true]);
    expect([LIST, A, ...OTHERS].map(isSplitRoute)).toEqual([
      true,
      true,
      ...OTHERS.map(() => false),
    ]);
  });
});

describe('splitSelection（R5）', () => {
  it('例 5: /trades の右は一覧の先頭', () => {
    expect(splitSelection(null, ['a', 'b', 'c'])).toBe('a');
  });
  it('例 6: URL で選んだ取引が先', () => {
    expect(splitSelection('b', ['a', 'b', 'c'])).toBe('b');
  });
  it('例 10: 先頭を消した後（消した印で隠れた）は次の先頭', () => {
    expect(splitSelection(null, ['b', 'c'])).toBe('b');
  });
  it('例 12: 一覧が空なら null', () => {
    expect(splitSelection(null, [])).toBeNull();
  });
  it('性質: URL で選んでいなければ、出すのはいつも一覧に見えている行（空なら null）', () => {
    const r = rng(135);
    for (let i = 0; i < 300; i += 1) {
      const n = r.int(0, 8);
      const ids = Array.from({ length: n }, (_, k) => `t${k}-${r.int(0, 99)}`);
      const got = splitSelection(null, ids);
      if (n === 0) expect(got).toBeNull();
      else expect(ids).toContain(got);
      const picked = `x${r.int(0, 9)}`;
      expect(splitSelection(picked, ids)).toBe(picked);
    }
  });
});

describe('splitRowNav（R4・9.7 の 7）', () => {
  it('例 6: /trades から押すと積む（[/, /trades, /trades/b]）', () => {
    expect(splitRowNav(LIST)).toBe('push');
  });
  it('例 7: /trades/b から押すと置き換える（[/, /trades, /trades/c]）', () => {
    expect(splitRowNav(B)).toBe('replace');
  });
});

describe('isPaneChange', () => {
  it('分割の形で一覧 ↔ 詳細・詳細 ↔ 詳細は右だけの替わり', () => {
    expect(isPaneChange('wide', LIST, B)).toBe(true);
    expect(isPaneChange('landscape', A, B)).toBe(true);
    expect(isPaneChange('wide', B, LIST)).toBe(true);
  });
  it('性質: 縦の形・分割でない画面が片方でもあれば右だけの替わりでない', () => {
    for (const f of FORMS)
      for (const x of [LIST, A, ...OTHERS])
        for (const y of [LIST, B, ...OTHERS]) {
          const want = f !== 'compact' && isSplitRoute(x) && isSplitRoute(y);
          expect(isPaneChange(f, x, y)).toBe(want);
        }
  });
});

describe('splitDeleteNav（例 10・11）', () => {
  it('/trades で消したらその場', () => {
    expect(splitDeleteNav(LIST)).toBe('stay');
  });
  it('/trades/b で消したら /trades へ戻る', () => {
    expect(splitDeleteNav(B)).toBe('back');
  });
});

describe('レビュー B1: 分割にするのは取引のタブの中から開いた詳細だけ（splitOf の積み重ね）', () => {
  it('取引のタブの一覧から・直接開いた（組み直し）詳細は分割', () => {
    expect(splitOf('wide', B, ['/', '/trades', '/trades/b'])).toEqual({ id: 'b' });
    // AI に聞くの段を残して進んだ（会話の段は /trades と同じ URL）
    expect(splitOf('wide', B, ['/', '/trades', '/trades', '/trades/b'])).toEqual({ id: 'b' });
  });
  it('ホームの直近の行・振り返りの期間の取引・まとまりのメンバーから進んだ詳細は分割しない（1 列と同じ次の画面）', () => {
    expect(splitOf('wide', B, ['/', '/trades/b'])).toBeNull();
    expect(
      splitOf('landscape', B, ['/', '/review', '/review/trades?tier=off', '/trades/b']),
    ).toBeNull();
    expect(
      splitOf('wide', B, ['/', '/trades', '/trades/a', '/trades/groups/g', '/trades/b']),
    ).toBeNull();
  });
  it('一覧 `/trades` は積み重ねによらず分割', () => {
    expect(splitOf('wide', LIST, ['/', '/trades'])).toEqual({ id: null });
  });
});

describe('レビュー B2: 分割の `/trades` の文脈は右に出している取引（contextRoute）', () => {
  it('分割の /trades で右に a → 取引の詳細の文脈', () => {
    expect(contextRoute(LIST, true, 'a')).toEqual({ name: 'trade', id: 'a' });
  });
  it('分割でない・右が無い・URL で選んだ詳細はそのまま', () => {
    expect(contextRoute(LIST, false, 'a')).toEqual(LIST);
    expect(contextRoute(LIST, true, null)).toEqual(LIST);
    expect(contextRoute(B, true, 'a')).toEqual(B);
    for (const r of OTHERS) expect(contextRoute(r, true, 'a')).toEqual(r);
  });
});

describe('設定の分割（#353 の R4・例 7〜10）', () => {
  const ROOT: Route = { name: 'settings' };
  const ACC: Route = { name: 'settingsAccounts' };
  const INS: Route = { name: 'settingsInstruments' };
  const EMO: Route = { name: 'settingsEmotions' };
  const GLO: Route = { name: 'glossary' };
  it('例 7: 広いの /settings は分割・右は一覧の先頭（口座）', () => {
    expect(settingsSplitOf('wide', ROOT, ['/', '/settings'])).toEqual({ pane: 'settingsAccounts' });
  });
  it('例 8: 設定の根から開いた項目の画面は分割・積む / 置き換え', () => {
    expect(settingsSplitOf('wide', INS, ['/settings', '/settings/instruments'])).toEqual({
      pane: 'settingsInstruments',
    });
    expect(settingsRowNav(ROOT)).toBe('push');
    expect(settingsRowNav(INS)).toBe('replace');
    expect(settingsRowNav(EMO)).toBe('replace');
  });
  it('例 9: ほかの画面（入る前の計算）から進んだ口座は 1 列', () => {
    expect(settingsSplitOf('wide', ACC, ['/', '/plan', '/settings/accounts'])).toBeNull();
  });
  it('例 10: 横・縦・描く前の設定は分割しない', () => {
    for (const f of ['landscape', 'compact', null] as const) {
      expect(settingsSplitOf(f, ROOT, ['/settings'])).toBeNull();
      expect(settingsSplitOf(f, ACC, ['/settings', '/settings/accounts'])).toBeNull();
    }
  });
  it('用語集は右に出さない（設定の根から開いても 1 列）。取引の画面も設定の分割ではない', () => {
    expect(settingsSplitOf('wide', GLO, ['/settings', '/glossary'])).toBeNull();
    expect(isSettingsPane(GLO)).toBe(false);
    expect(isSettingsPaneHref('/glossary')).toBe(false);
    expect(isSettingsPaneHref('/settings/export')).toBe(true);
    expect(isSettingsPaneHref('/settings/ai-usage')).toBe(true);
    expect(settingsSplitOf('wide', LIST, ['/trades'])).toBeNull();
  });
  it('isSettingsPaneChange: 前後とも設定の分割のときだけ（積み重ねが分からなければ違う）', () => {
    expect(
      isSettingsPaneChange('wide', ROOT, ACC, ['/settings'], ['/settings', '/settings/accounts']),
    ).toBe(true);
    expect(
      isSettingsPaneChange(
        'wide',
        ACC,
        INS,
        ['/settings', '/settings/accounts'],
        ['/settings', '/settings/instruments'],
      ),
    ).toBe(true);
    // 用語集へ（1 列の次の画面）・入る前の計算から口座へ・横の形は動きのある画面の移り
    expect(isSettingsPaneChange('wide', ROOT, GLO, ['/settings'], ['/settings', '/glossary'])).toBe(
      false,
    );
    expect(
      isSettingsPaneChange(
        'wide',
        { name: 'plan' },
        ACC,
        ['/', '/plan'],
        ['/', '/plan', '/settings/accounts'],
      ),
    ).toBe(false);
    expect(
      isSettingsPaneChange(
        'landscape',
        ROOT,
        ACC,
        ['/settings'],
        ['/settings', '/settings/accounts'],
      ),
    ).toBe(false);
    expect(
      isSettingsPaneChange('wide', ROOT, ACC, undefined, ['/settings', '/settings/accounts']),
    ).toBe(false);
  });
});

describe('当時のチャートの全画面の間は 1 列 ⇄ 分割を替えない（#447）', () => {
  const at = (form: 'compact' | 'landscape' | 'wide', open: boolean) => ({
    form,
    open,
    href: '/trades/t1',
  });
  it('開いている間は開いたときの形。ほかの画面では今の形', () => {
    expect(splitFormOf('landscape', at('compact', true), '/trades/t1')).toBe('compact');
    expect(splitFormOf('compact', at('landscape', true), '/trades/t1')).toBe('landscape');
    expect(splitFormOf('landscape', at('compact', true), '/trades/t2')).toBe('landscape');
    expect(splitFormOf('wide', null, '/trades/t1')).toBe('wide');
  });
  it('閉じた後: 1 列で開いたなら離れるまで 1 列のまま・分割で開いたなら今の形', () => {
    expect(splitFormOf('landscape', at('compact', false), '/trades/t1')).toBe('compact');
    expect(splitFormOf('compact', at('landscape', false), '/trades/t1')).toBe('compact');
    expect(splitFormOf('landscape', at('compact', false), '/trades')).toBe('landscape');
  });
});
