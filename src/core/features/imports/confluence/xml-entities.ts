import {asArray,walkXml,xmlAttribute,xmlText,type XmlObject,type XmlValue} from "../xml";
export interface ConfluenceEntity {
  node: XmlObject;
  className: string;
  id: string;
  properties: Map<string, XmlValue>;
}

function className(node: XmlObject): string {
  return xmlAttribute(node, "class") ?? xmlAttribute(node, "className") ?? "";
}

export function nameMatches(entity: ConfluenceEntity, suffix: string): boolean {
  return entity.className.toLowerCase().split(".").at(-1) === suffix.toLowerCase();
}

export function objectId(node: XmlObject, properties: Map<string, XmlValue>): string | undefined {
  const direct = xmlAttribute(node, "id") ?? xmlText(properties.get("id"));
  if (direct) return direct.trim();
  const child = asArray(node.id as XmlValue | XmlValue[] | undefined)[0];
  return xmlText(child).trim() || undefined;
}

function propertiesFor(node: XmlObject): Map<string, XmlValue> {
  const values = new Map<string, XmlValue>();
  for (const property of [...asArray(node.property as XmlObject | XmlObject[] | undefined),...asArray(node.collection as XmlObject | XmlObject[] | undefined)]) {
    if (!property || typeof property !== "object") continue;
    const name = xmlAttribute(property, "name");
    if (name) {
      const previous = values.get(name);
      values.set(name, previous === undefined ? property : [...asArray(previous), property]);
    }
  }
  return values;
}

export function entities(xml: XmlObject): ConfluenceEntity[] {
  const result: ConfluenceEntity[] = [];
  walkXml(xml, (node) => {
    const type = className(node);
    if (!type) return;
    const properties = propertiesFor(node);
    const id = objectId(node, properties);
    if (id && properties.size) result.push({ node, className: type, id, properties });
  });
  return result;
}

export function property(entity: ConfluenceEntity, ...names: string[]): string | undefined {
  for (const name of names) {
    const value = xmlText(entity.properties.get(name)).trim();
    if (value) return value;
  }
  return undefined;
}

/** All scalar assertions, including duplicate properties and synonymous field
 * names. Authority readers must check agreement before selecting a value. */
export function propertyValues(entity: ConfluenceEntity, ...names: string[]): string[] {
  const values = new Set<string>();
  for (const name of names) for (const value of asArray(entity.properties.get(name))) {
    const text = xmlText(value).trim();
    if (text) values.add(text);
  }
  return [...values];
}

export function propertyId(entity: ConfluenceEntity, ...names: string[]): string | undefined {
  for(const name of names){
    const value=entity.properties.get(name);if(!value)continue;
    const ids=referenceIds(value);if(ids.length)return ids[0];
    const text=xmlText(value).trim();if(/^[A-Za-z0-9_.:-]+$/.test(text))return text;
  }
  return undefined;
}

/** All explicit identities, so conflicting aliases cannot silently pick a winner. */
export function propertyIds(entity: ConfluenceEntity, ...names: string[]): string[] {
  const ids = new Set<string>();
  for (const name of names) for (const value of asArray(entity.properties.get(name))) {
    const refs = referenceIds(value);
    for (const id of refs) ids.add(id);
    const scalar = xmlText(value).trim();
    if (!refs.length && /^[A-Za-z0-9_.:-]+$/.test(scalar)) ids.add(scalar);
  }
  return [...ids];
}


/** References in exported object/collection properties are identities, never
 * labels. Preserve opaque keys rather than inferring people by display name. */
export function referenceIds(value:XmlValue|undefined):string[] {
  const ids=new Set<string>();
  walkXml(value,node=>{
    const id=xmlAttribute(node,'id');if(id)ids.add(id);
    for(const child of asArray(node.id as XmlValue|XmlValue[]|undefined)){const text=xmlText(child).trim();if(text)ids.add(text);}
  });
  return [...ids];
}

export function identityIndex(entities: ConfluenceEntity[], kind: string) {
  const index = new Map<string, ConfluenceEntity[]>();
  for (const entity of entities.filter(item => nameMatches(item, kind))) {
    const values = index.get(entity.id) ?? []; values.push(entity); index.set(entity.id, values);
  }
  return index;
}

/** Source keys and usernames are archive identities, never destination account
 * lookups. Multiple authority assertions must agree before a grant is emitted. */
type RestrictionPrincipal = {kind: 'group'; sourceId: string} | {kind: 'member'; sourceId: string; displayName: string} | {reason: string};
export function xmlPermissionPrincipal(permission: ConfluenceEntity, users: Map<string, ConfluenceEntity[]>, ...groupAliases: string[]): RestrictionPrincipal {
  const groups = new Set(propertyValues(permission, 'groupName', 'groupname', 'permGroupName'));
  for (const alias of groupAliases) for (const value of asArray(permission.properties.get(alias))) {
    const refs = referenceIds(value);
    for (const id of refs.length ? refs : [xmlText(value).trim()]) if (id) groups.add(id);
  }
  const names = propertyValues(permission, 'userName', 'username', 'permUsername');
  const refs = propertyIds(permission, 'userSubject', 'user');
  if (groups.size > 1 || names.length > 1 || refs.length > 1) return {reason: 'conflicting user or group identity assertions'};
  if (groups.size && (names.length || refs.length)) return {reason: 'both user and group identities are asserted'};
  if (groups.size) return {kind: 'group', sourceId: `confluence-group:${groups.values().next().value}`};
  const matches = refs.length ? users.get(refs[0]!) : undefined;
  if (matches && matches.length !== 1) return {reason: `duplicate user identity ${refs[0]}`};
  const user = matches?.[0];
  if (refs.length && !user && names.length && names[0] !== refs[0]) return {reason: 'unresolved user reference conflicts with explicit username'};
  let key = names[0] ?? refs[0];
  if (user) {
    const keyIds = asArray(user.node.id).flatMap(value => typeof value === 'object' && !Array.isArray(value) && xmlAttribute(value, 'name') === 'key' ? [xmlText(value).trim()] : []).filter(Boolean);
    const keys = [...new Set([...propertyValues(user, 'key'), ...keyIds])];
    const usernames = propertyValues(user, 'name'), lowerNames = propertyValues(user, 'lowerName');
    if (keys.length > 1 || usernames.length > 1 || lowerNames.length > 1) return {reason: `conflicting identity properties on user ${user.id}`};
    // key is canonical; name/lowerName are explicit source aliases. They need
    // not equal the opaque key, but a supplied username must match an alias.
    key = keys[0] ?? usernames[0] ?? lowerNames[0] ?? user.id;
    if (names.length && ![key, ...usernames, ...lowerNames].includes(names[0]!)) return {reason: `username conflicts with referenced user ${user.id}`};
  }
  if (!key) return {reason: 'missing user or group identity'};
  return {kind: 'member' as const, sourceId: `confluence-member:${key}`, displayName: user ? property(user, 'name', 'displayName') ?? key : key};
}
