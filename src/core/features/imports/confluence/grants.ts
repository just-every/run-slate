import { ImportError } from "../errors";
import { reportUnmapped } from "../report";
import type { ImportReport, ImportedGrant, ImportedMember, ImportedPage } from "../types";
import { tableRows, type ConfluenceTables } from "./tables";

/**
 * Confluence content restrictions become Slate grants.
 *
 * `SHARE-004` allows at most one grant per page whose principal is the container
 * or the workspace, and allows none at all on a page in a personal container.
 * `SHARE-005` says an imported general grant is container-scoped, never widened
 * to the workspace. So a restriction naming a user or a group becomes a named
 * grant on that principal, and only a restriction naming everyone — Confluence's
 * `ACCESS_CLASS` principals — can become the single general grant, and only when
 * the space is not personal.
 *
 * An unknown permission type produces no grant: inventing a level would be a
 * semantic fallback, so it is named in the report instead.
 */

const levels: Record<string, ImportedGrant["level"]> = { EDIT: "edit", VIEW: "view", COMMENT: "comment", FULL: "full" };
const levelRank: Record<ImportedGrant["level"], number> = { view: 1, comment: 2, edit: 3, full: 4 };

export interface ConfluenceGrants {
  byContent: Map<string, ImportedGrant[]>;
  members: ImportedMember[];
}

export function memberSourceId(principal: string): string {
  return `confluence-member:${principal}`;
}

/**
 * `PORT-005`: every principal the export names arrives as an inactive
 * historical actor. An import never activates an account.
 */
export function confluenceMembers(tables: ConfluenceTables, report: ImportReport): ImportedMember[] {
  const rows = tableRows(tables, "user_mapping");
  const ids = new Map<string, number>();
  for (const row of rows) if (row.aaid) ids.set(row.aaid, (ids.get(row.aaid) ?? 0) + 1);
  const seen = new Set<string>();
  const members: ImportedMember[] = [];
  for (const [index,row] of rows.entries()) {
    const key = row.user_key || row.aaid;
    if (!key) {
      reportUnmapped(report, "Confluence user mapping has no source identity", `confluence-user-row:${index+1}`);
      continue;
    }
    if (seen.has(key)) throw new ImportError("IMPORT_FORMAT_INVALID", "Confluence user_mapping contains a repeated source identity.");
    seen.add(key);
    const sourceId = memberSourceId(key);
    const accountId = row.aaid && ids.get(row.aaid) === 1 ? row.aaid : undefined;
    if (!accountId) reportUnmapped(report, "Confluence user has no unique Cloud account ID for a roster match", sourceId);
    members.push({sourceId, sourceIdentityKind:"native", displayName:row.username || key, status:"inactive-historical", accountId});
  }
  return members;
}

export function confluenceGrants(
  tables: ConfluenceTables,
  containerFor: (contentId: string) => string,
  isPersonalContainer: (containerSourceId: string) => boolean,
  report: ImportReport,
): Map<string, ImportedGrant[]> {
  const byContent = new Map<string, ImportedGrant[]>();
  const general = new Map<string, ImportedGrant>();

  for (const permission of tableRows(tables, "content_permissions")) {
    const contentId = permission.content_id ?? "";
    if (permission.deleted_id) {
      reportUnmapped(report, "Deleted Confluence restriction was not applied", `confluence-permission:${permission.permission_id}`, contentId);
      continue;
    }
    if (!contentId) continue;
    const sourceId = `confluence-content:${contentId}`;
    const level = levels[(permission.permission_type ?? "").toUpperCase()];
    if (!level) {
      reportUnmapped(report, `Confluence restriction type "${permission.permission_type}" has no Slate grant level, so no grant was created`, sourceId);
      continue;
    }
    const container = containerFor(contentId);
    const principalType = (permission.principal_type ?? "").toUpperCase();
    const principalId = permission.principal_id ?? "";
    const groupName = permission.groupname ?? "";

    if (principalType === "USER" && principalId) {
      byContent.set(contentId, [...(byContent.get(contentId) ?? []), { principalKind: "member", principalSourceId: memberSourceId(principalId), level, general: false }]);
      continue;
    }
    if (principalType === "GROUP" || groupName) {
      const name = groupName || principalId;
      if (!name) { reportUnmapped(report, "Confluence group restriction names no group", sourceId); continue; }
      byContent.set(contentId, [...(byContent.get(contentId) ?? []), { principalKind: "group", principalSourceId: `confluence-group:${name}`, level, general: false }]);
      continue;
    }
    if (principalType !== "ACCESS_CLASS") {
      reportUnmapped(report, `Confluence restriction principal type "${principalType}" has no Slate principal, so no grant was created`, sourceId, principalId || undefined);
      continue;
    }
    // Everyone-with-access: the only restriction that can become the one
    // general grant, and never on a personal container (`SHARE-004`).
    if (isPersonalContainer(container)) {
      reportUnmapped(report, "Confluence space-wide restriction on a personal space carries no general grant", sourceId, principalId || undefined);
      continue;
    }
    const existing = general.get(contentId);
    if (existing) {
      reportUnmapped(report, "Confluence content carries more than one space-wide restriction; the strongest became its single general grant", sourceId, `${existing.level} vs ${level}`);
      if (levelRank[level] <= levelRank[existing.level]) continue;
    }
    general.set(contentId, { principalKind: "container", principalSourceId: container, level, general: true });
  }

  for (const [contentId, grant] of general) {
    byContent.set(contentId, [...(byContent.get(contentId) ?? []), grant]);
  }
  return byContent;
}

/** A Confluence edit restriction never overrides a view restriction on this page
 * or an ancestor. Slate's nearest restricted page replaces its ancestor grants.
 * Keep the original grant list for source review and intersect at native Apply. */
export function reviewCloudAccess(pages: ImportedPage[], members: ImportedMember[], tables: ConfluenceTables, report: ImportReport) {
  const generalLevels = new Map<string, ImportedGrant["level"]>();
  const viewers = new Map<string, Set<string>>();
  for (const row of tableRows(tables, "content_permissions")) {
    if (row.deleted_id) continue;
    const page = `confluence-page:${row.content_id}`;
    const level = levels[row.permission_type?.toUpperCase() ?? ""];
    if (row.principal_type?.toUpperCase() === "ACCESS_CLASS" && row.principal_id === "all-licensed-users" && level) {
      if (levelRank[level] > (levelRank[generalLevels.get(page)!] ?? 0)) generalLevels.set(page,level);
    }
    if (level !== "view") continue;
    const allowed = viewers.get(page) ?? new Set<string>();
    const type = row.principal_type?.toUpperCase();
    if (type === "USER" && row.principal_id) allowed.add(memberSourceId(row.principal_id));
    if (type === "GROUP" && (row.groupname || row.principal_id)) allowed.add("confluence-group:" + (row.groupname || row.principal_id));
    if (type === "ACCESS_CLASS" && row.principal_id === "all-licensed-users") allowed.add("*");
    viewers.set(page, allowed);
  }
  const effective = new Map<string, Set<string>>();
  const inherited = new Map<string, ImportedGrant[]>();
  const strongerAccess = new Set<string>();
  const namedViewAccess = new Set<string>();
  for (const page of pages) {
    const parent = page.parentSourceId && effective.get(page.parentSourceId);
    let permitted = viewers.get(page.sourceId);
    if (parent && !parent.has("*")) {
      permitted = !permitted || permitted.has("*") ? parent : new Set([...permitted].filter(principal => parent.has(principal)));
    }
    if (permitted) effective.set(page.sourceId, permitted);
    const canView = (principal: string) => !permitted || permitted.has("*") || permitted.has(principal);
    let grants = page.grants.filter(grant => canView(grant.principalSourceId));
    for (const grant of page.grants) if (!grants.includes(grant)) {
      reportUnmapped(report, "Page grant withheld because inherited or direct view access was not established", page.sourceId, grant.principalSourceId);
    }
    grants = grants.flatMap(grant => {
      if (!grant.general) return [grant];
      const level = generalLevels.get(page.sourceId);
      if (level === grant.level) return [grant];
      reportUnmapped(report, "A limited Confluence access class cannot grant its level to the whole container", page.sourceId, grant.level);
      return level ? [{...grant, level}] : [];
    });
    const parentGrants = page.parentSourceId ? inherited.get(page.parentSourceId) ?? [] : [];
    if (!page.restricted && parentGrants.some(grant => grant.level !== "view")) {
      // Edit restrictions do not descend in Confluence. Avoid inheriting a
      // native edit/full grant; only a proven view grant may cross this boundary.
      page.restricted = true;
      grants = permitted ? parentGrants.filter(grant => canView(grant.principalSourceId)).map(grant => ({...grant,level:"view"})) : [];
      reportUnmapped(report, "Source edit restrictions cannot become inherited edit access", page.sourceId);
    }
    if (page.lifecycle === "draft" && page.authorSourceId) {
      if (!canView(page.authorSourceId) || viewers.has(page.sourceId)) {
        page.custodialDraft = true;
        reportUnmapped(report, "Draft creator retained in revision history; native author authority withheld", page.sourceId, page.authorSourceId);
      } else {
        strongerAccess.add(page.authorSourceId);
      }
    }
    page.reviewedGrants = grants;
    inherited.set(page.sourceId, page.restricted ? grants : parentGrants);
    for (const grant of grants) {
      if (grant.level === "view") namedViewAccess.add(grant.principalSourceId);
      else strongerAccess.add(grant.principalSourceId);
    }
  }

  // The paired roster confirms product access, not membership in a particular
  // space permission group. Only direct, active space view can be joined here.
  const spaces = tableRows(tables, "spaces").map(space => space.spaceid!);
  const spaceReaders = new Set(tableRows(tables, "spacepermissions")
    .filter(row => row.permtype === "VIEWSPACE" && row.active === "true" && row.permusername)
    .map(row => JSON.stringify([row.spaceid, memberSourceId(row.permusername!)])));
  for (const member of members) {
    member.automaticAccess = !!member.accountId && spaces.length > 0 && !strongerAccess.has(member.sourceId)
      && (!namedViewAccess.has(member.sourceId) || spaces.every(space => spaceReaders.has(JSON.stringify([space,member.sourceId]))));
  }
}
