import { useRef, useState } from "react";
import { limits } from "../../../../../../seed.json";
import { mutate, operationKey, errorMessage } from "../../../../client/transport";
import type { AccessLevel } from "../../../../shared/knowledge/model";
import type { PageShareResult } from "../../../sharing/page-shares";

interface Recipient {
  kind: "member" | "group";
  id: string;
  label: string;
}

interface ShareDelivery extends PageShareResult {
  key: string;
  invitationsSent: string[];
}

const accessLabels: Record<AccessLevel, string> = { view: "View", comment: "Comment", edit: "Edit", full: "Manage access" };
const accessLevels = Object.keys(accessLabels) as AccessLevel[];
const recipientLimit = limits.shareRecipientLimit;

export function PageShareMessage({ pageId, options, levels, onGrant }: {
  pageId: string;
  options: Recipient[];
  levels: string[];
  onGrant: () => void;
}) {
  const [recipients, setRecipients] = useState<Recipient[]>([]);
  const [emailList, setEmailList] = useState("");
  const [note, setNote] = useState("");
  const [delivery, setDelivery] = useState<ShareDelivery>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>();
  const shareAttempt = useRef<{ signature: string; key: string } | null>(null);
  const grantAttempts = useRef(new Map<string, string>());
  const [chosenLevel, setChosenLevel] = useState<AccessLevel>();
  const availableLevels = accessLevels.filter(candidate => levels.includes(candidate));
  const addresses = [...new Set(emailList.split(",").map(email => email.trim().toLowerCase()).filter(Boolean))];
  const recipientCount = recipients.length + addresses.length;
  const level = chosenLevel && availableLevels.includes(chosenLevel) ? chosenLevel : availableLevels[0];

  function add(recipient: Recipient) {
    setRecipients(current => current.some(item => item.kind === recipient.kind && item.id === recipient.id)
      ? current
      : [...current, recipient]);
  }

  async function send() {
    const targets = [
      ...recipients.map(({ kind, id }) => ({ kind, id })),
      ...addresses.map(email => ({ kind: "email", email })),
    ];
    const signature = JSON.stringify({ targets, note });
    if (shareAttempt.current?.signature !== signature) shareAttempt.current = { signature, key: operationKey() };
    const key = shareAttempt.current.key;
    setPending(true);
    setError(undefined);
    try {
      const { value } = await mutate<{ value: PageShareResult }>(`/api/sharing/pages/${pageId}/send`, {
        operationKey: key,
        recipients: targets,
        note,
      });
      setDelivery({ key, ...value, invitationsSent: [] });
      setChosenLevel(undefined);
      setRecipients([]);
      setEmailList("");
      setNote("");
      shareAttempt.current = null;
      grantAttempts.current.clear();
    } catch (cause) {
      setError(cause);
    } finally {
      setPending(false);
    }
  }

  async function confirm(recipient: { id: string } | { email: string }) {
    if (!delivery || !level) return;
    const attempt = JSON.stringify({ recipient, level });
    const key = grantAttempts.current.get(attempt) ?? operationKey();
    grantAttempts.current.set(attempt, key);
    const request = { operationKey: key, level, shareOperationKey: delivery.key };
    setPending(true);
    setError(undefined);
    try {
      if ("id" in recipient) {
        await mutate("/api/sharing", {
          ...request,
          targetKind: "page",
          targetId: pageId,
          principalKind: "member",
          principalId: recipient.id,
        });
        setDelivery({
          ...delivery,
          sent: delivery.sent + 1,
          needsAccess: delivery.needsAccess.filter(item => item.id !== recipient.id),
        });
      } else {
        await mutate("/api/invitations", { ...request, pageId, kind: "guest", email: recipient.email });
        setDelivery({
          ...delivery,
          needsInvitation: delivery.needsInvitation.filter(email => email !== recipient.email),
          invitationsSent: [...delivery.invitationsSent, recipient.email],
        });
      }
      onGrant();
    } catch (cause) {
      setError(cause);
    } finally {
      setPending(false);
    }
  }

  return (
    <section aria-label="Share to inbox">
      <h3>Share to inbox</h3>
      <form className="detail-form" onSubmit={event => { event.preventDefault(); void send(); }}>
        <label>
          Add an inbox recipient
          <select value="" disabled={pending || recipientCount >= recipientLimit} onChange={event => {
            const recipient = options.find(option => `${option.kind}:${option.id}` === event.target.value);
            if (recipient) add(recipient);
          }}>
            <option value="">Choose a person or group</option>
            {options.filter(option => !recipients.some(item => item.kind === option.kind && item.id === option.id)).map(option => (
              <option key={`${option.kind}:${option.id}`} value={`${option.kind}:${option.id}`}>{option.label}</option>
            ))}
          </select>
        </label>
        {recipients.length ? <ul className="grant-list">
          {recipients.map(recipient => <li key={`${recipient.kind}:${recipient.id}`}>
            <span>{recipient.label}</span>
            <button type="button" disabled={pending} aria-label={`Remove ${recipient.label}`}
              onClick={() => setRecipients(current => current.filter(item => item !== recipient))}>Remove</button>
          </li>)}
        </ul> : null}
        <label>
          Recipient email addresses (optional)
          <input type="email" multiple value={emailList} disabled={pending || recipients.length >= recipientLimit}
            aria-describedby={`share-email-help-${pageId}`} onChange={event => setEmailList(event.target.value)} />
          <small id={`share-email-help-${pageId}`}>Separate addresses with commas.</small>
        </label>
        <label>
          Message (optional)
          <textarea value={note} onChange={event => setNote(event.target.value)}
            disabled={pending} maxLength={limits.shareNoteCharacters} rows={3} />
        </label>
        {recipientCount > recipientLimit ? <p role="alert">Choose up to {recipientLimit} recipients.</p> : null}
        <button className="primary-button" type="submit" disabled={pending || !recipientCount || recipientCount > recipientLimit}>
          Send to inbox
        </button>
      </form>
      {delivery ? (
        <>
          <p role="status">{delivery.sent === 1 ? "Shared to 1 inbox." : `Shared to ${delivery.sent} inboxes.`}</p>
          {delivery.needsAccess.length || delivery.needsInvitation.length ? (
            <label>
              Access to grant
              <select value={level ?? ""} disabled={pending} onChange={event => setChosenLevel(event.target.value as AccessLevel)}>
                {availableLevels.map(level => <option key={level} value={level}>{accessLabels[level]}</option>)}
              </select>
            </label>
          ) : null}
          {delivery.needsAccess.length ? <ul className="grant-list">
            {delivery.needsAccess.map(recipient => <li key={recipient.id}>
              <span>{recipient.displayName} needs access.</span>
              <button type="button" disabled={pending || !level}
                onClick={() => void confirm({ id: recipient.id })}>{`Grant access to ${recipient.displayName} and send`}</button>
            </li>)}
          </ul> : null}
          {delivery.needsInvitation.length ? <ul className="grant-list">
            {delivery.needsInvitation.map(address => <li key={address}>
              <span>{address} needs a guest invitation.</span>
              <button type="button" disabled={pending || !level}
                onClick={() => void confirm({ email: address })}>{`Invite ${address} as a guest`}</button>
            </li>)}
          </ul> : null}
          {delivery.invitationsSent.map(address => (
            <p role="status" key={address}>Invited {address}. The message will arrive after they accept.</p>
          ))}
        </>
      ) : null}
      {error ? <p role="alert">{errorMessage(error)}</p> : null}
    </section>
  );
}
