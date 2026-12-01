export function isGroupableField(type: string) {
  return ["select", "status", "person", "checkbox", "date"].includes(type);
}
