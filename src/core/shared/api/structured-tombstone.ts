export interface StructuredTombstone {
  kind: "database" | "record";
  deletedAt: string;
}

export interface DeletedStructuredItem {
  tombstone: StructuredTombstone;
}
