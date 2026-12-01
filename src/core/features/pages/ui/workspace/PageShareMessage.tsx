import { useRef, useState } from "react";
import { limits } from "../../../../../../seed.json";
import { mutate, operationKey, errorMessage } from "../../../../client/transport";
import type { PageShareResult } from "../../../sharing/page-shares";

interface Recipient {
  kind: "member" | "group" | "email";
  id: string;
  label: string;
}

interface ShareDelivery extends PageShareResult {
  key: string;
}

export function PageShareMessage({ pageId, options, levels, onGrant }: {
  pageId: string;
  options: Recipient[];
  levels: string[];
  onGrant: () => void;
}) {
  const [recipients, setRecipients] = useState<Recipient[]>([]);
  const [email, setEmail] = useState("");
  const [note, setNote] = useState("");
  const [delivery, setDelivery] = useState<ShareDelivery>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>();
  const shareAttempt = useRef<{ signature: string; key: string } | null>(null);
  const grantAttempts = useRef(new Map<string, string>());
  const level = ["view", "comment", "edit", "full"].find(candidate => levels.includes(candidate));

  function add(recipient: Recipient) {
    setRecipients(current => current.some(item => item.kind === recipient.kind && item.id === recipient.id)
      ? current
      : [...current, recipient]);
  }

  async function send() {
    const targets = recipients.map(({ kind, id }) => kind === "email" ? { kind, email: id } : { kind, id });
    const address = email.trim().toLowerCase();
    if (address && !targets.some(target => target.kind === "email" && target.email === address)) {
      targets.push({ kind: "email", email: address });
    }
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
      setDelivery({ key, ...value });
      setRecipients([]);
      setEmail("");
      setNote("");
      shareAttempt.current = null;
      grantAttempts.current.clear();
    } catch (cause) {
      setError(cause);
    } finally {
      setPending(false);
    }
  }

  async function grant(id: string) {
    if (!delivery || !level) return;
    const key = grantAttempts.current.get(id) ?? operationKey();
    grantAttempts.current.set(id, key);
    setPending(true);
    setError(undefined);
    try {
      await mutate("/api/sharing", {
        operationKey: key,
        targetKind: "page",
        targetId: pageId,
        principalKind: "member",
        principalId: id,
        level,
        shareOperationKey: delivery.key,
      });
      setDelivery({
        ...delivery,
        sent: delivery.sent + 1,
        needsAccess: delivery.needsAccess.filter(recipient => recipient.id !== id),
      });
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
          <select value="" disabled={pending || recipients.length >= 50} onChange={event => {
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
          Recipient email address (optional)
          <input type="email" maxLength={254} value={email} disabled={pending || recipients.length >= 50}
            onChange={event => setEmail(event.target.value)} />
        </label>
        <label>
          Message (optional)
          <textarea value={note} onChange={event => setNote(event.target.value)}
            disabled={pending} maxLength={limits.shareNoteCharacters} rows={3} />
        </label>
        <button className="primary-button" type="submit" disabled={pending || (!recipients.length && !email.trim())}>
          Send to inbox
        </button>
      </form>
      {delivery ? (
        <>
          <p role="status">{delivery.sent === 1 ? "Shared to 1 inbox." : `Shared to ${delivery.sent} inboxes.`}</p>
          {delivery.needsAccess.length ? <ul className="grant-list">
            {delivery.needsAccess.map(recipient => <li key={recipient.id}>
              <span>{recipient.displayName} needs access.</span>
              <button type="button" disabled={pending || !level}
                onClick={() => void grant(recipient.id)}>{`Grant access to ${recipient.displayName} and send`}</button>
            </li>)}
          </ul> : null}
          {delivery.needsInvitation.map(address => <p key={address}>{address} needs a guest invitation.</p>)}
        </>
      ) : null}
      {error ? <p role="alert">{errorMessage(error)}</p> : null}
    </section>
  );
}
