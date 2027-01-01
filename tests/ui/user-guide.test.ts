// 利用者向けの使い方の文書（docs/user-guide/。Issue #304）の検査。
// (1) 会話で AI が読む用語集の写し docs/user-guide/glossary.json が、画面の用語集（ui/src/lib/glossary.ts）と同じ
//     （ずれたら `UPDATE_FIXTURES=1 npx vitest run tests/ui/user-guide.test.ts` で書き直す。API は写しだけを読む）
// (2) 使い方・判定の決まりに、画面ごと・判定の決まりの節がそろっている
// (3) 文書に ui-guidelines 8 章の「使わない言葉」が 0 件（8.4 の変えない言葉を除く）
// (4) 会話のシートの質問の例（chatPresets）ごとに、答えの根拠になる節が文書にある（自分の取引を聞く例は答える道具がある。#305）

import { describe, expect, it } from 'vitest';
import uiGuide from '../../docs/ui-guidelines.md?raw';
import guideMd from '../../docs/user-guide/guide.md?raw';
import rulesMd from '../../docs/user-guide/rules.md?raw';
import { ZOOM_TEXT } from '../../ui/src/components/BarsChart';
import { FRAME_LABEL } from '../../ui/src/lib/bars-frames';
import { BARS_REQUEST_TEXT } from '../../ui/src/lib/bars-request';
import { type ChatScreen, chatPresets } from '../../ui/src/lib/chat';
import { SUGGEST_TOOL } from '../../ui/src/lib/chat-fill';
import { isToolName } from '../../ui/src/lib/chat-tools';
import { DETAIL_CHARTS_ADD } from '../../ui/src/lib/detail-view';
import { GLOSSARY, GLOSSARY_GROUPS } from '../../ui/src/lib/glossary';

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
const GLOSSARY_JSON = new URL('../../docs/user-guide/glossary.json', import.meta.url);

/** AI に渡す用語集の写し（判定の記号・設計書の節の番号は渡さない。説明の文の [[id]] はそのまま） */
function glossaryDocument() {
  return {
    version: 1,
    groups: GLOSSARY_GROUPS.map((g) => ({ id: g.id, name: g.name })),
    terms: GLOSSARY.map((t) => ({
      id: t.id,
      term: t.term,
      label: t.label,
      group: t.group,
      summary: t.summary,
      body: [...t.body],
      ...(t.items ? { items: t.items.map((i) => ({ name: i.name, text: i.text })) } : {}),
      ...(t.example ? { example: t.example } : {}),
    })),
  };
}

/** Markdown の番号つきの見出し → 番号と見出し（コードブロックの外。番号の段の数が見出しの段と合うもの） */
function sections(md: string): Map<string, string> {
  const out = new Map<string, string>();
  let fence = false;
  for (const line of md.split('\n')) {
    if (/^ {0,3}(```|~~~)/.test(line)) {
      fence = !fence;
      continue;
    }
    if (fence) continue;
    const m = /^(#{2,4}) +([0-9]{1,2}(?:\.[0-9]{1,2}){0,2})\.? +(.+?) *$/.exec(line);
    if (m && (m[2] ?? '').split('.').length === (m[1] ?? '').length - 1)
      out.set(m[2] ?? '', m[3] ?? '');
  }
  return out;
}

const GUIDE = sections(guideMd);
const RULES = sections(rulesMd);

describe('用語集の写し（AC-2）', () => {
  it('docs/user-guide/glossary.json は画面の用語集と同じ（ずれたら UPDATE_FIXTURES=1 で書き直す）', () => {
    const built = glossaryDocument();
    const json = `${JSON.stringify(built, null, 2)}\n`;
    if (node.env.UPDATE_FIXTURES === '1') fs.writeFileSync(GLOSSARY_JSON, json);
    expect(JSON.parse(fs.readFileSync(GLOSSARY_JSON, 'utf8'))).toEqual(built);
    expect(built.terms).toHaveLength(GLOSSARY.length);
  });
});

describe('使い方・判定の決まりの節（AC-1）', () => {
  const titles = (m: Map<string, string>) => [...m.values()].join('\n');
  it.each([
    'はじめに',
    'ホーム',
    '記録する',
    '1 段目「スクショを入れる」',
    '2 段目「振り返る」',
    '決済明細の読み取り',
    'チャート',
    'まとめて選ぶ',
    'オプションのポジション',
    '取引の一覧',
    '取引の詳細',
    '取引を編集',
    '両建て',
    '振り返り',
    '設定',
    '用語集',
    'AI に聞く',
  ])('使い方に「%s」の節がある', (t) => {
    expect(titles(GUIDE)).toContain(t);
  });
  it.each(['負けの判定', '勝ちの判定', 'R と 1R', '振り返りの指標'])(
    '判定の決まりに「%s」の節がある',
    (t) => {
      expect(titles(RULES)).toContain(t);
    },
  );
  it('節の番号は重ならず、子の番号は親の番号で始まる', () => {
    for (const m of [GUIDE, RULES]) {
      for (const id of m.keys()) {
        const parent = id.split('.').slice(0, -1).join('.');
        if (parent) expect(m.has(parent)).toBe(true);
      }
    }
  });
  it('判定の名前はバッジと同じ言葉で書く', () => {
    for (const g of ['いい損失', '悪い損失', '極悪な損失', '計画どおりの勝ち', '危ない勝ち'])
      expect(rulesMd).toContain(g);
  });
});

/** 番号の節の本文（見出しの行から次の同じ段以上の見出しの前まで） */
function sectionBody(md: string, id: string): string {
  const lines = md.split('\n');
  const depth = id.split('.').length + 1;
  const head = new RegExp(`^#{${depth}} +${id.replaceAll('.', '\\.')} `);
  const start = lines.findIndex((l) => head.test(l));
  if (start < 0) return '';
  const end = lines.findIndex((l, i) => i > start && new RegExp(`^#{2,${depth}} `).test(l));
  return lines.slice(start, end < 0 ? undefined : end).join('\n');
}

describe('振り返り待ち（#369 の AC-11・設計書 C105）', () => {
  it('判定の決まりの 1.3 に、判定・集計に入らないことと判定なしとの違い', () => {
    expect(RULES.get('1.3')).toBe('振り返り待ち');
    const body = sectionBody(rulesMd, '1.3');
    for (const w of ['判定・R・リスク（%）を出さず', '集計', '判定なし', '答えると判定が表示され'])
      expect(body).toContain(w);
  });
  it.each(['4.1', '5.1', '8.1'])('使い方の %s に振り返り待ちの見え方', (id) => {
    expect(sectionBody(guideMd, id)).toContain('振り返り待ち');
  });
  it.each([
    ['rules', '1.3'],
    ['guide', '4.1'],
    ['guide', '5.1'],
    ['guide', '8.1'],
  ] as const)('%s の %s は 1 回の読みの上限（6 KiB）に収まる', (file, id) => {
    const body = sectionBody(file === 'rules' ? rulesMd : guideMd, id);
    expect(body.length).toBeGreaterThan(0);
    expect(new TextEncoder().encode(body).length).toBeLessThanOrEqual(6 * 1024);
  });
});

describe('#417 R6 使い方 5.1（「スクショなし」の行の操作）', () => {
  it('5.1 に「スクショなし」と画面と同じ ［＋ スクショ］', () => {
    const body = sectionBody(guideMd, '5.1');
    expect(body).toContain('「スクショなし」');
    expect(body).toContain(`［＋ ${DETAIL_CHARTS_ADD.text}］`);
  });
});

describe('#404 使い方 5.1・5.5（当時の足の依頼。AC-9 の補助）', () => {
  const T = BARS_REQUEST_TEXT;
  it.each(['5.1', '5.5'])('%s に依頼のボタンが画面と同じ名前であり・6 KiB 以内', (id) => {
    const body = sectionBody(guideMd, id);
    for (const w of [T.request, T.retry]) expect(body).toContain(`［${w}］`);
    expect(new TextEncoder().encode(body).length).toBeLessThanOrEqual(6 * 1024);
  });
  it('5.1 に、アプリでは作れない取引の文と ［スクショを入れる］・時刻の無い取引の文と ［時刻を入れる］。待てばできるとは書かない（#441）', () => {
    const body = sectionBody(guideMd, '5.1');
    const words = [
      T.cannot,
      `［${T.shot}］`,
      T.noTime,
      `［${T.enterTime}］`,
      'その場で作ります',
      'もう一度押すまで作りません',
    ];
    for (const w of words) expect(body).toContain(w);
    expect(guideMd).not.toContain('作成待ち');
  });
});

describe('#441 使い方 5.6（時間足と時間の範囲）', () => {
  it('画面と同じ 5 つの時間足・範囲の操作の名前があり、6 KiB 以内', () => {
    expect(GUIDE.get('5.6')).toBe('当時のチャートの時間足と時間の範囲');
    const body = sectionBody(guideMd, '5.6');
    for (const l of Object.values(FRAME_LABEL)) expect(body).toContain(`「${l}」`);
    for (const w of [ZOOM_TEXT.open, ZOOM_TEXT.reset, 'イン・決済']) expect(body).toContain(w);
    expect(new TextEncoder().encode(body).length).toBeLessThanOrEqual(6 * 1024);
  });
});

describe('#378 使い方 5.5（エントリーが 2 つ以上の振り返り待ち）', () => {
  it('「まだ答えを入れられません」が無く、LC を 1 つ入れるとすべてのエントリーに当たる 1 文がある・6 KiB 以内', () => {
    expect(GUIDE.get('5.5')).toBe('振り返り待ちに答えを入れる');
    const body = sectionBody(guideMd, '5.5');
    expect(body).not.toContain('まだ答えを入れられません');
    expect(body).toContain('LC は 1 つだけ入れ、すべてのエントリーに当たります');
    // 「どれか 1 つ」と読めないように、すべてのエントリーと向きを書く（レビュー 1）
    expect(body).toContain(
      'LC は、すべてのエントリーのインより不利な側（ロングは下・ショートは上）に入れます',
    );
    expect(body).not.toContain('どれかのエントリーのインより不利な側');
    expect(new TextEncoder().encode(body).length).toBeLessThanOrEqual(6 * 1024);
  });
});

describe('#392 使い方 3.17（約定の履歴の CSV から取り込む）と README（AC-15）', () => {
  it('3.17 に「CSV」があり「スクショ」「AI の提供元」が無い・6 KiB 以内', () => {
    expect(GUIDE.get('3.17')).toBe('約定の履歴から取り込む');
    const body = sectionBody(guideMd, '3.17');
    expect(body).toContain('CSV');
    expect(body).not.toMatch(/スクショ|AI の提供元|Anthropic/);
    expect(new TextEncoder().encode(body).length).toBeLessThanOrEqual(6 * 1024);
  });
  it('3.18（約定の履歴のオプション。#392 の PR-2）に建玉の当て方・満期・足の一覧の操作があり「スクショ」が無い・6 KiB 以内', () => {
    expect(GUIDE.get('3.18')).toBe('約定の履歴のオプション');
    const body = sectionBody(guideMd, '3.18');
    for (const w of [
      '新規建日・新規建単価',
      '満期で消滅',
      '［分ける］',
      '［次のポジションをここに入れる］',
    ])
      expect(body).toContain(w);
    expect(body).not.toMatch(/スクショ|AI の提供元|Anthropic|まだ取り込めません/);
    expect(new TextEncoder().encode(body).length).toBeLessThanOrEqual(6 * 1024);
    expect(sectionBody(guideMd, '3.17')).not.toContain('まだ取り込めません');
  });
  it('3.19（決済済み取引の PDF。#391）に 1 行 = 1 取引・GMT・取引番号・パスワードの扱い・読めなかった理由 3 つがある・6 KiB 以内', () => {
    expect(GUIDE.get('3.19')).toBe('決済済み取引の PDF');
    const body = sectionBody(guideMd, '3.19');
    for (const w of [
      '1 件の取引',
      'GMT',
      '取引番号が同じ行は 1 件',
      '差損益を読めなかった取引',
      'PDF のパスワード',
      '保存も送信もしません',
      '決済済み取引の PDF として読めません',
      'パスワードが違います',
      'パスワードを入れていない PDF',
    ])
      expect(body).toContain(w);
    expect(body).not.toMatch(/スクショ|AI の提供元|Anthropic/);
    expect(new TextEncoder().encode(body).length).toBeLessThanOrEqual(6 * 1024);
  });
  it('README の一括取り込みの 1 行も CSV（#391 から PDF も）', () => {
    const readme = fs.readFileSync(new URL('../../README.md', import.meta.url), 'utf8');
    const line = readme.split('\n').find((l) => l.includes('溜めた取引をまとめて')) ?? '';
    expect(line).toContain('CSV');
    expect(line).not.toContain('スクショ');
    expect(line).toContain('PDF');
  });
});

// ── 使わない言葉（wording.test.ts と同じ表の読み方） ──

function tableRows(heading: string): string[][] {
  const start = uiGuide.indexOf(`\n### ${heading}\n`);
  if (start < 0) return [];
  const rest = uiGuide.slice(start + 1);
  const end = rest.search(/\n#{2,3} /);
  const body = end < 0 ? rest : rest.slice(0, end);
  return body
    .split('\n')
    .filter((l) => l.startsWith('|'))
    .map((l) =>
      l
        .slice(1, l.endsWith('|') ? -1 : undefined)
        .split('|')
        .map((c) => c.trim()),
    )
    .slice(2);
}
const codes = (cell: string | undefined): string[] =>
  [...(cell ?? '').matchAll(/`([^`]+)`/g)].map((m) => m[1] ?? '');

describe('文書の言葉（AC-1）', () => {
  const banned = [
    ...tableRows('8.1 操作の言葉').flatMap((r) => codes(r[1])),
    ...tableRows('8.2 相場の用語').flatMap((r) => codes(r[2])),
  ];
  // 8.4 の変えない言葉（心理のタグの名前・決済の理由の選択肢・両建て など）は、語ごと除いてから探す
  const keep = tableRows('8.4 変えない言葉').flatMap((r) => codes(r[0]));
  it('使わない言葉の表を読めている', () => {
    expect(banned.length).toBeGreaterThan(40);
    expect(keep).toContain('両建て');
  });
  it.each([
    ['guide.md', guideMd],
    ['rules.md', rulesMd],
  ])('%s に使わない言葉が無い', (_name, md) => {
    const text = keep.reduce((acc, k) => acc.replaceAll(k, '\u0000'), md);
    const hits = text
      .split('\n')
      .flatMap((line, i) => banned.filter((w) => line.includes(w)).map((w) => `${i + 1}: ${w}`));
    expect(hits).toEqual([]);
  });
});

// ── 質問の例の根拠（AC-9） ──

/**
 * 質問の例 → 答えの根拠の節（guide:番号 / rules:番号 / glossary:ID）。自分の取引を聞く例（#305）は答える読むだけの道具
 * （tool:名前。送る前に計算する結果を含む）
 */
const PRESET_SOURCES: Readonly<Record<string, readonly string[]>> = {
  最近の取引の振り返りをしてください: ['tool:review_period', 'tool:find_trades'],
  最近の崩れの取引を挙げてください: ['tool:find_trades'],
  この取引の判定の理由を教えてください: ['tool:trade_detail'],
  この取引で計画から外れた所はどこですか: ['tool:trade_detail'],
  この期間の振り返りをしてください: ['tool:review_period'],
  'いちばん多い崩れ方と、その取引を教えてください': ['tool:review_period', 'tool:find_trades'],
  このアプリの使い方を教えてください: ['guide:1.1', 'guide:1.2'],
  計画どおりの勝ちと危ない勝ちの違いは何ですか: ['rules:4.1'],
  'R とは何ですか': ['glossary:r', 'rules:2.2'],
  記録するときのスクショの入れ方を教えてください: ['guide:3.2', 'guide:3.7'],
  'エントリーした後に決めた LC はどう入力しますか': ['guide:3.9', 'glossary:lcDecided'],
  '「LC を動かしたか」はどう答えればよいですか': ['guide:3.10', 'glossary:lcMove'],
  編集の画面で直せる欄を教えてください: ['guide:6.1'],
  '「今の値と比べる」とは何ですか': ['guide:6.2'],
  '「LC を入る前に決めていたか」とは何ですか': ['glossary:lcDecided'],
  // 入力を手伝う例（#306）: 記録する・編集の画面の下書きと入力の案の道具
  未入力の欄を埋めるのを手伝ってください: ['tool:suggest_fields', 'guide:11.4'],
  手数料の内訳はどう入れますか: ['guide:3.11'],
  一覧の判定の印の意味を教えてください: ['guide:4.1', 'rules:1.1'],
  危ない勝ちとは何ですか: ['rules:4.1', 'glossary:judgment'],
  'R が「—」になるのはなぜですか': ['guide:4.1', 'rules:1.2'],
  この画面の見方を教えてください: ['guide:5.1', 'guide:7.2'],
  悪い損失になるのはどんなときですか: ['rules:3.2'],
  'LC の物差しの見方を教えてください': ['glossary:ruler'],
  振り返りの画面の見方を教えてください: ['guide:8.1'],
  'PF と期待値から見て、いまの取引はどうですか': ['tool:review_period', 'rules:7.4'],
  数量の取り方は許容リスクに収まっていますか: ['tool:review_period', 'rules:7.4'],
  '入った時刻や曜日、保有時間で成績に差はありますか': ['tool:review_breakdown'],
  規律コストとは何ですか: ['rules:7.2', 'glossary:disciplineCost'],
  計画どおり率とは何ですか: ['rules:7.1', 'glossary:planRate'],
  許容リスクとは何ですか: ['glossary:riskTolerance', 'guide:9.1'],
  // 入る前の計算（#6）
  適正の数量はどう計算していますか: ['guide:2.2', 'rules:2.3'],
  過剰リスクとは何ですか: ['rules:3.2', 'glossary:risk'],
  口座と資金の設定の仕方を教えてください: ['guide:9.1'],
  'AI チャットの上限を教えてください': ['guide:11.2', 'guide:9.4'],
  'LC と TP の違いは何ですか': ['glossary:lc', 'glossary:tp'],
  '「時間足を変えたか」とは何ですか': ['glossary:timeframeChange'],
  '窓・滑りとは何ですか': ['glossary:gapSlip', 'rules:3.4'],
};

const SCREENS: readonly ChatScreen[] = [
  'home',
  'record',
  'plan',
  'trades',
  'review',
  'reviewTable',
  'reviewTrades',
  'reviewNotes',
  'trade',
  'tradeEdit',
  'tradeFields',
  'tradeComment',
  'tradeGroup',
  'settings',
  'settingsAccounts',
  'settingsInstruments',
  'settingsAiUsage',
  'settingsEmotions',
  'settingsChart',
  'settingsExport',
  'glossary',
];

describe('質問の例の根拠（AC-9）', () => {
  const exists = (ref: string): boolean => {
    const [file, id = ''] = ref.split(':');
    if (file === 'tool') return isToolName(id) || id === SUGGEST_TOOL;
    if (file === 'guide') return GUIDE.has(id);
    if (file === 'rules') return RULES.has(id);
    return GLOSSARY.some((g) => g.id === id);
  };
  it.each(SCREENS)('%s の質問の例はどれも根拠の節を持つ', (screen) => {
    for (const q of chatPresets(screen)) {
      const refs = PRESET_SOURCES[q];
      expect(refs, q).toBeDefined();
      for (const r of refs ?? []) expect(exists(r), `${q} → ${r}`).toBe(true);
    }
  });
});
