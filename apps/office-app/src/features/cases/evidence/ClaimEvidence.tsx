import type { EvidenceSuggestion } from '@nexlegtiq/shared-contracts';
import { ApiErrorAlert } from '@nexlegtiq/shared-ui';
import { isolate } from '@nexlegtiq/shared-utils';
import { Button, Flex, List, Tag, Typography } from 'antd';
import { useTranslation } from 'react-i18next';

import { useDecideSuggestion } from './use-evidence';

const STRENGTH_COLOR = { STRONG: 'green', PARTIAL: 'gold', WEAK: 'default' } as const;

interface Rights {
  readonly fileId: string;
  readonly canDecide: boolean;
  readonly onOpen: (documentId: string) => void;
}

/** A supporting document: name (opens it), strength, the verbatim excerpt and the model's rationale. */
function Support({
  suggestion,
  rights,
}: {
  readonly suggestion: EvidenceSuggestion;
  readonly rights: Rights;
}) {
  const { t } = useTranslation();
  const decide = useDecideSuggestion(rights.fileId);
  const set = (status: 'ACCEPTED' | 'REJECTED') =>
    decide.mutate({ id: suggestion.id, body: { status } });
  const accepted = suggestion.status === 'ACCEPTED';
  const { document, strength } = suggestion;
  return (
    <List.Item data-testid={`evidence-support-${suggestion.id}`}>
      <Flex vertical gap={4} style={{ inlineSize: '100%' }}>
        <Flex gap={8} wrap align="center">
          {document ? (
            <Button
              type="link"
              style={{ paddingInline: 0 }}
              onClick={() => rights.onOpen(document.id)}
              data-testid={`evidence-open-${suggestion.id}`}
            >
              {isolate(document.name)}
            </Button>
          ) : null}
          {strength ? (
            <Tag color={STRENGTH_COLOR[strength]}>{t(`enums.evidenceStrength.${strength}`)}</Tag>
          ) : null}
        </Flex>
        {suggestion.excerpt ? (
          <Typography.Text
            italic
            style={{ borderInlineStart: '3px solid currentcolor', paddingInlineStart: 8 }}
            data-testid={`evidence-excerpt-${suggestion.id}`}
          >
            {suggestion.excerpt}
          </Typography.Text>
        ) : null}
        <Typography.Text type="secondary">{suggestion.rationale}</Typography.Text>
        {decide.error ? <ApiErrorAlert error={decide.error} /> : null}
        {rights.canDecide ? (
          <Flex gap={8}>
            {accepted ? null : (
              <Button
                size="small"
                type="primary"
                loading={decide.isPending}
                onClick={() => set('ACCEPTED')}
                data-testid={`evidence-accept-${suggestion.id}`}
              >
                {t('cases.evidence.accept')}
              </Button>
            )}
            <Button
              size="small"
              loading={decide.isPending}
              onClick={() => set('REJECTED')}
              data-testid={`evidence-reject-${suggestion.id}`}
            >
              {t(accepted ? 'cases.evidence.unlink' : 'cases.evidence.reject')}
            </Button>
          </Flex>
        ) : null}
      </Flex>
    </List.Item>
  );
}

/** A missing-evidence item: what the file lacks for the claim; a user may dismiss it. */
function Missing({
  suggestion,
  rights,
}: {
  readonly suggestion: EvidenceSuggestion;
  readonly rights: Rights;
}) {
  const { t } = useTranslation();
  const decide = useDecideSuggestion(rights.fileId);
  return (
    <List.Item
      data-testid={`evidence-missing-${suggestion.id}`}
      actions={
        rights.canDecide
          ? [
              <Button
                key="dismiss"
                size="small"
                type="text"
                loading={decide.isPending}
                onClick={() => decide.mutate({ id: suggestion.id, body: { status: 'REJECTED' } })}
                data-testid={`evidence-dismiss-${suggestion.id}`}
              >
                {t('cases.evidence.dismissMissing')}
              </Button>,
            ]
          : undefined
      }
    >
      {suggestion.rationale}
    </List.Item>
  );
}

function Section({
  title,
  testId,
  items,
  render,
}: {
  readonly title: string;
  readonly testId: string;
  readonly items: readonly EvidenceSuggestion[];
  readonly render: (s: EvidenceSuggestion) => React.ReactNode;
}) {
  if (items.length === 0) return null;
  return (
    <Flex vertical data-testid={testId}>
      <Typography.Text strong>{title}</Typography.Text>
      <List size="small" dataSource={[...items]} renderItem={render} rowKey="id" />
    </Flex>
  );
}

/** The claim's evidence map (D-281): accepted supports are its linked evidence; proposals wait for a decision. */
export function ClaimEvidence({
  suggestions,
  rights,
}: {
  readonly suggestions: readonly EvidenceSuggestion[];
  readonly rights: Rights;
}): React.JSX.Element {
  const { t } = useTranslation();
  const supports = suggestions.filter((s) => s.kind === 'SUPPORT');
  const linked = supports.filter((s) => s.status === 'ACCEPTED');
  const proposed = supports.filter((s) => s.status === 'PROPOSED');
  const missing = suggestions.filter((s) => s.kind === 'MISSING' && s.status === 'PROPOSED');
  const support = (s: EvidenceSuggestion) => <Support suggestion={s} rights={rights} />;
  return (
    <Flex vertical gap={8}>
      {linked.length === 0 ? (
        <Typography.Text type="secondary" data-testid="evidence-no-linked">
          {t('cases.evidence.noLinked')}
        </Typography.Text>
      ) : null}
      <Section
        title={t('cases.evidence.linked')}
        testId="evidence-linked"
        items={linked}
        render={support}
      />
      <Section
        title={t('cases.evidence.proposed')}
        testId="evidence-proposed"
        items={proposed}
        render={support}
      />
      <Section
        title={t('cases.evidence.missing')}
        testId="evidence-missing"
        items={missing}
        render={(s) => <Missing suggestion={s} rights={rights} />}
      />
    </Flex>
  );
}
