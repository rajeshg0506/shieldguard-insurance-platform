const FORMULA_PREFIX = /^[=+\-@\t\r]/;

function sanitizeCsvCell(value) {
  if (value === null || value === undefined) return "";
  let str = value instanceof Date ? value.toISOString() : String(value);
  if (FORMULA_PREFIX.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function toCsv(rows, columns) {
  const header = columns.map((col) => sanitizeCsvCell(col.label)).join(",");
  const lines = rows.map((row) =>
    columns
      .map((col) => {
        const val = typeof col.value === "function" ? col.value(row) : row[col.key];
        return sanitizeCsvCell(val);
      })
      .join(",")
  );
  return [header, ...lines].join("\r\n");
}

function sendCsv(res, filename, rows, columns) {
  const safeFilename = String(filename || "export.csv").replace(/[^a-zA-Z0-9._-]/g, "_");
  const csv = toCsv(rows, columns);
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${safeFilename}"`);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.send(csv);
}

module.exports = {
  sanitizeCsvCell,
  toCsv,
  sendCsv,
};
