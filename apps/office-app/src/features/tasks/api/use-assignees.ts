import { permissionsFor } from '@nexlegtiq/shared-types';

import { useDirectory } from '../../cases/api/use-cases';

/** People who can be given a task: active colleagues whose role may work on tasks (D-098; the API re-checks the file). */
export function useAssignees(enabled: boolean) {
  const people = useDirectory(enabled);
  return (people.data ?? []).filter((person) =>
    permissionsFor(person.role).includes('complete:task'),
  );
}
