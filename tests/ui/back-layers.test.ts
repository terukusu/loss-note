// 戻るで開いて閉じる層を一番上から閉じる（Issue #57。back-stack.ts の規則・back-layers.ts の糊・router.tsx との関係）。
// 履歴は偽物（1 つの履歴を画面の行き来の層と層の糊が共有する。go と popstate は flush で順に届く）
import { describe, expect, it } from 'vitest';
import { type BackEnv, createBackLayers } from '../../ui/src/lib/back-layers';
import { BACK_INITIAL, backOf, backReduce, backTarget } from '../../ui/src/lib/back-stack';
import { createNavigator, type NavEnv } from '../../ui/src/lib/router';
import { markState, type NavMark } from '../../ui/src/lib/tab-nav';

/** 偽の履歴（URL と state の項目の並び）と、遅れて届く出来事（go の popstate・defer） */
function fakeHistory(start = '/record', startState: unknown = null) {
  /** sr = その項目のスクロールの復元の仕方（history.scrollRestoration。積む項目は今の項目の値を引き継ぐ） */
  const entries: { url: string; state: unknown; sr: 'auto' | 'manual' }[] = [
    { url: start, state: startState, sr: 'auto' },
  ];
  /** 項目を移ったときにブラウザが窓のスクロールの位置を戻した回数（着いた項目が auto のとき） */
  let restores = 0;
  let index = 0;
  const pops = new Set<(state: unknown) => void>();
  let queue: (() => void)[] = [];
  let active = true;
  const go = (n: number) => {
    queue.push(() => {
      const to = Math.max(0, Math.min(entries.length - 1, index + n));
      if (to === index) return;
      index = to;
      if (entries[index]?.sr === 'auto') restores++;
      const s = entries[index]?.state;
      for (const f of [...pops]) f(s);
    });
  };
  const loc = () => {
    const u = entries[index]?.url ?? '/';
    const [pathname = '/', q] = u.split('?');
    return { pathname, search: q ? `?${q}` : '' };
  };
  return {
    entries: () => entries.slice(0, index + 1),
    get index() {
      return index;
    },
    get length() {
      return entries.length;
    },
    get restores() {
      return restores;
    },
    /** 今の項目の scrollRestoration */
    get sr() {
      return entries[index]?.sr;
    },
    state: () => entries[index]?.state,
    /** i 番目の項目の scrollRestoration */
    srAt: (i: number) => entries[i]?.sr,
    setActive(v: boolean) {
      active = v;
    },
    /** 利用者の戻る */
    back: () => go(-1),
    /** 届いている出来事を 1 回分だけ流す */
    flushOne() {
      const q = queue;
      queue = [];
      for (const f of q) f();
    },
    /** 届いていない出来事をすべて流す */
    flush() {
      for (let i = 0; i < 50 && queue.length > 0; i++) {
        const q = queue;
        queue = [];
        for (const f of q) f();
      }
    },
    nav: {
      location: loc,
      pushState: (url: string) => {
        entries.splice(index + 1);
        entries.push({ url, state: null, sr: entries[index]?.sr ?? 'auto' });
        index++;
      },
      replaceState: (url: string) => {
        entries[index] = { url, state: null, sr: entries[index]?.sr ?? 'auto' };
      },
      onPopState: (fn: () => void) => {
        const f = () => fn();
        pops.add(f);
        return () => pops.delete(f);
      },
    },
    back_: {
      readState: () => entries[index]?.state,
      pushState: (s: Readonly<Record<string, unknown>>) => {
        entries.splice(index + 1);
        entries.push({
          url: entries[index]?.url ?? '/',
          state: s,
          sr: entries[index]?.sr ?? 'auto',
        });
        index++;
      },
      replaceState: (s: Readonly<Record<string, unknown>>) => {
        const e = entries[index];
        if (e) entries[index] = { ...e, state: s };
      },
      readScrollRestoration: () => entries[index]?.sr ?? 'auto',
      setScrollRestoration: (m: 'auto' | 'manual') => {
        const e = entries[index];
        if (e) entries[index] = { ...e, sr: m };
      },
      go,
      onPopState: (fn: (s: unknown) => void) => {
        pops.add(fn);
        return () => pops.delete(fn);
      },
      userActive: () => active,
      defer: (fn: () => void, _ms: number) => {
        let live = true;
        queue.push(() => {
          if (live) fn();
        });
        return () => {
          live = false;
        };
      },
    },
  };
}

function setup(start?: string, startState?: unknown) {
  const h = fakeHistory(start, startState);
  const layers = createBackLayers(h.back_);
  let screens = 0;
  const nav = createNavigator(
    h.nav,
    { dev: false },
    { onNavigate: () => layers.reset(), unwind: (done) => layers.unwind(done) },
  );
  nav.subscribe(() => screens++);
  return { h, layers, nav, screens: () => screens };
}

describe('back-stack（純関数）', () => {
  it('開くと後始末で 1 段積み、UI で閉じると go(−1)、その popstate では何も閉じない', () => {
    let s = backReduce(BACK_INITIAL, { type: 'open', id: 'a', activation: true }).state;
    let r = backReduce(s, { type: 'settle' });
    expect(r.effects).toEqual([{ kind: 'push', back: 1 }]);
    s = backReduce(r.state, { type: 'close', id: 'a' }).state;
    r = backReduce(s, { type: 'settle' });
    expect(r.effects).toEqual([{ kind: 'go', n: -1 }]);
    r = backReduce(r.state, { type: 'popstate', back: 0 });
    expect(r.effects).toEqual([]);
    expect(r.state).toEqual(BACK_INITIAL);
  });

  it('戻る（back が減る）で一番上を閉じる', () => {
    let s = backReduce(BACK_INITIAL, { type: 'open', id: 'a', activation: true }).state;
    s = backReduce(s, { type: 'settle' }).state;
    const r = backReduce(s, { type: 'popstate', back: 0 });
    expect(r.effects).toEqual([{ kind: 'close', ids: ['a'] }]);
    expect(backTarget(r.state)).toBe(0);
  });

  it('操作の外で開いた層は積まない', () => {
    const s = backReduce(BACK_INITIAL, { type: 'open', id: 'a', activation: false }).state;
    expect(backReduce(s, { type: 'settle' }).effects).toEqual([]);
  });

  it('同じ操作の中の「閉じて開く」は履歴を動かさない', () => {
    let s = backReduce(BACK_INITIAL, { type: 'open', id: 'a', activation: true }).state;
    s = backReduce(s, { type: 'settle' }).state;
    s = backReduce(s, { type: 'close', id: 'a' }).state;
    s = backReduce(s, { type: 'open', id: 'b', activation: true }).state;
    expect(backReduce(s, { type: 'settle' }).effects).toEqual([]);
  });

  it('進む・古い項目（back が増える）は何も開かず、いた所へ戻す', () => {
    expect(backReduce(BACK_INITIAL, { type: 'popstate', back: 1 }).effects).toEqual([
      { kind: 'go', n: -1 },
    ]);
  });

  it('pushState に失敗した段から上は積まない層にする', () => {
    let s = backReduce(BACK_INITIAL, { type: 'open', id: 'a', activation: true }).state;
    s = backReduce(s, { type: 'pushFailed', back: 1 }).state;
    expect(s.layers).toEqual([{ id: 'a', entry: false }]);
    expect(s.hist).toBe(0);
  });

  it('backOf: 無い・壊れた値は 0', () => {
    expect(backOf(null)).toBe(0);
    expect(backOf({ back: 2 })).toBe(2);
    expect(backOf({ back: -1 })).toBe(0);
    expect(backOf({ back: '1' })).toBe(0);
    expect(backOf({ back: 1.5 })).toBe(0);
  });
});

describe('back-layers と router（偽の履歴）', () => {
  it('開くと履歴が 1 段増え（URL は同じ）、戻るで層だけが閉じて画面は移らない', () => {
    const { h, layers, nav, screens } = setup();
    let closed = 0;
    layers.open('info-r', () => closed++);
    h.flush();
    expect(h.length).toBe(2);
    expect(h.entries().map((e) => e.url)).toEqual(['/record', '/record']);
    expect(layers.depth()).toBe(1);
    h.back();
    h.flush();
    expect(closed).toBe(1);
    expect(layers.top()).toBeNull();
    expect(h.index).toBe(0);
    expect(nav.current.route.name).toBe('record');
    expect(screens()).toBe(0);
  });

  it('UI（もう一度押す・Esc・外側）で閉じたら積んだ段を戻して数を合わせる。閉じ方は呼ばない・画面は移らない', () => {
    const { h, layers, screens } = setup();
    let closed = 0;
    layers.open('info-r', () => closed++);
    h.flush();
    layers.close('info-r');
    h.flush();
    expect(h.index).toBe(0);
    expect(layers.depth()).toBe(0);
    expect(closed).toBe(0);
    expect(screens()).toBe(0);
    // その後の戻るは画面の行き来に届く（層が残っていない）
    expect(layers.top()).toBeNull();
  });

  it('#129（9.3 の close watcher）: シートとたどった 2 段が開いている間に、Android の戻るで dialog が閉じた（popstate は出ない）= UI の閉じ → 3 段を go で戻す。閉じ方は呼ばない・画面は移らない・次の戻るは画面の行き来', () => {
    const { h, layers, nav, screens } = setup('/trades/t1');
    let closedBy = 0;
    layers.open('info-r', () => closedBy++);
    layers.open('info-r~1', () => closedBy++);
    layers.open('info-r~2', () => closedBy++);
    h.flush();
    expect(h.index).toBe(3);
    // dialog の close（取り消せない cancel の後）: 部品が層を上から外す（popstate は無い）
    layers.close('info-r~2');
    layers.close('info-r~1');
    layers.close('info-r');
    h.flush();
    expect(h.index).toBe(0);
    expect(layers.depth()).toBe(0);
    expect(closedBy).toBe(0);
    expect(screens()).toBe(0);
    expect(nav.current.route.name).toBe('trade');
    expect(h.sr).toBe('auto');
  });

  it('#129: 取り消せる close watcher（Esc と同じ）でたどった 1 段だけ外す → go(−1)。シートの段は残り、その後の戻るでシートが閉じる', () => {
    const { h, layers } = setup();
    let sheetClosed = 0;
    layers.open('info-r', () => sheetClosed++);
    layers.open('info-r~1', () => {});
    h.flush();
    layers.close('info-r~1');
    h.flush();
    expect(h.index).toBe(1);
    expect(layers.top()).toBe('info-r');
    h.back();
    h.flush();
    expect(sheetClosed).toBe(1);
    expect(h.index).toBe(0);
  });

  it('ほかの「i」に替える（前を閉じて次を開く）は 1 段のまま', () => {
    const { h, layers } = setup();
    layers.open('a', () => {});
    h.flush();
    layers.close('a');
    layers.open('b', () => {});
    h.flush();
    expect(h.index).toBe(1);
    expect(layers.top()).toBe('b');
  });

  it('利用者の操作の外で開いた層は履歴に積まない', () => {
    const { h, layers } = setup();
    h.setActive(false);
    layers.open('a', () => {});
    h.flush();
    expect(h.length).toBe(1);
  });

  it('層を開いたまま画面を移ると記録を捨てる（閉じた段を go で戻して画面を戻さない）', () => {
    const { h, layers, nav, screens } = setup();
    layers.open('a', () => {});
    h.flush();
    nav.push('/trades');
    layers.close('a'); // 前の画面の部品が外れる
    h.flush();
    expect(nav.current.route.name).toBe('trades');
    expect(h.entries().at(-1)?.url).toBe('/trades');
    expect(screens()).toBe(1);
  });

  it('ほかの URL への戻るは画面の行き来（router が描き直す）', () => {
    const { h, nav, screens } = setup();
    nav.push('/trades');
    h.back();
    h.flush();
    expect(nav.current.route.name).toBe('record');
    expect(nav.current.via).toBe('pop');
    expect(screens()).toBe(2);
  });

  it('B1: 層を積んでいる間は今の項目を manual にし、UI で閉じても戻るで閉じても窓のスクロールの位置を戻さない。0 段に戻ったら auto', () => {
    const { h, layers } = setup();
    layers.open('a', () => {});
    h.flush();
    expect(h.sr).toBe('manual');
    layers.close('a');
    h.flush();
    expect(h.restores).toBe(0);
    expect(h.sr).toBe('auto');
    layers.open('a', () => {});
    h.flush();
    h.back();
    h.flush();
    expect(h.restores).toBe(0);
    expect(h.sr).toBe('auto');
  });

  it('B1: たどった段を積んでいる間も manual。1 つずつ戻っても位置を戻さない', () => {
    const { h, layers } = setup();
    const closed: string[] = [];
    layers.open('a', () => closed.push('a'));
    h.flush();
    layers.open('a~1', () => closed.push('a~1'));
    h.flush();
    layers.open('a~2', () => closed.push('a~2'));
    h.flush();
    expect(h.index).toBe(3);
    for (const want of ['a~2', 'a~1', 'a']) {
      h.back();
      h.flush();
      expect(closed.at(-1)).toBe(want);
    }
    expect(h.index).toBe(0);
    expect(h.restores).toBe(0);
    expect(h.sr).toBe('auto');
  });

  it('層を開いたまま画面を移ると、移る前に今の項目を auto に戻す（画面の行き来の戻るの位置の復元は今までどおり）', () => {
    const { h, layers, nav } = setup();
    layers.open('a', () => {});
    h.flush();
    nav.push('/trades/t1');
    // 層の段を巻き戻してから積む（#129 のレビュー N6）
    h.flush();
    expect(h.sr).toBe('auto');
    expect(h.entries().map((e) => e.url)).toEqual(['/record', '/trades/t1']);
  });

  it('#129 のレビュー N6: 説明のシート（層 1 段）の ［用語集で見る］ で移る → 層の段を巻き戻してから積む。戻る 1 回で詳細', () => {
    const { h, layers, nav } = setup('/');
    nav.push('/trades');
    nav.push('/trades/t1');
    h.flush();
    layers.open('info-judgment', () => {});
    h.flush();
    expect(h.entries().map((e) => e.url)).toEqual(['/', '/trades', '/trades/t1', '/trades/t1']);
    nav.push('/glossary?from=%2Ftrades%2Ft1');
    h.flush();
    expect(h.entries().map((e) => e.url)).toEqual([
      '/',
      '/trades',
      '/trades/t1',
      '/glossary?from=%2Ftrades%2Ft1',
    ]);
    expect(nav.current.route.name).toBe('glossary');
    // 戻る 1 回で詳細（層の段を通らない）。タブの切り替えの go の数え（印の深さ = 実際の段）は ui:check の V7 で見る
    h.back();
    h.flush();
    expect(nav.current.route.name).toBe('trade');
    expect(h.index).toBe(2);
  });

  it('#127（9.7 の 5）: 説明のシートを開いたまま再読み込み（層 1 段）→ 層は開かず、画面に出さずに 1 段戻って画面の段へ', () => {
    const h = fakeHistory('/trades/t1', { appDepth: 0 });
    h.back_.pushState({ appDepth: 0, back: 1 });
    const layers = createBackLayers(h.back_);
    let screens = 0;
    const nav = createNavigator(
      h.nav,
      { dev: false },
      { onNavigate: () => layers.reset(), unwind: (done) => layers.unwind(done) },
    );
    nav.subscribe(() => screens++);
    h.flush();
    expect(h.index).toBe(0);
    expect(backOf(h.state())).toBe(0);
    expect(layers.depth()).toBe(0);
    expect(layers.top()).toBeNull();
    // 画面は描き直さない（URL が同じ）。次の戻るは 1 回で画面が替わる（ここでは下に項目が無いので動かない）
    expect(screens).toBe(0);
    expect(nav.current.route).toEqual({ name: 'trade', id: 't1' });
  });

  it('#127: 説明の中で言葉をたどった 2 段のまま再読み込み → 2 つ戻って画面の段へ', () => {
    const h = fakeHistory('/trades/t1', { appDepth: 0 });
    h.back_.pushState({ appDepth: 0, back: 1 });
    h.back_.pushState({ appDepth: 0, back: 2 });
    const layers = createBackLayers(h.back_);
    createNavigator(h.nav, { dev: false }, { onNavigate: () => layers.reset() });
    h.flush();
    expect(h.index).toBe(0);
    expect(layers.depth()).toBe(0);
  });

  it('#127: 「進む」で層の印を持つ段に入った（シートは開いていない）→ 開いていない層の段と見て、画面に出さずに画面の段へ戻す', () => {
    const { h, layers, screens } = setup('/trades/t1');
    layers.open('a', () => {});
    h.flush();
    layers.close('a');
    h.flush();
    expect(h.index).toBe(0);
    expect(h.length).toBe(2);
    h.back_.go(1);
    h.flush();
    expect(h.index).toBe(0);
    expect(layers.top()).toBeNull();
    expect(screens()).toBe(0);
  });

  it('B2（再レビュー）: 層を開いたまま画面を移って戻ると、元の画面の項目は auto に戻る（以後の戻るで位置が復元される）', () => {
    const { h, layers, nav } = setup();
    layers.open('a', () => {});
    h.flush();
    layers.open('a~1', () => {});
    h.flush();
    expect(h.srAt(0)).toBe('manual');
    // 開いたまま一覧へ（部品が外れる）
    nav.push('/trades');
    layers.close('a~1');
    layers.close('a');
    h.flush();
    // 戻る: 段の項目に着き、go で元の項目へ下りる
    h.back();
    h.flush();
    expect(h.index).toBe(0);
    expect(nav.current.route.name).toBe('record');
    expect(h.srAt(0)).toBe('auto');
    // その後、もう一度一覧へ移って戻ると位置が復元される（着いた項目が auto）
    const before = h.restores;
    nav.push('/trades');
    h.back();
    h.flush();
    expect(h.index).toBe(0);
    expect(h.restores).toBe(before + 1);
  });

  it('B2: manual のまま残った段 0 の項目で起動・再読み込みしても auto に戻す', () => {
    const h = fakeHistory('/record', null);
    h.back_.setScrollRestoration('manual');
    createBackLayers(h.back_);
    expect(h.sr).toBe('auto');
  });

  it('B2: 層の段（back > 0）の項目で再読み込み → 画面の段へ戻り、その項目は auto', () => {
    const h = fakeHistory('/record', null);
    h.back_.setScrollRestoration('manual');
    h.back_.pushState({ back: 1 });
    const layers = createBackLayers(h.back_);
    createNavigator(h.nav, { dev: false }, { onNavigate: () => layers.reset() });
    h.flush();
    expect(h.index).toBe(0);
    expect(h.srAt(0)).toBe('auto');
  });

  it('B3（再レビュー 3）: 層を開いたまま削除（一覧へ置き換え）→ 段を戻してから置き換える。戻るで削除した取引へ戻らない', () => {
    const { h, layers, nav } = setup('/trades');
    nav.push('/trades/t1');
    layers.open('a', () => {});
    h.flush();
    layers.open('a~1', () => {});
    h.flush();
    expect(h.index).toBe(3);
    nav.replace('/trades');
    // 置き換えは段を戻し終えてから
    expect(nav.current.route.name).toBe('trade');
    h.flush();
    expect(nav.current.route.name).toBe('trades');
    expect(h.entries().map((e) => e.url)).toEqual(['/trades', '/trades']);
    expect(h.sr).toBe('auto');
    h.back();
    h.flush();
    expect(h.index).toBe(0);
    expect(nav.current.route.name).toBe('trades');
  });

  it('B3: 層を開いたまま編集を保存（詳細へ置き換え）→ 戻るで編集の画面へ戻らない', () => {
    const { h, layers, nav } = setup('/trades/t1');
    nav.push('/trades/t1/edit');
    layers.open('a', () => {});
    h.flush();
    nav.replace('/trades/t1');
    h.flush();
    expect(h.entries().map((e) => e.url)).toEqual(['/trades/t1', '/trades/t1']);
    expect(nav.current.route.name).toBe('trade');
  });

  it('B3: UI で閉じた直後（go の着地を待っている間）に置き換えても、着いてから置き換える', () => {
    const { h, layers, nav } = setup('/trades');
    nav.push('/trades/t1');
    layers.open('a', () => {});
    h.flush();
    layers.close('a');
    // 後始末だけ流し、go の popstate はまだ届いていない
    h.flushOne();
    nav.replace('/trades');
    h.flush();
    expect(h.entries().map((e) => e.url)).toEqual(['/trades', '/trades']);
  });

  it('B3: 層が無ければすぐ置き換える（今までどおり）', () => {
    const { h, nav } = setup('/trades/t1');
    nav.replace('/trades');
    expect(nav.current.route.name).toBe('trades');
    expect(h.entries().map((e) => e.url)).toEqual(['/trades']);
  });
});

describe('back-stack の引き取り（#323。純関数）', () => {
  it('resume(1) → 操作の外で開いた層が段を引き取る（entry・効果なし・adopt 0）→ resumeDone は何もしない', () => {
    let r = backReduce(BACK_INITIAL, { type: 'resume', back: 1 });
    expect(r.state).toEqual({ layers: [], hist: 1, awaiting: null, adopt: 1 });
    r = backReduce(r.state, { type: 'open', id: 'chat-sheet', activation: false });
    expect(r.effects).toEqual([]);
    expect(r.state.layers).toEqual([{ id: 'chat-sheet', entry: true }]);
    expect(r.state.adopt).toBe(0);
    r = backReduce(r.state, { type: 'resumeDone' });
    expect(r.effects).toEqual([]);
    expect(r.state.hist).toBe(1);
  });

  it('resume(2) → 1 つだけ開く → resumeDone で引き取られなかった 1 段を go(−1)', () => {
    let s = backReduce(BACK_INITIAL, { type: 'resume', back: 2 }).state;
    s = backReduce(s, { type: 'open', id: 'chat-sheet', activation: false }).state;
    const r = backReduce(s, { type: 'resumeDone' });
    expect(r.effects).toEqual([{ kind: 'go', n: -1 }]);
    expect(r.state.awaiting).toBe(1);
  });

  it('resume(1) → 誰も開かない → resumeDone で go(−1)・層なし', () => {
    const s = backReduce(BACK_INITIAL, { type: 'resume', back: 1 }).state;
    const r = backReduce(s, { type: 'resumeDone' });
    expect(r.effects).toEqual([{ kind: 'go', n: -1 }]);
    expect(r.state.layers).toEqual([]);
  });

  it('引き取りの間の settle は何もしない・着いた popstate（back = hist）も何もしない', () => {
    const s = backReduce(BACK_INITIAL, { type: 'resume', back: 1 }).state;
    expect(backReduce(s, { type: 'settle' }).effects).toEqual([]);
    expect(backReduce(s, { type: 'popstate', back: 1 }).effects).toEqual([]);
    expect(backReduce(s, { type: 'popstate', back: 1 }).state.adopt).toBe(1);
  });

  it('引き取った後の戻る（back 0）で閉じる・UI で閉じたら go(−1)', () => {
    let s = backReduce(BACK_INITIAL, { type: 'resume', back: 1 }).state;
    s = backReduce(s, { type: 'open', id: 'chat-sheet', activation: false }).state;
    s = backReduce(s, { type: 'resumeDone' }).state;
    expect(backReduce(s, { type: 'popstate', back: 0 }).effects).toEqual([
      { kind: 'close', ids: ['chat-sheet'] },
    ]);
    const closed = backReduce(s, { type: 'close', id: 'chat-sheet' }).state;
    expect(backReduce(closed, { type: 'settle' }).effects).toEqual([{ kind: 'go', n: -1 }]);
  });

  it('引き取りの途中に別の段への戻るが来たら、引き取りをやめて今の規則', () => {
    const s = backReduce(BACK_INITIAL, { type: 'resume', back: 1 }).state;
    const r = backReduce(s, { type: 'popstate', back: 0 });
    expect(r.state.adopt).toBe(0);
    expect(r.state.hist).toBe(0);
  });
});

/**
 * 画面の行き来と層の糊が印つきの 1 つの履歴を共有する偽物（#323）。defer は ms 0 だけ flush で流し、ms > 0（保険の時間）は
 * tick で流す。popstate の聞き手は登録の順
 */
function markHistory(start = '/') {
  const entries: { url: string; state: unknown; sr: 'auto' | 'manual' }[] = [
    { url: start, state: null, sr: 'auto' },
  ];
  let index = 0;
  let y = 0;
  const pops: ((s: unknown) => void)[] = [];
  let queue: (() => void)[] = [];
  let timers: (() => void)[] = [];
  const go = (n: number) => {
    queue.push(() => {
      const to = Math.max(0, Math.min(entries.length - 1, index + n));
      if (to === index) return;
      index = to;
      const s = entries[index]?.state;
      for (const f of [...pops]) f(s);
    });
  };
  const defer = (fn: () => void, ms: number) => {
    let live = true;
    (ms > 0 ? timers : queue).push(() => {
      if (live) fn();
    });
    return () => {
      live = false;
    };
  };
  const loc = () => {
    const u = entries[index]?.url ?? '/';
    const [pathname = '/', q] = u.split('?');
    return { pathname, search: q ? `?${q}` : '' };
  };
  const push = (url: string, state: unknown) => {
    entries.splice(index + 1);
    entries.push({ url, state, sr: entries[index]?.sr ?? 'auto' });
    index++;
  };
  /** 利用者の操作の中か（戻るは操作でない = 開き直しは false で開く） */
  const flags = { active: true };
  const h = {
    get active() {
      return flags.active;
    },
    set active(v: boolean) {
      flags.active = v;
    },
    urls: () => entries.map((e) => e.url),
    get index() {
      return index;
    },
    get length() {
      return entries.length;
    },
    at: (i: number) => entries[i],
    state: () => entries[index]?.state,
    set y(v: number) {
      y = v;
    },
    back: () => go(-1),
    forward: () => go(1),
    flush() {
      for (let i = 0; i < 50 && queue.length > 0; i++) {
        const q = queue;
        queue = [];
        for (const f of q) f();
      }
    },
    /** 保険の時間（ms > 0）を過ぎた */
    tick() {
      const t = timers;
      timers = [];
      for (const f of t) f();
      h.flush();
    },
    /** 再読み込み（項目はそのまま。聞き手と待ちを捨てる） */
    reload() {
      pops.splice(0);
      queue = [];
      timers = [];
    },
    nav: {
      location: loc,
      readState: () => entries[index]?.state ?? null,
      pushState: (url: string, mark?: NavMark) => push(url, mark ? markState(mark) : null),
      replaceState: (url: string, mark?: NavMark) => {
        const e = entries[index];
        entries[index] = { url, state: mark ? markState(mark) : null, sr: e?.sr ?? 'auto' };
      },
      onPopState: (fn: () => void) => {
        const f = () => fn();
        pops.push(f);
        return () => pops.splice(pops.indexOf(f), 1);
      },
      back: () => go(-1),
      go,
      scrollY: () => y,
      defer,
    } satisfies NavEnv,
    back_: {
      readState: () => entries[index]?.state,
      pushState: (s: Readonly<Record<string, unknown>>) => push(entries[index]?.url ?? '/', s),
      replaceState: (s: Readonly<Record<string, unknown>>) => {
        const e = entries[index];
        if (e) entries[index] = { ...e, state: s };
      },
      readScrollRestoration: () => entries[index]?.sr ?? 'auto',
      setScrollRestoration: (m: 'auto' | 'manual') => {
        const e = entries[index];
        if (e) entries[index] = { ...e, sr: m };
      },
      go,
      onPopState: (fn: (s: unknown) => void) => {
        pops.push(fn);
        return () => pops.splice(pops.indexOf(fn), 1);
      },
      userActive: () => flags.active,
      defer,
    } satisfies BackEnv,
  };
  return h;
}

const KEEP = { ids: ['chat-sheet'], token: 'chat-1', from: 'chat' as const };

/** order = popstate の聞き手の順（layers = main.tsx と同じ = 糊が先 / router = router が先） */
function keepSetup(order: 'layers' | 'router' = 'layers', start = '/') {
  const h = markHistory(start);
  let layers: ReturnType<typeof createBackLayers> | null = null;
  const mk = () => {
    layers = createBackLayers(h.back_);
    return layers;
  };
  if (order === 'layers') mk();
  const nav = createNavigator(
    h.nav,
    { dev: false },
    {
      onNavigate: () => layers?.reset(),
      unwind: (done) => layers?.unwind(done) ?? false,
      park: (ids, token) => layers?.park(ids, token) ?? 0,
      resume: () => layers?.resume() ?? null,
    },
  );
  if (order === 'router') mk();
  let screens = 0;
  nav.subscribe(() => screens++);
  const l = layers as unknown as ReturnType<typeof createBackLayers>;
  return { h, nav, layers: l, screens: () => screens };
}

/** /trades（窓 300）で会話を開いて札 x を押すまで */
function toKeptDetail(order: 'layers' | 'router' = 'layers') {
  const s = keepSetup(order);
  s.nav.tab('trades');
  s.h.flush();
  s.h.y = 300;
  const closes: string[] = [];
  s.layers.open('chat-sheet', () => closes.push('chat'));
  s.h.flush();
  s.nav.push('/trades/x', { keep: KEEP });
  s.h.flush();
  s.h.y = 0;
  return { ...s, closes };
}

describe('場所のシート（AI に聞く）の段を残して進み、戻ったら引き取る（#323。偽の履歴）', () => {
  for (const order of ['layers', 'router'] as const) {
    it(`札 → 詳細 → 戻る → 会話が段を引き取る（履歴は増えない）→ 戻るで閉じる → ホーム（聞き手の順: ${order} が先）`, () => {
      const { h, nav, layers, closes, screens } = toKeptDetail(order);
      expect(h.urls()).toEqual(['/', '/trades', '/trades', '/trades/x']);
      expect(h.index).toBe(3);
      expect(((h.at(2)?.state ?? {}) as Record<string, unknown>).resume).toBe('chat-1');
      expect(((h.at(2)?.state ?? {}) as Record<string, unknown>).back).toBe(1);
      expect(nav.current.mark).toEqual({
        depth: 3,
        tab: 'trades',
        stack: ['/', '/trades', '/trades', '/trades/x'],
        from: 'chat',
        fromToken: 'chat-1',
      });
      expect(layers.depth()).toBe(0);
      // 行き先の段は auto（残した段の manual を引き継がない）
      expect(h.at(3)?.sr).toBe('auto');
      const before = screens();
      h.back();
      h.flush();
      expect(nav.current.route).toEqual({ name: 'trades' });
      expect(nav.current.via).toBe('pop');
      expect(nav.current.resume).toBe('chat-1');
      expect(nav.current.scroll).toBe(300);
      expect(screens()).toBe(before + 1);
      // 会話が開き直す（戻るは操作でない）→ 描き終わり
      layers.open('chat-sheet', () => closes.push('chat'));
      h.flush();
      layers.resumeDone();
      h.flush();
      h.tick();
      expect(h.index).toBe(2);
      expect(h.length).toBe(4);
      expect(layers.depth()).toBe(1);
      expect(layers.top()).toBe('chat-sheet');
      // もう 1 回の戻る: 会話が閉じる・画面は替わらない
      h.back();
      h.flush();
      expect(closes).toEqual(['chat']);
      expect(h.index).toBe(1);
      expect(nav.current.route).toEqual({ name: 'trades' });
      expect(nav.current.resume).toBeNull();
      expect(screens()).toBe(before + 1);
      h.back();
      h.flush();
      expect(nav.current.route).toEqual({ name: 'home' });
    });

    it(`戻った段で会話を開き直せない（会話が消えた）→ 描き終わりで黙って画面の段へ（空振りしない。聞き手の順: ${order} が先）`, () => {
      const { h, nav, layers, screens } = toKeptDetail(order);
      h.back();
      h.flush();
      const n = screens();
      layers.resumeDone();
      h.flush();
      expect(h.index).toBe(1);
      expect(layers.depth()).toBe(0);
      expect(layers.top()).toBeNull();
      expect(screens()).toBe(n);
      h.back();
      h.flush();
      expect(nav.current.route).toEqual({ name: 'home' });
    });
  }

  for (const order of ['layers', 'router'] as const) {
    it(`レビュー N1: 残した段に着いて会話が開き直す前にもう 1 回戻る → 2 回目は 1 段下（/trades の画面の段）へ届き、遅れて開いた会話は段なしで開かずに閉じ方を呼ぶ（聞き手の順: ${order} が先）`, () => {
      const { h, nav, layers, screens } = toKeptDetail(order);
      h.back();
      h.flush();
      expect(layers.adopting()).toBe(true);
      const n = screens();
      // 会話が開き直す前に 2 回目の戻る
      h.back();
      h.flush();
      expect(h.index).toBe(1);
      expect(layers.adopting()).toBe(false);
      expect(nav.current.route).toEqual({ name: 'trades' });
      expect(screens()).toBe(n);
      // 開き直すと決めていた会話が遅れて開く（操作の外）→ 開かずに閉じ方
      h.active = false;
      const closes: string[] = [];
      layers.open('chat-sheet', () => closes.push('chat'));
      layers.resumeDone();
      h.flush();
      h.tick();
      expect(closes).toEqual(['chat']);
      expect(layers.top()).toBeNull();
      expect(layers.depth()).toBe(0);
      expect(h.index).toBe(1);
      // 次の戻るはホーム（空振りしない・アプリの外へ出ない）
      h.back();
      h.flush();
      expect(nav.current.route).toEqual({ name: 'home' });
    });
  }

  it('レビュー N1: 引き取りをやめた後でも、操作の中で開いた層はいつもどおり積む', () => {
    const { h, layers } = toKeptDetail();
    h.back();
    h.flush();
    h.back();
    h.flush();
    h.active = true;
    layers.open('info-x', () => {});
    h.flush();
    expect(layers.depth()).toBe(1);
  });

  it('レビュー N5: 詳細で取引のタブを押し直す → /trades の画面の段（段 0・札なし・会話なし）', () => {
    const { h, nav, layers } = toKeptDetail();
    nav.tab('trades');
    h.flush();
    expect(h.index).toBe(1);
    expect(nav.current.route).toEqual({ name: 'trades' });
    expect(nav.current.resume).toBeNull();
    expect(backOf(h.state())).toBe(0);
    expect(layers.adopting()).toBe(false);
    h.back();
    h.flush();
    expect(nav.current.route).toEqual({ name: 'home' });
  });

  it('レビュー N5: 詳細でログアウト → ホームの段まで戻って /login に置き換える（残した段も戻る）', () => {
    const { h, nav } = toKeptDetail();
    nav.replace('/login');
    h.flush();
    expect(h.index).toBe(0);
    expect(h.urls()[0]).toBe('/login');
    expect(nav.current.route).toEqual({ name: 'login' });
  });

  it('レビュー N6: 詳細から戻るの各段で、印の深さと履歴の位置がそろう（余分な段が無い）', () => {
    const { h, nav, layers } = toKeptDetail();
    expect(nav.current.mark.depth).toBe(h.index);
    h.back();
    h.flush();
    layers.open('chat-sheet', () => {});
    layers.resumeDone();
    h.flush();
    // 残した段（層 1 段）: 画面の印の深さ + 層の段 = 履歴の位置
    expect(nav.current.mark.depth + backOf(h.state())).toBe(h.index);
    h.back();
    h.flush();
    expect(nav.current.mark.depth).toBe(h.index);
    h.back();
    h.flush();
    expect(nav.current.mark.depth).toBe(h.index);
    expect(h.index).toBe(0);
  });

  it('resumeDone が来ないときも、保険の時間の後に引き取られなかった段を戻す', () => {
    const { h, layers } = toKeptDetail();
    h.back();
    h.flush();
    expect(h.index).toBe(2);
    h.tick();
    expect(h.index).toBe(1);
    expect(layers.depth()).toBe(0);
  });

  it('引き取った会話を ✕ で閉じる → go(−1) で画面の段。次の戻る 1 回でホーム', () => {
    const { h, nav, layers } = toKeptDetail();
    h.back();
    h.flush();
    layers.open('chat-sheet', () => {});
    layers.resumeDone();
    h.flush();
    layers.close('chat-sheet');
    h.flush();
    expect(h.index).toBe(1);
    h.back();
    h.flush();
    expect(nav.current.route).toEqual({ name: 'home' });
  });

  it('上の帯の ‹（nav.back）でも同じ段に着いて札を渡す', () => {
    const { h, nav } = toKeptDetail();
    nav.back('/trades');
    h.flush();
    expect(nav.current.route).toEqual({ name: 'trades' });
    expect(nav.current.resume).toBe('chat-1');
  });

  it('keep に無い層が混ざっていると残さない（今の道 = 巻き戻してから積む）', () => {
    const s = keepSetup();
    s.nav.tab('trades');
    s.h.flush();
    s.layers.open('info-x', () => {});
    s.layers.open('chat-sheet', () => {});
    s.h.flush();
    s.nav.push('/trades/x', { keep: KEEP });
    s.h.flush();
    expect(s.h.urls().slice(0, s.h.index + 1)).toEqual(['/', '/trades', '/trades/x']);
    expect(s.nav.current.mark.from).toBeUndefined();
    expect(s.nav.current.mark.depth).toBe(2);
  });

  it('層が積まれていない（操作の外で開いた）と残さない', () => {
    const s = keepSetup();
    s.nav.tab('trades');
    s.h.flush();
    s.nav.push('/trades/x', { keep: KEEP });
    s.h.flush();
    expect(s.h.urls()).toEqual(['/', '/trades', '/trades/x']);
  });

  it('進むで札の段に入っても開き直さず、画面の段へ戻す', () => {
    const { h, nav, layers, closes } = toKeptDetail();
    h.back();
    h.flush();
    layers.open('chat-sheet', () => closes.push('chat'));
    layers.resumeDone();
    h.flush();
    h.back();
    h.flush();
    expect(h.index).toBe(1);
    h.forward();
    h.flush();
    h.tick();
    expect(h.index).toBe(1);
    expect(nav.current.resume).toBeNull();
    expect(layers.depth()).toBe(0);
  });

  it('詳細からタブを替えるとホームの段に届き、取引の記憶は [/trades, /trades/x]（会話の段は積み直さない）', () => {
    const { h, nav } = toKeptDetail();
    nav.tab('settings');
    h.flush();
    expect(h.urls().slice(0, h.index + 1)).toEqual(['/', '/settings']);
    nav.tab('trades');
    h.flush();
    expect(h.urls().slice(0, h.index + 1)).toEqual(['/', '/trades', '/trades/x']);
    expect(nav.current.route).toEqual({ name: 'trade', id: 'x' });
    h.back();
    h.flush();
    expect(nav.current.route).toEqual({ name: 'trades' });
    expect(nav.current.resume).toBeNull();
    h.back();
    h.flush();
    expect(nav.current.route).toEqual({ name: 'home' });
  });

  it('詳細で再読み込み → 戻る: 札は返るが会話は無い → 描き終わりで画面の段（戻る 1 回で /trades・段なし）', () => {
    const { h } = toKeptDetail();
    h.reload();
    const layers = createBackLayers(h.back_);
    const nav = createNavigator(
      h.nav,
      { dev: false },
      {
        onNavigate: () => layers.reset(),
        unwind: (done) => layers.unwind(done),
        park: (ids, token) => layers.park(ids, token),
        resume: () => layers.resume(),
      },
    );
    expect(nav.current.route).toEqual({ name: 'trade', id: 'x' });
    h.back();
    h.flush();
    expect(nav.current.route).toEqual({ name: 'trades' });
    layers.resumeDone();
    h.flush();
    expect(h.index).toBe(1);
    expect(backOf(h.state())).toBe(0);
  });

  it('詳細から会話 → 別の札 y と重ねると 2 組積み、戻るで 1 つずつ（y → 会話 → x → 会話 → /trades）', () => {
    const { h, nav, layers } = toKeptDetail();
    layers.open('chat-sheet', () => {});
    h.flush();
    nav.push('/trades/y', { keep: { ...KEEP, token: 'chat-2' } });
    h.flush();
    expect(h.urls()).toEqual(['/', '/trades', '/trades', '/trades/x', '/trades/x', '/trades/y']);
    expect(nav.current.mark.depth).toBe(5);
    h.back();
    h.flush();
    expect(nav.current.resume).toBe('chat-2');
    expect(nav.current.route).toEqual({ name: 'trade', id: 'x' });
    layers.open('chat-sheet', () => {});
    layers.resumeDone();
    h.flush();
    h.back();
    h.flush();
    expect(h.index).toBe(3);
    h.back();
    h.flush();
    expect(nav.current.resume).toBe('chat-1');
    expect(nav.current.route).toEqual({ name: 'trades' });
  });
});

describe('会話の上の説明のシートから用語集へ進み、戻ったら 2 枚とも引き取る（#325。偽の履歴）', () => {
  const INFO_KEEP = { ids: ['info-lc', 'chat-sheet'], token: 'info-1', from: 'info' as const };
  /** /trades で会話 → 用語（説明）→ 説明の中の言葉をたどる（~1）→ ［用語集で見る］ */
  function toKeptGlossary(order: 'layers' | 'router') {
    const s = keepSetup(order);
    s.nav.tab('trades');
    s.h.flush();
    const closes: string[] = [];
    s.layers.open('chat-sheet', () => closes.push('chat'));
    s.h.flush();
    s.layers.open('info-lc', () => closes.push('info'));
    s.h.flush();
    s.layers.open('info-lc~1', () => closes.push('info~1'));
    s.h.flush();
    s.nav.push('/glossary?from=%2Ftrades#glossary-oneR', { keep: INFO_KEEP });
    s.h.flush();
    return { ...s, closes };
  }
  for (const order of ['layers', 'router'] as const) {
    it(`3 段を残して用語集 → 戻る → 会話・説明・たどった段の順に引き取る（履歴は増えない）→ 戻るで 1 つずつ閉じる（聞き手の順: ${order} が先）`, () => {
      const { h, nav, layers, closes } = toKeptGlossary(order);
      expect(h.urls()).toEqual([
        '/',
        '/trades',
        '/trades',
        '/trades',
        '/trades',
        '/glossary?from=%2Ftrades#glossary-oneR',
      ]);
      expect(((h.at(4)?.state ?? {}) as Record<string, unknown>).resume).toBe('info-1');
      expect(nav.current.mark.depth).toBe(5);
      expect(nav.current.mark.from).toBe('info');
      h.back();
      h.flush();
      expect(nav.current.route).toEqual({ name: 'trades' });
      expect(nav.current.resume).toBe('info-1');
      // 会話 → 説明 → たどった段（描きの順。操作の外）
      h.active = false;
      layers.open('chat-sheet', () => closes.push('chat'));
      layers.open('info-lc', () => closes.push('info'));
      layers.open('info-lc~1', () => closes.push('info~1'));
      h.flush();
      layers.resumeDone();
      h.flush();
      h.tick();
      expect(h.index).toBe(4);
      expect(h.length).toBe(6);
      expect(layers.depth()).toBe(3);
      expect(layers.top()).toBe('info-lc~1');
      h.back();
      h.flush();
      expect(closes).toEqual(['info~1']);
      h.back();
      h.flush();
      expect(closes).toEqual(['info~1', 'info']);
      h.back();
      h.flush();
      expect(closes).toEqual(['info~1', 'info', 'chat']);
      expect(h.index).toBe(1);
      expect(nav.current.route).toEqual({ name: 'trades' });
    });

    it(`説明だけ開き直して会話は開かない（会話が替わった）→ 説明が 2 段を引き取り、余った 1 段は引き取りの終わりで戻す（聞き手の順: ${order} が先）`, () => {
      const { h, layers } = toKeptGlossary(order);
      h.back();
      h.flush();
      h.active = false;
      // 会話は開かない。説明とたどった段だけ（2 段）
      layers.open('info-lc', () => {});
      layers.open('info-lc~1', () => {});
      h.flush();
      layers.resumeDone();
      h.flush();
      h.tick();
      expect(layers.depth()).toBe(2);
      expect(h.index).toBe(3);
    });
  }

  it('その場で終わるシート（取引の欄）が下に混ざると残さない（今の道 = 巻き戻してから進む）', () => {
    const s = keepSetup('layers');
    s.nav.tab('trades');
    s.h.flush();
    s.layers.open('record-fields', () => {});
    s.h.flush();
    s.layers.open('info-lc', () => {});
    s.h.flush();
    expect(s.layers.park(['info-lc'], 'info-2')).toBe(0);
  });
});

describe('#397 起動の組み直しの前に開いた層', () => {
  it('層の段を積む前に組み直しを書き、層を閉じても元の画面に残る（ホームまで戻らない）', () => {
    const h = fakeHistory('/record/import');
    let activate: (() => void) | null = null;
    const put = (url: string, mark: NavMark | undefined, push: boolean) => {
      if (push) h.nav.pushState(url);
      else h.nav.replaceState(url);
      if (mark) h.back_.replaceState(markState(mark));
    };
    const nav = createNavigator(
      {
        ...h.nav,
        readState: h.back_.readState,
        pushState: (url, mark) => put(url, mark, true),
        replaceState: (url, mark) => put(url, mark, false),
        onActivation: (fn) => {
          activate = fn;
        },
      },
      { dev: false },
    );
    const layers = createBackLayers({ ...h.back_, beforeOpen: () => nav.settleBoot() });
    expect(h.entries().map((e) => e.url)).toEqual(['/record/import']);
    layers.open('sheet', () => {});
    h.flush();
    expect(h.entries().map((e) => e.url)).toEqual(['/', '/record/import', '/record/import']);
    // 後から最初の操作の知らせが届いても、層の段を置き換えない
    (activate as (() => void) | null)?.();
    expect(layers.depth()).toBe(1);
    layers.close('sheet');
    h.flush();
    expect(h.nav.location().pathname).toBe('/record/import');
    expect(h.index).toBe(1);
  });
});
