// AI の答えの文の組み立て（Issue #303 の AC-9・例 #11）。値はすべて架空

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { OPEN_SCREENS, openScreensOf } from '../../ui/src/lib/chat-open';
import { chatBlocks, chatPlainText, inlineOf } from '../../ui/src/lib/chat-text';
import { parseRoute } from '../../ui/src/lib/routes';

describe('chatBlocks', () => {
  it('例 #11: 強調・HTML のタグの文字・箇条書き・用語集のリンク', () => {
    const text = '**注意** <img src=x onerror=alert(1)>\n\n- 一つ目\n- [[lc]] を見る';
    expect(chatBlocks(text)).toEqual([
      {
        kind: 'p',
        lines: [
          [
            { kind: 'text', text: '注意', bold: true },
            { kind: 'text', text: ' <img src=x onerror=alert(1)>', bold: false },
          ],
        ],
      },
      {
        kind: 'ul',
        items: [
          [{ kind: 'text', text: '一つ目', bold: false }],
          [
            { kind: 'link', id: 'lc', text: 'LC', bold: false },
            { kind: 'text', text: ' を見る', bold: false },
          ],
        ],
      },
    ]);
  });

  it('番号の箇条書き・見出しは強調の 1 行・段落の中の改行・種類の替わる箇条書き', () => {
    expect(chatBlocks('## 手順\n1. 開く\n2. 押す\n- 別\n終わり\n続き')).toEqual([
      { kind: 'p', lines: [[{ kind: 'text', text: '手順', bold: true }]] },
      {
        kind: 'ol',
        items: [
          [{ kind: 'text', text: '開く', bold: false }],
          [{ kind: 'text', text: '押す', bold: false }],
        ],
      },
      { kind: 'ul', items: [[{ kind: 'text', text: '別', bold: false }]] },
      {
        kind: 'p',
        lines: [
          [{ kind: 'text', text: '終わり', bold: false }],
          [{ kind: 'text', text: '続き', bold: false }],
        ],
      },
    ]);
  });

  it('知らない ID のリンク・閉じていない強調・表の記号は文字のまま', () => {
    expect(inlineOf('[[nope]] と **閉じない')).toEqual([
      { kind: 'text', text: 'nope', bold: false },
      { kind: 'text', text: ' と **閉じない', bold: false },
    ]);
    expect(chatBlocks('| a | b |')).toEqual([
      { kind: 'p', lines: [[{ kind: 'text', text: '| a | b |', bold: false }]] },
    ]);
  });

  it('強調の中の用語のリンク・見せる文字つきのリンク', () => {
    expect(inlineOf('**[[oneR|1R]]**')).toEqual([
      { kind: 'link', id: 'oneR', text: '1R', bold: true },
    ]);
  });

  it('空の文・空行だけは何も組まない', () => {
    expect(chatBlocks('')).toEqual([]);
    expect(chatBlocks('\n\n  \n')).toEqual([]);
  });

  it('読み上げの文は印を外してつなぐ', () => {
    expect(chatPlainText('**LC** は [[tp]] と違う\n\n- 一つ目')).toBe('LC は TP と違う 一つ目');
  });
});

// ── 根拠の取引の札と数字の印（Issue #305 の AC-5・AC-6・例 #5・#6）──
describe('札と数字の印（#305）', () => {
  const ref = {
    id: 't1',
    date: '2026-11-15',
    instrument: '架空指数',
    side: 'L',
    gradeName: '悪い損失',
    grade: 'B' as const,
  };
  const refs = new Map([['t1', ref]]);
  it('知っている ID だけ札・知らない ID は記法を外した文字（例 #5）', () => {
    const [b] = chatBlocks('広げた取引は [[trade:t1]] と [[trade:zz]]', { refs });
    const line = b?.kind === 'p' ? b.lines[0] : [];
    expect(line?.map((x) => x.kind)).toEqual(['text', 'trade', 'text', 'text']);
    expect(line?.[1]).toMatchObject({ kind: 'trade', text: '11/15 架空指数 L · 悪い損失' });
    expect(line?.slice(2).map((x) => x.text)).toEqual([' と ', 'zz']);
  });
  it('札の材料が無ければ札にしない', () => {
    const [b] = chatBlocks('[[trade:t1]]');
    expect(b?.kind === 'p' ? b.lines[0]?.map((x) => x.kind) : null).toEqual(['text']);
  });
  it('照らす元と合わない数字に印（例 #6）', () => {
    const numbers = { r: [-2.4], pct: [], count: [] };
    const [b] = chatBlocks('**−2.4R** と 75%', { refs, numbers });
    const line = b?.kind === 'p' ? (b.lines[0] ?? []) : [];
    expect(line.filter((x) => x.kind === 'text' && x.unverified).map((x) => x.text)).toEqual([
      '75%',
    ]);
    expect(line[0]).toMatchObject({ text: '−2.4R', bold: true });
  });
  it('読み上げは札の文字', () => {
    expect(chatPlainText('取引 [[trade:t1]]', { refs })).toBe('取引 11/15 架空指数 L · 悪い損失');
  });
});

describe('画面を開く札（#503）', () => {
  const text =
    '口座の画面で直します。\n- 許容リスクを変える\n- [[open:settingsAccounts]]\n[[open:login]]';
  it('印は文から外れ、決まった画面だけが札になる', () => {
    expect(openScreensOf(text)).toEqual(['settingsAccounts']);
    expect(chatPlainText(text)).toBe('口座の画面で直します。 許容リスクを変える');
  });
  it('今いる画面は札にしない・2 つまで・重なりなし', () => {
    expect(openScreensOf(text, '/settings/accounts')).toEqual([]);
    expect(
      openScreensOf('[[open:plan]][[open:plan]][[open:glossary]][[open:settingsChart]]'),
    ).toEqual(['plan', 'glossary']);
  });
  it('流れの途中の閉じていない印を見せない', () => {
    for (const cut of ['[[o', '[[open', '[[open:sett', '[[open:settingsChart]'])
      expect(chatPlainText(`設定で直します。${cut}`)).toBe('設定で直します。');
    expect(chatPlainText('[[lc]] を決める')).toBe('LC を決める');
  });
  it('行き先はすべて本物の画面で、AI の指示の一覧と同じ', () => {
    for (const s of Object.values(OPEN_SCREENS))
      expect(parseRoute(s.href, { dev: false })).not.toBeNull();
    for (const [id, s] of Object.entries(OPEN_SCREENS))
      expect(parseRoute(s.href, { dev: false })?.name).toBe(id);
    const prompt = readFileSync(
      'packages/statement-read/src/statement_read/chat_prompt.py',
      'utf8',
    );
    const list = /OPEN_SCREENS = \(([^)]*)\)/.exec(prompt)?.[1] ?? '';
    expect([...list.matchAll(/"(\w+)"/g)].map((m) => m[1])).toEqual(Object.keys(OPEN_SCREENS));
  });
});
