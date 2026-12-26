import { LoadingSkeleton } from '@nexlegtiq/shared-ui';
import type { RouteObject } from 'react-router';

// Only `routes` files here, never a feature's barrel: a barrel's components would land in the entry chunk (D-245).
import { auditRoutes } from '../features/audit/routes';
import { authRoutes, RequireAuth } from '../features/auth';
import { calendarRoutes } from '../features/calendar/routes';
import { casesRoutes } from '../features/cases/routes';
import { clientsRoutes } from '../features/clients/routes';
import { dashboardRoutes } from '../features/dashboard/routes';
import { helpRoutes } from '../features/help/routes';
import { invoicesRoutes } from '../features/invoices/routes';
import { notificationsRoutes } from '../features/notifications/routes';
import { onboardingRoutes } from '../features/onboarding/routes';
import { profileRoutes } from '../features/profile/routes';
import { researchRoutes } from '../features/research/routes';
import { settingsRoutes } from '../features/settings/routes';
import { NAV_ITEMS, NotFoundPage, RequirePermission, RouteError } from '../features/shell';
import type { NavKey } from '../features/shell';
import { tasksRoutes } from '../features/tasks/routes';
import { teamRoutes } from '../features/team/routes';
import { templatesRoutes } from '../features/templates/routes';

/** A lazy placeholder page, until its feature replaces it (its own chunk: the module is only imported here). */
const placeholder = (navKey: NavKey): Pick<RouteObject, 'lazy'> => ({
  lazy: async () => {
    const { PlaceholderPage } = await import('../features/shell/components/placeholder-page');
    return { Component: () => <PlaceholderPage navKey={navKey} /> };
  },
});

/** Menu items whose feature is built: their pages replace the placeholder. */
const FEATURE_ROUTES: Partial<Record<NavKey, RouteObject[]>> = {
  calendar: calendarRoutes,
  cases: casesRoutes,
  clients: clientsRoutes,
  dashboard: dashboardRoutes,
  invoices: invoicesRoutes,
  research: researchRoutes,
  settings: settingsRoutes,
  // Under Settings, with its own right: an Admin reads it without managing the office (D-180).
  audit: auditRoutes,
  tasks: tasksRoutes,
  templates: templatesRoutes,
  team: teamRoutes,
};

/**
 * One route per menu item, generated from `NAV_ITEMS`: each page requires exactly the permission its menu item does, and
 * shows the 403 page otherwise (D-051, D-091).
 */
const menuRoutes: RouteObject[] = NAV_ITEMS.map((item) => ({
  // The dashboard's guard is a pathless layout around the index page (an index route has no children).
  ...(item.path === '/' ? {} : { path: item.path.slice(1) }),
  element: <RequirePermission perform={item.perform} />,
  children: FEATURE_ROUTES[item.key] ?? [{ index: true, ...placeholder(item.key) }],
}));

export const routes: RouteObject[] = [
  {
    // Shown while the first lazy route loads; an error outside the shell (e.g. a sign-in page's chunk) gets the error page.
    HydrateFallback: LoadingSkeleton,
    errorElement: <RouteError />,
    children: [
      ...authRoutes,
      {
        element: <RequireAuth />,
        children: [
          {
            // Its own chunk: the sign-in pages load without the menu, drawers and quick-create (D-245).
            lazy: async () => ({
              Component: (await import('../features/shell/components/AppShell')).AppShell,
            }),
            children: [
              {
                // Errors of a page stay inside the shell: the menu remains usable.
                errorElement: <RouteError />,
                children: [
                  // The setup wizard (D-181): its steps set up the office.
                  {
                    path: 'onboarding',
                    element: <RequirePermission perform="manage:office" />,
                    children: onboardingRoutes,
                  },
                  ...menuRoutes,
                  { path: 'profile', children: profileRoutes },
                  { path: 'notifications', children: notificationsRoutes },
                  { path: 'help', children: helpRoutes },
                  { path: '*', element: <NotFoundPage /> },
                ],
              },
            ],
          },
        ],
      },
    ],
  },
];
