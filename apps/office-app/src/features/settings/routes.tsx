import type { RouteObject } from 'react-router';

/** The pages under `/settings` (inside the menu item's `manage:office` guard, D-091). */
export const settingsRoutes: RouteObject[] = [
  {
    index: true,
    lazy: async () => ({ Component: (await import('./pages/SettingsPage')).SettingsPage }),
  },
  // Held inbound emails (D-300): the OM's review queue.
  {
    path: 'email-quarantine',
    lazy: async () => ({
      Component: (await import('./pages/EmailQuarantinePage')).EmailQuarantinePage,
    }),
  },
];
