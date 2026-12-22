import {
  CreateDocumentTemplateSchema,
  MERGE_FIELD_PATHS,
  UpdateDocumentTemplateSchema,
} from '@nexlegtiq/shared-contracts';
import type { DocumentTemplate } from '@nexlegtiq/shared-contracts';
import {
  ApiErrorAlert,
  LoadingSkeleton,
  useApiErrorHandler,
  useLanguage,
} from '@nexlegtiq/shared-ui';
import {
  TemplateFields,
  templateBody,
  templateFormValues,
} from '@nexlegtiq/shared-ui/template-editor';
import type { TemplateFormValues } from '@nexlegtiq/shared-ui/template-editor';
import { App, Form, Modal } from 'antd';
import { useTranslation } from 'react-i18next';

import { parseForm } from '../../auth/forms';
import { useTemplateMutations } from '../use-templates';

const FIELDS = ['nameAr', 'nameEn', 'category', 'language', 'country', 'body'];

/**
 * Create or edit one of the office's templates (D-272, D-284). The API sanitizes the body and rejects unknown merge
 * fields; its field errors show under their field.
 */
export function TemplateModal({
  template,
  loading = false,
  loadError,
  onClose,
}: {
  /** The template to edit; absent = a new one. */
  readonly template?: DocumentTemplate;
  /** The template's body is still loading. */
  readonly loading?: boolean;
  /** The body could not be loaded: shown instead of the form. */
  readonly loadError?: unknown;
  readonly onClose: () => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const { locale } = useLanguage();
  const { message } = App.useApp();
  const { translateKey, applyToForm } = useApiErrorHandler();
  const [form] = Form.useForm<TemplateFormValues>();
  const { create, update } = useTemplateMutations();
  const mutation = template ? update : create;

  const submit = async (): Promise<void> => {
    try {
      await form.validateFields();
    } catch {
      return;
    }
    const values = templateBody(form.getFieldsValue(true) as TemplateFormValues);
    try {
      if (template) {
        const body = parseForm(UpdateDocumentTemplateSchema, values, form, translateKey);
        if (!body) return;
        await update.mutateAsync({ id: template.id, body });
        void message.success(t('settings.docTemplates.updated'));
      } else {
        const input = {
          ...values,
          nameEn: values.nameEn ?? undefined,
          country: values.country ?? undefined,
        };
        const body = parseForm(CreateDocumentTemplateSchema, input, form, translateKey);
        if (!body) return;
        await create.mutateAsync(body);
        void message.success(t('settings.docTemplates.created'));
      }
      onClose();
    } catch (error) {
      applyToForm(form, error, FIELDS);
    }
  };

  return (
    <Modal
      open
      width={880}
      title={t(
        template || loading
          ? 'settings.docTemplates.editTitle'
          : 'settings.docTemplates.createTitle',
      )}
      okText={t('common.actions.save')}
      cancelText={t('common.actions.cancel')}
      okButtonProps={{ 'data-testid': 'template-confirm', disabled: loading }}
      confirmLoading={mutation.isPending}
      onOk={() => void submit()}
      onCancel={onClose}
      destroyOnHidden
    >
      {loadError ? (
        <ApiErrorAlert error={loadError} />
      ) : loading ? (
        <LoadingSkeleton rows={6} />
      ) : (
        <Form
          form={form}
          layout="vertical"
          noValidate
          initialValues={templateFormValues(template, locale === 'en' ? 'EN' : 'AR')}
        >
          <TemplateFields mergeFields={MERGE_FIELD_PATHS} />
        </Form>
      )}
      {mutation.isError ? <ApiErrorAlert error={mutation.error} fields={FIELDS} /> : null}
    </Modal>
  );
}
