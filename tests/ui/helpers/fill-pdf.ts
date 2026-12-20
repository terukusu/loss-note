// 決済済み取引の PDF（#391）のテストの銘柄と読みの道具。値・名前はすべて架空（円の口座・乗数 1）。
import type { InstrumentRecord } from '../../../core/record';

function cfd(id: string, name: string, kind: InstrumentRecord['underlyingKind']): InstrumentRecord {
  return {
    id,
    name,
    underlyingKind: kind,
    productForm: 'spotCfd',
    priceCurrency: 'JPY',
    multiplier: 1,
    quantityStep: 0.01,
    createdAt: 1,
    updatedAt: 1,
  };
}

/** 一覧にある銘柄（架空株B は一覧に無い） */
export const PDF_INSTRUMENTS: readonly InstrumentRecord[] = [
  cfd('i-idx', '架空指数A', 'index'),
  cfd('i-fx', '架空ドル/円', 'fx'),
  cfd('i-coin', '架空コイン', 'crypto'),
];
