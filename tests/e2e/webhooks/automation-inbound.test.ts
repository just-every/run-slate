import { env, SELF } from "cloudflare:test";
import { expect, test } from "vitest";
import { scheduledAutomation } from "../../../src/core/features/automation/events";
import { createUlid } from "../../../src/core/shared/ulid";
import { apiFixture } from "../public-api/support";
import { seedMember, seedWorkspace, sessionFor } from "../setup/fixtures";
import { resetDeployment } from "../setup/reset-deployment";

const origin = "https://slate.test";
const rules = "/api/automation";

async function sign(body: string, secret: string) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const bytes = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(body)));
  return `sha256=${Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("")}`;
}

test("AUTO-007 signed webhook requests review once and logs unsigned and replayed deliveries", async () => {
  await resetDeployment();
  const f = await apiFixture();
  const request = async (path: string, method = "GET", cookie?: string, data?: unknown) => {
    const response = await SELF.fetch(origin + path, {
      method,
      headers: { ...(cookie ? { cookie } : {}), ...(data ? { "content-type": "application/json" } : {}) },
      body: data ? JSON.stringify(data) : undefined,
    });
    return { status: response.status, data: await response.json<any>(), headers: response.headers };
  };
  const owner = f.cookies[f.owner]!;
  const actor = f.cookies[f.member]!;
  const database = await request("/api/databases", "POST", owner, {
    operationKey: createUlid(), title: "Release documentation", containerId: f.containerId,
  });
  expect(database.status).toBe(201);
  const databaseId = database.data.value.id;
  const record = await request(`/api/databases/${databaseId}/records`, "POST", owner, {
    operationKey: createUlid(), title: "Release notes", values: {},
  });
  expect(record.status).toBe(201);
  const pageId = record.data.value.pageId;
  const decoy = await request("/api/pages", "POST", owner, {
    operationKey: createUlid(), containerId: f.containerId, title: "Unrelated page",
  });
  expect(decoy.status).toBe(200);

  const input = {
    operationKey: createUlid(), name: "Review after merge", scope: "source", sourceDatabaseId: databaseId,
    trigger: { event: "webhook", webhook: { eventName: "pull-request-merged", pageId } },
    conditions: [],
    actions: [{ type: "request-review", assigneeKind: "member", assigneeId: f.owner, dueInDays: 7, note: "Check the release notes." }],
  };
  const outOfScope = await request(rules, "POST", actor, {
    ...input, operationKey: createUlid(),
    trigger: { ...input.trigger, webhook: { ...input.trigger.webhook, pageId: decoy.data.value.pageId } },
  });
  expect(outOfScope).toMatchObject({ status: 403, data: { code: "AUTOMATION_SCOPE" } });
  const saved = await request(rules, "POST", actor, input);
  expect(saved.status, JSON.stringify(saved.data)).toBe(201);
  const ruleId = saved.data.value.id;
  const credentialsPath = `${rules}/${ruleId}/webhook-credentials`;
  expect((await request(credentialsPath, "POST")).status).toBe(401);
  expect((await request(credentialsPath, "POST", owner)).status).toBe(403);
  const { workspaceId } = await seedWorkspace({ name: "Other company" });
  const { memberId } = await seedMember(workspaceId, {
    role: "owner", email: "other-company@example.test", displayName: "Other company owner",
  });
  const outsider = await sessionFor(memberId, { freshProof: true });
  expect((await request(credentialsPath, "POST", outsider)).status).toBe(401);
  expect((await request(`${rules}/${ruleId}/runs`, "GET", outsider)).status).toBe(401);
  expect((await request(`${rules}/sources/${databaseId}/webhook-pages`, "GET", outsider)).status).toBe(401);
  const credential = await request(credentialsPath, "POST", actor);
  expect(credential.status).toBe(200);
  expect(credential.headers.get("cache-control")).toBe("no-store");
  const { path, secret } = credential.data as { path: string; secret: string };
  expect(typeof secret === "string" && secret.length === 64).toBe(true);
  expect(path).toBe(`${rules}/webhooks/${ruleId}`);
  expect((await request(path)).status).toBe(401);
  expect(JSON.stringify((await request(rules, "GET", actor)).data).includes(secret)).toBe(false);

  // Sign the exact bytes, including formatting and UTF-8. Extra signed content
  // still has no authority to select a page, reviewer, or review note.
  const fixture = {
    action: "closed", number: 81, pull_request: { merged: true, title: "Résumé updates" },
    pageId: decoy.data.value.pageId, assigneeId: f.other, note: "External payload",
  };
  const body = JSON.stringify(fixture, null, 2);
  const signature = await sign(body, secret);
  const deliver = async (deliveryBody: string, digest?: string, deliveryId = "synthetic-delivery") => {
    const response = await SELF.fetch(origin + path, {
      method: "POST", body: deliveryBody,
      headers: {
        "content-type": "application/json", "x-github-event": "pull_request", "x-github-delivery": deliveryId,
        ...(digest ? { "x-hub-signature-256": digest } : {}),
      },
    });
    const data = await response.json<{ code?: string; status?: string }>();
    return { status: response.status, data };
  };
  expect(await deliver(body)).toMatchObject({ status: 401, data: { code: "WEBHOOK_SIGNATURE_REQUIRED" } });
  const unknown = await request(`${rules}/webhooks/${createUlid()}`, "POST");
  expect(unknown).toMatchObject({ status: 401, data: { code: "WEBHOOK_SIGNATURE_REQUIRED" } });
  expect(await deliver(body + " ", signature)).toMatchObject({ status: 401, data: { code: "WEBHOOK_SIGNATURE_REQUIRED" } });
  const unmerged = JSON.stringify({ ...fixture, pull_request: { merged: false } });
  expect(await deliver(unmerged, await sign(unmerged, secret))).toEqual({ status: 200, data: { status: "ignored" } });
  const deliveries = await Promise.all([deliver(body, signature), deliver(body, signature, "changed-unsigned-id")]);
  expect(deliveries.map(response => response.status).sort()).toEqual([202, 409]);
  expect(deliveries.find(response => response.status === 409)?.data.code).toBe("WEBHOOK_REPLAYED");
  await scheduledAutomation(env);
  expect(await deliver(body, signature, "later-replay")).toMatchObject({ status: 409, data: { code: "WEBHOOK_REPLAYED" } });

  const reviews = await request(`/api/status/requests/page/${pageId}`, "GET", owner);
  expect(reviews.data.items).toHaveLength(1);
  const review = reviews.data.items[0];
  expect(review).toMatchObject({ pageId, requesterId: f.member, assigneeId: f.owner, note: "Check the release notes.", state: "pending" });
  expect((await request(`/api/status/requests/page/${decoy.data.value.pageId}`, "GET", owner)).data.items).toEqual([]);
  const logPath = `${rules}/${ruleId}/runs`;
  const log = (await request(logPath, "GET", actor)).data;
  const runs = log.items.filter((run: { trigger: { event?: string } }) => run.trigger.event === "webhook");
  expect(runs).toHaveLength(1);
  expect(runs[0]).toMatchObject({
    state: "success", actor: { id: f.member }, records: [{ id: pageId }],
    receipts: [{ state: "confirmed", receipt: { value: { id: review.id } } }],
  });
  expect(JSON.stringify(log).includes("External payload")).toBe(false);
  for (const [reason, count] of [["unsigned", 1], ["invalid-signature", 1], ["replayed", 2]]) {
    expect(log.webhookRejections.filter((entry: { reason: string }) => entry.reason === reason)
      .reduce((sum: number, entry: { count: number }) => sum + entry.count, 0)).toBe(count);
  }
  expect((await request(logPath, "GET", owner)).status).toBe(403);

  const renamed = await request(rules, "POST", actor, {
    ...input, name: "Review after deployment", id: ruleId, expectedRevisionId: saved.data.value.revisionId,
    operationKey: createUlid(), trigger: { event: "webhook", webhook: { eventName: "release-ready", pageId } },
  });
  expect(renamed.status).toBe(201);
  const rotated = await request(credentialsPath, "POST", actor);
  expect(rotated.status).toBe(200);
  const nextSecret = rotated.data.secret as string;
  expect(nextSecret !== secret).toBe(true);
  const next = JSON.stringify({ event: "release-ready", id: "synthetic-release" });
  expect(await deliver(next, await sign(next, secret))).toMatchObject({ status: 401, data: { code: "WEBHOOK_SIGNATURE_REQUIRED" } });
  expect(await deliver(body, await sign(body, nextSecret))).toEqual({ status: 200, data: { status: "ignored" } });

  // Revoke inherited page editing while retaining the rule's source database
  // edit grant and a page view grant. The webhook still cannot request review.
  const view = await request("/api/sharing", "POST", owner, {
    operationKey: createUlid(), targetKind: "page", targetId: pageId, principalKind: "member", principalId: f.member, level: "view",
  });
  expect(view.status).toBe(200);
  expect((await request("/api/sharing", "POST", owner, {
    operationKey: createUlid(), targetKind: "page", targetId: pageId, principalKind: "member", principalId: f.owner, level: "full",
  })).status).toBe(200);
  const page = await request(`/api/pages/${pageId}`, "GET", owner);
  const restricted = await request(`/api/sharing/pages/${pageId}/inheritance`, "PUT", owner, {
    operationKey: createUlid(), expectedRevisionId: page.data.page.revisionId, restricted: true,
  });
  expect(restricted.status).toBe(200);
  expect((await request(`/api/pages/${pageId}`, "GET", actor)).data.permissions.canEdit).toBe(false);
  expect((await request(credentialsPath, "POST", actor)).status).toBe(403);
  expect((await deliver(next, await sign(next, nextSecret), "custom-release")).status).toBe(202);
  await scheduledAutomation(env);
  const after = await request(`/api/status/requests/page/${pageId}`, "GET", owner);
  expect(after.status, JSON.stringify(after.data)).toBe(200);
  expect(after.data.items).toHaveLength(1);
  expect((await request(logPath, "GET", actor)).data.items).toEqual(expect.arrayContaining([
    expect.objectContaining({ state: "no-action", detail: { skipped: true } }),
  ]));
});
