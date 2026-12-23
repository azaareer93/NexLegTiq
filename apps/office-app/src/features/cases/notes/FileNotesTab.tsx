import type { AuthUser, Case } from '@nexlegtiq/shared-contracts';
import { LoadingSkeleton } from '@nexlegtiq/shared-ui';
import { Flex } from 'antd';
import { lazy, Suspense } from 'react';

import { NotesTab } from './NotesTab';
import { canWriteConfidentialNotes } from '../file-page';

// Its own chunk: the recorder and the player load with the tab.
const VoiceNotes = lazy(async () => ({
  default: (await import('../voice-notes/VoiceNotes')).VoiceNotes,
}));

/** `?tab=notes` of a file: its written notes (D-154), then its voice notes (D-291). */
export function FileNotesTab({
  file,
  user,
  canWrite,
}: {
  readonly file: Case;
  readonly user: AuthUser;
  /** May edit the file, and it is not archived. */
  readonly canWrite: boolean;
}): React.JSX.Element {
  const canConfidential = canWriteConfidentialNotes(file, user);
  return (
    <Flex vertical gap={24}>
      <NotesTab
        subject={{ fileId: file.id }}
        canWrite={canWrite}
        canConfidential={canConfidential}
        readOnly={!canWrite}
      />
      <Suspense fallback={<LoadingSkeleton rows={3} />}>
        {/* Keyed: a recording never follows the user to another file. */}
        <VoiceNotes
          key={file.id}
          fileId={file.id}
          canWrite={canWrite}
          canConfidential={canConfidential}
        />
      </Suspense>
    </Flex>
  );
}
