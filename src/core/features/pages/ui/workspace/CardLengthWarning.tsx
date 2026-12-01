import { contentLimits } from '../../../editor/limits';

export function CardLengthWarning({ text }: { text: string }) {
  const words = text.trim().match(/\S+/gu)?.length ?? 0;
  return <div role="status">{words > contentLimits.cardWords ? (
    <p className="verify-warning">This card has {words} words. Consider using a page for content over {contentLimits.cardWords} words. You can still save the full card.</p>
  ) : null}</div>;
}
