import type { AnalyticsReport } from './report-types';
import { csvCell } from '../../shared/csv';

/** Quote every cell and neutralize spreadsheet formulas in user-controlled text. */
export function reportCsv(report: AnalyticsReport) {
  return [report.columns.map(c => csvCell(c.label)).join(','), ...report.rows.map(row => report.columns.map(c => csvCell(row[c.key] ?? null)).join(','))].join('\r\n') + '\r\n';
}
