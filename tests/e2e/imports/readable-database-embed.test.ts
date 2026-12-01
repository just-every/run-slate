import { env } from "cloudflare:test";
import { strFromU8, unzipSync } from "fflate";
import { beforeEach, expect, test } from "vitest";
import { createApi } from "../../../src/core/app/hono";
import { resetDeployment } from "../setup/reset-deployment";
import { seedContainer, seedMember, seedPage, seedWorkspace, sessionFor } from "../setup/fixtures";

beforeEach(resetDeployment);

test("readable archives retain embed criteria and report the unavailable saved view", async () => {
  const api = createApi();
  const { workspaceId } = await seedWorkspace();
  const { memberId } = await seedMember(workspaceId, {
    role: "owner", email: "owner@slate.test", displayName: "Owner", isSetupOwner: true,
  });
  const cookie = await sessionFor(memberId, { freshProof: true });
  const request = (method: string, path: string, body?: object, session = cookie) => api.request("https://slate.test/api" + path, {
    method,
    headers: { cookie: session, origin: "https://slate.test", ...(body instanceof FormData ? {} : { "content-type": "application/json" }) },
    body: body instanceof FormData ? body : body && JSON.stringify(body),
  }, { ...env, SLATE_PROFILE: undefined });
  const json = async (method: string, path: string, body?: object) => {
    const response = await request(method, path, body);
    const data = await response.json<any>();
    expect(response.ok, JSON.stringify(data)).toBe(true);
    return data;
  };
  const write = (path: string, body: object) => json("POST", path, { operationKey: crypto.randomUUID(), ...body });
  const { value: { containerId } } = await write("/workspace/first-run", {
    workspaceName: "Operations", containerName: "Handbook", pageTitle: "Welcome",
  });
  const { value: database } = await write("/databases", { containerId, title: "Projects" });
  const databasePath = `/databases/${database.id}`;
  const fieldId = crypto.randomUUID();
  const { value: fieldResult } = await write(databasePath + "/fields", {
    expectedRevisionId: database.revisionId, field: { id: fieldId, name: "Reference", type: "text", config: {}, position: 0 },
  });
  const viewId = crypto.randomUUID();
  await write(databasePath + "/views", {
    expectedRevisionId: fieldResult.revisionId,
    view: { id: viewId, name: "References", layout: "list", filters: [], sorts: [], groups: [], calculations: {}, display: {}, position: 0 },
  });
  const definition = {
    databaseId: database.id, viewId,
    filters: [{ field: fieldId, op: "eq", value: "/app/pages/literal-reference" }],
    sorts: [{ field: fieldId, direction: "asc" }, { field: "$title", direction: "desc" }],
  };
  const blockId = crypto.randomUUID();
  const { value: host } = await write("/pages", {
    title: "Project notes", containerId,
    blocks: [{ id: blockId, blockType: "database-view", treePosition: "a", content: { definition } }],
  });
  const query = databasePath + `/views/${viewId}/query`;
  const embedCriteria = { filters: definition.filters, sorts: definition.sorts };
  await json("POST", query, { pageId: host.pageId, ...embedCriteria });
  const archive = await request("POST", "/exports/readable", { scope: "page", id: host.pageId, format: "markdown" });
  expect(archive.status).toBe(200);
  const bytes = new Uint8Array(await archive.arrayBuffer());
  const manifest = JSON.parse(strFromU8(unzipSync(bytes)["slate-readable.json"]));
  expect(manifest.pages[0].blocks[0].content).toEqual({ definition });
  expect(manifest.databases).toEqual([]);

  // Reimport into the source workspace, where the old database IDs still resolve.
  const form = new FormData();
  form.set("file", new File([bytes], "project-notes.zip"));
  form.set("format", "slate-readable");
  form.set("operationKey", crypto.randomUUID());
  const job = await json("POST", "/imports", form);
  const finished = await json("POST", `/imports/${job.id}/run`, {});
  expect(finished.state).toBe("completed");
  expect(finished.report.warnings).toEqual(expect.arrayContaining([
    expect.objectContaining({ sourceId: blockId, label: "Embedded database source unavailable" }),
  ]));
  const pages = await json("GET", "/pages");
  const imported = pages.items.find((page: { title: string; id: string }) => page.id !== host.pageId && page.title === "Project notes");
  expect(imported).toBeDefined();
  const document = await json("GET", `/pages/${imported.id}`);
  expect(document.blocks[0]).toMatchObject({ blockType: "database-view" });
  expect(document.blocks[0].content).toEqual({ definition, sourceUnavailable: true });

  const foreign = await seedWorkspace({ name: "Another company" });
  const outsider = await seedMember(foreign.workspaceId, {
    role: "owner", email: "other@slate.test", displayName: "Other owner",
  });
  const foreignSpace = await seedContainer(foreign.workspaceId, {
    ownerMemberId: outsider.memberId, visibility: "private",
  });
  const foreignPage = await seedPage(foreignSpace.containerId, {
    title: "Other notes", authorMemberId: outsider.memberId,
  });
  const foreignSession = await sessionFor(outsider.memberId);
  expect((await request("POST", query, { pageId: host.pageId, ...embedCriteria }, foreignSession)).status).toBe(401);
  expect((await request("POST", query, { pageId: foreignPage.pageId, ...embedCriteria })).status).toBe(404);
});
