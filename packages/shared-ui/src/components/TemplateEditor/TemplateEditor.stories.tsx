import type { Meta, StoryObj } from '@storybook/react-vite';
import { Form } from 'antd';

import { TemplateEditor } from './TemplateEditor';
import { TemplateFields, templateFormValues } from './TemplateFields';

const FIELDS = ['client.fullName', 'file.fileNumber', 'parties[PLAINTIFF].name', 'today'];

const meta = {
  title: 'Forms/TemplateEditor',
  component: TemplateEditor,
  args: {
    language: 'AR',
    fields: FIELDS,
    value: '<p>السيد {{client.fullName}} المحترم</p>',
  },
} satisfies Meta<typeof TemplateEditor>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Arabic: Story = {};

export const English: Story = {
  args: { language: 'EN', value: '<p>Dear {{client.fullName}},</p>' },
};

export const WholeTemplate: Story = {
  render: () => (
    <Form
      layout="vertical"
      initialValues={templateFormValues({
        nameAr: 'إنذار عدلي',
        nameEn: 'Legal notice',
        category: 'LEGAL_NOTICE',
        language: 'AR',
        country: null,
        body: '<p>{{today}}</p>',
      })}
    >
      <TemplateFields mergeFields={FIELDS} />
    </Form>
  ),
};
