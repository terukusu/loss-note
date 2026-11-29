// AI に聞くの会話のシートの描画（Issue #303 の AC-1・AC-2・AC-4・AC-9・AC-11・AC-12）。DOM のライブラリを使わず、hook を
// 持たない ChatBody・ChatAnswer・ChatButtonView を要素の木に展開して見る。値はすべて架空
import type { VNode } from 'preact';
import { describe, expect, it, vi } from 'vitest';
import {
  ChatAnswer,
  ChatBody,
  type ChatBodyProps,
  ChatButtonView,
} from '../../ui/src/components/Chat';
import { Shell } from '../../ui/src/layout/Shell';
import {
  CHAT_BUTTON_LABEL,
  CHAT_INPUT_ID,
  CHAT_SHEET_ID,
  CONSENT_AGREE,
  CONSENT_ITEMS,
  chatPresets,
  FAILURE_TEXT,
  userMessage,
} from '../../ui/src/lib/chat';
import { type ChatState, INITIAL_CHAT } from '../../ui/src/lib/chat-controller';
import { Link } from '../../ui/src/lib/router';

interface El {
  readonly type: string;
  readonly props: Record<string, unknown>;
  readonly children: Node[];
}
type Node = El | string;

function expand(v: unknown): Node[] {
  if (v === null || v === undefined || typeof v === 'boolean') return [];
  if (typeof v === 'string' || typeof v === 'number') return [String(v)];
  if (Array.isArray(v)) return v.flatMap(expand);
  const vn = v as VNode<Record<string, unknown>>;
  const { children, ...props } = vn.props ?? {};
  // アプリの中のリンク（文脈を読む）は展開せず a として見る
  if (vn.type === (Link as unknown)) return [{ type: 'a', props, children: expand(children) }];
  if (typeof vn.type === 'function') {
    const fn = vn.type as (p: unknown) => unknown;
    return expand(fn(vn.props));
  }
  return [{ type: String(vn.type), props, children: expand(children) }];
}

function all(nodes: Node[], pred: (e: El) => boolean, out: El[] = []): El[] {
  for (const n of nodes) {
    if (typeof n === 'string') continue;
    if (pred(n)) out.push(n);
    all(n.children, pred, out);
  }
  return out;
}

const text = (n: Node | Node[]): string =>
  Array.isArray(n) ? n.map(text).join('') : typeof n === 'string' ? n : text(n.children);

const noop = () => {};
/** 押す（無ければ落とす） */
function click(e: El | undefined): void {
  if (!e) throw new Error('押す要素が無い');
  (e.props.onClick as () => void)();
}
function props(state: Partial<ChatState>, over: Partial<ChatBodyProps> = {}): ChatBodyProps {
  return {
    state: { ...INITIAL_CHAT, consent: 'granted', ...state },
    context: { screen: 'record' },
    attempted: null,
    elapsed: 0,
    from: '/record',
    onDraft: noop,
    onSend: noop,
    onStop: noop,
    onRetry: noop,
    onAgree: noop,
    onReloadConsent: noop,
    onUndoNew: noop,
    ...over,
  };
}

const AI = (t: string) => ({
  role: 'assistant' as const,
  content: [{ type: 'text' as const, text: t }],
});

describe('入口のボタン（AC-1）', () => {
  it('アイコンのボタン・読み上げ「AI に聞く」・会話のシートを指す', () => {
    const [b] = expand(<ChatButtonView expanded={false} onOpen={noop} />) as El[];
    expect(b?.type).toBe('button');
    expect(b?.props['aria-label']).toBe(CHAT_BUTTON_LABEL);
    expect(b?.props['aria-controls']).toBe(CHAT_SHEET_ID);
    expect(b?.props['aria-expanded']).toBe('false');
    expect(b?.props['aria-haspopup']).toBe('dialog');
  });

  it('殻は ai の口を上の帯の中に 1 つ置き、ログイン画面・入口の画面には置かない', () => {
    const ai = <span id="probe-ai" />;
    const routes = [{ name: 'home' }, { name: 'record' }, { name: 'trade', id: 't' }] as const;
    for (const route of routes) {
      const tree = expand(Shell({ route, ai, children: <p /> }));
      expect(all(tree, (e) => e.props.id === 'probe-ai')).toHaveLength(1);
      expect(all(tree, (e) => e.props.class === 'apphead__ai')).toHaveLength(1);
    }
    expect(
      all(
        expand(Shell({ route: { name: 'login' }, ai, children: <p /> })),
        (e) => e.props.id === 'probe-ai',
      ),
    ).toHaveLength(0);
    expect(
      all(
        expand(Shell({ route: { name: 'home' }, ai, bare: true, children: <p /> })),
        (e) => e.props.id === 'probe-ai',
      ),
    ).toHaveLength(0);
  });
});

describe('同意の段（AC-2・例 #1）', () => {
  it('送るもの・保存しない・上限の 3 項目と ［同意して始める］。欄は出ない', () => {
    const onAgree = vi.fn();
    const tree = expand(ChatBody(props({ consent: 'needed' }, { onAgree })));
    const items = all(tree, (e) => e.type === 'li').map(text);
    expect(items).toEqual([...CONSENT_ITEMS]);
    expect(all(tree, (e) => e.type === 'textarea')).toHaveLength(0);
    const agree = all(tree, (e) => e.type === 'button' && text(e) === CONSENT_AGREE);
    expect(agree).toHaveLength(1);
    click(agree[0]);
    expect(onAgree).toHaveBeenCalledTimes(1);
  });

  it('保存中は押せない形と「保存しています…」', () => {
    const tree = expand(ChatBody(props({ consent: 'saving' })));
    const b = all(tree, (e) => e.type === 'button');
    expect(b.map(text)).toEqual(['保存しています…']);
    expect(b[0]?.props.disabled).toBe(true);
  });
});

describe('会話の段', () => {
  it('空なら画面の質問の例 3 つ（押すとその文を送る。AC-11）', () => {
    const onSend = vi.fn();
    const tree = expand(ChatBody(props({}, { onSend })));
    const presets = all(tree, (e) => e.props.class === 'chat__preset');
    expect(presets.map(text)).toEqual([...chatPresets('record')]);
    click(presets[1]);
    expect(onSend).toHaveBeenCalledWith(chatPresets('record')[1]);
  });

  it('会話の枠は読み上げの領域にせず、読み上げの領域は 1 つ（AC-12）', () => {
    const tree = expand(
      ChatBody(
        props({
          entries: [
            { id: 1, message: userMessage('LC とは'), text: 'LC とは' },
            { id: 2, message: AI('答え'), text: '答え' },
          ],
          announce: { seq: 1, text: 'AI の答え: 答え' },
        }),
      ),
    );
    const log = all(tree, (e) => e.props.role === 'log');
    expect(log).toHaveLength(1);
    expect(log[0]?.props['aria-live']).toBe('off');
    const status = all(tree, (e) => e.props.role === 'status');
    expect(status.map(text)).toEqual(['AI の答え: 答え']);
    expect(all(tree, (e) => e.props.class === 'chat__preset')).toHaveLength(0);
  });

  it('送っている間は進み具合と ［止める］（読み上げの領域の中に進み具合を入れない）', () => {
    const onStop = vi.fn();
    const tree = expand(
      ChatBody(
        props(
          { turn: { text: 'LC とは', phase: 'writing', partial: 'LC は', startedAt: 0 } },
          { onStop, elapsed: 3 },
        ),
      ),
    );
    expect(text(all(tree, (e) => e.props.class === 'chat__progress'))).toBe('書いています（3 秒）');
    const stop = all(tree, (e) => e.type === 'button' && text(e) === '止める');
    expect(stop).toHaveLength(1);
    click(stop[0]);
    expect(onStop).toHaveBeenCalled();
    expect(text(all(tree, (e) => e.props.role === 'status'))).toBe('');
  });

  it('失敗は決まった文と ［もう一度］。ログイン切れは ［もう一度］ を出さない（AC-4）', () => {
    const onRetry = vi.fn();
    const failed = expand(
      ChatBody(
        props({ failed: { text: 'LC とは', partial: '途中', failure: 'timeout' } }, { onRetry }),
      ),
    );
    expect(text(all(failed, (e) => e.props.class === 'chat__error'))).toBe(FAILURE_TEXT.timeout);
    expect(text(all(failed, (e) => e.props.class === 'chat__answer'))).toBe('途中');
    const retry = all(failed, (e) => e.type === 'button' && text(e) === 'もう一度');
    click(retry[0]);
    expect(onRetry).toHaveBeenCalled();
    const auth = expand(
      ChatBody(props({ failed: { text: 'x', partial: '', failure: 'auth' } }, { onRelogin: noop })),
    );
    expect(all(auth, (e) => e.type === 'button' && text(e) === 'もう一度')).toHaveLength(0);
    expect(all(auth, (e) => e.type === 'button' && text(e) === 'もう一度ログイン')).toHaveLength(1);
  });

  it('押した後の送れない理由は欄の下の 1 行（欄と結ぶ）。上限に届いたら ［送る］ を押せない形', () => {
    const tree = expand(ChatBody(props({}, { attempted: { kind: 'empty' } })));
    const input = all(tree, (e) => e.type === 'textarea')[0];
    expect(input?.props.id).toBe(CHAT_INPUT_ID);
    expect(input?.props['aria-describedby']).toBe('chat-reason');
    expect(text(all(tree, (e) => e.props.id === 'chat-reason'))).toBe('質問を入力してください。');
    const send = all(tree, (e) => e.type === 'button' && text(e) === '送る')[0];
    expect(send?.props.disabled).toBe(false);
    const limited = expand(
      ChatBody(
        props({
          usage: {
            today: { date: '2026-11-18', count: 0, microUsd: 0 },
            month: { month: '2026-11', count: 0, microUsd: 0 },
            limits: { count: 30, userMicroUsd: 3_000_000, dailyMicroUsd: 5_000_000 },
            bypass: false,
            blocked: { count: false, microUsd: false },
            chat: { today: 50, month: 50, limit: 50, blocked: true },
          },
        }),
      ),
    );
    const send2 = all(limited, (e) => e.type === 'button' && text(e) === '送る')[0];
    expect(send2?.props.disabled).toBe(true);
    expect(send2?.props['aria-describedby']).toBe('chat-reason');
    expect(text(all(limited, (e) => e.props.class === 'chat__usage'))).toContain('あと 0 回');
  });

  it('Enter で送り、変換中は送らない（AC-10）', () => {
    const onSend = vi.fn();
    const tree = expand(ChatBody(props({ draft: 'LC とは' }, { onSend })));
    const onKey = all(tree, (e) => e.type === 'textarea')[0]?.props.onKeyDown as (
      e: unknown,
    ) => void;
    const pd = vi.fn();
    onKey({ key: 'Enter', isComposing: true, keyCode: 229, preventDefault: pd });
    expect(onSend).not.toHaveBeenCalled();
    onKey({ key: 'Enter', shiftKey: true, preventDefault: pd });
    expect(onSend).not.toHaveBeenCalled();
    onKey({ key: 'Enter', preventDefault: pd });
    expect(onSend).toHaveBeenCalledWith('LC とは');
    expect(pd).toHaveBeenCalledTimes(1);
  });
});

describe('読み上げの領域（N7）', () => {
  it('同意の段と会話の段で、読み上げの領域は同じ位置（.chat の先頭）の 1 つ', () => {
    for (const consent of ['needed', 'granted'] as const) {
      const [root] = expand(ChatBody(props({ consent }))) as El[];
      const first = root?.children[0] as El;
      expect(first.props.role).toBe('status');
      expect(all([root as El], (e) => e.props.role === 'status')).toHaveLength(1);
    }
  });

  it('［送る］・Enter は呼ぶ側の今の書きかけを送る（onSubmit。N1）', () => {
    const onSubmit = vi.fn();
    const onSend = vi.fn();
    const tree = expand(ChatBody(props({ draft: '古い' }, { onSubmit, onSend })));
    const form = all(tree, (e) => e.type === 'form')[0] as El;
    (form.props.onSubmit as (e: unknown) => void)({ preventDefault: noop });
    const onKey = all(tree, (e) => e.type === 'textarea')[0]?.props.onKeyDown as (
      e: unknown,
    ) => void;
    onKey({ key: 'Enter', preventDefault: noop });
    expect(onSubmit).toHaveBeenCalledTimes(2);
    expect(onSend).not.toHaveBeenCalled();
  });
});

describe('答えの文（AC-9・例 #11）', () => {
  it('強調・箇条書き・用語のリンクだけを組み、タグの文字は文字のまま', () => {
    const onTerm = vi.fn();
    const tree = expand(
      <ChatAnswer
        text={'**注意** <img src=x onerror=alert(1)>\n\n- 一つ目\n- [[lc]] を見る\n- [[nope]]'}
        from="/record"
        onTerm={onTerm}
      />,
    );
    expect(all(tree, (e) => e.type === 'img')).toHaveLength(0);
    expect(all(tree, (e) => 'dangerouslySetInnerHTML' in e.props)).toHaveLength(0);
    expect(text(all(tree, (e) => e.type === 'strong'))).toBe('注意');
    expect(text(all(tree, (e) => e.type === 'p'))).toBe('注意 <img src=x onerror=alert(1)>');
    expect(all(tree, (e) => e.type === 'li').map(text)).toEqual(['一つ目', 'LC を見る', 'nope']);
    const links = all(tree, (e) => e.type === 'a');
    expect(links).toHaveLength(1);
    expect(links[0]?.props.href).toBe('/glossary?from=%2Frecord#glossary-lc');
    click(links[0]);
    expect(onTerm).toHaveBeenCalled();
  });
  it('#324: 用語のリンクの素の押下は説明を用語の ID で頼み、会話を閉じない・修飾キーつきは横取りしない', () => {
    const onTerm = vi.fn();
    const asked: string[] = [];
    const tree = expand(
      <ChatAnswer
        text="[[lc]] を見る"
        from="/trades"
        onTerm={onTerm}
        onTermLink={(id) => asked.push(id)}
      />,
    );
    const links = all(tree, (e) => e.type === 'a');
    expect(links).toHaveLength(1);
    const link = links[0] as El;
    // 行き先は用語集のその言葉のまま（新しいタブで開ける）
    expect(link.props.href).toBe('/glossary?from=%2Ftrades#glossary-lc');
    const onClick = link.props.onClick as (e: unknown) => void;
    const ev = (over: Partial<Record<string, unknown>> = {}) => {
      let prevented = false;
      return {
        e: {
          button: 0,
          metaKey: false,
          ctrlKey: false,
          shiftKey: false,
          altKey: false,
          defaultPrevented: false,
          currentTarget: {},
          preventDefault: () => {
            prevented = true;
          },
          ...over,
        },
        prevented: () => prevented,
      };
    };
    const plain = ev();
    onClick(plain.e);
    expect(asked).toEqual(['lc']);
    expect(plain.prevented()).toBe(true);
    expect(onTerm).not.toHaveBeenCalled();
    for (const k of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { button: 1 }]) {
      const m = ev(k);
      onClick(m.e);
      expect(m.prevented()).toBe(false);
    }
    expect(asked).toEqual(['lc']);
    expect(onTerm).not.toHaveBeenCalled();
  });
});

describe('答えの札と数字の印（#305 の AC-5・AC-6）', () => {
  const ref = {
    id: 'c3',
    date: '2026-11-15',
    instrument: '架空指数',
    side: 'L',
    gradeName: 'B 悪い損失',
    grade: 'B' as const,
  };
  it('札は取引の詳細へのリンク・押すとシートを閉じる。合わない数字に印と下の 1 行', () => {
    let closed = 0;
    const tree = expand(
      <ChatAnswer
        text="[[trade:c3]] は −2.4R、率は 75%"
        marks={{ refs: new Map([['c3', ref]]), numbers: { r: [-2.4], pct: [], count: [] } }}
        onTerm={() => closed++}
      />,
    );
    const link = all(tree, (e) => e.type === 'a')[0];
    expect(link?.props.href).toBe('/trades/c3');
    expect(text(link as El)).toBe('11/15 架空指数 L · B 悪い損失');
    ((link as El).props.onClick as () => void)();
    expect(closed).toBe(1);
    const marks = all(tree, (e) => String(e.props.class) === 'chat__unverified');
    expect(marks.map((m) => text(m))).toEqual(['75%（読んだ値と合わない数字）']);
    expect(all(tree, (e) => String(e.props.class) === 'chat__note')).toHaveLength(1);
  });
  it('#323: 札は会話の段を残して進む（Link の keep が会話の id と札を返す）・会話は閉じない', () => {
    let closed = 0;
    const kept: string[] = [];
    const tree = expand(
      <ChatAnswer
        text="[[trade:c3]] を見る"
        marks={{ refs: new Map([['c3', ref]]) }}
        onTerm={() => closed++}
        onTrade={{
          here: '/trades',
          keep: () => {
            kept.push('c3');
            return { ids: ['chat-sheet'], token: 'chat-1', from: 'chat' };
          },
          close: () => closed++,
        }}
      />,
    );
    const link = all(tree, (e) => e.type === 'a')[0] as El;
    expect(link.props.href).toBe('/trades/c3');
    (link.props.onClick as (e: unknown) => void)({ currentTarget: {} });
    expect(closed).toBe(0);
    expect((link.props.keep as () => unknown)()).toEqual({
      ids: ['chat-sheet'],
      token: 'chat-1',
      from: 'chat',
    });
    expect(kept).toEqual(['c3']);
  });
  it('#323: 今いる取引の札は会話を閉じるだけ（進まない・アプリのリンクでない）', () => {
    let closed = 0;
    let prevented = 0;
    const tree = expand(
      <ChatAnswer
        text="[[trade:c3]] を見る"
        marks={{ refs: new Map([['c3', ref]]) }}
        onTrade={{ here: '/trades/c3', keep: () => undefined, close: () => closed++ }}
      />,
    );
    const link = all(tree, (e) => e.type === 'a')[0] as El;
    expect(link.props.keep).toBeUndefined();
    expect(link.props.href).toBe('/trades/c3');
    expect(link.props['aria-label']).toBe(
      '取引の詳細: 11/15 架空指数 L · B 悪い損失（表示中の取引。会話を閉じる）',
    );
    (link.props.onClick as (e: unknown) => void)({
      button: 0,
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      defaultPrevented: false,
      preventDefault: () => prevented++,
    });
    expect(closed).toBe(1);
    expect(prevented).toBe(1);
  });
  it('道具の往復の発言（hidden）は描かない・道具を読んでいない答えは照らさない', () => {
    const state: ChatState = {
      ...INITIAL_CHAT,
      consent: 'granted',
      entries: [
        { id: 1, message: userMessage('問い'), text: '問い' },
        {
          id: 2,
          message: {
            role: 'assistant',
            content: [{ type: 'tool_use', id: 't', name: 'x', input: {} }],
          },
          text: '',
          hidden: true,
        },
        {
          id: 3,
          message: {
            role: 'user',
            content: [{ type: 'tool_result', tool_use_id: 't', content: '{}' }],
          },
          text: '',
          hidden: true,
        },
        {
          id: 4,
          message: { role: 'assistant', content: [{ type: 'text', text: '75%' }] },
          text: '75%',
        },
      ],
    };
    const tree = expand(<ChatBody {...props(state)} />);
    expect(all(tree, (e) => String(e.props.class).includes('chat__msg')).length).toBe(2);
    expect(all(tree, (e) => String(e.props.class) === 'chat__unverified')).toHaveLength(0);
  });
});

// ── 入力の案のカード（#306 の AC-1・AC-7）──

describe('入力の案のカード（#306）', () => {
  const fill = {
    target: '7:0:0',
    form: 'record' as const,
    items: [
      {
        field: 'feeYen' as const,
        label: '手数料',
        value: '220',
        reason: '架空の理由',
        before: '—',
        after: '220',
        status: 'pending' as const,
      },
      {
        field: 'exitReason' as const,
        label: '決済の理由',
        value: 'tp',
        reason: '架空',
        before: 'その他',
        after: 'TP',
        status: 'pending' as const,
      },
    ],
  };
  const entries = [
    { id: 1, message: userMessage('手伝って'), text: '手伝って' },
    { id: 2, message: AI('案です'), text: '案です', fill },
  ];

  it('答えの下に 欄の名前・今の値 → 案の値・理由と ［入れる］・［全部入れる］。押すと entry と欄を渡す', () => {
    const onApplyFill = vi.fn();
    const tree = expand(ChatBody(props({ entries, fillTarget: '7:0:0' }, { onApplyFill })));
    const [sec] = all(tree, (e) => e.props['aria-label'] === '入力の案');
    expect(text(sec ?? [])).toContain('手数料— → から220');
    expect(text(sec ?? [])).toContain('架空の理由');
    const buttons = all(sec ? [sec] : [], (e) => e.type === 'button');
    expect(buttons.map((b) => text(b))).toEqual(['入れる', '入れる', '全部入れる']);
    expect(buttons[0]?.props['aria-label']).toBe('手数料 に 220 を入れる');
    click(buttons[0]);
    expect(onApplyFill).toHaveBeenLastCalledWith(2, ['feeYen']);
    click(buttons[2]);
    expect(onApplyFill).toHaveBeenLastCalledWith(2);
  });

  it('案を出した下書きの画面にいなければ押せない形と理由の 1 行（例 #10）', () => {
    const tree = expand(ChatBody(props({ entries, fillTarget: null }, { onApplyFill: noop })));
    const [sec] = all(tree, (e) => e.props['aria-label'] === '入力の案');
    const buttons = all(sec ? [sec] : [], (e) => e.type === 'button');
    expect(buttons.every((b) => b.props.disabled === true)).toBe(true);
    expect(text(sec ?? [])).toContain('記録する画面で入れられます');
  });

  it('入れた後は「入れました」と ［元に戻す］・保存はまだの 1 行。入れられなかった案は理由', () => {
    const onUndoFill = vi.fn();
    const done = {
      ...fill,
      items: [
        { ...fill.items[0], status: 'applied' as const },
        { ...fill.items[1], status: 'failed' as const, note: '今の値と同じです' },
      ],
      undo: [{ field: 'feeYen' as const, before: '', value: '220' }],
    };
    const tree = expand(
      ChatBody(
        props(
          {
            entries: [entries[0] as never, { ...entries[1], fill: done } as never],
            fillTarget: '7:0:0',
          },
          { onUndoFill },
        ),
      ),
    );
    const [sec] = all(tree, (e) => e.props['aria-label'] === '入力の案');
    expect(text(sec ?? [])).toContain('入れました');
    expect(text(sec ?? [])).toContain('今の値と同じです');
    expect(text(sec ?? [])).toContain('保存はまだです');
    const buttons = all(sec ? [sec] : [], (e) => e.type === 'button');
    expect(buttons.map((b) => text(b))).toEqual(['元に戻す']);
    click(buttons[0]);
    expect(onUndoFill).toHaveBeenCalledWith(2);
  });
});
