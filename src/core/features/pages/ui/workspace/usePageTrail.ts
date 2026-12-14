import { useNavigationTree } from '../../../../app/ui/NavigationTree';
import type { Crumb } from '../../../../app/ui/header/TopBar';
import type { DocumentView } from '../../../../client/content';

/** Ancestor titles come from the same access-filtered list used by the tree; each ancestor links its one address. */
export function usePageTrail(document: Pick<DocumentView, 'page' | 'parentPageId'> | undefined, supplied?: Crumb[]): Crumb[] {
  const { pages, spacesByPage } = useNavigationTree();
  if (supplied) return supplied;
  const trail: Crumb[] = [{label: 'Pages', href: '/app'}];
  const page = document?.page;
  const space = page && spacesByPage.get(page.id);
  if (space?.id === page?.containerId && space?.pageHref?.startsWith('/app/pages/')) {
    trail.push({label: space.name, className: 'page-space'});
  }
  const ancestors: Crumb[] = [];
  const seen = new Set(document ? [document.page.id] : []);
  let id = document?.parentPageId;
  while (id && !seen.has(id)) {
    seen.add(id);
    const parent = pages.data?.items.find(page => page.id === id);
    if (!parent) break;
    ancestors.unshift({label: parent.title || 'Untitled', href: parent.href ?? `/app/pages/${encodeURIComponent(parent.id)}`});
    id = parent.parentPageId;
  }
  return [...trail, ...ancestors];
}
