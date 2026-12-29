// 設定のタブの根（#3 = テーマの切り替えとログアウト、#133 = まとめた一覧。設計書 9.2 の設定の行・K16・ui-guidelines 9.3・
// 9.9・9.12）と、次の画面「AI の利用状況」（#62・#133）・「心理のタグ」（#163）・「チャート」（#446）。
// - 根: 大きな題「設定」（題の下に説明の文は置かない）→ 区切り「口座」（口座 ›）・「記録」（銘柄 › / 心理のタグ › /
//   AI の利用状況 › / 用語集 ›）・「表示」（テーマ・チャート ›）・「アプリ」（ホーム画面のアプリとして入れる。#121。
//   components/InstallApp.tsx）・「アカウント」（ログイン中のアカウント・
//   データの書き出し ›・ログアウト。#167）。押せる行の右に数の添え（lib/settings-menu.ts）
// - 口座・銘柄の一覧と編集は次の画面（pages/SettingsAccounts.tsx・pages/SettingsInstruments.tsx）、用語集は pages/Glossary.tsx
// Settings は hook を持たない（App のテストが 1 段だけ呼ぶ）。数の添えは SettingsLinks（controller を購読）が描き、描画は hook を
// 持たない SettingsLinksView に任せる
import type { JSX } from 'preact';
import { useContext, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { ColorKey } from '../../../core/chart-settings';
import { api, signOutActive } from '../auth/session';
import { AiUsageCard, useAiUsage } from '../components/AiUsage';
import { type BackTarget, TopBar } from '../components/AppBar';
import { Button, RowLink } from '../components/Button';
import { ChartSettingsView } from '../components/ChartSettings';
import { EmotionChoicesView, useEmotionChoices } from '../components/EmotionChoices';
import { SettingsInstall } from '../components/InstallApp';
import { PageHeader } from '../components/PageHeader';
import { Segment } from '../components/Segment';
import { useChartSettings } from '../lib/chart-settings-context';
import { CHART_SETTINGS_TITLE } from '../lib/chart-settings-view';
import { type EmotionChoicesState, hiddenOf } from '../lib/emotion-choices-controller';
import { EMOTION_CHOICES_TITLE, emotionChoicesMeta } from '../lib/emotion-tags';
import { InPaneContext, SettingsChangedContext, SettingsVersionContext } from '../lib/form-context';
import { GLOSSARY } from '../lib/glossary';
import { NavigatorContext } from '../lib/router';
import {
  createSettingsController,
  type SettingsController,
  type SettingsState,
} from '../lib/settings-controller';
import {
  ACCOUNT_GROUP_TITLE,
  CHART_ROW,
  DISPLAY_GROUP_TITLE,
  EXPORT_ROW,
  type SettingsLinkGroup,
  settingsMenu,
  signedInRow,
} from '../lib/settings-menu';
import { isSettingsPaneHref } from '../lib/split-view';
import type { Theme } from '../lib/theme';
import { backTargetOf } from './TradeDetail';
import '../styles/settings.css';

export interface SettingsProps {
  readonly theme: Theme;
  readonly onTheme: (theme: Theme) => void;
  readonly onSignOut: () => void;
  readonly signOutBusy: boolean;
  readonly signOutError: string | null;
  /** ログイン中のアカウントのメール（分からなければ null。#167） */
  readonly accountEmail?: string | null | undefined;
  /** 設定の分割（#353）で右に出している項目の画面のパス（行に現在の印）。無ければ 1 列 */
  readonly paneHref?: string | null | undefined;
  /** 行を押すと置き換える（分割の右に項目の画面を開いている間。#353） */
  readonly replaceRows?: boolean | undefined;
  /** 設定の「表示」の区切りに足す行（広い形のキーボードのショートカット。#353） */
  readonly displayExtra?: JSX.Element | null | undefined;
}

/** 分割の行の印（現在の印と置き換え） */
interface RowPane {
  readonly paneHref?: string | null | undefined;
  readonly replaceRows?: boolean | undefined;
}

function rowPaneProps(href: string, p: RowPane) {
  return {
    ...(p.paneHref === href ? { current: true } : {}),
    // `/settings` の右に出している行は押しても移らない（同じ右のまま履歴だけ積まない。#353 レビュー S1）
    ...(p.paneHref === href && !p.replaceRows ? { stay: true } : {}),
    // 用語集は右に出さない 1 列の次の画面なので、項目の画面からでも積む
    ...(p.replaceRows && isSettingsPaneHref(href) ? { replace: true } : {}),
  };
}

export function Settings({
  theme,
  onTheme,
  onSignOut,
  signOutBusy,
  signOutError,
  accountEmail,
  paneHref,
  replaceRows,
  displayExtra,
}: SettingsProps) {
  const who = signedInRow(accountEmail);
  const pane: RowPane = { paneHref, replaceRows };
  return (
    <>
      <PageHeader title="設定" />
      <SettingsLinks {...pane} />
      <section class="setgroup" aria-labelledby="settings-group-display">
        <h2 class="setgroup__title" id="settings-group-display">
          {DISPLAY_GROUP_TITLE}
        </h2>
        <div class="setlist setlist--control">
          <span class="setlist__label" aria-hidden="true">
            テーマ
          </span>
          <Segment
            label="テーマ"
            showLabel={false}
            value={theme}
            onChange={onTheme}
            options={[
              { value: 'dark', label: 'ダーク', icon: 'moon' },
              { value: 'light', label: 'ライト', icon: 'sun' },
            ]}
          />
        </div>
        <ul class="setlist">
          <li class="setlist__item">
            <RowLink
              href={CHART_ROW.href}
              id={`settings-link-${CHART_ROW.id}`}
              {...rowPaneProps(CHART_ROW.href, pane)}
            >
              {CHART_ROW.label}
            </RowLink>
          </li>
        </ul>
        {displayExtra ?? null}
      </section>
      <SettingsInstall />
      <section class="setgroup" aria-labelledby="settings-group-account">
        <h2 class="setgroup__title" id="settings-group-account">
          {ACCOUNT_GROUP_TITLE}
        </h2>
        <ul class="setlist">
          <li class="setlist__item setwho" id="settings-signed-in">
            <span class="setwho__label">{who.label}</span>
            <span class="setwho__detail">{who.detail}</span>
          </li>
          <li class="setlist__item">
            <RowLink
              href={EXPORT_ROW.href}
              id={`settings-link-${EXPORT_ROW.id}`}
              {...rowPaneProps(EXPORT_ROW.href, pane)}
            >
              {EXPORT_ROW.label}
            </RowLink>
          </li>
        </ul>
        <Button
          variant="secondary"
          icon="logout"
          block
          onClick={onSignOut}
          disabled={signOutBusy}
          class="setlogout"
        >
          {signOutBusy ? 'ログアウトしています…' : 'ログアウト'}
        </Button>
        {signOutError ? (
          <p class="login__error" role="alert">
            {signOutError}
          </p>
        ) : null}
      </section>
    </>
  );
}

/** 口座・記録の区切り（数の添えのために口座・銘柄と AI の利用状況を読む。読めなければ添えなしで行は出す） */
export function SettingsLinks(pane: RowPane) {
  const controller = useMemo<SettingsController>(() => createSettingsController({ api }), []);
  const [state, setState] = useState<SettingsState>(controller.getState());
  useEffect(() => {
    const off = controller.subscribe(setState);
    void controller.load();
    return off;
  }, [controller]);
  const usage = useAiUsage();
  const choices = useEmotionChoices();
  // 設定の分割で右が保存したら読み直す（左は作り直さないため。#353 レビュー B2）
  const version = useContext(SettingsVersionContext);
  useEffect(() => {
    if (version === 0) return;
    void controller.load();
    choices.onReload();
  }, [version]);
  const ready = state.phase === 'ready';
  return (
    <SettingsLinksView
      groups={settingsMenu({
        accounts: ready ? state.accounts : null,
        instruments: ready ? state.instruments.length : null,
        emotions: emotionChoicesMeta(
          choices.state.phase === 'ready' ? hiddenOf(choices.state) : null,
        ),
        usageToday: usage.state.phase === 'ready' ? usage.state.view.todayCount : null,
        glossary: GLOSSARY.length,
      })}
      {...pane}
    />
  );
}

/** まとめた一覧（区切りの小見出し + 角丸の 1 枚の面に押せる行。hook を持たない） */
export function SettingsLinksView({
  groups,
  ...pane
}: { readonly groups: readonly SettingsLinkGroup[] } & RowPane) {
  return (
    <>
      {groups.map((g) => (
        <section key={g.id} class="setgroup" aria-labelledby={`settings-group-${g.id}`}>
          <h2 class="setgroup__title" id={`settings-group-${g.id}`}>
            {g.title}
          </h2>
          <ul class="setlist">
            {g.rows.map((r) => (
              <li key={r.id} class="setlist__item">
                <RowLink
                  href={r.href}
                  id={`settings-link-${r.id}`}
                  {...(r.meta !== null ? { meta: r.meta } : {})}
                  {...rowPaneProps(r.href, pane)}
                >
                  {r.label}
                </RowLink>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}

/** 設定の次の画面「AI の利用状況」（#62 の部品をそのまま。読めなくても口座・銘柄の画面に触れない） */
export function SettingsAiUsage() {
  return <SettingsAiUsageView back={useSettingsBack()} />;
}

/**
 * 設定の項目の画面の「‹」の行き先（#353）: 設定の分割の右（InPaneContext）では置かない（null。一覧が左に見えている）。
 * ほかは前の画面の名前（backTargetOf）
 */
export function useSettingsBack(): BackTarget | null {
  const nav = useContext(NavigatorContext);
  const inPane = useContext(InPaneContext);
  return inPane ? null : backTargetOf(nav, '/settings');
}

/** 設定の項目の画面の帯の「‹」（undefined = 既定の「‹ 設定」・null = 置かない） */
export function settingsBackOf(back: BackTarget | null | undefined): BackTarget | null {
  return back === undefined ? { label: '設定', href: '/settings' } : back;
}

/**
 * 設定の分割（#353。広い形の `/settings` と設定の根から開いた項目の画面。split-view.ts の settingsSplitOf）: 左 = 設定の根の一覧、
 * 右 = 項目の画面（取引の分割と同じ列の形。styles/layout.css の .split）。どちらの URL でも同じ部品を描く（行を押して URL が
 * 替わっても左の一覧を作り直さない）。右の画面は「‹ 設定」を置かない（InPaneContext）
 */
export function SettingsSplit({
  root,
  pane,
  paneKey,
}: {
  readonly root: JSX.Element;
  readonly pane: JSX.Element;
  /** 右の項目（替わったら右の列を先頭へ戻す） */
  readonly paneKey: string;
}) {
  // 右で保存した回数（左の一覧の読み直しの合図。#353 レビュー B2）
  const [version, setVersion] = useState(0);
  const changed = useMemo(() => () => setVersion((v) => v + 1), []);
  return (
    <SettingsVersionContext.Provider value={version}>
      <div class="split split--settings">
        <div class="split__list">{root}</div>
        <section class="split__detail" data-pane="detail" aria-label="選んだ項目" key={paneKey}>
          <InPaneContext.Provider value={true}>
            <SettingsChangedContext.Provider value={changed}>
              {pane}
            </SettingsChangedContext.Provider>
          </InPaneContext.Provider>
        </section>
      </div>
    </SettingsVersionContext.Provider>
  );
}

export function SettingsAiUsageView({ back }: { readonly back?: BackTarget | null }) {
  return (
    <>
      <TopBar back={settingsBackOf(back)} title="AI の利用状況" />
      <AiUsageCard titled={false} />
    </>
  );
}

/**
 * 心理のタグの選択肢を保存できたか（#353 レビュー B2。保存できた集合 saved が替わった）。読み込み・失敗・送っている途中は数えない
 */
export function settledChoices(prev: EmotionChoicesState, next: EmotionChoicesState): boolean {
  if (prev.phase !== 'ready' || next.phase !== 'ready') return false;
  const a = [...prev.saved].sort().join(',');
  const b = [...next.saved].sort().join(',');
  return a !== b;
}

/** 設定の次の画面「心理のタグ」（#163。選択肢に出すタグを押して選ぶ。押した時点で保存） */
export function SettingsEmotions() {
  const back = useSettingsBack();
  const choices = useEmotionChoices();
  const changed = useContext(SettingsChangedContext);
  const saved = useRef(choices.state);
  // 設定の分割（#353 レビュー B2）: 押した集合を保存できたら（保存中でなくなった）左の一覧へ知らせる
  useEffect(() => {
    const prev = saved.current;
    saved.current = choices.state;
    if (changed && prev !== choices.state && settledChoices(prev, choices.state)) changed();
  }, [choices.state, changed]);
  return <SettingsEmotionsView back={back} {...choices} />;
}

export function SettingsEmotionsView(
  p: Parameters<typeof EmotionChoicesView>[0] & { readonly back?: BackTarget | null },
) {
  return (
    <>
      <TopBar back={settingsBackOf(p.back)} title={EMOTION_CHOICES_TITLE} />
      <EmotionChoicesView
        state={p.state}
        onToggle={p.onToggle}
        onReload={p.onReload}
        onRelogin={p.onRelogin}
      />
    </>
  );
}

/** 設定の次の画面「チャート」（#446。当時のチャートの指標の期間・色・表示。変えた時点で保存） */
export function SettingsChart() {
  const back = useSettingsBack();
  const { controller, state } = useChartSettings();
  const [picking, setPicking] = useState<ColorKey | null>(null);
  return (
    <>
      <TopBar back={settingsBackOf(back)} title={CHART_SETTINGS_TITLE} />
      {controller && state ? (
        <ChartSettingsView
          state={state}
          picking={picking}
          onPick={setPicking}
          onShow={controller.show}
          onColor={controller.color}
          onPeriod={controller.period}
          onDefaults={controller.restoreDefaults}
          onReload={() => void controller.load(true)}
          onRelogin={() => void signOutActive()}
        />
      ) : null}
    </>
  );
}
