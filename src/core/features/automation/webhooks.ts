import type { Context } from "hono";
import seed from "../../../../seed.json";
import { featureContext } from "../../app/feature-context";
import { enforceRateLimit } from "../../app/http-security";
import { ApiProblem } from "../../app/problems";
import type { AppEnvironment } from "../../app/types";
import { sessionDigest } from "../../platform/auth/token";
import { database } from "../databases/repository";
import { requireRequestManager } from "../page-status/request-access";
import { listPages } from "../pages/tree";
import { requireStepUp } from "../session/step-up";
import { admitAutomationEvent } from "./jobs";
import { authorizeDefinition, ruleRow } from "./service";
import type { RuleDefinition, RuleRow, WebhookTrigger } from "./types";

const maxBodyBytes = 1024 * 1024;
const encoder = new TextEncoder();
type Rejection = "unsigned" | "invalid-signature" | "replayed";
const signatureRequired = () => new ApiProblem(401, "WEBHOOK_SIGNATURE_REQUIRED", "A valid webhook signature is required.");

function ruleTrigger(rule: RuleRow): WebhookTrigger | undefined {
  const trigger = JSON.parse(rule.trigger_json) as RuleDefinition["trigger"];
  return trigger.event === "webhook" ? trigger.webhook : undefined;
}

function signingSecret(sessionSecret: string, rule: RuleRow) {
  // The installation secret stays private. An edit rotates only this rule's derived secret.
  return sessionDigest(sessionSecret, JSON.stringify(["automation-webhook:v1", rule.workspace_id, rule.id, rule.revision_id]));
}

export async function webhookSourcePages(c: Context<AppEnvironment>, databaseId: string) {
  const ctx = featureContext(c);
  await database(ctx, databaseId, "edit");
  const { items } = await listPages(ctx, undefined, undefined, databaseId);
  return c.json({ items: items.map(({ id, title }) => ({ id, title })) });
}

export async function webhookCredentials(c: Context<AppEnvironment>, id: string) {
  const ctx = featureContext(c);
  const rule = await ruleRow(ctx, id, true);
  await authorizeDefinition(ctx, rule);
  const trigger = ruleTrigger(rule);
  if (!trigger) throw new ApiProblem(404, "NOT_FOUND", "Not found.");
  await requireRequestManager(ctx, trigger.pageId);
  await requireStepUp(c, "credentials:mint");
  return c.json({
    path: `/api/automation/webhooks/${rule.id}`,
    secret: await signingSecret(c.get("runtimeConfig").sessionSecret, rule),
  });
}

export async function receiveWebhook(c: Context<AppEnvironment>, id: string) {
  await enforceRateLimit(c, "automation-webhook", seed.limits.publicRequestsPerIpPerMinute);
  const db = c.env.DB;
  const rule = await db.prepare("SELECT * FROM automation_rules WHERE id=?").bind(id).first<RuleRow>();
  const trigger = rule && ruleTrigger(rule);
  if (!rule || !trigger) throw signatureRequired();

  const now = new Date().toISOString();
  const reject = async (reason: Rejection): Promise<never> => {
    // Aggregate untrusted traffic by hour. No body, signature, or provider header enters the log.
    await db.prepare(`INSERT INTO automation_webhook_rejections (rule_id, hour, reason, last_at, count)
      VALUES (?,?,?,?,1) ON CONFLICT(rule_id, hour, reason) DO UPDATE SET count=count+1,last_at=MAX(last_at,excluded.last_at)`)
      .bind(rule.id, now.slice(0, 13), reason, now).run();
    if (reason === "replayed") throw new ApiProblem(409, "WEBHOOK_REPLAYED", "This delivery was already received.");
    throw signatureRequired();
  };

  const header = c.req.header("x-hub-signature-256");
  if (!header) return reject("unsigned");
  const match = /^sha256=([0-9a-f]{64})$/.exec(header);
  if (!match) return reject("invalid-signature");

  const body = await readBody(c.req.raw);
  const secret = await signingSecret(c.get("runtimeConfig").sessionSecret, rule);
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  const signature = Uint8Array.from(match[1].match(/../g)!, byte => parseInt(byte, 16));
  if (!(await crypto.subtle.verify("HMAC", key, signature, body))) return reject("invalid-signature");

  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
  } catch {
    throw new ApiProblem(400, "INVALID_WEBHOOK_BODY", "Send a valid JSON webhook body.");
  }
  if (!matchesEvent(trigger.eventName, payload)) return c.json({ status: "ignored" });

  // The provider delivery header is unsigned. Use the authenticated bytes as the durable event identity.
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", body));
  const eventKey = `webhook:${Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("")}`;
  const admitted = await admitAutomationEvent({ db, now, actor: { workspaceId: rule.workspace_id } }, rule, {
    event: "webhook",
    key: eventKey,
    ruleId: rule.id,
    pageId: trigger.pageId,
    occurredAt: now,
  });
  if (admitted.duplicate) return reject("replayed");
  if (admitted.jobId) {
    // Cron also drains these same committed jobs if the queue wake-up is unavailable.
    try { await c.env.JOBS.send({ type: "automation.drain" }); }
    catch { console.error("Slate automation queue wake-up failed. The scheduled drain will retry."); }
  }
  return c.json({ status: "accepted" }, 202);
}

function matchesEvent(eventName: string, payload: unknown) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return false;
  if (eventName !== "pull-request-merged") return "event" in payload && payload.event === eventName;
  return "action" in payload && payload.action === "closed" &&
    "pull_request" in payload && !!payload.pull_request && typeof payload.pull_request === "object" &&
    "merged" in payload.pull_request && payload.pull_request.merged === true;
}

async function readBody(request: Request): Promise<ArrayBuffer> {
  const tooLarge = () => new ApiProblem(413, "BODY_TOO_LARGE", "The webhook body exceeds 1 MiB.");
  if (Number(request.headers.get("content-length")) > maxBodyBytes) throw tooLarge();
  const reader = request.body?.getReader();
  if (!reader) return new ArrayBuffer(0);
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maxBodyBytes) {
        await reader.cancel();
        throw tooLarge();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes.buffer;
}

export async function pruneWebhookRejections(db: D1Database, now: string) {
  const cutoff = new Date(Date.parse(now) - 7 * 86_400_000).toISOString().slice(0, 13);
  await db.prepare("DELETE FROM automation_webhook_rejections WHERE hour<?").bind(cutoff).run();
}
