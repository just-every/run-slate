/** Quote a cell and keep user-controlled text from being read as a spreadsheet formula. */
export function csvCell(value: string | number | null) {
  const text = value === null ? "" : String(value);
  const safe = typeof value === "string" && /^[\s\u0000-\u001f]*[=+@-]/u.test(text) ? "'" + text : text;
  return '"' + safe.replaceAll('"', '""') + '"';
}
