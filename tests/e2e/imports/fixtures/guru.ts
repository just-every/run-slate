import { strToU8, zipSync } from 'fflate';

export function guruCollection() {
  const entries = {
    'collection.yaml': 'Tags:\n- Support\n',
    'folders/help.yaml': 'Title: Help desk\nItems:\n- Type: folder\n  ID: escalations\n',
    'folders/escalations.yaml': 'Title: Escalations\nItems:\n- Type: section\n  Title: On call\n  Items:\n  - Type: card\n    ID: handoff\n  - Type: card\n    ID: contact\n',
    'cards/handoff.yaml': 'Title: How do I hand off an incident?\nTags:\n- Support\n',
    'cards/handoff.md': '# Incident handoff\n\nCheck the [contact card](cards/contact) before handing off.',
    'cards/contact.yaml': 'Title: Who is on call?\n',
    'cards/contact.html': '<p>Check the rota. <a href="resources/rota.txt">Rota</a></p>',
    'resources/rota.txt': 'Escalate to the on-call lead.',
    'card-manager.csv': [
      'Title,Card ID,Last Verified,Last Verified By,Verifier,Verification Interval,Collection Name',
      'How do I hand off an incident?,handoff,2026-09-18,Casey Source,Taylor Source,30 days,Support playbook',
      'Who is on call?,contact,2026-10-02,Taylor Source,Taylor Source,90 days,Support playbook',
    ].join('\n'),
  };
  return zipSync(Object.fromEntries(Object.entries(entries).map(([path, value]) => [path, strToU8(value)])));
}
