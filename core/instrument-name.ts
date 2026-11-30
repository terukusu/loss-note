// 銘柄の名前の同一視（Issue #13 AC-8。設計書 4.1）。API の schema.name_key と同じ規則:
// NFKC → casefold（Python）→ 前後の空白を除く。JS に casefold は無いので toUpperCase().toLowerCase() で寄せる
// （ß → SS → ss、ς → Σ → σ）。銘柄のまとまり（#140・C89）の原資産の同一視も同じ規則
export function nameKey(name: string): string {
  return name.normalize('NFKC').toUpperCase().toLowerCase().trim();
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** 銘柄の一覧の並び（API と同じ: 名前の同一視の鍵 → 名前 → ID） */
export function compareInstruments(
  a: { readonly id: string; readonly name: string },
  b: { readonly id: string; readonly name: string },
): number {
  return cmp(nameKey(a.name), nameKey(b.name)) || cmp(a.name, b.name) || cmp(a.id, b.id);
}
