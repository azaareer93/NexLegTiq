// Its own entry (not the barrel): the editor and its form load only on the pages that edit templates (D-245, D-284).
export {
  mergeFieldGroupLabel,
  mergeFieldLabel,
} from './components/TemplateEditor/merge-field-label';
export { TemplateEditor } from './components/TemplateEditor/TemplateEditor';
export type { TemplateEditorProps } from './components/TemplateEditor/TemplateEditor';
export {
  TemplateFields,
  templateBody,
  templateFormValues,
} from './components/TemplateEditor/TemplateFields';
export type {
  TemplateBody,
  TemplateFieldsProps,
  TemplateFormValues,
} from './components/TemplateEditor/TemplateFields';
