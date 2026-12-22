import { MAX_FILE_CLAIMS } from '@nexlegtiq/shared-contracts';
import type { EvidenceSuggestion, FileClaim } from '@nexlegtiq/shared-contracts';
import {
  AiDisclaimer,
  ApiErrorAlert,
  EmptyState,
  isApiError,
  LoadingSkeleton,
  useCan,
} from '@nexlegtiq/shared-ui';
import { Alert, Card, Flex, Typography } from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ClaimCard } from './ClaimCard';
import type { ClaimRights } from './ClaimCard';
import { ClaimForm } from './ClaimForm';
import { SuggestRun } from './SuggestRun';
import { useClaimMutations, useClaims, useEvidenceSuggestions } from './use-evidence';
import { DocumentPreviewDrawer } from '../documents/preview/DocumentPreviewDrawer';

const isAiOff = (error: unknown) => isApiError(error) && error.code === 'AI-005';

function NewClaim({ fileId }: { readonly fileId: string }) {
  const { t } = useTranslation();
  const { add } = useClaimMutations(fileId);
  return (
    <Card size="small">
      <ClaimForm
        busy={add.isPending}
        error={add.error}
        submitText={t('cases.evidence.add')}
        testId="claim-new"
        onSubmit={(body, reset) => add.mutate(body, { onSuccess: reset })}
      />
    </Card>
  );
}

/** The file's suggestions grouped by claim. */
function byClaim(suggestions: readonly EvidenceSuggestion[] | undefined) {
  const map = new Map<string, EvidenceSuggestion[]>();
  for (const s of suggestions ?? []) map.set(s.claimId, [...(map.get(s.claimId) ?? []), s]);
  return map;
}

/** "Suggest evidence", or why it is not offered: AI off for the office, or a failed read of the suggestions. */
function AiBar({
  fileId,
  aiOff,
  hasClaims,
  hasSuggestions,
  error,
  onAiOff,
}: {
  readonly fileId: string;
  readonly aiOff: boolean;
  readonly hasClaims: boolean;
  readonly hasSuggestions: boolean;
  readonly error: unknown;
  readonly onAiOff: () => void;
}) {
  const { t } = useTranslation();
  if (aiOff) {
    return (
      <Alert type="info" showIcon title={t('aiSummary.disabled')} data-testid="evidence-ai-off" />
    );
  }
  return (
    <>
      <SuggestRun fileId={fileId} disabled={!hasClaims} again={hasSuggestions} onAiOff={onAiOff} />
      {error ? <ApiErrorAlert error={error} /> : null}
    </>
  );
}

/** The claims, the new-claim form while under the limit (D-281), else the limit. */
function ClaimsList({
  claims,
  suggestions,
  rights,
}: {
  readonly claims: readonly FileClaim[];
  readonly suggestions: readonly EvidenceSuggestion[] | undefined;
  readonly rights: ClaimRights;
}) {
  const { t } = useTranslation();
  const grouped = byClaim(suggestions);
  const full = claims.length >= MAX_FILE_CLAIMS;
  return (
    <>
      {claims.length === 0 ? (
        <EmptyState title={t('cases.evidence.empty')} description={t('cases.evidence.emptyHint')} />
      ) : (
        claims.map((claim) => (
          <ClaimCard
            key={claim.id}
            claim={claim}
            suggestions={grouped.get(claim.id) ?? []}
            rights={rights}
          />
        ))
      )}
      {rights.canEdit && !full ? <NewClaim fileId={rights.fileId} /> : null}
      {rights.canEdit && full ? (
        <Typography.Text type="secondary" data-testid="claims-max">
          {t('cases.evidence.max', { number: MAX_FILE_CLAIMS })}
        </Typography.Text>
      ) : null}
    </>
  );
}

/**
 * The Evidence tab of a file (D-281, D-287): its claims and defences for everyone who sees the file, edited by whoever
 * edits it; with `use:ai` and the office's AI on, the AI evidence map per claim and "Suggest evidence".
 */
export function EvidenceTab({
  fileId,
  canEdit,
}: {
  readonly fileId: string;
  readonly canEdit: boolean;
}): React.JSX.Element {
  const { t } = useTranslation();
  const mayUseAi = useCan('use:ai');
  const claims = useClaims(fileId);
  const suggestions = useEvidenceSuggestions(fileId, mayUseAi);
  const [off, setOff] = useState(false);
  const [opened, setOpened] = useState<string | null>(null);
  const aiOff = off || isAiOff(suggestions.error);
  const showsAi = mayUseAi && !aiOff;
  if (claims.isError) return <ApiErrorAlert error={claims.error} />;
  if (!claims.data) return <LoadingSkeleton rows={4} />;
  return (
    <Flex vertical gap={12} data-testid="evidence-tab">
      <Typography.Paragraph type="secondary">{t('cases.evidence.intro')}</Typography.Paragraph>
      {mayUseAi ? (
        <AiBar
          fileId={fileId}
          aiOff={aiOff}
          hasClaims={claims.data.length > 0}
          hasSuggestions={Boolean(suggestions.data?.length)}
          error={suggestions.error}
          onAiOff={() => setOff(true)}
        />
      ) : null}
      <ClaimsList
        claims={claims.data}
        suggestions={suggestions.data}
        rights={{ fileId, canEdit, showsAi, onOpen: setOpened }}
      />
      {showsAi ? <AiDisclaimer /> : null}
      {opened ? (
        <DocumentPreviewDrawer
          fileId={fileId}
          documentId={opened}
          canUpload={false}
          onClose={() => setOpened(null)}
        />
      ) : null}
    </Flex>
  );
}
