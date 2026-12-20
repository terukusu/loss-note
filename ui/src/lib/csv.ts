// CSV のファイルを読む汎用の純関数（#392）。DOM・通信・依存なし。
// - 文字コード（decodeCsvText）: UTF-8（BOM あり・なし）→ Shift_JIS（WHATWG Encoding の Shift_JIS = Windows-31J）の順に
//   fatal で読み、どちらでも読めなければ null（画像などの CSV でないファイル）。BOM は TextDecoder が外す
// - 区切り（parseCsv）: RFC 4180。引用符で囲んだセル・"" の逃がし・セルの中の「,」と改行を 1 つのセルの値に戻す。改行は
//   CRLF / LF / CR。最後の改行の後に空の行を作らない。閉じない引用符は終わりまでをセルにする（落とさない）

/** バイト列 → 文字（UTF-8 → Shift_JIS。どちらでも読めなければ null） */
export function decodeCsvText(bytes: Uint8Array): string | null {
  for (const label of ['utf-8', 'shift_jis']) {
    try {
      return new TextDecoder(label, { fatal: true }).decode(bytes);
    } catch {
      // 次の文字コードへ
    }
  }
  return null;
}

/** CSV の文字 → 行ごとのセルの並び */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  /** 今の行に何か読んだか（最後の改行の後に空の行を作らない） */
  let started = false;
  const endCell = () => {
    row.push(cell);
    cell = '';
  };
  const endRow = () => {
    endCell();
    rows.push(row);
    row = [];
    started = false;
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i] as string;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += ch;
      continue;
    }
    if (ch === '"') {
      quoted = true;
      started = true;
    } else if (ch === ',') {
      endCell();
      started = true;
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      endRow();
    } else {
      cell += ch;
      started = true;
    }
  }
  if (started || cell !== '' || row.length > 0) endRow();
  return rows;
}
