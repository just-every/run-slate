import { ApiProblem } from '../../app/problems';
import { sanitizeDrawingSvg } from '../../shared/sanitize-svg';

export function sanitizeSvg(value: string): string {
  if (/<!DOCTYPE|<!ENTITY/i.test(value))
    throw new ApiProblem(400, 'UNSAFE_SVG', 'SVG entities are forbidden.');
  try {
    return sanitizeDrawingSvg(value, true);
  } catch {
    throw new ApiProblem(400, 'INVALID_SVG', 'Invalid SVG.');
  }
}

export function fileDisposition(name: string, inline: boolean) {
  const safe = name.replace(/[\r\n"\\]/g, '_');
  return `${inline ? 'inline' : 'attachment'}; filename="${safe.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}
