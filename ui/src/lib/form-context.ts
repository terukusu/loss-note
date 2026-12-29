// 今の画面の形（<html data-form>。#134 の form-factor-watch.ts が書き、App が MutationObserver で読んで渡す）。#135
// 形で DOM を替えてよいのは入力の欄を持たない所だけ（ui-guidelines 9.5）: 取引のタブの分割と、記録する・編集の右の列の判定のカード
// （2 列の間は判定のシートの中身を描かず、縦の間は右の列を描かない = 判定のカードはいつも 1 つ）
import { createContext } from 'preact';
import type { FormFactor } from './form-factor';

/** 無い（テスト・部品だけの描画）は null = 縦として扱う */
export const FormContext = createContext<FormFactor | null>(null);

/**
 * 取引のタブの分割で右に出している取引を殻へ知らせる（AI に聞くの文脈・［この取引を振り返る］ を右の取引に合わせる。#135 レビュー B2）。
 * null = 分割を離れた・右に何も無い。無い（テスト）は知らせない
 */
export const SplitPaneContext = createContext<((id: string | null) => void) | null>(null);

/** 当時のチャートの全画面を開いた・閉じたと殻へ知らせる（その間は分割を替えない。#447。split-view.ts の splitFormOf）。無い（テスト）は知らせない */
export const ChartFullContext = createContext<((open: boolean) => void) | null>(null);

/**
 * 分割の右の列の中か（#353。設定の分割の右の項目の画面は「‹ 設定」を置かない = 一覧が左に見えている）。無い（1 列）は false
 */
export const InPaneContext = createContext<boolean>(false);

/**
 * 設定の分割（#353 レビュー B2）: 右の項目の画面で保存した（口座・銘柄・心理のタグ）ことを知らせる。左の一覧（作り直さない）が
 * 読み直して添え（資金 · 許容・件数・心理のタグの数）を今の値にする。無い（1 列）は知らせない（根へ戻るたびに作り直して読む）
 */
export const SettingsChangedContext = createContext<(() => void) | null>(null);

/** 設定の分割で右が保存した回数（左の一覧が読み直す合図。0 = まだ無い） */
export const SettingsVersionContext = createContext<number>(0);
