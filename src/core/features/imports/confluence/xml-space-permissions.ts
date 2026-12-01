import {identityIndex, propertyIds, propertyValues, xmlPermissionPrincipal, type ConfluenceEntity} from './xml-entities';
import {reportUnmapped, reportWarning} from '../report';
import type {ImportedGrant, ImportedMember, ImportedSpacePermission, ImportReport} from '../types';

const adminRoles = ['SETSPACEPERMISSIONS', 'SPACEADMIN'];
const editRoles = ['EDITSPACE', 'ADDPAGE'];
const commentRoles = ['COMMENT', 'ADDCOMMENT'];
const mappedRoles = new Set(['VIEWSPACE', ...commentRoles, ...editRoles, ...adminRoles]);
const spaceFields = ['space', 'spaceId'];
const roleFields = ['type', 'permissionType', 'permType'];
const principalFields = ['groupName', 'groupname', 'permGroupName', 'group', 'userName', 'username', 'permUsername', 'userSubject', 'user'];
const mappedFields = new Set(['id', ...spaceFields, ...roleFields, ...principalFields]);

export function xmlSpacePermissions(entities: ConfluenceEntity[], spaces: ConfluenceEntity[], report: ImportReport) {
  const permissions = identityIndex(entities, 'SpacePermission');
  const users = identityIndex(entities, 'ConfluenceUserImpl');
  const owners = new Map<string, Set<string>>();
  const spaceIds = new Set(spaces.map(space => space.id));
  const bySpace = new Map<string, Map<string, ImportedSpacePermission>>();
  const members: ImportedMember[] = [];

  for (const space of spaces) for (const id of propertyIds(space, 'permissions', 'spacePermissions')) {
    const refs = owners.get(id) ?? new Set<string>();
    refs.add(space.id);
    owners.set(id, refs);
    if (!permissions.has(id)) reportUnmapped(report, 'Confluence space permission reference is missing', `confluence-space:${space.id}`, id);
  }

  for (const [id, rows] of permissions) {
    const sourceId = `confluence-space-permission:${id}`;
    const permission = rows[0]!;
    const refs = new Set([...propertyIds(permission, ...spaceFields), ...(owners.get(id) ?? [])]);
    const space = [...refs][0];
    const roles = [...new Set(propertyValues(permission, ...roleFields).map(value => value.toUpperCase()))];
    const unsupportedFields = [...new Set(rows.flatMap(row => [...row.properties.keys()].filter(field => !mappedFields.has(field))))];
    if (unsupportedFields.length) reportUnmapped(report, 'Confluence space permission fields remain in the original archive', sourceId, unsupportedFields.join(', '));
    if (rows.length !== 1 || refs.size !== 1 || !space || !spaceIds.has(space) || roles.length !== 1) {
      reportUnmapped(report, 'Confluence space permission has ambiguous space, record, or role data', sourceId,
        JSON.stringify({records: rows.length, spaces: [...refs], roles}));
      continue;
    }

    const named = propertyValues(permission, ...principalFields).length
      || propertyIds(permission, 'userSubject', 'user', 'group').length;
    const principal = named ? xmlPermissionPrincipal(permission, users, 'group') : undefined;
    if (principal && 'reason' in principal) {
      reportUnmapped(report, 'Confluence space permission has an unresolved principal', sourceId, principal.reason);
      continue;
    }

    let kind: ImportedSpacePermission['principalKind'] = principal?.kind ?? 'anonymous';
    const key = principal?.sourceId ?? 'confluence-anonymous';
    let label = 'Anonymous access';
    if (principal?.kind === 'group') {
      label = key.slice('confluence-group:'.length);
      if (label === 'confluence-users') {
        kind = 'licensed';
        label = `All licensed users (${label})`;
      }
    } else if (principal?.kind === 'member') {
      label = principal.displayName;
      members.push({sourceId: key, sourceIdentityKind: 'native', displayName: label, status: 'inactive-historical'});
    }

    const items = bySpace.get(space) ?? new Map<string, ImportedSpacePermission>();
    const item = items.get(key) ?? {principalKind: kind, principalSourceId: key, label, roles: [], unmappedRoles: []};
    const role = roles[0]!;
    if (!item.roles.includes(role)) item.roles.push(role);
    items.set(key, item);
    bySpace.set(space, items);
  }

  for (const [space, items] of bySpace) for (const item of items.values()) {
    item.unmappedRoles = item.roles.filter(role => !mappedRoles.has(role));
    if (item.principalKind === 'anonymous') {
      reportWarning(report, 'Confluence anonymous access was omitted', `confluence-space:${space}`, item.roles.join(', '));
      continue;
    }
    const view = item.roles.includes('VIEWSPACE');
    const comment = commentRoles.some(role => item.roles.includes(role));
    if (adminRoles.some(role => item.roles.includes(role))) item.level = 'full';
    else if (editRoles.some(role => item.roles.includes(role))) item.level = 'edit';
    else if (view) item.level = comment ? 'comment' : 'view';
    else if (comment) item.unmappedRoles.push(...item.roles.filter(role => commentRoles.includes(role)));
    if (item.unmappedRoles.length) reportUnmapped(report, 'Confluence space permissions with no additional Slate rights',
      `confluence-space:${space}`, `${item.principalSourceId}: ${item.unmappedRoles.join(', ')}`);
  }

  const supplied = permissions.size > 0 || spaces.some(space => space.properties.has('permissions') || space.properties.has('spacePermissions'));
  return {supplied, bySpace, members};
}

export function xmlSpaceGrants(permissions: ImportedSpacePermission[]): ImportedGrant[] {
  return permissions.flatMap(({principalKind, principalSourceId, level}) => {
    if (!level || principalKind === 'anonymous') return [];
    // The licensed audience is used only on this container's grant row.
    return [{principalKind: principalKind === 'licensed' ? 'workspace' : principalKind, principalSourceId, level, general: principalKind === 'licensed'}];
  });
}
