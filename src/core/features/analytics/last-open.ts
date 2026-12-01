/** All recorded opens count, including guest, public and author views. */
export function unopenedSinceSql(page: string, cutoff: string) {
  return `${page}.created_at<=${cutoff} AND NOT EXISTS(
    SELECT 1 FROM page_views pv WHERE pv.page_id=${page}.id AND pv.workspace_id=${page}.workspace_id AND pv.viewed_at>${cutoff}
  )`;
}
