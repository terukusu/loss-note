// 原資産の種類・商品の形の画面の名前（設定の銘柄の画面と、記録する画面の銘柄の当て方 #23 が共有する。settings-form が再び出す）
import type { ProductForm, UnderlyingKind } from '../../../core/record';

export const UNDERLYING_KIND_LABEL: Readonly<Record<UnderlyingKind, string>> = {
  index: '株価指数',
  fx: 'FX',
  commodity: '商品',
  crypto: '仮想通貨',
  stock: '株式',
  other: 'その他',
};

export const PRODUCT_FORM_LABEL: Readonly<Record<ProductForm, string>> = {
  spotCfd: '現物・CFD',
  future: '先物',
  option: 'オプション',
};
