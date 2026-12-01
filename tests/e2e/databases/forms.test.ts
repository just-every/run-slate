import { env } from "cloudflare:test";
import { beforeEach, expect, test, vi } from "vitest";
import { createApi } from "../../../src/core/app/hono";
import { scheduledAutomation } from "../../../src/core/features/automation/events";
import { resolveForm } from "../../../src/core/features/databases/forms/service";
import { installationPolicy } from "../../../src/core/features/portability/installation";
import { createMemberRepository } from "../../../src/core/features/session/repository";
import { seedContainer, seedContainerGrant, seedMember, seedWorkspace, sessionFor } from "../setup/fixtures";
import { resetDeployment } from "../setup/reset-deployment";
import { captureMail } from "../helpers/mail-edge";

beforeEach(resetDeployment);

test("DB-013 — form routes admit the intended audience and commit one mapped record and automation per accepted response", async () => {
  const { workspaceId } = await seedWorkspace();
  const ownerId = (await seedMember(workspaceId, { role: "owner", email: "owner@slate.test", displayName: "Owner", isSetupOwner: true })).memberId;
  const guestId = (await seedMember(workspaceId, { role: "member", email: "guest@slate.test", displayName: "Guest", isGuest: true })).memberId;
  const otherGuestId = (await seedMember(workspaceId, { role: "member", email: "other@slate.test", displayName: "Other guest", isGuest: true })).memberId;
  const memberId = (await seedMember(workspaceId, { role: "member", email: "member@slate.test", displayName: "Member" })).memberId;
  const owner = await sessionFor(ownerId, { freshProof: true });
  const guest = await sessionFor(guestId);
  const otherGuest = await sessionFor(otherGuestId);
  const member = await sessionFor(memberId);
  const { workspaceId: foreignWorkspace } = await seedWorkspace({ name: "Independent workspace" });
  const { memberId: foreignMemberId } = await seedMember(foreignWorkspace, { role: "owner", email: "foreign-owner@slate.test", displayName: "Foreign owner" });
  const foreignMember = await sessionFor(foreignMemberId, { freshProof: true });
  const { containerId, revisionId: containerRevisionId } = await seedContainer(workspaceId, { visibility: "private", ownerMemberId: ownerId });
  await seedContainerGrant(containerId, { principalKind: "member", principalId: ownerId, level: "full" });
  const app = createApi();
  const origin = "https://slate.test";
  const bindings = { ...env, SLATE_PROFILE: undefined, PUBLIC_PAGE_HOST: new URL(origin).host };
  const call = (path: string, init?: RequestInit, runtime = bindings) => app.request(origin + path, init, runtime);
  const api = (path: string, body?: unknown, cookie = owner) => call("/api" + path, {
    method: body ? "POST" : "GET",
    headers: { cookie, origin, "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const okay = async (path: string, body?: unknown) => {
    const response = await api(path, body);
    const result = await response.json<any>();
    expect(response.status, JSON.stringify(result)).toBeLessThan(300);
    return result;
  };
  const operation = () => ({ operationKey: crypto.randomUUID() });
  const db = (await okay("/databases", { ...operation(), containerId, title: "Private project tracker" })).value;
  const databasePath = `/databases/${db.id}`;
  const settings = `${databasePath}/forms`;
  let revision = db.revisionId;
  const field = async (id: string, name: string, type: string, position: number, config = {}) => {
    revision = (await okay(`${databasePath}/fields`, { ...operation(), expectedRevisionId: revision, field: { id, name, type, config, position } })).value.revisionId;
  };
  await field("topic", "Private topic field", "select", 0, { options: ["Bug", "Idea"] });
  await field("details", "Private details field", "text", 1);
  await field("processed", "Processed", "checkbox", 2);
  await field("unmapped", "Internal notes", "text", 3);
  await okay(`${databasePath}/views`, {
    ...operation(), expectedRevisionId: revision,
    view: { id: "intake-view", name: "Intake", layout: "table", filters: [], sorts: [], groups: [], calculations: {}, display: {}, position: 0 },
  });

  const rule = (await okay("/automation", {
    ...operation(), name: "Mark intake processed", scope: "source", sourceDatabaseId: db.id,
    trigger: { event: "form-submitted" }, conditions: [], actions: [{ type: "edit-fields", values: { processed: true } }],
  })).value;
  const recordRule = (await okay("/automation", {
    ...operation(), name: "Watch record creation", scope: "source", sourceDatabaseId: db.id,
    trigger: { event: "record-created" }, conditions: [], actions: [],
  })).value;

  const questions = [
    { fieldId: "topic", label: "Request type", help: "Choose the best match.", required: true, when: null },
    { fieldId: "details", label: "Steps to reproduce", help: "Give one example.", required: true, when: { fieldId: "topic", equals: "Bug" } },
  ];
  const draft = { title: "Project intake", audience: "guests", guestEmails: ["guest@slate.test"], questions, expectedRevisionId: null };
  expect((await api(settings, undefined, member)).status).toBe(404);
  expect((await api(settings, { ...operation(), ...draft }, foreignMember)).status).toBe(401);
  const mail = captureMail();
  try {
    const unconfirmed = await api(settings, { ...operation(), ...draft }, await sessionFor(ownerId));
    expect(unconfirmed.status).toBe(403);
    expect(await unconfirmed.json()).toMatchObject({ code: "STEP_UP_REQUIRED" });
  } finally { mail.restore(); }
  const invalid = await api(settings, { ...operation(), ...draft, questions: [questions[1], questions[0]] });
  expect(await invalid.json()).toMatchObject({ code: "INVALID_FORM_MAPPING" });

  const published = (await okay(settings, { ...operation(), ...draft })).value;
  const href = published.href as string;
  const getForm = (cookie?: string) => call(href, { headers: cookie ? { cookie } : {} });
  for (const denied of [undefined, member, otherGuest, foreignMember]) expect((await getForm(denied)).status).toBe(404);
  expect((await api(databasePath, undefined, guest)).status).toBe(404);
  const foreignActor = await createMemberRepository(bindings.DB).getMember(foreignMemberId);
  expect(foreignActor?.workspaceId).toBe(foreignWorkspace);
  await expect(resolveForm({ db: bindings.DB, files: bindings.FILES, jobs: bindings.JOBS, now: new Date().toISOString() },
    href.split("/").at(-1)!, foreignActor!)).rejects.toMatchObject({ status: 404 });

  const liveGuestSettings = await bindings.DB.prepare("SELECT * FROM database_forms WHERE database_id=?")
    .bind(db.id).first<Record<string, string | null>>();
  expect(liveGuestSettings).toMatchObject({ guest_ids_json: JSON.stringify([guestId]), closed_at: null });
  expect((await installationPolicy(bindings.DB)).exportRow("database_forms", liveGuestSettings!)).toEqual({
    ...liveGuestSettings, closed_at: "1970-01-01T00:00:00.000Z",
  });

  const readForm = async (response: Response) => {
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    expect(response.headers.has("set-cookie")).toBe(false);
    const page = await response.text();
    const hidden = Object.fromEntries([...page.matchAll(/type="hidden" name="([^"]+)" value="([^"]+)"/g)].map(([, name, value]) => [name, value]));
    expect(page).toContain("Choose the best match.");
    expect(page).toContain('data-source="0" data-equals="Bug" hidden');
    expect(page).not.toContain("Private project tracker");
    expect(page).not.toContain("Internal notes");
    return hidden;
  };
  const postForm = (data: Record<string, string>, ip: string, cookie?: string, runtime = bindings) => call(href, {
    method: "POST", headers: { origin, "cf-connecting-ip": ip, ...(cookie ? { cookie } : {}) }, body: new URLSearchParams(data),
  }, runtime);

  const guestForm = await readForm(await getForm(guest));
  const guestAnswers = { ...guestForm, "record-name": "Guest bug", "answer-0": "Bug", "answer-1": "Steps supplied by guest", unmapped: "Injected" };
  const required = await postForm({ ...guestAnswers, "answer-1": "" }, "198.51.100.1", guest);
  expect(required.status).toBe(400);
  expect(await required.text()).toContain("Answer “Steps to reproduce”.");
  expect((await postForm(guestAnswers, "198.51.100.1", otherGuest)).status).toBe(404);
  expect((await postForm(guestAnswers, "198.51.100.1", guest)).status).toBe(303);
  expect((await postForm(guestAnswers, "198.51.100.1", guest)).status).toBe(303);

  const publicForm = (await okay(settings, {
    ...operation(), ...draft, expectedRevisionId: published.revisionId, audience: "anonymous", guestEmails: [],
  })).value;
  expect(publicForm.href).toBe(href);
  const guide = (await okay("/pages", { ...operation(), containerId, title: "Existing public guide" })).value;
  await okay(`/publishing/${guide.pageId}`, {
    ...operation(), expectedRevisionId: guide.revisionId, host: new URL(origin).host, slug: "forms/existing-guide",
  });
  const publicGuide = await call("/p/forms/existing-guide");
  expect(publicGuide.status).toBe(200);
  expect(await publicGuide.text()).toContain("Existing public guide");
  expect((await postForm({ ...guestAnswers, submission: crypto.randomUUID() }, "198.51.100.9")).status).toBe(409);
  const anonymous = await readForm(await getForm());
  const anonymousAnswers = { ...anonymous, "record-name": "Anonymous idea", "answer-0": "Idea", "answer-1": "Hidden answer should be ignored" };
  const trapped = { ...anonymousAnswers, submission: crypto.randomUUID(), "record-name": "Spam", website: "https://spam.test" };
  expect((await postForm(trapped, "198.51.100.3")).status).toBe(400);
  // Consume the per-address budget with refused requests. The next valid response must not create a record.
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  try {
    for (let i = 0; i < 10; i++) expect((await postForm(trapped, "198.51.100.4")).status).toBe(400);
    const throttled = await postForm({ ...anonymousAnswers, submission: crypto.randomUUID(), "record-name": "Rate limited" }, "198.51.100.4");
    expect(throttled.status).toBe(429);
    expect(throttled.headers.get("retry-after")).toBe("60");
  } finally { clock.mockRestore(); }

  const config = { ...bindings, TURNSTILE_SITE_KEY: "test-site", TURNSTILE_SECRET_KEY: "test-secret" };
  const challenged = await call(href, undefined, config);
  const challengePage = await challenged.text();
  expect(challenged.status).toBe(200);
  expect(challengePage).toContain("Load spam check");
  expect(challengePage).not.toContain("test-secret");
  expect(challengePage).not.toContain('<script src="https://challenges.cloudflare.com');
  const noProof = await postForm({ ...anonymousAnswers, submission: crypto.randomUUID() }, "198.51.100.5", undefined, config);
  expect(noProof.status).toBe(400);
  expect(await noProof.text()).toContain("Complete the spam check");
  let challengeHostname = "other.test";
  let revokePublicLinksDuringCheck = false;
  const verify = vi.spyOn(globalThis, "fetch").mockImplementation(async (_request, init) => {
    expect(_request).toBe("https://challenges.cloudflare.com/turnstile/v0/siteverify");
    expect((init?.body as URLSearchParams).get("remoteip")).toBe("198.51.100.2");
    if (revokePublicLinksDuringCheck) {
      await okay("/sharing/container-settings", {
        ...operation(), id: containerId, expectedRevisionId: containerRevisionId,
        visibility: "private", guestAccess: "allowed", publicLinkAccess: "forbidden", anonymousAccess: "allowed",
      });
    }
    return Response.json({ success: true, action: "database_form", hostname: challengeHostname, cdata: href.split("/").at(-1) });
  });
  try {
    const verified = { ...anonymousAnswers, "cf-turnstile-response": "synthetic-challenge" };
    expect((await postForm(verified, "198.51.100.2", undefined, config)).status).toBe(400);
    challengeHostname = "slate.test";
    expect((await postForm(verified, "198.51.100.2", undefined, config)).status).toBe(303);
    revokePublicLinksDuringCheck = true;
    const closedDuringCheck = await postForm({
      ...verified, submission: crypto.randomUUID(), "record-name": "Blocked during verification",
    }, "198.51.100.2", undefined, config);
    expect(closedDuringCheck.status).toBe(404);
    expect(await closedDuringCheck.text()).not.toContain(draft.title);
    expect(verify).toHaveBeenCalledTimes(3);
  } finally { verify.mockRestore(); }

  expect((await getForm()).status).toBe(404);
  expect((await postForm({ ...anonymousAnswers, submission: crypto.randomUUID(), "record-name": "Blocked by policy" }, "198.51.100.6")).status).toBe(404);

  await scheduledAutomation(bindings);
  await scheduledAutomation(bindings);
  const { records } = await okay(`${databasePath}/views/intake-view`);
  expect(records).toHaveLength(2);
  expect(records.find((record: any) => record.title === "Guest bug").values).toEqual({ topic: "Bug", details: "Steps supplied by guest", processed: true, unmapped: null });
  expect(records.find((record: any) => record.title === "Anonymous idea").values).toEqual({ topic: "Idea", details: null, processed: true, unmapped: null });
  const eventRuns = async (ruleId: string) => (await okay(`/automation/${ruleId}/runs`)).items
    .filter((run: { state: string }) => run.state !== "configuration-changed");
  const runs = await eventRuns(rule.id);
  expect(runs).toHaveLength(2);
  expect(runs.map((run: any) => run.state)).toEqual(["success", "success"]);
  expect(runs.map((run: any) => run.trigger.pageId).sort()).toEqual(records.map((record: any) => record.pageId).sort());
  expect(await eventRuns(recordRule.id)).toHaveLength(2);

  const internal = (await okay(settings, {
    ...operation(), ...draft, expectedRevisionId: publicForm.revisionId, audience: "members", guestEmails: [],
    questions: [
      { fieldId: "unmapped", label: "Optional reference", help: "", required: false, when: null },
      { ...questions[1], when: { fieldId: "unmapped", equals: "undefined" } },
    ],
  })).value;
  const memberPage = await getForm(member);
  expect(memberPage.status).toBe(200);
  const memberForm = Object.fromEntries([...(await memberPage.text()).matchAll(/type="hidden" name="([^"]+)" value="([^"]+)"/g)]
    .map(([, name, value]) => [name, value]));
  const memberAnswers = { ...memberForm, "record-name": "Blank optional reference" };
  expect((await getForm(guest)).status).toBe(404);
  expect((await getForm()).status).toBe(404);
  expect((await postForm(memberAnswers, "198.51.100.7", foreignMember)).status).toBe(404);
  expect((await postForm({ ...memberAnswers, "answer-0": "undefined" }, "198.51.100.7", member)).status).toBe(400);
  expect((await postForm({ ...memberAnswers, "answer-1": "Hidden answer" }, "198.51.100.7", member)).status).toBe(303);
  const memberRecords = (await okay(`${databasePath}/views/intake-view`)).records;
  expect(memberRecords).toHaveLength(3);
  expect(memberRecords.find((record: any) => record.title === memberAnswers["record-name"]).values.details).toBeNull();
  await okay(`${settings}/close`, { ...operation(), expectedRevisionId: internal.revisionId });
  expect((await getForm(member)).status).toBe(404);
  expect((await postForm(memberAnswers, "198.51.100.7", member)).status).toBe(404);
  expect(await bindings.DB.prepare("SELECT published_at,closed_at FROM database_forms WHERE database_id=?").bind(db.id).first())
    .toEqual({ published_at: expect.any(String), closed_at: expect.any(String) });
});
