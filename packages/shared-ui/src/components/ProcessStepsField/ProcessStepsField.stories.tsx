import type { Meta, StoryObj } from '@storybook/react-vite';
import { Form } from 'antd';

import { ProcessStepsField } from './ProcessStepsField';

const meta = {
  title: 'Forms/ProcessStepsField',
  component: ProcessStepsField,
} satisfies Meta<typeof ProcessStepsField>;
export default meta;
type Story = StoryObj<typeof meta>;

const steps = [
  { nameAr: 'تقديم لائحة الدعوى', nameEn: 'File the statement of claim', typicalDurationDays: 0 },
  { nameAr: 'تبليغ المدعى عليه', nameEn: 'Serve the defendant', typicalDurationDays: 14 },
];

export const TwoSteps: Story = {
  render: () => (
    <Form layout="vertical" initialValues={{ steps }}>
      <ProcessStepsField />
    </Form>
  ),
};
