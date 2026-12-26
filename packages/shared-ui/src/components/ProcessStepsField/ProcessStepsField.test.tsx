import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Form } from 'antd';
import type { FormInstance } from 'antd';

import { NexProvider } from '../NexProvider';
import { processBody, processFormValues } from './CourtProcessFields';
import { ProcessStepsField } from './ProcessStepsField';

interface Step {
  id?: string;
  nameAr: string;
  nameEn: string;
  description?: string | null;
  typicalDurationDays: number;
}

function setup(steps: Step[]) {
  const ref: { form?: FormInstance<{ steps: Step[] }> } = {};
  function Harness() {
    const [form] = Form.useForm<{ steps: Step[] }>();
    ref.form = form;
    return (
      <Form form={form} initialValues={{ steps }}>
        <ProcessStepsField />
      </Form>
    );
  }
  render(
    <NexProvider userLocale="en">
      <Harness />
    </NexProvider>,
  );
  return (): Step[] => ref.form?.getFieldsValue(true).steps ?? [];
}

const a = { id: 'a', nameAr: 'أ', nameEn: 'A', typicalDurationDays: 1 };
const b = { id: 'b', nameAr: 'ب', nameEn: 'B', typicalDurationDays: 2 };

describe('processFormValues and processBody', () => {
  it('should map a null file type to "any" and back, trimming names', () => {
    expect(processFormValues()).toMatchObject({ fileType: 'ANY', steps: [{ nameAr: '' }] });
    const values = processFormValues({
      courtType: 'APPEAL',
      fileType: null,
      nameAr: ' استئناف ',
      nameEn: ' Appeal ',
      steps: [{ ...a, nameEn: ' A ' }],
    });
    expect(processBody(values)).toEqual({
      courtType: 'APPEAL',
      fileType: null,
      nameAr: 'استئناف',
      nameEn: 'Appeal',
      steps: [{ ...a, nameEn: 'A' }],
    });
    expect(processBody({ ...values, fileType: 'CIVIL' }).fileType).toBe('CIVIL');
  });
});

// AntD Form + Select under jsdom: 19 s locally on the first render, more on a loaded CI runner.
describe('ProcessStepsField', { timeout: 60_000 }, () => {
  it('should move a step down and up, keeping its id', () => {
    const steps = setup([a, b]);
    expect(screen.getByRole('button', { name: 'Move up — Step 1' })).toHaveProperty(
      'disabled',
      true,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Move down — Step 1' }));
    expect(steps().map((s: Step) => s.id)).toEqual(['b', 'a']);
    fireEvent.click(screen.getByRole('button', { name: 'Move up — Step 2' }));
    expect(steps().map((s: Step) => s.id)).toEqual(['a', 'b']);
  });

  it('should add and remove steps', () => {
    const steps = setup([a]);
    fireEvent.click(screen.getByTestId('process-step-add'));
    expect(steps()).toHaveLength(2);
    expect(steps()[1]).toMatchObject({ typicalDurationDays: 7 });
    fireEvent.click(screen.getByTestId('process-step-remove-0'));
    expect(steps()).toHaveLength(1);
    expect(steps()[0]?.id).toBeUndefined();
  });

  it("should show a step's note and take an edit of it", () => {
    const steps = setup([{ ...a, description: 'Source: the law' }, b]);
    const note = screen.getByTestId('process-step-description-0');
    expect(note).toHaveProperty('value', 'Source: the law');
    fireEvent.change(note, { target: { value: 'Reviewed' } });
    expect(steps().map((s: Step) => s.description)).toEqual(['Reviewed', undefined]);
  });

  it('should refuse an empty list', async () => {
    setup([a]);
    fireEvent.click(screen.getByTestId('process-step-remove-0'));
    // The list rule runs on validation, as on submit.
    await act(async () => {
      const form = document.querySelector('form');
      if (form) fireEvent.submit(form);
    });
    await waitFor(() => expect(screen.getByText('Add at least one step.')).toBeTruthy());
  });
});
