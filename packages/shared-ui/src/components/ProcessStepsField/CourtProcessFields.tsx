import { COURT_TYPES } from '@nexlegtiq/shared-types';
import type { CourtType } from '@nexlegtiq/shared-types';
import { Form, Input, Select } from 'antd';
import { useTranslation } from 'react-i18next';

import { DEFAULT_STEP_DAYS, ProcessStepsField } from './ProcessStepsField';

/** The "any file type" choice (the API's null fileType). */
const ANY = 'ANY';

interface StepValues {
  readonly id?: string;
  readonly nameAr: string;
  readonly nameEn: string;
  readonly description?: string | null;
  readonly typicalDurationDays: number;
}

/** What the process fields hold; `fileType` is `ANY` for "any type". */
export interface CourtProcessFormValues {
  readonly courtType?: CourtType;
  readonly fileType: string;
  readonly nameAr?: string;
  readonly nameEn?: string;
  readonly steps: readonly StepValues[];
}

/** Form values of an existing process (or of a new one). */
export function processFormValues(process?: {
  readonly courtType: CourtType;
  readonly fileType: string | null;
  readonly nameAr: string;
  readonly nameEn: string;
  readonly steps: readonly StepValues[];
}): CourtProcessFormValues {
  if (!process)
    return {
      fileType: ANY,
      steps: [{ nameAr: '', nameEn: '', typicalDurationDays: DEFAULT_STEP_DAYS }],
    };
  return { ...process, fileType: process.fileType ?? ANY, steps: process.steps };
}

/** The API body (trimmed names, `null` for any file type). */
export function processBody(values: CourtProcessFormValues) {
  return {
    courtType: values.courtType,
    fileType: values.fileType === ANY ? null : values.fileType,
    nameAr: values.nameAr?.trim(),
    nameEn: values.nameEn?.trim(),
    steps: values.steps.map((step) => ({
      ...step,
      nameAr: step.nameAr.trim(),
      nameEn: step.nameEn.trim(),
    })),
  };
}

export interface CourtProcessFieldsProps {
  /** The file types of the process's country (value = code). */
  readonly fileTypes: readonly { readonly value: string; readonly label: string }[];
}

/** A court process's fields (D-273): court type, file type, Arabic and English names, and its ordered steps. */
export function CourtProcessFields({ fileTypes }: CourtProcessFieldsProps): React.JSX.Element {
  const { t } = useTranslation();
  const required = [{ required: true, whitespace: true, message: t('validation.required') }];
  return (
    <>
      <Form.Item
        name="courtType"
        label={t('common.courtProcess.courtType')}
        rules={[{ required: true, message: t('validation.required') }]}
      >
        <Select
          options={COURT_TYPES.map((value) => ({ value, label: t(`enums.courtType.${value}`) }))}
          data-testid="process-court-type"
        />
      </Form.Item>
      <Form.Item name="fileType" label={t('common.courtProcess.fileType')}>
        <Select
          options={[{ value: ANY, label: t('common.courtProcess.anyType') }, ...fileTypes]}
          data-testid="process-file-type"
        />
      </Form.Item>
      <Form.Item name="nameAr" label={t('common.courtProcess.nameAr')} rules={required}>
        <Input dir="rtl" maxLength={150} data-testid="process-name-ar" />
      </Form.Item>
      <Form.Item name="nameEn" label={t('common.courtProcess.nameEn')} rules={required}>
        <Input dir="ltr" maxLength={150} data-testid="process-name-en" />
      </Form.Item>
      <ProcessStepsField />
    </>
  );
}
