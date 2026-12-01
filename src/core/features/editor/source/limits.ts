export const equationSourceLimit = 2_000;
export const mermaidSourceLimit = 6_000;

export function inlineEquationSource(source: string): boolean {
  return source.length <= equationSourceLimit && source.trim().length > 0 && !/[\r\n]/.test(source);
}
