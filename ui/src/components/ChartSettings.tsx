// 設定の次の画面「チャート」（#446・設計書 C136・ADR-0039）: 当時のチャートの指標の期間・色・表示する / しない。
// - 上に見本のチャート（架空の足）。変えるとその場で変わる。縦の形ではスクロールしても上に残る
// - 指標ごとのカード: 表示（2 択）・期間の欄・線の色（名前つきのボタン。押すと下のシートで 6 色から）
// - 当時のチャートの全画面からは、同じ中身を下のシートで開く（ChartTuneSheet。図を閉じずに変えられる）
// - 変えた時点で保存（lib/chart-settings-controller.ts。殻に 1 つ）。誤りの間はその欄に理由を出し、見本も保存もその前のまま
// ChartSettingsView は hook を持たない
import '../styles/bars.css';
import '../styles/chart-settings.css';
import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  type ChartSettings,
  type ColorKey,
  IND_COLORS,
  type IndColor,
  type Indicator,
  type PeriodKey,
} from '../../../core/chart-settings';
import { signOutActive } from '../auth/session';
import {
  AXIS_W,
  barsLayout,
  bodyWidthOf,
  priceScale,
  TIME_BAND,
  withTopRoom,
  yOf,
} from '../lib/bars-chart';
import { type Indicators, indicatorsOf, shapeOf } from '../lib/bars-indicators';
import { type ChartTune, ChartTuneContext, useChartSettings } from '../lib/chart-settings-context';
import type { ChartSettingsState } from '../lib/chart-settings-controller';
import {
  CHART_DEFAULTS_LABEL,
  CHART_GROUPS,
  CHART_SETTINGS_INFO,
  CHART_SETTINGS_LEAD,
  CHART_TUNE_TITLE,
  COLOR_NAME,
  colorTitle,
  periodErrorText,
  SAMPLE_BARS,
} from '../lib/chart-settings-view';
import { IndicatorOver, IndicatorPlots } from './BarsIndicators';
import { Button } from './Button';
import { Icon } from './Icon';
import { InfoTip } from './InfoTip';
import { Segment } from './Segment';
import { Sheet } from './Sheet';
import { TextField } from './TextField';

export interface ChartSettingsHandle {
  readonly state: ChartSettingsState;
  readonly onShow: (id: Indicator, on: boolean) => void;
  readonly onPeriod: (key: PeriodKey, text: string) => void;
  readonly onDefaults: () => void;
  readonly onReload: () => void;
  readonly onRelogin: () => void;
}

const SAMPLE_PITCH = 5;
const SAMPLE_H = 254;

/** 見本の図（hook なし） */
export function ChartSampleView(p: {
  readonly settings: ChartSettings;
  readonly ind: Indicators;
  readonly width: number;
  readonly height: number;
}) {
  const { width, height } = p;
  const bandX = Math.max(0, width - AXIS_W);
  // 時刻の帯は要らないので、その分だけ高い図の下を切る
  const full = barsLayout(height + TIME_BAND, shapeOf(p.settings));
  // 見本は足を選ばないので、読み出しの行を空けず、移動平均の名前の行を上の端に置く
  const layout = full.legendY === null ? full : { ...full, legendY: 10 };
  const n = SAMPLE_BARS.length;
  const from = Math.max(0, n - Math.floor(bandX / SAMPLE_PITCH));
  const range = { from, to: n - 1 };
  const scale = withTopRoom(priceScale(SAMPLE_BARS, range), layout.plotH, full.legendY ? 14 : 0);
  const y = (v: number) => yOf(scale, v, layout.plotH);
  const body = bodyWidthOf(SAMPLE_PITCH);
  const shift = bandX - n * SAMPLE_PITCH;
  return (
    <svg class="chartsample__svg" width={width} height={height} aria-hidden="true">
      <svg x={0} y={0} width={bandX} height={height} overflow="hidden" aria-hidden="true">
        <g transform={`translate(${shift} 0)`}>
          {SAMPLE_BARS.slice(from).map((b, k) => {
            const x = (from + k + 0.5) * SAMPLE_PITCH;
            const top = y(Math.max(b.open, b.close));
            return (
              <g key={k} class={`bars__bar bars__bar--${b.close >= b.open ? 'up' : 'down'}`}>
                <line class="bars__wick" x1={x} x2={x} y1={y(b.high)} y2={y(b.low)} />
                <rect
                  class="bars__body"
                  x={x - body / 2}
                  y={top}
                  width={body}
                  height={Math.max(1, y(Math.min(b.open, b.close)) - top)}
                />
              </g>
            );
          })}
          <IndicatorPlots
            ind={p.ind}
            layout={layout}
            scale={scale}
            range={range}
            draw={range}
            pitch={SAMPLE_PITCH}
            width={n * SAMPLE_PITCH}
          />
        </g>
      </svg>
      <IndicatorOver
        ind={p.ind}
        layout={layout}
        scale={scale}
        range={range}
        index={null}
        width={width}
        bandX={bandX}
      />
    </svg>
  );
}

function ChartSample({ settings }: { readonly settings: ChartSettings }) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: SAMPLE_H });
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setSize({ width: el.clientWidth, height: el.clientHeight });
    measure();
    const seen = new ResizeObserver(measure);
    seen.observe(el);
    return () => seen.disconnect();
  }, []);
  const ind = useMemo(() => indicatorsOf(SAMPLE_BARS, settings), [settings]);
  return (
    <figure class="chartsample">
      <figcaption class="chartsample__name">見本</figcaption>
      <div class="chartsample__box" ref={box}>
        {size.width > 0 ? <ChartSampleView settings={settings} ind={ind} {...size} /> : null}
      </div>
    </figure>
  );
}

const Swatch = ({ color, dash }: { readonly color: IndColor; readonly dash?: boolean }) => (
  <svg class="indswatch" width="22" height="12" aria-hidden="true">
    <line
      class={`ind ind--${color}${dash ? ' ind--dash' : ''} ind--swatch`}
      x1="1"
      x2="21"
      y1="6"
      y2="6"
    />
  </svg>
);

export const colorButtonId = (key: ColorKey) => `settings-chart-color-${key}`;
export const periodInputId = (key: PeriodKey) => `settings-chart-${key}`;
export const CHART_COLOR_SHEET_ID = 'settings-chart-colors';

export function ChartSettingsView(p: ChartSettingsHandle & Pick<Picking, 'onPick'>) {
  const { state: s } = p;
  const relogin =
    s.errorKind === 'auth' ? (
      <Button variant="secondary" icon="logout" onClick={p.onRelogin}>
        もう一度ログイン
      </Button>
    ) : null;
  if (s.phase === 'idle' || s.phase === 'loading') {
    return (
      <p class="loading" role="status">
        読み込んでいます…
      </p>
    );
  }
  if (s.phase === 'failed') {
    return (
      <section class="card section">
        <p class="notice notice--error" role="alert">
          {s.error}
        </p>
        <div>
          {relogin ?? (
            <Button variant="secondary" onClick={p.onReload}>
              再読み込み
            </Button>
          )}
        </div>
      </section>
    );
  }
  /** 線の色のボタン: 上に何の線か、中に線の見本・色の名前・開く印（どの指標も同じ形） */
  const colorField = ({ key, label, dash }: (typeof CHART_GROUPS)[number]['colors'][number]) => (
    <div key={key} class="chartset__field">
      <span class="field__label" aria-hidden="true">
        {label}の色
      </span>
      <button
        type="button"
        id={colorButtonId(key)}
        class="chartset__color"
        aria-haspopup="dialog"
        aria-label={`${colorTitle(key)}: ${COLOR_NAME[s.settings.colors[key]]}`}
        onClick={() => p.onPick(key)}
      >
        <Swatch color={s.settings.colors[key]} {...(dash ? { dash } : {})} />
        <span>{COLOR_NAME[s.settings.colors[key]]}</span>
        <Icon name="chevron" class="chartset__open" />
      </button>
    </div>
  );
  return (
    <div class="chartset">
      <p class="setlead">
        {CHART_SETTINGS_LEAD}
        <InfoTip
          label={CHART_SETTINGS_INFO.label}
          body={CHART_SETTINGS_INFO.body}
          id={CHART_SETTINGS_INFO.id}
        />
      </p>
      <ChartSample settings={s.settings} />
      {s.error !== null ? (
        <div class="notice notice--error" role="alert">
          <p>{s.error}</p>
          {relogin}
        </div>
      ) : null}
      {CHART_GROUPS.map((g) => (
        <section key={g.id} class="card section" aria-labelledby={`settings-chart-${g.id}-title`}>
          <div class="chartset__head">
            <h2 class="chartset__title" id={`settings-chart-${g.id}-title`}>
              {g.title}
            </h2>
            <Segment
              label={`${g.title}の表示`}
              showLabel={false}
              value={s.settings.show[g.id] ? 'on' : 'off'}
              onChange={(v) => p.onShow(g.id, v === 'on')}
              options={[
                { value: 'on', label: 'オン' },
                { value: 'off', label: 'オフ' },
              ]}
            />
          </div>
          <div class="chartset__grid">
            {g.periods.map(({ key, label }) => {
              const error = periodErrorText(key, s.errors[key]);
              return (
                <TextField
                  key={key}
                  id={periodInputId(key)}
                  label={label}
                  value={s.texts[key]}
                  inputMode="numeric"
                  maxLength={4}
                  {...(error ? { error } : {})}
                  onInput={(text) => p.onPeriod(key, text)}
                />
              );
            })}
            {g.periods.length === 1 ? g.colors.map((c) => colorField(c)) : null}
          </div>
          {g.periods.length === 1 ? null : (
            <div class={`chartset__grid${g.colors.length === 2 ? ' chartset__grid--two' : ''}`}>
              {g.colors.map((c) => colorField(c))}
            </div>
          )}
        </section>
      ))}
      <div>
        <Button id="settings-chart-defaults" variant="secondary" onClick={p.onDefaults}>
          {CHART_DEFAULTS_LABEL}
        </Button>
      </div>
    </div>
  );
}

type Picking = {
  readonly picking: ColorKey | null;
  readonly onPick: (key: ColorKey | null) => void;
};

/** 線の色を選ぶシート（6 色） */
export function ChartColorSheet(
  p: Picking & {
    readonly settings: ChartSettings;
    readonly onColor: (key: ColorKey, color: IndColor) => void;
  },
) {
  const { picking, settings } = p;
  return (
    <Sheet
      id={CHART_COLOR_SHEET_ID}
      open={picking !== null}
      title={picking ? colorTitle(picking) : '線の色'}
      onDismiss={() => p.onPick(null)}
    >
      {picking ? (
        <ul class="chartset__colors">
          {IND_COLORS.map((c) => (
            <li key={c}>
              <button
                type="button"
                class="chartset__color"
                data-color={c}
                aria-pressed={settings.colors[picking] === c ? 'true' : 'false'}
                onClick={() => {
                  p.onColor(picking, c);
                  p.onPick(null);
                }}
              >
                <Swatch color={c} />
                <span>{COLOR_NAME[c]}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </Sheet>
  );
}

/** 設定の中身と色のシート（画面のつなぎ）。画面を開いたら、ほかの端末で変えた分を取り込む */
function useChartSettingsParts() {
  const { controller, state } = useChartSettings();
  const [picking, setPicking] = useState<ColorKey | null>(null);
  useEffect(() => void controller?.refresh(), [controller]);
  if (!controller || !state) return null;
  return {
    body: (
      <ChartSettingsView
        state={state}
        onPick={setPicking}
        onShow={controller.show}
        onPeriod={controller.period}
        onDefaults={controller.restoreDefaults}
        onReload={() => void controller.load(true)}
        onRelogin={() => void signOutActive()}
      />
    ),
    colors: (
      <ChartColorSheet
        settings={state.settings}
        picking={picking}
        onPick={setPicking}
        onColor={controller.color}
      />
    ),
  };
}

/** 設定の画面「チャート」の中身 */
export function ChartSettingsPanel() {
  const parts = useChartSettingsParts();
  return parts ? (
    <>
      {parts.body}
      {parts.colors}
    </>
  ) : null;
}

/** 当時のチャートの全画面から開く設定のシート。色のシートは並べて置く（入れ子にすると Esc で両方が閉じる） */
function ChartTuneSheet(p: { readonly id: string; readonly onDismiss: () => void }) {
  const parts = useChartSettingsParts();
  return (
    <>
      <Sheet id={p.id} kind="form" open title={CHART_TUNE_TITLE} onDismiss={p.onDismiss}>
        {parts?.body}
      </Sheet>
      {parts?.colors}
    </>
  );
}

/**
 * 「指標の設定」のシートの置き場（アプリに 1 つ。App.tsx の殻）。答え・編集の画面のチャートは取引の <form> の中にあるので、そこに
 * 描くと、期間の欄の Enter や type の無いボタンが取引を保存してしまう。画面が替わったら閉じる
 */
export function ChartTuneHost(p: {
  readonly pathKey: string;
  readonly children: ComponentChildren;
}) {
  const [id, setId] = useState<string | null>(null);
  const tune = useMemo<ChartTune>(() => ({ open: setId, close: () => setId(null) }), []);
  useEffect(() => tune.close(), [tune, p.pathKey]);
  return (
    <ChartTuneContext.Provider value={tune}>
      {p.children}
      {id === null ? null : <ChartTuneSheet id={id} onDismiss={tune.close} />}
    </ChartTuneContext.Provider>
  );
}
