import {
  BoldOutlined,
  ItalicOutlined,
  OrderedListOutlined,
  UnderlineOutlined,
  UnorderedListOutlined,
} from '@ant-design/icons';
import { Button, Flex, Select, theme } from 'antd';
import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { mergeFieldGroupLabel, mergeFieldLabel } from './merge-field-label';

export interface TemplateEditorProps {
  /** The template's HTML (Form.Item fills it). */
  readonly value?: string;
  readonly onChange?: (html: string) => void;
  /** The template's language: the text is written right to left for Arabic. */
  readonly language: 'AR' | 'EN';
  /** The merge-field paths the picker offers (`MERGE_FIELD_PATHS` of the contracts). */
  readonly fields: readonly string[];
  readonly id?: string;
  readonly 'aria-invalid'?: boolean;
}

type Command = 'bold' | 'italic' | 'underline' | 'insertUnorderedList' | 'insertOrderedList';

/** Formatting the API keeps (D-272); `execCommand` writes the tags, the API rebuilds the HTML anyway. */
const COMMANDS: readonly { readonly command: Command; readonly icon: ReactNode }[] = [
  { command: 'bold', icon: <BoldOutlined /> },
  { command: 'italic', icon: <ItalicOutlined /> },
  { command: 'underline', icon: <UnderlineOutlined /> },
  { command: 'insertUnorderedList', icon: <UnorderedListOutlined /> },
  { command: 'insertOrderedList', icon: <OrderedListOutlined /> },
];
const BLOCKS = ['p', 'h2', 'h3'] as const;
const TEXT_BLOCKS = new Set(['P', 'H1', 'H2', 'H3', 'H4', 'DIV']);

/**
 * A rich-text editor for document templates (D-284): a `contentEditable` area with bold/italic/underline, headings and
 * lists, and a searchable picker that inserts `{{path}}` at the caret with localized labels. No editor dependency; the
 * direction follows the template's language. Whatever it produces, the API sanitizes (D-272).
 */
export function TemplateEditor({
  value,
  onChange,
  language,
  fields,
  id,
  'aria-invalid': invalid,
}: TemplateEditorProps): React.JSX.Element {
  const { t } = useTranslation();
  const { token } = theme.useToken();
  const area = useRef<HTMLDivElement>(null);
  const caret = useRef<Range | null>(null);

  useEffect(() => {
    // Only an outside change is written back: rewriting what the user typed would move the caret. The body comes from
    // the API, which rebuilt it from the D-272 subset (no attributes but dir/style/span), so it is inert here.
    if (area.current && area.current.innerHTML !== (value ?? '')) {
      area.current.innerHTML = value ?? '';
    }
  }, [value]);

  const emit = () => onChange?.(area.current?.innerHTML ?? '');
  const remember = () => {
    const selection = window.getSelection();
    const range = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
    if (range && area.current?.contains(range.commonAncestorContainer)) {
      caret.current = range.cloneRange();
    }
  };
  /** Puts the caret back where it was before a toolbar control took the focus. */
  const restore = () => {
    area.current?.focus();
    const selection = window.getSelection();
    if (caret.current && selection) {
      selection.removeAllRanges();
      selection.addRange(caret.current);
    }
  };
  const run = (command: string, arg?: string) => {
    restore();
    document.execCommand(command, false, arg);
    emit();
  };
  const insert = (path: string) => {
    const target = area.current;
    if (!target) return;
    const node = document.createTextNode(`{{${path}}}`);
    const range = caret.current;
    if (range && target.contains(range.commonAncestorContainer)) {
      range.deleteContents();
      range.insertNode(node);
    } else {
      // No caret yet: at the end of the last paragraph or heading (else of the area: never inside a list or a <br>).
      const last = target.lastElementChild;
      (last && TEXT_BLOCKS.has(last.tagName) ? last : target).appendChild(node);
    }
    const after = document.createRange();
    after.setStartAfter(node);
    after.collapse(true);
    caret.current = after;
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(after);
    emit();
  };

  const groups = new Map<string, { value: string; label: string }[]>();
  for (const path of fields) {
    const group = path.split('.')[0] ?? path;
    const options = groups.get(group) ?? [];
    options.push({ value: path, label: mergeFieldLabel(t, path) });
    groups.set(group, options);
  }
  const options = [...groups].map(([group, items]) => ({
    label: mergeFieldGroupLabel(t, group),
    title: group,
    options: items,
  }));

  return (
    <Flex vertical gap={8} data-testid="template-editor">
      <Flex
        gap={4}
        wrap
        align="center"
        role="toolbar"
        aria-label={t('common.templateEditor.toolbar')}
      >
        {COMMANDS.map(({ command, icon }) => (
          <Button
            key={command}
            size="small"
            icon={icon}
            aria-label={t(`common.templateEditor.${command}`)}
            title={t(`common.templateEditor.${command}`)}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => run(command)}
          />
        ))}
        <Select
          size="small"
          style={{ minInlineSize: 120 }}
          aria-label={t('common.templateEditor.block')}
          value={null}
          placeholder={t('common.templateEditor.block')}
          options={BLOCKS.map((block) => ({
            value: block,
            label: t(`common.templateEditor.blocks.${block}`),
          }))}
          onSelect={(block) => {
            if (block) run('formatBlock', block);
          }}
        />
        <Select
          showSearch
          size="small"
          style={{ minInlineSize: 260, flex: 1 }}
          aria-label={t('common.templateEditor.insertField')}
          placeholder={t('common.templateEditor.insertField')}
          value={null}
          optionFilterProp="label"
          options={options}
          onSelect={(path) => {
            if (path) insert(path);
          }}
          data-testid="merge-field-picker"
        />
      </Flex>
      <div
        ref={area}
        id={id}
        role="textbox"
        aria-multiline="true"
        aria-label={t('common.templateEditor.body')}
        aria-invalid={invalid}
        contentEditable
        suppressContentEditableWarning
        dir={language === 'AR' ? 'rtl' : 'ltr'}
        lang={language === 'AR' ? 'ar' : 'en'}
        tabIndex={0}
        onInput={() => {
          remember();
          emit();
        }}
        onPaste={(event) => {
          // Plain text only: pasted markup (and its handlers) never enters the page; the API sanitizes anyway (D-272).
          event.preventDefault();
          document.execCommand('insertText', false, event.clipboardData.getData('text/plain'));
          emit();
        }}
        onKeyUp={remember}
        onMouseUp={remember}
        onBlur={remember}
        data-testid="template-body"
        style={{
          minBlockSize: 280,
          maxBlockSize: 560,
          overflowY: 'auto',
          paddingBlock: token.paddingSM,
          paddingInline: token.padding,
          border: `1px solid ${invalid ? token.colorError : token.colorBorder}`,
          borderRadius: token.borderRadius,
          background: token.colorBgContainer,
          lineHeight: 1.8,
          textAlign: 'start',
        }}
      />
    </Flex>
  );
}
