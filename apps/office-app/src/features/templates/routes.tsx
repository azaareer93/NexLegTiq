import type { RouteObject } from 'react-router';

/** `/settings/templates` (D-284), inside its own `edit:any:case` guard: the editor loads with this page only. */
export const templatesRoutes: RouteObject[] = [
  {
    index: true,
    lazy: async () => ({ Component: (await import('./pages/TemplatesPage')).TemplatesPage }),
  },
];
