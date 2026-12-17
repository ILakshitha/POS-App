// A small CSV parser (RFC 4180): quoted fields, "" inside quotes, commas and
// line breaks inside quotes, CRLF or LF line endings, and an Excel BOM.

export type CsvParseResult = { rows: string[][]; error: string | null };

/** Uses ";" when the first line has semicolons but no commas (Excel in some regions). */
export function detectDelimiter(text: string): "," | ";" {
  const firstLine = text.split(/\r?\n/, 1)[0] ?? "";
  return !firstLine.includes(",") && firstLine.includes(";") ? ";" : ",";
}

export function parseCsv(input: string, delimiter: string = detectDelimiter(input)): CsvParseResult {
  const text = input.startsWith("\uFEFF") ? input.slice(1) : input;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let fieldStarted = false; // true once the current field has any content or quotes

  const endField = () => {
    row.push(field);
    field = "";
    fieldStarted = false;
  };
  const endRow = () => {
    endField();
    rows.push(row);
    row = [];
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"' && !fieldStarted) {
      inQuotes = true;
      fieldStarted = true;
    } else if (ch === delimiter) {
      endField();
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      endRow();
    } else {
      field += ch;
      fieldStarted = true;
    }
  }

  if (inQuotes) return { rows, error: "The file ends inside a quoted value. Check for a missing closing quote." };
  if (fieldStarted || row.length > 0) endRow();

  return { rows, error: null };
}
