import { JURISDICTIONS, TEMPLATE_CATEGORIES } from '@nexlegtiq/shared-types';
import type { Jurisdiction, TemplateCategory } from '@nexlegtiq/shared-types';
import { Col, Form, Input, Row, Select } from 'antd';
import { useTranslation } from 'react-i18next';

import { TemplateEditor } from './TemplateEditor';

/** The "any country" choice (the API's null country). */
const ANY = 'ANY';

/** What the template fields hold; `country` is `ANY` for "any country". */
export interface TemplateFormValues {
  readonly nameAr: string;
  readonly nameEn: string;
  readonly category?: TemplateCategory;
  readonly language: 'AR' | 'EN';
  readonly country: Jurisdiction | typeof ANY;
  readonly body: string;
}

/** The request body the fields make: empty English name and "any country" are null (left out when creating). */
export interface TemplateBody {
  readonly nameAr: string;
  readonly nameEn: string | null;
  readonly category?: TemplateCategory;
  readonly language: 'AR' | 'EN';
  readonly country: Jurisdiction | null;
  readonly body: string;
}

/** Form values of an existing template, or of a new one in `language`. */
export function templateFormValues(
  template?: {
    readonly nameAr: string;
    readonly nameEn: string | null;
    readonly category: TemplateCategory;
    readonly language: 'AR' | 'EN';
    readonly country: Jurisdiction | null;
    readonly body: string;
  },
  language: 'AR' | 'EN' = 'AR',
): TemplateFormValues {
  if (!template) return { nameAr: '', nameEn: '', language, country: ANY, body: '' };
  return { ...template, nameEn: template.nameEn ?? '', country: template.country ?? ANY };
}

/** The body of a save from the form values (names trimmed). */
export function templateBody(values: TemplateFormValues): TemplateBody {
  const nameEn = values.nameEn.trim();
  return {
    nameAr: values.nameAr.trim(),
    nameEn: nameEn === '' ? null : nameEn,
    category: values.category,
    language: values.language,
    country: values.country === ANY ? null : values.country,
    body: values.body,
  };
}

export interface TemplateFieldsProps {
  /** The merge-field paths the editor offers (`MERGE_FIELD_PATHS` of the contracts). */
  readonly mergeFields: readonly string[];
}

/** Name, category, language, country and body of a document template (D-272), inside the caller's AntD Form. */
export function TemplateFields({ mergeFields }: TemplateFieldsProps): React.JSX.Element {
  const { t } = useTranslation();
  const language = (Form.useWatch('language') as 'AR' | 'EN' | undefined) ?? 'AR';
  return (
    <>
      <Row gutter={16}>
        <Col xs={24} md={12}>
          <Form.Item
            name="nameAr"
            label={t('common.templateEditor.nameAr')}
            rules={[{ required: true, whitespace: true, message: t('validation.required') }]}
          >
            <Input dir="rtl" lang="ar" maxLength={200} data-testid="template-name-ar" />
          </Form.Item>
        </Col>
        <Col xs={24} md={12}>
          <Form.Item name="nameEn" label={t('common.templateEditor.nameEn')}>
            <Input dir="ltr" lang="en" maxLength={200} data-testid="template-name-en" />
          </Form.Item>
        </Col>
      </Row>
      <Row gutter={16}>
        <Col xs={24} md={8}>
          <Form.Item
            name="category"
            label={t('common.templateEditor.category')}
            rules={[{ required: true, message: t('validation.required') }]}
          >
            <Select
              data-testid="template-category"
              options={TEMPLATE_CATEGORIES.map((category) => ({
                value: category,
                label: t(`enums.templateCategory.${category}`),
              }))}
            />
          </Form.Item>
        </Col>
        <Col xs={24} md={8}>
          <Form.Item name="language" label={t('common.templateEditor.language')}>
            <Select
              data-testid="template-language"
              options={(['AR', 'EN'] as const).map((value) => ({
                value,
                label: t(`enums.officeLanguage.${value}`),
              }))}
            />
          </Form.Item>
        </Col>
        <Col xs={24} md={8}>
          <Form.Item name="country" label={t('common.templateEditor.country')}>
            <Select
              data-testid="template-country"
              options={[
                { value: ANY, label: t('common.templateEditor.anyCountry') },
                ...JURISDICTIONS.map((country) => ({
                  value: country,
                  label: t(`enums.jurisdiction.${country}`),
                })),
              ]}
            />
          </Form.Item>
        </Col>
      </Row>
      <Form.Item
        name="body"
        label={t('common.templateEditor.body')}
        rules={[{ required: true, whitespace: true, message: t('validation.required') }]}
      >
        <TemplateEditor language={language} fields={mergeFields} />
      </Form.Item>
    </>
  );
}
