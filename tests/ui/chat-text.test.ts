// AI の答えの文の組み立て（Issue #303 の AC-9・例 #11）。値はすべて架空
import { describe, expect, it } from 'vitest';
import { chatBlocks, chatPlainText, inlineOf } from '../../ui/src/lib/chat-text';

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
