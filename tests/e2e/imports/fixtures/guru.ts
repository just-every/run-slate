import { strToU8, zipSync } from 'fflate';

export function guruCollection() {
  const entries = {
    'collection.yaml': 'Version: 2\nItems:\n- Type: folder\n  ID: admin\n- Type: card\n  ID: forms\n- Type: folder\n  ID: help\nTags:\n- Support\n',
    'folders/help.yaml': 'Title: Help desk\nItems:\n- Type: folder\n  ID: escalations\n',
    'folders/admin.yaml': 'Title: Administration\n',
    'folders/escalations.yaml': 'Title: Escalations\nItems:\n- Type: section\n  Title: On call\n  Items:\n  - Type: card\n    ID: handoff\n  - Type: card\n    ID: contact\n',
    'cards/handoff.yaml': 'Title: How do I hand off an incident?\nTags:\n- Support\nExternalId: source-id\n',
    'cards/handoff.md': '# Incident handoff\n\nCheck the [contact card](../cards/contact.html) and [folder](folders/escalations) before handing off.\n\n![Escalation chart](resources/escalation%20chart.png)',
    'cards/contact.yaml': 'Title: Who is on call?\n',
    'cards/contact.html': '<p>Check the <a href="../resources/rota.txt">rota</a> and <a href="https://app.getguru.com/card/handoff">handoff instructions</a>. See <a href="https://content.api.getguru.com/files/missing.pdf">the policy</a>.</p>',
    'cards/forms.yaml': 'Title: Where are the escalation forms?\n',
    'cards/forms.md': 'Ask the help desk for the latest forms.',
    'resources/rota.txt': 'Escalate to the on-call lead.',
    'resources/unused.txt': 'This resource has no parent.',
    'card-manager.csv': [
      'Title,Card ID,Last Verified,Last Verified By,Verifier,Verification Interval,Collection Name,Trust State,Times Viewed,Card Link,Owner',
      'How do I hand off an incident?,handoff,2026-09-18,Casey Source,Taylor Source,30 days,Support playbook,Trusted,41,https://app.getguru.com/card/handoff,',
      'Who is on call?,contact,2026-10-02,Taylor Source,Casey Source,90 days,Support playbook,Needs verification,20,https://app.getguru.com/card/contact,Taylor Source',
      'Outside collection,external,,,,,,,,,',
    ].join('\n'),
  };
  return zipSync({
    ...Object.fromEntries(Object.entries(entries).map(([path, value]) => [path, strToU8(value)])),
    'resources/escalation chart.png': Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+nvh0AAAAASUVORK5CYII='), char => char.charCodeAt(0)),
  });
}
