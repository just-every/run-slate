export const knowledgeDigestEvent = 'knowledge-maintenance-digest';
export const knowledgeDigestConsumer = 'knowledge-digest';

export const knowledgeDigestActions = {
  're-verify': { reason: 'Verification lapsed', label: 'Verify again', target: '?detail=status' },
  'review-flag': { reason: 'Open flag', label: 'Review flags', target: '?detail=status' },
  reassign: { reason: 'No active owner', label: 'Reassign owner', target: '?detail=details' },
  archive: { reason: 'Unopened for 180 days', label: 'Review for archive', target: '?action=archive' },
} as const;

export type KnowledgeDigestAction = keyof typeof knowledgeDigestActions;
export interface KnowledgeDigestItem {
  pageId: string;
  action: KnowledgeDigestAction;
  title: string;
  href: string;
}
