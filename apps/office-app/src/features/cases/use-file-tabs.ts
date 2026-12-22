import { useCan } from '@nexlegtiq/shared-ui';

import { visibleTabs } from './file-page';
import type { FileTab } from './file-page';

/** The file page's tabs the signed-in user may open (UI only; the API refuses the data to everyone else). */
export function useFileTabs(): FileTab[] {
  const held = {
    'view:all:invoices': useCan('view:all:invoices'),
    'view:assigned:invoices': useCan('view:assigned:invoices'),
    'use:ai': useCan('use:ai'),
    'view:audit': useCan('view:audit'),
    'message:portal': useCan('message:portal'),
  };
  return visibleTabs((permission) => permission in held && held[permission as keyof typeof held]);
}
