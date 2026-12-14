import { createContext, useContext, useMemo, type ReactNode } from "react";
import { useResource, type Resource } from "../../client/useResource";
import type { PageResult } from "../../shared/api/common";
import type { TreePage } from "./PageTree";
import type { SpaceChoice } from "./pageDestination";
import type { WorkspaceSnapshot } from "./workspaceSnapshot";
import { useWorkspace } from "./WorkspaceContext";

type Favourite = WorkspaceSnapshot["navigation"]["favourites"][number];
type IndexedSpace = { id: string; name: string; pageHref?: string };
type Tree = {
  pages: Resource<PageResult<TreePage>>;
  containers: Resource<{ items: SpaceChoice[] }>;
  spacesByPage: ReadonlyMap<string, IndexedSpace>;
  favourites: (Favourite & { space?: string; label: string })[];
};

const NavigationTree = createContext<Tree | null>(null);

/** Count duplicates separately in each list. A page grant alone cannot name its space. */
export function labelPages<T extends { id: string; title: string }>(
  items: readonly T[], spacesByPage: Tree["spacesByPage"], isPage: (item: T) => boolean,
) {
  const counts = new Map<string, number>();
  for (const item of items) {
    if (isPage(item)) counts.set(item.title, (counts.get(item.title) ?? 0) + 1);
  }
  return items.map(item => {
    const space = isPage(item) && (counts.get(item.title) ?? 0) > 1 ? spacesByPage.get(item.id)?.name : undefined;
    return { ...item, space, label: space ? `${item.title} in ${space}` : item.title };
  });
}

/** The trail and both personal lists share the sidebar's authorized page and space indexes. */
export function NavigationTreeProvider({ children }: { children: ReactNode }) {
  const { navigation } = useWorkspace();
  const pages = useResource<PageResult<TreePage>>("/api/pages");
  const containers = useResource<{ items: SpaceChoice[] }>(navigation.data?.isGuest ? null : "/api/containers");
  const spacesByPage = useMemo(() => {
    const spaces = new Map(containers.data?.items.map(space => [space.id, space]));
    const indexed = new Map<string, IndexedSpace>();
    for (const page of pages.data?.items ?? []) {
      const space = spaces.get(page.containerId);
      if (space?.name) indexed.set(page.id, { id: space.id, name: space.name, pageHref: page.href });
    }
    return indexed;
  }, [pages.data, containers.data]);
  const items = navigation.data?.favourites;
  const favourites = useMemo(() => labelPages(items ?? [], spacesByPage, item => item.kind === "page"), [items, spacesByPage]);
  return <NavigationTree.Provider value={{ pages, containers, spacesByPage, favourites }}>{children}</NavigationTree.Provider>;
}

export function useNavigationTree() {
  const tree = useContext(NavigationTree);
  if (!tree) throw new Error("Navigation tree is missing.");
  return tree;
}

export function NavigationTitle({ item }: { item: { title: string; space?: string } }) {
  return <span>{item.title}{item.space && <small className="favourite-space"> in {item.space}</small>}</span>;
}
