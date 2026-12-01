import { syntheticNotionArchiveFrom } from "./builders";

const page = "Launch handbook 11111111111111111111111111111111.md";
const child = "Packing notes 22222222222222222222222222222222.md";
const database = "Suppliers 33333333333333333333333333333333";
const record = "Juniper Print 44444444444444444444444444444444.md";
export const sourceRelation = "North region (https://www.notion.so/North-region-55555555555555555555555555555555)";
const rows = `\uFEFFName,Approved,Lead time,Region\r\nJuniper Print,Yes,7,${sourceRelation}\r\nWattle Press,No,12,\r\n`;
export const supplierAttachment = "Item,Unit price\r\nShipping labels,0.25\r\n";

// Synthetic entries following Notion Help's Markdown & CSV export and
// workspace sitemap descriptions. The names mirror the retained Notion export.
export function notionMarkdownCsvWorkspace() {
  return syntheticNotionArchiveFrom({
    "index.html": `<!doctype html><html><body><ul><li><a href="${encodeURIComponent(page)}">Launch handbook</a></li></ul></body></html>`,
    [page]: [
      "# Launch handbook",
      `[Packing notes](Launch%20handbook/${encodeURIComponent(child)})`,
      `[Suppliers](Launch%20handbook/${encodeURIComponent(database)}_all.csv)`,
      "[Price sheet](Launch%20handbook/supplier-prices.csv)",
      "<aside>\n💡\n\nCount the labels before handoff.\n</aside>",
    ].join("\n\n"),
    [`Launch handbook/${child}`]: "# Packing notes\n\nKeep the spare labels in the blue cabinet.\n",
    [`Launch handbook/${database}_all.csv`]: rows,
    [`Launch handbook/Suppliers/${record}`]: "# Juniper Print\n\nApproved: Yes\nLead time: 7\n\nCollect the proofs on Tuesday.\n",
    "Launch handbook/supplier-prices.csv": supplierAttachment,
  });
}

export function notionDatabaseOnlyZip() {
  return syntheticNotionArchiveFrom({ [`${database}_all.csv`]: rows });
}

export function ordinaryMarkdownZip() {
  return syntheticNotionArchiveFrom({ "README.md": "# General notes\n", "data.csv": "Name,Quantity\nLabels,20\n" });
}
