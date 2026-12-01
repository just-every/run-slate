import { useState, type MouseEvent } from "react";
import { useResource } from "../../../client/useResource";
import { mutate, operationKey, errorMessage } from "../../../client/transport";
import { RequestState } from "../../../app/ui/RequestState";
import { TopBar } from "../../../app/ui/header/TopBar";
import { PageTitle } from "../../../app/ui/header/PageTitle";
import { useWorkspace } from "../../../app/ui/WorkspaceContext";
import { displayDate } from "../../../app/ui/displayDate";
import { knowledgeDigestActions, type KnowledgeDigestItem } from "../knowledge-digest-types";
interface Notice {
  id: string;
  title: string | null;
  event: string;
  href: string;
  createdAt: string;
  period: string;
  readAt: string | null;
  detail?: { outcome?: string; verificationRules?: { unverified: number; flagged: number; pages: { id: string; title: string; change: string }[] }; knowledgeDigest?: KnowledgeDigestItem[] };
}
/** STAT-007: one coalesced notice per owner and run, counts and titles only. */
function rulesSummary(rules: { unverified: number; flagged: number }) {
  const parts = [rules.unverified ? `unverified ${rules.unverified}` : "", rules.flagged ? `flagged ${rules.flagged}` : ""].filter(Boolean);
  return `Verification rules ${parts.join(" and ")} ${rules.unverified + rules.flagged === 1 ? "page" : "pages"} you own`;
}
export function WorkspaceInbox() {
  const { localDevelopment } = useWorkspace();
  const [audience, setAudience] = useState("");
  const [cursor, setCursor] = useState<string>();
  const resource = useResource<{
    items: Notice[];
    unreadCount: number;
    nextCursor?: string;
  }>(
    `/api/notifications?audience=${audience}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
  );
  const [error, setError] = useState<unknown>();
  const periods = new Map<string, Notice[]>();
  for (const item of resource.data?.items ?? []) {
    const entries = periods.get(item.period) ?? [];
    entries.push(item);
    periods.set(item.period, entries);
  }
  async function act(action: string, id?: string) {
    try {
      await mutate("/api/notifications/actions", {
        operationKey: operationKey(),
        action,
        id,
      });
      resource.reload();
    } catch (cause) {
      setError(cause);
    }
  }
  async function openNotice(id: string, href?: string) {
    try {
      const receipt = await mutate<{ value: { href: string } }>("/api/notifications/actions", {
        operationKey: operationKey(), action: "read", id,
      });
      window.location.assign(href ?? receipt.value.href);
    } catch (cause) {
      setError(cause);
    }
  }
  function openDigestItem(event: MouseEvent<HTMLAnchorElement>, item: Notice, href: string) {
    if (item.readAt || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    void openNotice(item.id, href);
  }
  return (
    <>
      <TopBar trail={[{ label: "Inbox" }]} />
      <section className="main">
        <PageTitle>For your attention.</PageTitle><p className="page-lede">{resource.data?.unreadCount??0} unread notifications</p>
        <div className="control-row page-rule inbox-controls">
          <select
            aria-label="Notification audience"
            value={audience}
            onChange={(event) => {
              setAudience(event.target.value);
              setCursor(undefined);
            }}
          >
            <option value="">All notifications</option>
            <option value="direct">Direct to you</option>
            <option value="watched">Watching</option>
          </select>
          <button type="button" onClick={() => void act("read-all")}>
            Mark all read
          </button>
          <button type="button" onClick={() => void act("archive-read")}>
            Archive read
          </button>
        </div>
        <RequestState
          loading={resource.loading}
          error={resource.error}
          retry={resource.reload}
        >
          {[...periods].map(([period, items]) => (
            <section key={period} aria-label={`Notifications for ${period}`}>
              <h2 className="inbox-period section-label"><time dateTime={period}>{new Date(`${period}T12:00:00Z`).toLocaleDateString(undefined, { dateStyle: "long", timeZone: "UTC" })}</time></h2>
              <ul className="outcome-list">
                {items.map((item) => (
                  <li key={item.id}>
                    {item.detail?.knowledgeDigest ? (
                      <article className="inbox-digest">
                        <h3>{item.title}{!item.readAt ? <span className="outcome-kind"> · Unread</span> : null}</h3>
                        <time dateTime={item.createdAt}>{displayDate(item.createdAt, true)}</time>
                        <ul className="inbox-digest-actions">
                          {item.detail.knowledgeDigest.map(({ pageId, action, title, href }) => (
                            <li key={`${pageId}:${action}`}>
                              <span>{knowledgeDigestActions[action].reason}</span>
                              <a href={href} onClick={event => openDigestItem(event, item, href)}>{knowledgeDigestActions[action].label} · {title}</a>
                            </li>
                          ))}
                        </ul>
                        {!item.readAt ? <button type="button" className="text-button" onClick={() => void act("read", item.id)}>Mark digest read</button> : null}
                      </article>
                    ) : <a href={item.href} onClick={event => {event.preventDefault();void openNotice(item.id);}}>
                      <span className="outcome-kind">
                        {item.event.replaceAll("-", " ")}
                        {!item.readAt ? " · Unread" : ""}
                      </span>
                      <h3>{item.title ?? (item.detail?.verificationRules ? rulesSummary(item.detail.verificationRules) : "Workspace update")}</h3>
                      {item.detail?.verificationRules ? <p>{item.detail.verificationRules.pages.map(page => `${page.title} (${page.change})`).join(", ")}</p> : null}
                      {localDevelopment && item.detail?.outcome ? <p>{item.detail.outcome}</p> : null}
                      <time dateTime={item.createdAt}>{displayDate(item.createdAt, true)}</time>
                    </a>}
                  </li>
                ))}
              </ul>
            </section>
          ))}
          {resource.data?.items.length === 0 ? (
            <p>You’re all caught up.</p>
          ) : null}
          {resource.data?.nextCursor ? (
            <div className="list-paging"><button
              type="button"
              className="text-button"
              onClick={() => setCursor(resource.data!.nextCursor)}
            >
              Older notifications →
            </button></div>
          ) : null}
        </RequestState>
        {error ? <p role="alert">{errorMessage(error)}</p> : null}
      </section>
    </>
  );
}
