import { fireEvent, render, screen, within } from '@testing-library/react';
import { Form } from 'antd';

import { NexProvider } from '../NexProvider';
import { TemplateEditor } from './TemplateEditor';
import { templateBody, templateFormValues } from './TemplateFields';

const FIELDS = ['client.fullName', 'parties[PLAINTIFF].name', 'today'];

function setup(language: 'AR' | 'EN', value = '<p>Dear </p>', locale: 'ar' | 'en' = 'en') {
  const onChange = vi.fn();
  render(
    <NexProvider userLocale={locale}>
      <TemplateEditor language={language} fields={FIELDS} value={value} onChange={onChange} />
    </NexProvider>,
  );
  return onChange;
}

/** Opens the picker and picks the option with this label. */
async function pick(label: string) {
  const picker = within(screen.getByTestId('merge-field-picker')).getByRole('combobox');
  fireEvent.mouseDown(picker);
  fireEvent.click(await screen.findByTitle(label));
}

// AntD's dropdown measures itself; jsdom has no ResizeObserver.
beforeAll(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = (): undefined => undefined;
      unobserve = (): undefined => undefined;
      disconnect = (): undefined => undefined;
    },
  );
});
afterAll(() => vi.unstubAllGlobals());

// AntD Select renders slowly on a loaded runner.
describe('TemplateEditor', { timeout: 20_000 }, () => {
  it('should offer the fields with labels in the UI language', async () => {
    setup('AR', '<p></p>', 'ar');
    await pick('الموكل — الاسم الكامل');
    expect(screen.getByTestId('template-body').innerHTML).toBe('<p>{{client.fullName}}</p>');
  });

  it('should write Arabic templates right to left and English ones left to right', () => {
    setup('AR');
    expect(screen.getByTestId('template-body').getAttribute('dir')).toBe('rtl');
    screen.getByTestId('template-body').remove();
    setup('EN');
    expect(screen.getByTestId('template-body').getAttribute('dir')).toBe('ltr');
  });

  it('should insert the picked field as a token at the caret and report the HTML', async () => {
    const onChange = setup('EN');
    const body = screen.getByTestId('template-body');
    const text = body.querySelector('p')?.firstChild;
    if (!text) throw new Error('no text');
    const range = document.createRange();
    range.setStart(text, 5);
    range.collapse(true);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    fireEvent.keyUp(body);

    await pick('Client — Full name');

    expect(onChange).toHaveBeenLastCalledWith('<p>Dear {{client.fullName}}</p>');
  });

  it('should append the field when the editor has no caret yet', async () => {
    const onChange = setup('EN', '<p>To </p>');
    await pick('Plaintiff — Name');
    expect(onChange).toHaveBeenLastCalledWith('<p>To {{parties[PLAINTIFF].name}}</p>');
  });

  it('should never append a field inside a list when there is no caret', async () => {
    const onChange = setup('EN', '<p>To</p><ul><li>a</li></ul>');
    await pick("Today's date");
    expect(onChange).toHaveBeenLastCalledWith('<p>To</p><ul><li>a</li></ul>{{today}}');
  });

  it('should show the template as given, inside a form', () => {
    render(
      <NexProvider userLocale="ar">
        <Form initialValues={{ body: '<p>مرحبا</p>' }}>
          <Form.Item name="body">
            <TemplateEditor language="AR" fields={FIELDS} />
          </Form.Item>
        </Form>
      </NexProvider>,
    );
    expect(screen.getByTestId('template-body').innerHTML).toBe('<p>مرحبا</p>');
  });
});

describe('templateFormValues and templateBody', () => {
  it('should map null country and English name to the form and back, trimming names', () => {
    expect(templateFormValues(undefined, 'EN')).toMatchObject({ language: 'EN', country: 'ANY' });
    const values = templateFormValues({
      nameAr: ' إنذار ',
      nameEn: null,
      category: 'LEGAL_NOTICE',
      language: 'AR',
      country: null,
      body: '<p>x</p>',
    });
    expect(templateBody(values)).toEqual({
      nameAr: 'إنذار',
      nameEn: null,
      category: 'LEGAL_NOTICE',
      language: 'AR',
      country: null,
      body: '<p>x</p>',
    });
    expect(templateBody({ ...values, country: 'PALESTINE', nameEn: ' Notice ' })).toMatchObject({
      country: 'PALESTINE',
      nameEn: 'Notice',
    });
  });
});
