import type { Meta, StoryObj } from '@storybook/react-vite';
import { Form } from 'antd';

import { CourtProcessFields, processFormValues } from './CourtProcessFields';

const meta = {
  title: 'Forms/CourtProcessFields',
  component: CourtProcessFields,
  args: { fileTypes: [{ value: 'CIVIL', label: 'Civil' }] },
} satisfies Meta<typeof CourtProcessFields>;
export default meta;
type Story = StoryObj<typeof meta>;

export const WholeProcess: Story = {
  render: (args) => (
    <Form
      layout="vertical"
      initialValues={processFormValues({
        courtType: 'FIRST_INSTANCE',
        fileType: null,
        nameAr: 'دعوى حقوقية',
        nameEn: 'Civil claim',
        steps: [{ nameAr: 'تقديم لائحة الدعوى', nameEn: 'File the claim', typicalDurationDays: 0 }],
      })}
    >
      <CourtProcessFields {...args} />
    </Form>
  ),
};
