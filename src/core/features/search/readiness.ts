/** Shared by import readback and the transaction that marks the import Completed.
 * An attachment or comment on a page cannot stand in for its working projection. */
export const searchIndexReadySql = `NOT EXISTS (
  SELECT 1 FROM json_each(?) requested CROSS JOIN (SELECT ? AS workspace) scope
  WHERE NOT EXISTS (
    SELECT 1 FROM search_text s WHERE s.workspace_id=scope.workspace AND s.variant='working'
      AND s.key IN ('page:'||requested.value,'record:'||requested.value)
  ) OR EXISTS (
    SELECT 1 FROM search_dirty d WHERE d.workspace_id=scope.workspace
      AND d.key IN ('page:'||requested.value,'record:'||requested.value)
  ) OR EXISTS (
    SELECT 1 FROM searchable_attachment_files f
    WHERE f.page_id=requested.value AND f.workspace_id=scope.workspace
      AND (NOT EXISTS (
        SELECT 1 FROM search_text s WHERE s.key='attachment:'||f.id
          AND s.variant='working' AND s.workspace_id=scope.workspace
      ) OR EXISTS (
        SELECT 1 FROM search_dirty d WHERE d.key='attachment:'||f.id AND d.workspace_id=scope.workspace
      ))
  )
)`;

export const indexedPageCountSql = `SELECT COUNT(DISTINCT page_id) AS n FROM search_text
  WHERE workspace_id=? AND page_id IN (SELECT value FROM json_each(?)) AND variant='working' AND kind IN ('page','record')`;
