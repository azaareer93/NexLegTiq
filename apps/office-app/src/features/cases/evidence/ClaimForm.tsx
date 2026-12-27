import type { CreateFileClaimRequest } from '@nexlegtiq/shared-contracts';
import { CLAIM_KINDS } from '@nexlegtiq/shared-types';
import { ApiErrorAlert } from '@nexlegtiq/shared-ui';
import { Button, Flex, Form, Input, Select } from 'antd';
import { useTranslation } from 'react-i18next';

type Draft = Required<CreateFileClaimRequest>;

/** A claim or defence as short plain text (D-281): the new-claim form and the edit form of one claim. */
export function ClaimForm({
  initial,
  busy,
  error,
  submitText,
  testId,
  onSubmit,
  onCancel,
}: {
  readonly initial?: Draft;
  readonly busy: boolean;
  readonly error: unknown;
  readonly submitText: string;
  readonly testId: string;
  readonly onSubmit: (draft: Draft, reset: () => void) => void;
  readonly onCancel?: () => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const [form] = Form.useForm<Draft>();
  return (
    <Form
      form={form}
      layout="vertical"
      initialValues={initial ?? { kind: 'CLAIM', text: '' }}
      onFinish={(values) => onSubmit(values, () => form.resetFields())}
      data-testid={testId}
    >
      {error ? <ApiErrorAlert error={error} /> : null}
      <Flex gap={12} wrap align="start">
        <Form.Item name="kind" label={t('cases.evidence.kind')} style={{ minInlineSize: 140 }}>
          <Select
            data-testid={`${testId}-kind`}
            options={CLAIM_KINDS.map((kind) => ({
              value: kind,
              label: t(`enums.claimKind.${kind}`),
            }))}
          />
        </Form.Item>
        <Form.Item
          name="text"
          label={t('cases.evidence.text')}
          style={{ flex: 1, minInlineSize: 240 }}
          rules={[{ required: true, whitespace: true, message: t('validation.required') }]}
        >
          <Input.TextArea
            autoSize={{ minRows: 1, maxRows: 6 }}
            maxLength={1000}
            data-testid={`${testId}-text`}
          />
        </Form.Item>
      </Flex>
      <Flex gap={8}>
        <Button type="primary" htmlType="submit" loading={busy} data-testid={`${testId}-submit`}>
          {submitText}
        </Button>
        {onCancel ? <Button onClick={onCancel}>{t('cases.evidence.cancel')}</Button> : null}
      </Flex>
    </Form>
  );
}
