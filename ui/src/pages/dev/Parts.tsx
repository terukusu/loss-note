// 部品の見本（開発の時だけ。/dev/parts）。オーナーが見た目を確かめる場所。値はすべて架空。
// 本番のビルドには入らない（devPages.ts）
import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import type { Grade } from '../../../../core/judge';
import { Button, Chip, IconButton, RowLink } from '../../components/Button';
import { EmptyArt, type EmptyArtName } from '../../components/EmptyArt';
import { EmptyState } from '../../components/EmptyState';
import { GradePictoView } from '../../components/GradePicto';
import { Icon, type IconName } from '../../components/Icon';
import { InfoTip } from '../../components/InfoTip';
import { JudgeBadge } from '../../components/JudgeBadge';
import { RNum, YenNum } from '../../components/Num';
import { NumberField } from '../../components/NumberField';
import { PageHeader } from '../../components/PageHeader';
import { Segment } from '../../components/Segment';
import { TextField } from '../../components/TextField';
import { MOVE_OPTIONS, TIMEFRAME_OPTIONS } from '../../components/TradeFields';
import { badgeModel, TIER_NAME, type Tier } from '../../lib/badge';
import type { GradePictoName, TapPictoName } from '../../lib/pictogram';
import './parts.css';

const PICTO_SAMPLES: readonly (readonly [GradePictoName, Tier])[] = [
  ['stopAtLc', 'plan'],
  ['cutEarly', 'plan'],
  ['planWin', 'plan'],
  ['keptLcLoss', 'break'],
  ['keptLcCut', 'break'],
  ['keptLcWin', 'break'],
  ['pastLc', 'break'],
  ['widenLoss', 'break'],
  ['widenWin', 'break'],
  ['noLcLoss', 'worst'],
  ['noLcWin', 'break'],
];

const TAP_PICTOS: readonly TapPictoName[] = [
  'lcSet',
  'lcUnset',
  'lcKeep',
  'lcTighten',
  'lcWiden',
  'lcCancel',
  'stopUnset',
  'tfKeep',
  'tfLonger',
  'tfShorter',
];

/** 行き先のタブのアイコン（#351。下のタブ・レール・サイドバーで同じ形。開いているタブは面を塗る） */
const NAV_ICONS: readonly IconName[] = ['home', 'trades', 'review', 'settings'];

const EMPTY_ARTS: readonly EmptyArtName[] = ['firstRecord', 'noTrades', 'noReview', 'notFound'];

const BADGES: readonly { id: string; grade: Grade | null }[] = [
  { id: 'J1', grade: 'A' },
  { id: 'J2', grade: 'safeWin' },
  { id: 'J3', grade: 'B' },
  { id: 'J4', grade: 'riskyWin' },
  { id: 'J5', grade: 'C' },
  { id: 'J6', grade: null },
];

const R_EXAMPLES: readonly { id: string; input: string; value: number | null }[] = [
  { id: 'N1', input: '2.34', value: 2.34 },
  { id: 'N2', input: '−1', value: -1 },
  { id: 'N3', input: '−1.25', value: -1.25 },
  { id: 'N4', input: '0', value: 0 },
  { id: 'N5', input: '−0.04', value: -0.04 },
  { id: 'N6', input: '0.04', value: 0.04 },
  { id: 'N7', input: 'LC なし', value: null },
];

const YEN_EXAMPLES: readonly { id: string; input: string; value: number }[] = [
  { id: 'N8', input: '12345', value: 12345 },
  { id: 'N9', input: '−1234.5', value: -1234.5 },
  { id: 'N10', input: '0', value: 0 },
];

const SWATCHES: readonly string[] = [
  'bg',
  's1',
  's2',
  's3',
  'line-2',
  'ink',
  'ink-2',
  'ink-3',
  'accent',
  'danger',
  'tier-plan',
  'tier-break',
  'tier-worst',
  'tier-neutral',
];

const ICONS: readonly IconName[] = [
  'record',
  'list',
  'circle',
  'triangle',
  'cross',
  'dash',
  'check',
  'logout',
  'back',
  'moon',
  'sun',
  'image',
  'lock',
  'mark',
];

function Section(p: { title: string; note?: string; children: ComponentChildren }) {
  return (
    <section class="card section">
      <h2 class="section__title">{p.title}</h2>
      {p.note ? <p class="section__note">{p.note}</p> : null}
      {p.children}
    </section>
  );
}

export function Parts() {
  const [lcDecided, setLcDecided] = useState<'yes' | 'no' | null>('yes');
  const [lcMoved, setLcMoved] = useState<(typeof MOVE_OPTIONS)[number]['value'] | null>(null);
  const [tf, setTf] = useState<(typeof TIMEFRAME_OPTIONS)[number]['value'] | null>('none');
  const [lc, setLc] = useState('38250');
  const [chipOn, setChipOn] = useState(false);
  const [entry, setEntry] = useState('38,25.0');
  const [name, setName] = useState('架空指数A');
  const [when, setWhen] = useState('2026-03-04T10:00');

  return (
    <div class="parts">
      <PageHeader
        eyebrow="開発の時だけ"
        title="部品の見本"
        description="トークンと部品の見た目を確かめる画面です。値はすべて架空です。"
      />

      <section class="hero card" aria-label="記録の後に出る形の見本">
        <div class="hero__badge">
          <JudgeBadge grade="riskyWin" size="lg" />
        </div>
        <div class="hero__stats">
          <div class="stat">
            <span class="stat__label">R</span>
            <RNum value={2.34} tier="hero" />
          </div>
          <div class="stat">
            <span class="stat__label">損益</span>
            <YenNum value={12345} tier="row" />
          </div>
        </div>
        <p class="hero__reason">LC を広げた後に戻った勝ち。勝っても、規律は崩れています。</p>
      </section>

      <Section
        title="判定のバッジ"
        note="色は損益ではなく規律を表します。文字・記号・色の 3 つで、色だけに頼りません。"
      >
        <ul class="badge-list">
          {BADGES.map((b) => {
            const m = badgeModel(b.grade);
            return (
              <li key={b.id} class="badge-list__row">
                <span class="badge-list__id mono">{b.id}</span>
                <JudgeBadge grade={b.grade} />
                <span class="badge-list__tier">{TIER_NAME[m.tier]}</span>
              </li>
            );
          })}
        </ul>
      </Section>

      <Section
        title="判定のピクトグラムと答えの絵"
        note="値動きと LC の関係を描きます（#68）。崩れの区間だけ段の色。S は上下を反転します。"
      >
        <ul class="badge-list">
          {PICTO_SAMPLES.map(([name, tier]) => (
            <li key={name} class="badge-list__row picto-list__row">
              <span class="picto-list__pair">
                <GradePictoView picto={{ name, tier, flip: false, lcLate: false }} />
                <GradePictoView picto={{ name, tier, flip: true, lcLate: false }} />
              </span>
              <span class="mono">{name}</span>
            </li>
          ))}
        </ul>
        <ul class="taps__list">
          {TAP_PICTOS.map((name) => (
            <li key={name} class="taps__item">
              <span class="taps__chip">
                <Icon name={name} class="taps__picto" />
                <span class="mono">{name}</span>
              </span>
            </li>
          ))}
          {/* 外れた札の形（外れの印の枠に縮めた答えの絵。#68 のレビュー F6） */}
          {(['lcUnset', 'lcWiden', 'lcCancel', 'tfLonger'] as const).map((name) => (
            <li key={`off-${name}`} class="taps__item taps__item--off">
              <span class="taps__chip">
                <Icon name={name} class="taps__picto taps__picto--off" framed />
                <span class="mono">{name}</span>
              </span>
            </li>
          ))}
        </ul>
      </Section>

      <Section
        title="R と円の数字"
        note="色を付けず、符号と単位で読みます。マイナスは記号の −、0 は ±。"
      >
        <dl class="num-table">
          {[...R_EXAMPLES, ...YEN_EXAMPLES].map((n) => (
            <div key={n.id} class="num-table__row">
              <dt>
                <span class="num-table__id mono">{n.id}</span>
                <span class="num-table__input">{n.input}</span>
              </dt>
              <dd>
                {n.id === 'N8' || n.id === 'N9' || n.id === 'N10' ? (
                  <YenNum value={n.value as number} tier="row" />
                ) : (
                  <RNum value={n.value} tier="row" />
                )}
              </dd>
            </div>
          ))}
        </dl>
      </Section>

      <Section title="タップ（セグメント）" note="矢印キーでも選べます。">
        <div class="stack">
          <Segment
            label="LC を入る前に決めていたか"
            value={lcDecided}
            onChange={setLcDecided}
            options={[
              { value: 'yes', label: '決めていた' },
              { value: 'no', label: '決めていない' },
            ]}
          />
          {/* 記録する・編集の画面の決済までの行動のタップ（答えの絵を文字の上に重ねる。#351） */}
          <Segment
            label="LC を動かしたか"
            value={lcMoved}
            onChange={setLcMoved}
            stack
            options={MOVE_OPTIONS}
          />
          <Segment
            label="時間足を変えたか"
            value={tf}
            onChange={setTf}
            stack
            options={TIMEFRAME_OPTIONS}
          />
        </div>
      </Section>

      <Section
        title="言葉の説明（i）"
        note="押すと説明のシートが開きます（#129）。文の中の言葉で用語集をたどり、戻るで 1 つずつ戻ります（#57）。"
      >
        <p class="field__head">
          <span class="field__label">判定</span>
          <InfoTip term="judgment" id="parts-info-judgment" />
          <span class="field__label">R</span>
          <InfoTip term="r" size="sm" id="parts-info-r" />
        </p>
      </Section>
      <Section title="入力欄">
        <div class="stack">
          <NumberField
            id="parts-lg"
            label="イン（大きい数字）"
            size="lg"
            value="100.00"
            onInput={() => {}}
          />
          <NumberField
            id="parts-disabled"
            label="止めた欄"
            value=""
            placeholder="なし"
            disabled
            onInput={() => {}}
          />
          <TextField id="parts-name" label="銘柄（文字）" value={name} onInput={setName} />
          <TextField
            id="parts-when"
            label="決済の時刻（日時）"
            type="datetime-local"
            value={when}
            onInput={setWhen}
          />
          <TextField
            id="parts-name-error"
            label="銘柄（誤り）"
            value={'あ'.repeat(41)}
            onInput={() => {}}
            error="40 字までで、制御文字を含めないでください"
          />
          <NumberField
            id="parts-lc"
            label="LC"
            value={lc}
            onInput={setLc}
            unit="円"
            hint="思惑が外れたと確認できる価格"
          />
          <NumberField
            id="parts-entry"
            label="イン"
            value={entry}
            onInput={setEntry}
            unit="円"
            error="数字で入れてください"
          />
        </div>
      </Section>

      <Section title="ボタン">
        <div class="row-wrap">
          <Button icon="record">記録する</Button>
          <Button variant="secondary">保存する</Button>
          <Button variant="secondary">キャンセル</Button>
          <Button variant="tonal" icon="undo">
            元に戻す
          </Button>
          <Button variant="secondary" size="sm" icon="edit">
            編集
          </Button>
          <Button disabled>押せない</Button>
        </div>
        <Button size="lg" block icon="record">
          記録する
        </Button>
      </Section>

      <Section title="押せる形（押した手応え。#136）">
        <div class="row-wrap" id="parts-press">
          <IconButton icon="edit" label="編集" id="parts-iconbtn" onClick={() => {}} />
          <span id="parts-chip-toggle">
            <Chip selected={chipOn} onClick={() => setChipOn(!chipOn)}>
              焦り
            </Chip>
          </span>
          <span id="parts-chip-link">
            <Chip href="/dev/parts">期間の取引</Chip>
          </span>
        </div>
        <RowLink id="parts-rowlink" onClick={() => {}} meta="3 件">
          押せる行
        </RowLink>
      </Section>

      <Section title="空の状態">
        <EmptyState
          art="noTrades"
          title="まだ取引がありません"
          description="記録した取引がここに並びます。"
        >
          <Button variant="secondary">記録する</Button>
        </EmptyState>
        {/* 場面の絵（#351）: 最初の記録・取引 0 件・振り返り 0 件・見つからない */}
        <ul class="icons icons--art">
          {EMPTY_ARTS.map((name) => (
            <li key={name} class="icons__item">
              <EmptyArt name={name} />
              <code>{name}</code>
            </li>
          ))}
        </ul>
      </Section>

      <Section
        title="行き先のアイコン"
        note="開いているタブは面を塗ります（色だけに頼らない。#351）。"
      >
        <ul class="icons">
          {NAV_ICONS.map((name) => (
            <li key={name} class="icons__item">
              <span class="nav-icon-pair">
                <Icon name={name} />
                <Icon name={name} class="icon--open" />
              </span>
              <code>{name}</code>
            </li>
          ))}
        </ul>
      </Section>

      <Section title="色のトークン" note="色の値は tokens.css のテーマの定義の中だけにあります。">
        <ul class="swatches">
          {SWATCHES.map((s) => (
            <li key={s} class="swatches__item">
              <span class={`swatch swatch--${s}`} />
              <code class="swatches__name">--{s}</code>
            </li>
          ))}
        </ul>
      </Section>

      <Section title="記号">
        <ul class="icons">
          {ICONS.map((name) => (
            <li key={name} class="icons__item">
              <Icon name={name} />
              <code>{name}</code>
            </li>
          ))}
        </ul>
      </Section>
    </div>
  );
}
