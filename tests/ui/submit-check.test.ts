// 押せる ［記録する］・［保存］ の「押した後」の純関数（#290・設計書 C85）。例の番号は Issue の「ルールと例」の表。値はすべて架空
import { describe, expect, it } from 'vitest';
import {
  applyDraft,
  type Draft,
  EMPTY_DRAFT,
  FIELD_LABEL,
  MISSING_LABEL,
  readDraft,
} from '../../ui/src/lib/record-form';
import { gateReading } from '../../ui/src/lib/statement-fill';
import {
  BAND_EM,
  bandName,
  bandText,
  firstFix,
  legFixOf,
  placeOf,
  pressOf,
  problemsOf,
  REQUIRED_MSG,
  shownErrors,
  textEm,
} from '../../ui/src/lib/submit-check';
import { draft, E1, NO_CAPITAL } from './helpers/record-drafts';

/** 例 1: 明細を読み取った後。取引の欄はそろい、LC・2 つのタップが空 */
const EX1: Draft = draft({ side: 'L', entryPrice: '100.00', exitPrice: '99.20' });
/** 例 2: 決済に誤り（ほかはそろう） */
const EX2: Draft = applyDraft(E1, { type: 'set', field: 'exitPrice', value: 'abc' });
/** 例 3: 例 1 の後に LC に 99 を入れた */
const EX3: Draft = applyDraft(EX1, { type: 'set', field: 'lc', value: '99' });

const fix = (d: Draft) => firstFix(readDraft(d, NO_CAPITAL));

describe('最初に直す欄（R3・AC-4）', () => {
  it('例 1: 取引の欄がそろっていれば画面の上の LC（シートを開かない）', () => {
    expect(fix(EX1)).toEqual({ field: 'lc', place: 'page', elementId: 'record-lc' });
  });

  it('例 2: 決済の誤り → 取引の欄のシート（段 1）の決済の欄', () => {
    expect(fix(EX2)).toEqual({ field: 'exitPrice', place: 'main', elementId: 'record-exit' });
  });

  it('例 4: 何も無い → シートの銘柄の欄。前の取引の銘柄・数量が入っていれば L / S の radiogroup', () => {
    expect(fix(EMPTY_DRAFT)).toEqual({
      field: 'instrumentName',
      place: 'main',
      elementId: 'record-instrument',
    });
    expect(fix(draft({}))).toEqual({ field: 'side', place: 'main', elementId: 'record-side' });
  });

  it('例 7（編集の画面と同じ規則）: イン を空にした → シートのインの欄', () => {
    const d = applyDraft(E1, { type: 'set', field: 'entryPrice', value: '' });
    expect(fix(d)).toEqual({ field: 'entryPrice', place: 'main', elementId: 'record-entry' });
  });

  it('LC はあるがタップが空 → LC を動かしたか、次に時間足を変えたか（画面の上の並び）', () => {
    expect(fix(EX3)).toEqual({ field: 'lcMove', place: 'page', elementId: 'record-lc-move' });
    const onlyTf = applyDraft(EX3, { type: 'set', field: 'lcMove', value: 'none' });
    expect(fix(onlyTf)).toEqual({
      field: 'timeframeChange',
      place: 'page',
      elementId: 'record-timeframe-change',
    });
  });

  it('シートの中の誤り（ほかの欄の手数料）は LC の未入力より先（画面の並び = 取引の欄のシートが上）', () => {
    const d = applyDraft(EX1, { type: 'set', field: 'feeYen', value: 'x' });
    expect(fix(d)).toEqual({ field: 'feeYen', place: 'more', elementId: 'record-fee' });
  });

  it('押したときの分かれ目（pressOf）: そろえば save、例 5（R6）の読み取り中は ignore、足りなければ fix と最初の欄', () => {
    const r = readDraft(EX1, NO_CAPITAL);
    expect(pressOf(readDraft(E1, NO_CAPITAL), { editing: true, reading: false })).toEqual({
      kind: 'save',
    });
    expect(pressOf(r, { editing: true, reading: true })).toEqual({ kind: 'ignore' });
    expect(pressOf(r, { editing: true, reading: false })).toEqual({
      kind: 'fix',
      target: { field: 'lc', place: 'page', elementId: 'record-lc' },
    });
    // 入力中でない（保存中・保存の後）は controller に任せる（controller が送らない）
    expect(pressOf(r, { editing: false, reading: false })).toEqual({ kind: 'save' });
    // 知らせだけで止まっている（直す欄が無い）: 印は立てるが移す先は無い
    const notice = { ...readDraft(E1, NO_CAPITAL), canSave: false, notice: 'チャートの準備中' };
    expect(pressOf(notice, { editing: true, reading: false })).toEqual({
      kind: 'fix',
      target: null,
    });
  });

  it('足の一覧の 1 行が指す先（legFixOf）: 足 2 の未入力 → 1、足が無い → add、足の問題が無い → null', () => {
    const base = readDraft(EX1, NO_CAPITAL);
    expect(legFixOf({ ...base, missing: ['足 2'] })).toBe(1);
    expect(legFixOf({ ...base, missing: ['足'] })).toBe('add');
    expect(legFixOf(base)).toBeNull();
  });

  it('そろっていれば null（知らせだけで止まっているときも直す欄は無い）', () => {
    expect(fix(E1)).toBeNull();
    const r = { ...readDraft(E1, NO_CAPITAL), canSave: false, notice: 'チャートを準備しています' };
    expect(firstFix(r)).toBeNull();
  });

  it('タイムゾーンが未確認 → タイムゾーンのシート（取引の欄の後、LC の前）', () => {
    const r = gateReading(readDraft(EX1, NO_CAPITAL), {
      reading: false,
      marks: { exitTime: 'tz' },
    });
    expect(firstFix(r)).toEqual({ field: 'tz', place: 'tz', elementId: '' });
  });

  it('足: 足が無い → ［＋ 足］、足 2 が未入力 → 足の一覧の 2 行目（シートの段 1）', () => {
    const base = readDraft(EX1, NO_CAPITAL);
    const none = { ...base, missing: ['足'] };
    expect(firstFix(none)).toEqual({
      field: 'legs',
      place: 'main',
      elementId: 'record-legs-add',
    });
    const second = { ...base, missing: ['足 2'] };
    expect(firstFix(second)?.elementId).toBe('record-legs-1');
  });

  it('#281 例 8・9・10: 編集の画面（足は画面の足のカード）では足の問題の置き場は legs。取引の欄の後・ほかの欄と LC の前', () => {
    const opts = { legsOnPage: true } as const;
    const base = readDraft(EX1, NO_CAPITAL);
    // 例 8: 足 2 が未入力 → 画面の足の 2 行目（シートを開かない）
    expect(firstFix({ ...base, missing: ['足 2'] }, opts)).toEqual({
      field: 'legs',
      place: 'legs',
      elementId: 'record-legs-1',
    });
    // 例 9: 足が無い → 画面の ［＋ 足］
    expect(firstFix({ ...base, missing: ['足'] }, opts)?.elementId).toBe('record-legs-add');
    expect(legFixOf({ ...base, missing: ['足'] }, opts)).toBe('add');
    // 足は LC より先（画面の並び: ポジション → 足 → 計画）
    expect(firstFix({ ...base, missing: [MISSING_LABEL.lc, '足 2'] }, opts)?.field).toBe('legs');
    // 足はほかの欄（取引の欄のシートの次の段）より先
    const more = { ...base, errors: { pnlYen: '数で入力してください' }, missing: ['足 2'] };
    expect(firstFix(more, opts)?.place).toBe('legs');
    // 例 10: 取引の欄のシートの欄が足りなければ、そちらが先（シートの銘柄）
    const both = { ...base, missing: [MISSING_LABEL.instrumentName, '足 2'] };
    expect(firstFix(both, opts)).toEqual({
      field: 'instrumentName',
      place: 'main',
      elementId: 'record-instrument',
    });
    expect(placeOf('legs', opts)).toBe('legs');
    // 押したときの分かれ目も同じ移り先
    expect(
      pressOf({ ...base, missing: ['足 2'] }, { ...opts, editing: true, reading: false }),
    ).toEqual({
      kind: 'fix',
      target: { field: 'legs', place: 'legs', elementId: 'record-legs-1' },
    });
    // 記録する画面（省く）は今どおり取引の欄のシートの中
    expect(placeOf('legs')).toBe('main');
  });

  it('LC での損失の見込みは、LC の枠に上げたとき（売りの裸）だけ画面の上、ほかはほかの欄', () => {
    expect(placeOf('lcLossPlan', { lossPlanUp: true })).toBe('page');
    expect(placeOf('lcLossPlan')).toBe('more');
    // 直す欄でない欄（入力元・注文の種類）は置き場なし
    expect(placeOf('source')).toBeNull();
  });

  it('同じ欄の誤りと未入力は 1 回（誤り）。並びは画面の順', () => {
    const r = readDraft(EX2, NO_CAPITAL);
    const ps = problemsOf({ ...r, missing: [...r.missing, MISSING_LABEL.exitPrice] });
    expect(ps.filter((p) => p.field === 'exitPrice')).toEqual([
      { field: 'exitPrice', kind: 'error' },
    ]);
  });
});

describe('押した後の欄の誤りの文（R4・AC-5・AC-6）', () => {
  it('例 6: 押す前は readDraft の誤りのまま（足りない欄は赤くしない）', () => {
    const r = readDraft(EX1, NO_CAPITAL);
    expect(shownErrors(r, false)).toBe(r.errors);
    expect(shownErrors(r, false).lc).toBeUndefined();
  });

  it('例 1: 押した後は LC・2 つのタップに 1 行（LC は 2 通りの入れ方、選ぶ欄は「選んでください」）', () => {
    const e = shownErrors(readDraft(EX1, NO_CAPITAL), true);
    expect(e.lc).toBe(REQUIRED_MSG.lc);
    expect(e.lcMove).toBe(REQUIRED_MSG.choose);
    expect(e.timeframeChange).toBe(REQUIRED_MSG.choose);
    expect(e.exitPrice).toBeUndefined();
  });

  it('例 3: 直した LC から赤が消え、タップの 2 つは残る', () => {
    const e = shownErrors(readDraft(EX3, NO_CAPITAL), true);
    expect(e.lc).toBeUndefined();
    expect(e.lcMove).toBe(REQUIRED_MSG.choose);
    expect(e.timeframeChange).toBe(REQUIRED_MSG.choose);
  });

  it('誤りの文は今の文のまま（未入力の文で上書きしない）・数の欄の未入力は「入力してください」', () => {
    const r = readDraft(
      applyDraft(EX2, { type: 'set', field: 'entryPrice', value: '' }),
      NO_CAPITAL,
    );
    const e = shownErrors(r, true);
    expect(e.exitPrice).toBe(r.errors.exitPrice);
    expect(e.entryPrice).toBe(REQUIRED_MSG.input);
  });

  it('オプションの形の LC は「最大損失まで」も言う。足の未入力は足の一覧の 1 行', () => {
    const r = { ...readDraft(EX1, NO_CAPITAL), missing: ['足 2', MISSING_LABEL.lc] };
    const e = shownErrors(r, true, { option: true });
    expect(e.lc).toBe(REQUIRED_MSG.lcOption);
    expect(e.legs).toBe('足 2 に入力していない欄があります');
    expect(shownErrors({ ...r, missing: ['足'] }, true).legs).toBe(REQUIRED_MSG.legs);
  });

  it('タイムゾーンの確認は欄に赤を出さない（要約の行の印のまま）', () => {
    const r = gateReading(readDraft(E1, NO_CAPITAL), { reading: false, marks: { exitTime: 'tz' } });
    expect(shownErrors(r, true)).toEqual(r.errors);
  });
});

describe('下の帯の文（R5・AC-7）', () => {
  it('例 1: 「未入力: LC・LC を動かしたか ほか 1」（括弧の添えは外す）', () => {
    expect(bandText([], readDraft(EX1, NO_CAPITAL).missing)).toBe(
      '未入力: LC・LC を動かしたか ほか 1',
    );
  });

  it('例 2: 「誤り: 決済」', () => {
    const r = readDraft(EX2, NO_CAPITAL);
    expect(bandText([FIELD_LABEL.exitPrice], r.missing)).toBe('誤り: 決済');
  });

  it('例 3: 「未入力: LC を動かしたか ほか 1」、1 つだけなら「ほか」なし', () => {
    expect(bandText([], readDraft(EX3, NO_CAPITAL).missing)).toBe('未入力: LC を動かしたか ほか 1');
    expect(bandText([], [MISSING_LABEL.timeframeChange])).toBe('未入力: 時間足を変えたか');
  });

  it('例 4: 何も無い → 先頭の名前 +「ほか N」', () => {
    expect(bandText([], readDraft(EMPTY_DRAFT, NO_CAPITAL).missing)).toBe(
      '未入力: 銘柄・L / S・イン・決済 ほか 5',
    );
  });

  it('誤り → 未入力の順で、同じ名前は 1 回。どちらも無ければ空', () => {
    expect(bandText(['イン'], ['イン', 'LC（価格か「なし」）'])).toBe('誤り: イン · 未入力: LC');
    expect(bandText([], [])).toBe('');
  });

  it('性質: 帯の文は見積もりの幅に入る（1 つしか入らない長い名前だけ例外）。名前が 1 つ以上は出る', () => {
    const labels = [
      ...Object.values(MISSING_LABEL),
      'エントリー時の原資産',
      '決済時の原資産',
      'イン（原資産）',
      '決済（原資産）',
      '足 1',
      '足 10',
      '乗数',
      '決済の時刻（タイムゾーンの確認）',
    ];
    let seed = 7;
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed / 2 ** 31;
    };
    for (let n = 0; n < 300; n++) {
      const pick = labels.filter(() => rnd() < 0.4);
      const errs = Object.values(FIELD_LABEL).filter(() => rnd() < 0.1);
      const t = bandText(errs, pick);
      if (pick.length + errs.length === 0) {
        expect(t).toBe('');
        continue;
      }
      expect(t).toMatch(/^(誤り|未入力): /);
      const shown = t.replace(/ ほか \d+$/, '');
      const one = !shown.includes('・') && !shown.includes(' · ');
      if (!one) expect(textEm(t)).toBeLessThanOrEqual(BAND_EM);
    }
  });

  it('帯の名前は括弧の添えを外す', () => {
    expect(bandName('LC（原資産・「なし」・「最大損失まで」）')).toBe('LC');
    expect(bandName('時間足を変えたか')).toBe('時間足を変えたか');
  });
});

describe('#377 答えの画面の原資産の 2 欄（pricesOnPage・C108）', () => {
  it('L / S・建てたとき / 決済したときの原資産は画面（page）。ほかの取引の欄は今のまま', () => {
    const o = { splitMore: true, pricesOnPage: true };
    for (const f of ['side', 'entryPrice', 'exitPrice'] as const)
      expect(placeOf(f, o), f).toBe('page');
    expect(placeOf('instrumentName', o)).toBe('main');
    expect(placeOf('exitTime', o)).toBe('main');
    expect(placeOf('lc', o)).toBe('page');
    // 省けば今のまま（取引の欄のシート）
    for (const f of ['side', 'entryPrice', 'exitPrice'] as const)
      expect(placeOf(f), f).toBe('main');
  });
});

describe('#282 編集の画面の置き場（splitMore。「ほかの欄」の段が無い。AC-6）', () => {
  const EDIT = { legsOnPage: true, splitMore: true } as const;
  it('損益・手数料は取引のシート、LC の根拠・決済の理由・損失の見込みは画面', () => {
    expect(placeOf('pnlYen', EDIT)).toBe('main');
    expect(placeOf('feeYen', EDIT)).toBe('main');
    expect(placeOf('lcBasis', EDIT)).toBe('page');
    expect(placeOf('exitReason', EDIT)).toBe('page');
    expect(placeOf('lcLossPlan', EDIT)).toBe('page');
    expect(placeOf('lcLossPlan', { ...EDIT, lossPlanUp: true })).toBe('page');
    // 記録する画面は今のまま
    expect(placeOf('feeYen')).toBe('more');
    expect(placeOf('lcLossPlan')).toBe('more');
  });
  it('例 5: 手数料の誤り → 取引のシートの手数料', () => {
    const d = applyDraft(E1, { type: 'set', field: 'feeYen', value: 'abc' });
    expect(firstFix(readDraft(d, NO_CAPITAL), EDIT)).toEqual({
      field: 'feeYen',
      place: 'main',
      elementId: 'record-fee',
    });
  });
  it('例 6: LC が空で手数料に誤り → 手数料が先（取引のシート）', () => {
    const d = applyDraft(applyDraft(E1, { type: 'set', field: 'lc', value: '' }), {
      type: 'set',
      field: 'feeYen',
      value: 'abc',
    });
    const r = readDraft(d, NO_CAPITAL);
    expect(problemsOf(r, EDIT).map((p) => p.field)).toEqual(['feeYen', 'lc']);
  });
  it('取引のシートの中では決済の時刻の後に損益・手数料（決済の時刻の誤りが先）', () => {
    const d = applyDraft(applyDraft(E1, { type: 'set', field: 'exitTime', value: '' }), {
      type: 'set',
      field: 'pnlYen',
      value: 'x',
    });
    expect(problemsOf(readDraft(d, NO_CAPITAL), EDIT).map((p) => p.field)).toEqual([
      'exitTime',
      'pnlYen',
    ]);
  });
});
