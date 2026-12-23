import { ArrowDownOutlined, ArrowUpOutlined, DeleteOutlined } from '@ant-design/icons';
import { Button, Card, Flex, Form, Input, InputNumber, Typography } from 'antd';
import { useTranslation } from 'react-i18next';

/** The most steps a court process can have (shared-contracts `MAX_PROCESS_STEPS`). */
const MAX_STEPS = 50;
const MAX_DAYS = 3650;
/** The longest step note (shared-contracts `ProcessStepSchema.description`). */
const MAX_NOTE = 2000;
/** A new step's typical duration until the user sets one. */
export const DEFAULT_STEP_DAYS = 7;

export interface ProcessStepsFieldProps {
  /** The form field holding the ordered steps array. Defaults to `steps`. */
  readonly name?: string;
}

/**
 * The ordered steps of a court process (D-273) inside an AntD form: add, remove and move up/down. A step's `id` stays
 * in the form store untouched, so an edit keeps each step's identity.
 */
export function ProcessStepsField({ name = 'steps' }: ProcessStepsFieldProps): React.JSX.Element {
  const { t } = useTranslation();
  const required = [{ required: true, whitespace: true, message: t('validation.required') }];
  return (
    <Form.List
      name={name}
      rules={[
        {
          validator: async (_, steps?: unknown[]) => {
            if (!steps || steps.length === 0) throw new Error(t('common.processSteps.atLeastOne'));
          },
        },
      ]}
    >
      {(fields, { add, remove, move }, { errors }) => (
        <Flex vertical gap={8} data-testid="process-steps">
          <Typography.Text strong>{t('common.processSteps.title')}</Typography.Text>
          {fields.map((field, index) => {
            const label = t('common.processSteps.step', { number: index + 1 });
            return (
              <Card
                key={field.key}
                size="small"
                title={label}
                data-testid={`process-step-${index}`}
                extra={
                  <Flex gap={4}>
                    <Button
                      size="small"
                      type="text"
                      icon={<ArrowUpOutlined aria-hidden />}
                      aria-label={`${t('common.processSteps.moveUp')} — ${label}`}
                      disabled={index === 0}
                      onClick={() => move(index, index - 1)}
                    />
                    <Button
                      size="small"
                      type="text"
                      icon={<ArrowDownOutlined aria-hidden />}
                      aria-label={`${t('common.processSteps.moveDown')} — ${label}`}
                      disabled={index === fields.length - 1}
                      onClick={() => move(index, index + 1)}
                    />
                    <Button
                      size="small"
                      type="text"
                      danger
                      icon={<DeleteOutlined aria-hidden />}
                      aria-label={`${t('common.processSteps.remove')} — ${label}`}
                      onClick={() => remove(index)}
                      data-testid={`process-step-remove-${index}`}
                    />
                  </Flex>
                }
              >
                <Flex gap={8} wrap>
                  <Form.Item
                    name={[field.name, 'nameAr']}
                    label={t('common.processSteps.nameAr')}
                    rules={required}
                    style={{ flex: '1 1 12rem', marginBlockEnd: 0 }}
                  >
                    <Input
                      dir="rtl"
                      maxLength={150}
                      data-testid={`process-step-name-ar-${index}`}
                    />
                  </Form.Item>
                  <Form.Item
                    name={[field.name, 'nameEn']}
                    label={t('common.processSteps.nameEn')}
                    rules={required}
                    style={{ flex: '1 1 12rem', marginBlockEnd: 0 }}
                  >
                    <Input
                      dir="ltr"
                      maxLength={150}
                      data-testid={`process-step-name-en-${index}`}
                    />
                  </Form.Item>
                  <Form.Item
                    name={[field.name, 'typicalDurationDays']}
                    label={t('common.processSteps.days')}
                    rules={[{ required: true, message: t('validation.required') }]}
                    style={{ flex: '0 1 8rem', marginBlockEnd: 0 }}
                  >
                    <InputNumber
                      min={0}
                      max={MAX_DAYS}
                      precision={0}
                      style={{ inlineSize: '100%' }}
                      data-testid={`process-step-days-${index}`}
                    />
                  </Form.Item>
                  <Form.Item
                    name={[field.name, 'description']}
                    label={t('common.processSteps.description')}
                    style={{ flex: '1 1 100%', marginBlockEnd: 0 }}
                  >
                    <Input.TextArea
                      dir="auto"
                      autoSize={{ minRows: 1, maxRows: 8 }}
                      maxLength={MAX_NOTE}
                      data-testid={`process-step-description-${index}`}
                    />
                  </Form.Item>
                </Flex>
              </Card>
            );
          })}
          <Form.ErrorList errors={errors} />
          <Button
            type="dashed"
            disabled={fields.length >= MAX_STEPS}
            onClick={() => add({ nameAr: '', nameEn: '', typicalDurationDays: DEFAULT_STEP_DAYS })}
            data-testid="process-step-add"
          >
            {t('common.processSteps.add')}
          </Button>
        </Flex>
      )}
    </Form.List>
  );
}
