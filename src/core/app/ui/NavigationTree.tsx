import { createContext, useContext, useMemo, type ReactNode } from "react";
import { useResource, type Resource } from "../../client/useResource";
import type { PageResult } from "../../shared/api/common";
import type { TreePage } from "./PageTree";
import type { SpaceChoice } from "./pageDestination";
import type { WorkspaceSnapshot } from "./workspaceSnapshot";
import { useWorkspace } from "./WorkspaceContext";

type Favourite = WorkspaceSnapshot["navigation"]["favourites"][number];
type Tree = {
  pages: Resource<PageResult<TreePage>>;
  containers: Resource<{ items: SpaceChoice[] }>;
  favourites: (Favourite & { space?: string; label: string })[];
};

const NavigationTree = createContext<Tree | null>(null);

/** Both favourite lists share the sidebar's existing reads and refresh boundary. */
export function NavigationTreeProvider({ children }: { children: ReactNode }) {
  const { navigation } = useWorkspace();
  const pages = useResource<PageResult<TreePage>>("/api/pages");
  const containers = useResource<{ items: SpaceChoice[] }>(navigation.data?.isGuest ? null : "/api/containers");
  const items = navigation.data?.favourites;
  const favourites = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of items ?? []) {
      if (item.kind === "page") counts.set(item.title, (counts.get(item.title) ?? 0) + 1);
    }
    // A page grant alone does not authorize naming its space. Use only the member's space index.
    const byPage = new Map<string, string>();
    if (pages.data && containers.data && [...counts.values()].some(count => count > 1)) {
      const names = new Map(containers.data.items.map(space => [space.id, space.name]));
      for (const page of pages.data.items) {
        const name = names.get(page.containerId);
        if (name) byPage.set(page.id, name);
      }
    }
    return (items ?? []).map(item => {
      const space = item.kind === "page" && (counts.get(item.title) ?? 0) > 1 ? byPage.get(item.id) : undefined;
      return { ...item, space, label: space ? `${item.title} in ${space}` : item.title };
    });
  }, [items, pages.data, containers.data]);
  return <NavigationTree.Provider value={{ pages, containers, favourites }}>{children}</NavigationTree.Provider>;
}

export function useNavigationTree() {
  const tree = useContext(NavigationTree);
  if (!tree) throw new Error("Navigation tree is missing.");
  return tree;
}

export function FavouriteTitle({ item }: { item: Tree["favourites"][number] }) {
  return <span>{item.title}{item.space && <small className="favourite-space"> in {item.space}</small>}</span>;
}
