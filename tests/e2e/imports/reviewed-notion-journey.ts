import { expect } from "vitest";
import {
  notionDatabaseOnlyZip,
  notionMarkdownCsvWorkspace,
  ordinaryMarkdownZip,
  sourceRelation,
  supplierAttachment,
} from "./fixtures/notion-markdown-csv";

interface ImportDoor {
  request(path: string, body?: unknown, as?: string, headers?: Record<string, string>): Response | Promise<Response>;
  call(path: string, body?: unknown): Promise<any>;
  original(id: string, bytes: Uint8Array): Promise<void>;
}

interface Entry {
  kind: string;
  label: string;
  targetId: string;
}

function createdId(entries: Entry[], kind: string, label: string): string {
  const matches = entries.filter((entry) => entry.kind === kind && entry.label === label);
  expect(matches, `${kind}: ${label}`).toHaveLength(1);
  return matches[0]!.targetId;
}

export async function reviewedNotionJourney(door: ImportDoor) {
  const upload = async (name: string, bytes: Uint8Array): Promise<string> => {
    const metadata = { format: "notion-workspace", name, operationKey: crypto.randomUUID(), sizeBytes: bytes.length };
    const response = await door.request("/imports/stream", bytes, undefined, {
      "Content-Type": "application/octet-stream",
      "X-Import-Metadata": encodeURIComponent(JSON.stringify(metadata)),
    });
    expect(response.status).toBe(200);
    const job = await response.json<{ id: string; state: string }>();
    expect(job.state).toBe("queued");
    return job.id;
  };
  const nativeInventory = async () => ({
    pages: await door.call("/pages"),
    databases: await door.call("/databases"),
  });
  const before = await nativeInventory();
  const wrongId = await upload("ordinary-documents.zip", ordinaryMarkdownZip());
  const refusal = await door.request(`/imports/${wrongId}/run`, {});
  expect(refusal.status).toBe(400);
  expect(await refusal.json()).toMatchObject({ code: "IMPORT_FORMAT_INVALID" });
  expect(await door.call(`/imports/${wrongId}`)).toMatchObject({ state: "failed", report: { failure: "IMPORT_FORMAT_INVALID" } });
  expect(await nativeInventory()).toEqual(before);

  for (const workspace of [true, false]) {
    const bytes = workspace ? notionMarkdownCsvWorkspace() : notionDatabaseOnlyZip();
    const id = await upload(workspace ? "Field Guide.zip" : "Suppliers.zip", bytes);
    const path = `/imports/${id}`;
    const preview = await door.call(`${path}/run`, {});
    expect(preview.state).toBe("preview");
    expect(preview.report.counts).toMatchObject({ databases: 1, records: 2, files: workspace ? 1 : 0 });
    const reviewed = preview.report.wouldCreate as Entry[];
    const losses = (await door.call(`${path}/report/unmapped?page=0`)).items;
    expect(losses).toContainEqual(expect.objectContaining({ kind: "construct", detail: expect.stringContaining("Region") }));
    if (workspace) {
      expect(losses).toContainEqual(expect.objectContaining({ kind: "construct", detail: "index.html" }));
    } else {
      expect(losses).toHaveLength(1);
    }
    expect(await nativeInventory()).toEqual(before);

    const { fingerprint } = preview.report;
    const stale = await door.request(`${path}/apply`, { fingerprint: `stale-${fingerprint}` });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ code: "IMPORT_REVIEW_CHANGED" });
    expect(await nativeInventory()).toEqual(before);
    const finish = async (action: string, state: string, body: unknown = {}) => {
      let job = await door.call(`${path}/${action}`, body);
      for (let batch = 0; job.state !== state && batch < 30; batch++) job = await door.call(`${path}/resume`, {});
      expect(job.state).toBe(state);
      return job;
    };
    await finish("apply", "completed", { fingerprint });
    const completed = await door.call(path);
    expect(completed.report.fingerprint).toBe(fingerprint);
    expect(completed.counts).toEqual(preview.report.counts);
    const created = (await door.call(`${path}/report/created?page=0`)).items as Entry[];
    expect(created).toEqual(reviewed);
    const databaseId = createdId(created, "database", "Suppliers");
    const database = await door.call(`/databases/${databaseId}`);
    expect(database.fields.map(({ name, type }: { name: string; type: string }) => [name, type])).toEqual([
      ["Name", "text"], ["Approved", "checkbox"], ["Lead time", "number"], ["Region", "text"],
    ]);
    const juniper = createdId(created, "page", "Juniper Print");
    const record = await door.call(`/databases/${databaseId}/records/${juniper}`);
    expect(database.fields.map(({ id }: { id: string }) => record.values[id])).toEqual(["Juniper Print", true, 7, sourceRelation]);
    if (workspace) {
      const rootId = createdId(created, "page", "Launch handbook");
      const childId = createdId(created, "page", "Packing notes");
      const source = await door.call(`/pages/${rootId}`);
      expect(JSON.stringify(source.blocks)).toContain(`/app/pages/${childId}`);
      expect(JSON.stringify(source.blocks)).toContain(`/app/pages/${database.database.page_id}`);
      expect(source.blocks.some((block: { blockType: string }) => block.blockType === "callout")).toBe(true);
      expect((await door.call(`/pages/${childId}`)).parentPageId).toBe(rootId);
      expect(JSON.stringify(record.page.blocks)).toContain("Collect the proofs on Tuesday.");
      const fileId = createdId(created, "file", "supplier-prices.csv");
      expect(JSON.stringify(source.blocks)).toContain(`/api/media/${fileId}`);
      const file = await door.request(`/media/${fileId}`);
      expect(file.status).toBe(200);
      expect(await file.text()).toBe(supplierAttachment);
    }
    expect((await door.call("/search?q=Juniper")).items).toContainEqual(expect.objectContaining({ id: juniper }));
    await door.original(id, bytes);
    await finish("undo", "undone");
    expect(await nativeInventory()).toEqual(before);
    await door.original(id, bytes);
  }
}
