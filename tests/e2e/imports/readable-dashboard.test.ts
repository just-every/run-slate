import { env } from "cloudflare:test";
import { beforeEach, expect, test } from "vitest";
import { unzipSync, strFromU8 } from "fflate";
import { createApi } from "../../../src/core/app/hono";
import { seedMember, seedWorkspace, sessionFor } from "../setup/fixtures";
import { resetDeployment } from "../setup/reset-deployment";

beforeEach(resetDeployment);

test("dashboard archives retain tile settings and report missing views without reconnecting to the original database", async () => {
  const api = createApi();
  let cookie = "";
  function request(method: string, path: string, body?: unknown) {
    return api.request(`https://slate.test/api${path}`, {
      method,
      headers: { cookie, origin: "https://slate.test", ...(body instanceof FormData ? {} : { "content-type": "application/json" }) },
      body: body === undefined || body instanceof FormData ? body : JSON.stringify(body),
    }, { ...env, SLATE_PROFILE: undefined });
  }
  async function json(method: string, path: string, body?: unknown) {
    const response = await request(method, path, body);
    const data = await response.json<any>();
    expect(response.ok, JSON.stringify(data)).toBe(true);
    return data;
  }
  function create(path: string, input: Record<string, unknown>) {
    return json("POST", path, { operationKey: crypto.randomUUID(), ...input });
  }
  async function setupCompany(email: string, createdAt?: string) {
    const { workspaceId } = await seedWorkspace();
    // Native sessions serve the first installation. Switch that selection using
    // fixture data while keeping the other company's records in the same D1 store.
    if (createdAt) await env.DB.prepare("UPDATE workspaces SET created_at=? WHERE id=?").bind(createdAt, workspaceId).run();
    const { memberId } = await seedMember(workspaceId, { role: "owner", email, displayName: "Company owner", isSetupOwner: true });
    cookie = await sessionFor(memberId, { freshProof: true });
    const { value } = await create("/workspace/first-run", {
      workspaceName: email, containerName: "Handbook", pageTitle: "Welcome",
    });
    return { workspaceId, containerId: value.containerId as string };
  }

  const { containerId } = await setupCompany("dashboard-source@slate.test");
  const database = (await create("/databases", { containerId, title: "Release records" })).value;
  const dateField = "release-date";
  const field = (await create(`/databases/${database.id}/fields`, {
    expectedRevisionId: database.revisionId,
    field: { id: dateField, name: "Release date", type: "date", config: {}, position: 0 },
  })).value;
  const viewId = crypto.randomUUID();
  await create(`/databases/${database.id}/views`, {
    expectedRevisionId: field.revisionId,
    view: { id: viewId, name: "Release calendar", layout: "table", filters: [], sorts: [], groups: [], calculations: {}, display: {}, position: 1 },
  });
  await create(`/databases/${database.id}/records`, { title: "Company-only launch", values: { [dateField]: "2026-12-07" } });
  const source = { databaseId: database.id, viewId, dateField };
  const tiles = [{ ...source, kind: "chart", group: dateField, calculation: "count" }, { ...source, kind: "view" }];
  async function createDashboard(containerId: string, title: string) {
    const blockId = crypto.randomUUID();
    const { value } = await create("/pages", {
      containerId, title, blocks: [{ id: blockId, blockType: "dashboard", content: { definition: { tiles } }, treePosition: "0010" }],
    });
    return { blockId, pageId: value.pageId, path: `/pages/${value.pageId}/dashboards/${blockId}` };
  }
  const original = await createDashboard(containerId, "Release dashboard");
  const originalCookie = cookie;
  const live = await json("GET", original.path);
  expect(live.tiles[0].chart.series).toEqual([{ label: "2026-12-07", value: 1 }]);
  expect(live.tiles[1].result.records.map((record: { title: string }) => record.title)).toEqual(["Company-only launch"]);

  const response = await request("POST", "/exports/readable", { scope: "page", id: original.pageId, format: "html" });
  expect(response.status).toBe(200);
  const bytes = await response.arrayBuffer();
  const manifest = JSON.parse(strFromU8(unzipSync(new Uint8Array(bytes))["slate-readable.json"]));
  expect(manifest.pages[0].blocks[0].content.definition).toEqual({ tiles });
  expect(manifest.databases).toEqual([]);
  const upload = new FormData();
  upload.set("file", new File([bytes], "dashboard.zip"));
  upload.set("format", "slate-readable");
  upload.set("operationKey", crypto.randomUUID());
  const job = await json("POST", "/imports", upload);
  const { state, report } = await json("POST", `/imports/${job.id}/run`, {});
  expect(state).toBe("completed");
  expect(report.warnings).toContainEqual(expect.objectContaining({
    sourceId: original.blockId,
    label: "Dashboard sources unavailable",
    detail: expect.stringContaining("Readable archives do not carry saved database views."),
  }));
  const copy = (await json("GET", "/pages")).items.find((item: { id: string; title: string }) =>
    item.title === "Release dashboard" && item.id !== original.pageId,
  );
  expect(copy).toBeDefined();
  const imported = (await json("GET", `/pages/${copy.id}`)).blocks[0];
  expect(imported.content.definition).toEqual({ tiles: tiles.map(tile => ({ ...tile, sourceUnavailable: true })) });
  const unavailable = { tiles: [{ kind: "unavailable" }, { kind: "unavailable" }] };
  expect(await json("GET", `/pages/${copy.id}/dashboards/${imported.id}`)).toEqual(unavailable);

  const otherCompany = await setupCompany("dashboard-other@slate.test", "2000-01-01T00:00:00.000Z");
  expect((await request("GET", original.path)).status).toBe(404);
  const other = await createDashboard(otherCompany.containerId, "Other company dashboard");
  expect(await json("GET", other.path)).toEqual(unavailable);
  await env.DB.prepare("UPDATE workspaces SET created_at=? WHERE id=?")
    .bind("2099-01-01T00:00:00.000Z", otherCompany.workspaceId).run();
  cookie = originalCookie;
  expect(await json("GET", original.path)).toEqual(live);
});
