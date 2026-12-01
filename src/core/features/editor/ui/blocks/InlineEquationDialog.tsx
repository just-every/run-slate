import { ActionDialog } from '../../../../app/ui/ActionDialog';
import { equationSourceLimit, inlineEquationSource } from '../../source/limits';

export function InlineEquationDialog({source, onSave, onClose}: {
  source?: string;
  onSave: (source: string) => void;
  onClose: () => void;
}) {
  return <ActionDialog title={source ? 'Edit inline equation' : 'Insert inline equation'} action={source ? 'Save equation' : 'Insert equation'} onClose={onClose} onSubmit={async data => {
    const next = String(data.get('source') ?? '');
    if (!inlineEquationSource(next)) throw new Error('Enter one line of LaTeX.');
    onSave(next);
  }}>
    <label>LaTeX source<input name="source" className="font-mono" defaultValue={source} maxLength={equationSourceLimit} required autoFocus/></label>
  </ActionDialog>;
}
