import katex from 'katex';
import { equationSourceLimit } from './limits';

/** KaTeX emits its own markup and escapes text. Trust stays off for every command. */
export function renderEquation(source: string, displayMode = false, output: 'htmlAndMathml' | 'mathml' = 'htmlAndMathml'): string | undefined {
  if (!source.trim() || source.length > equationSourceLimit) return;
  try {
    return katex.renderToString(source, {
      displayMode, output, trust: false, strict: 'error', throwOnError: true,
      maxExpand: 250, maxSize: 12,
    });
  } catch (error) {
    if (!(error instanceof katex.ParseError)) throw error;
    return undefined;
  }
}
