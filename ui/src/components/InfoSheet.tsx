// 「i」の説明のシート（#129。#57 のたどりと戻る。docs/ui-guidelines.md 9.3・P6）。アプリに 1 つ（殻が InfoHost で画面を
// 包む）。「i」（components/InfoTip.tsx）が文脈 InfoContext で開くことを頼み、ここが下のシートの部品 Sheet で出す。
// - 中の説明の文の用語集の言葉は文と一緒に折れるリンク（GlossaryText。#143）。押すとその言葉の説明へ替わり、たどった言葉を 1 つ積む。
//   たどった言葉ごとに戻るの層を 1 段積み（`〈シートの ID〉~k`）、戻る・Esc・［‹ 〈前の言葉〉］ で 1 つずつ前へ、「i」の言葉で
//   戻るとシートが閉じる（オーナーの要望。#57）。✕・外を押すはシートごと閉じる（lib/sheet.ts の sheetDismiss）
// - 関係する言葉の札（#144。用語集の画面と同じ relatedIds）も押すとその言葉へたどる
// - 末尾の ［用語集で見る］（2 番目の重さのボタン。9.12）は用語集の画面のその項目へ（#76）。画面が替わったらシートを閉じる
// - 説明のシートは場所のシート（#325。ui-guidelines P6）: ［用語集で見る］ は説明の段（たどった段も・下に開いている会話も）を履歴に
//   残したまま用語集へ進み（router の push の keep。会話は lib/place-resume.ts の登録で同じ札の控えを取る）、戻るでその段に着いたら
//   動かさずに開き直す（たどった言葉・本文の位置・［用語集で見る］ へのフォーカス）。開き直せない（再読み込み・札が合わない）と
//   きは閉じたまま = 糊が画面の段へ戻す
// - 描く中身は hook を持たない InfoSheetBody（テストはこちらを関数として呼ぶ）
import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { backLayers } from '../lib/back-layers';
import { newBootId } from '../lib/chat-resume';
import { type GlossaryId, glossaryTerm } from '../lib/glossary';
import { glossaryHref } from '../lib/glossary-text';
import { InfoContext, type InfoHostValue, type InfoRequest } from '../lib/info-context';
import { addInfoParked, type InfoParked, infoParkedFor, infoParkToken } from '../lib/info-resume';
import { type InfoContent, infoContent, infoTrail } from '../lib/info-tip';
import { appResumeHolds, parkPlaces } from '../lib/place-resume';
import { RECORD_STAGE_LAYER } from '../lib/record-screen';
import type { PushKeep } from '../lib/router';
import { layerPlan, type SheetDismiss, sheetDismiss } from '../lib/sheet';
import { Button } from './Button';
import { followClick, GlossaryText } from './GlossaryText';
import { Icon } from './Icon';
import { GradeName } from './InfoTip';
import { Sheet } from './Sheet';

export interface InfoSheetBodyProps {
  readonly content: InfoContent;
  /** 文の中の用語集のリンク */
  readonly onLink?: (id: GlossaryId) => void;
  /** 今の画面のパス（［用語集で見る］ の ?from=。用語集の画面の戻るボタンの名前） */
  readonly from?: string | undefined;
  /** ［用語集で見る］ で説明の段を残して進む指定（#325。押した時点で決める。InfoHost が渡す） */
  readonly keep?: (() => PushKeep | undefined) | undefined;
}

/** 説明の中身（短い説明・続きの文・判定の一覧・例・［用語集で見る］）。hook なし */
export function InfoSheetBody(p: InfoSheetBodyProps) {
  const c = p.content;
  const text = (t: string) => (
    <GlossaryText text={t} link="sheet" onLink={(id) => p.onLink?.(id)} from={p.from} />
  );
  return (
    <div class="info__content">
      {c.lead ? <p class="info__lead">{text(c.lead)}</p> : null}
      {/* 文ごとに段落を分ける（1 つの段落につなげると、区切りが分からない。#478） */}
      {c.body.map((b, i) => (
        <p key={i}>{text(b)}</p>
      ))}
      {c.items.length > 0 ? (
        <ul class="info__items">
          {c.items.map((i) => (
            <li key={i.name}>
              <GradeName name={i.name} grade={i.grade} />
              <span class="info__text">{text(i.text)}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {c.example ? <p class="info__example">{c.example}</p> : null}
      {c.related.length > 0 ? (
        <div class="info__related">
          <span class="info__related-label" id={`${c.panelId}-related`}>
            関係する言葉
          </span>
          {/* 関係する言葉の札（用語集の画面と同じチップ。9.12。#144）。押すとその言葉へたどる（文の中のリンクと同じ） */}
          <ul class="chips" aria-labelledby={`${c.panelId}-related`}>
            {c.related.map((id) => (
              <li key={id}>
                <a
                  class="chip"
                  href={glossaryHref(id, p.from)}
                  data-term={id}
                  onClick={(e) => followClick(e, id, p.onLink)}
                >
                  {glossaryTerm(id).term}
                </a>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {c.glossary ? (
        <Button
          variant="secondary"
          block
          class="info__glossary"
          href={glossaryHref(c.glossary, p.from)}
          keep={p.keep}
        >
          用語集で見る
        </Button>
      ) : null}
    </div>
  );
}

/** たどった先で見出しの前に置く ［‹ 〈前の言葉〉］（読み上げ「〈前の言葉〉の説明へ戻る」） */
export function InfoUp({ back, onUp }: { readonly back: string; readonly onUp: () => void }) {
  return (
    <button type="button" class="info__up" aria-label={`${back}の説明へ戻る`} onClick={onUp}>
      <Icon name="back" />
      <span>{back}</span>
    </button>
  );
}

export function InfoHost({
  pathKey,
  resume,
  children,
}: {
  /** 今の画面（替わったらシートを閉じる） */
  readonly pathKey: string;
  /** 戻るで説明の残した段に着いた: その段の札（router の current.resume。#325）。ほかは null */
  readonly resume?: string | null;
  readonly children: ComponentChildren;
}) {
  const [req, setReq] = useState<(InfoRequest & { readonly from: string }) | null>(null);
  const [open, setOpen] = useState(false);
  const [trail, setTrail] = useState<readonly GlossaryId[]>([]);
  const c = req ? infoContent(req.source, trail) : null;
  const id = c?.panelId ?? 'info-sheet';
  /** 履歴に積んだたどった段の数（シート自身の段は Sheet が積む） */
  const layered = useRef(0);
  const layerId = (k: number) => `${id}~${k}`;

  /** 今の頼み（消えた「i」の後始末は古い文脈の値からも呼ばれるので、ref で今を見る） */
  const reqRef = useRef(req);
  reqRef.current = req;
  // ［用語集で見る］ で進んだときの控え（#325。札ごと・最大 8）と、開き直すときの控え・動かさずに開くか
  const parked = useRef<InfoParked[]>([]);
  const parkSeq = useRef(0);
  const bootId = useRef(newBootId());
  const reopening = useRef<InfoParked | null>(null);
  /**
   * 開き直した説明の「i」の名前（画面が描き直されて「i」が別の物になった = 開いた時点のフォーカスが戻り先にならない）。閉じたら
   * 同じ名前の「i」へフォーカスを戻す（無ければ画面の見出し。body に落とさない。#325 のレビュー N2）
   */
  const refocus = useRef<string | null>(null);
  const [instant, setInstant] = useState(false);
  const trailRef = useRef(trail);
  trailRef.current = trail;
  const keep = (): PushKeep | undefined => {
    const r = reqRef.current;
    if (!r) return undefined;
    parkSeq.current += 1;
    const token = infoParkToken(bootId.current, parkSeq.current);
    const body = document.querySelector(`#${CSS.escape(id)} .sheet__body`);
    parked.current = addInfoParked(parked.current, {
      token,
      req: r,
      trail: trailRef.current,
      scrollTop: body?.scrollTop ?? 0,
    });
    // 下に開いているほかの場所（AI に聞く）も同じ札で控え、その段も残す。記録する画面の 2 段目の戻るの層（#327）が下にあれば
    // それも残す（戻ると記録する画面が引き取って開き直す。AI に聞くの札と同じ）
    return { ids: [id, ...parkPlaces(token), RECORD_STAGE_LAYER], token, from: 'info' };
  };
  const value = useMemo<InfoHostValue>(
    () => ({
      canReturn: (token) => infoParkedFor(parked.current, token) !== null,
      owner: open && req ? req.owner : null,
      open: (r) => {
        refocus.current = null;
        setReq({ ...r, from: typeof window === 'undefined' ? '' : window.location.pathname });
        setTrail([]);
        setOpen(true);
      },
      refresh: (owner, source) => {
        setReq((r) => (r && r.owner === owner ? { ...r, source } : r));
      },
      release: (owner) => {
        if (reqRef.current?.owner === owner) setOpen(false);
      },
    }),
    [open, req],
  );

  // 画面が替わったら閉じる（「用語集で見る」で移った・タブを替えた。router が先に層の記録を捨てている）。戻るで説明の残した段に
  // 着き、札が控えに合えば開き直す（#325。合わなければ閉じたまま = 糊が画面の段へ戻す）
  const lastPath = useRef(pathKey);
  useLayoutEffect(() => {
    if (lastPath.current === pathKey) return;
    lastPath.current = pathKey;
    refocus.current = null;
    const back = infoParkedFor(parked.current, resume ?? null);
    const layers = backLayers();
    if (back && resume && (layers === null || layers.adopting())) {
      const holds = appResumeHolds();
      // 下の会話も同じ札で開き直すなら、会話が開いた後に開く（説明が上・層の段の順も会話 → 説明。lib/place-resume.ts）。
      // 前提: 会話の殻（ChatHost）はこの殻の子で、子の効果が先に走るので、会話の hold はこの after より先に入っている（入れ子を
      // 入れ替えると説明が下になる。画面の検査 AI-B7 の「説明が会話の上」が捕まえる。#325 のレビュー N4）
      holds.after(resume, () => {
        if (layers !== null && !layers.adopting()) return;
        holds.hold(resume);
        reopening.current = back;
        // 頼んだ「i」は画面が描き直されて別の物になる: 消えた「i」の後始末（release）で閉じないよう印を差し替える。会話の中の
        // 用語のリンクは同じ要素のまま（開いている印を戻す）
        const owner = back.req.owner;
        const same = owner instanceof Element && owner.isConnected;
        refocus.current = same ? null : infoContent(back.req.source).name;
        setReq({ ...back.req, owner: same ? owner : {} });
        setTrail(back.trail);
        setInstant(true);
        setOpen(true);
      });
      return;
    }
    setInstant(false);
    setOpen(false);
    if (resume) appResumeHolds().settle(resume);
  }, [pathKey, resume]);

  // たどった段の層を、たどった数に合わせる（積む = たどった、外す = UI で戻した・閉じた。数合わせは lib/sheet.ts の layerPlan）。
  // 戻るで外れた段の閉じ方はその段の 1 つ前まで戻す。描画のたびに走るが、差が無ければ何もしない。層の ID は今の id（panelId）で
  // 作る: id は開いている間（たどっても）変わらないので、積んだ段と外す段の ID はずれない（#129 のレビュー N7）
  useLayoutEffect(() => {
    const layers = backLayers();
    if (!layers) return;
    const plan = layerPlan(layered.current, open ? trail.length : 0);
    for (const k of plan.open) {
      layers.open(layerId(k), () => {
        layered.current = Math.min(layered.current, k - 1);
        setTrail((t) => infoTrail(t, { type: 'up', depth: k - 1 }));
      });
      layered.current = k;
    }
    for (const k of plan.close) {
      layers.close(layerId(k));
      layered.current = k - 1;
    }
  });

  // 開き直したら、控えた本文の位置と ［用語集で見る］ へ。シート（子）の効果と上のたどった段の効果が層を開いて段を引き取った後に
  // 引き取りを終える（この効果はたどった段の効果より後に置く。#325）
  useLayoutEffect(() => {
    if (!open) {
      setInstant(false);
      // 開き直した説明を閉じた: 同じ名前の「i」へ（シートが戻す先 = 開いた時点のフォーカスが無いので、ここで戻す）
      const name = refocus.current;
      refocus.current = null;
      if (name !== null) {
        const tip = Array.from(document.querySelectorAll<HTMLElement>('main button.info')).find(
          (b) => b.getAttribute('aria-label') === name,
        );
        (tip ?? document.querySelector<HTMLElement>('main h1'))?.focus({ preventScroll: true });
      }
      return;
    }
    const back = reopening.current;
    reopening.current = null;
    if (!back) return;
    const d = document.getElementById(id);
    const body = d?.querySelector('.sheet__body');
    if (body) body.scrollTop = back.scrollTop;
    d?.querySelector<HTMLElement>('.info__glossary')?.focus({ preventScroll: true });
    if (resume) appResumeHolds().release(resume);
  }, [open]);

  const onDismiss = (reason: SheetDismiss) => {
    if (sheetDismiss(reason, trail.length) === 'up')
      setTrail((t) => infoTrail(t, { type: 'up', depth: t.length - 1 }));
    else setOpen(false);
  };

  return (
    <InfoContext.Provider value={value}>
      {children}
      <Sheet
        id={id}
        open={open && c !== null}
        title={c?.title ?? ''}
        kind="info"
        {...(req?.prefer ? { prefer: req.prefer } : {})}
        lead={
          c?.back ? (
            <InfoUp
              back={c.back}
              onUp={() => setTrail((t) => infoTrail(t, { type: 'up', depth: t.length - 1 }))}
            />
          ) : null
        }
        focusKey={trail.length}
        instant={instant && open}
        onDismiss={onDismiss}
      >
        {c ? (
          <InfoSheetBody
            content={c}
            onLink={(lid) => setTrail((t) => infoTrail(t, { type: 'link', id: lid }))}
            from={req?.from}
            keep={keep}
          />
        ) : null}
      </Sheet>
    </InfoContext.Provider>
  );
}
