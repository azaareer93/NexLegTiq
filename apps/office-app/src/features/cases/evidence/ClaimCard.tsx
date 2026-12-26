import { DeleteOutlined, EditOutlined } from '@ant-design/icons';
import type { EvidenceSuggestion, FileClaim } from '@nexlegtiq/shared-contracts';
import { ApiErrorAlert, ConfirmModal } from '@nexlegtiq/shared-ui';
import { Button, Card, Flex, Tag, Typography } from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ClaimEvidence } from './ClaimEvidence';
import { ClaimForm } from './ClaimForm';
import { useClaimMutations } from './use-evidence';

export interface ClaimRights {
  readonly fileId: string;
  /** Edit rights on the file, and the file not archived. */
  readonly canEdit: boolean;
  /** `use:ai` with the office's AI on: the evidence map is shown. */
  readonly showsAi: boolean;
  readonly onOpen: (documentId: string) => void;
}

function ClaimActions({
  onEdit,
  onDelete,
}: {
  readonly onEdit: () => void;
  readonly onDelete: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Flex gap={4}>
      <Button
        type="text"
        icon={<EditOutlined />}
        aria-label={t('cases.evidence.edit')}
        onClick={onEdit}
        data-testid="claim-edit"
      />
      <Button
        type="text"
        danger
        icon={<DeleteOutlined />}
        aria-label={t('cases.evidence.delete')}
        onClick={onDelete}
        data-testid="claim-delete"
      />
    </Flex>
  );
}

/** One claim or defence: its text, the edit and delete a user with edit rights may make, and its evidence map. */
export function ClaimCard({
  claim,
  suggestions,
  rights,
}: {
  readonly claim: FileClaim;
  readonly suggestions: readonly EvidenceSuggestion[];
  readonly rights: ClaimRights;
}): React.JSX.Element {
  const { t } = useTranslation();
  const { update, remove } = useClaimMutations(rights.fileId);
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  return (
    <Card size="small" data-testid={`claim-${claim.id}`}>
      <Flex vertical gap={12}>
        {editing ? (
          <ClaimForm
            initial={{ kind: claim.kind, text: claim.text }}
            busy={update.isPending}
            error={update.error}
            submitText={t('cases.evidence.save')}
            testId="claim-edit-form"
            onSubmit={(body) =>
              update.mutate({ id: claim.id, body }, { onSuccess: () => setEditing(false) })
            }
            onCancel={() => setEditing(false)}
          />
        ) : (
          <Flex gap={8} align="start" justify="space-between">
            <Flex gap={8} align="start">
              <Tag color={claim.kind === 'CLAIM' ? 'blue' : 'purple'}>
                {t(`enums.claimKind.${claim.kind}`)}
              </Tag>
              <Typography.Text style={{ whiteSpace: 'pre-wrap' }}>{claim.text}</Typography.Text>
            </Flex>
            {rights.canEdit ? (
              <ClaimActions onEdit={() => setEditing(true)} onDelete={() => setDeleting(true)} />
            ) : null}
          </Flex>
        )}
        {remove.error ? <ApiErrorAlert error={remove.error} /> : null}
        {rights.showsAi ? (
          <ClaimEvidence
            suggestions={suggestions}
            rights={{ fileId: rights.fileId, canDecide: rights.canEdit, onOpen: rights.onOpen }}
          />
        ) : null}
      </Flex>
      <ConfirmModal
        open={deleting}
        danger
        title={t('cases.evidence.deleteTitle')}
        confirmText={t('cases.evidence.delete')}
        loading={remove.isPending}
        onConfirm={() => remove.mutate(claim.id, { onSettled: () => setDeleting(false) })}
        onCancel={() => setDeleting(false)}
      >
        {t('cases.evidence.deleteBody')}
      </ConfirmModal>
    </Card>
  );
}
