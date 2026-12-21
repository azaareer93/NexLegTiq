import { z } from 'zod';

// First Strong Isolate / Pop Directional Isolate, as in templates.ts: user values keep their own direction.
const iso = (variable: string) => `⁨{{${variable}}}⁩`;
const name = z.string().trim().min(1).max(200);
const link = z.url({ protocol: /^https?$/ });
const fileNumber = z.string().trim().min(1).max(64);

/** Portal message emails (MVP-202, D-280): that there is a message and where to read it — never the message itself. */
export const PORTAL_MESSAGE_TEMPLATES = {
  'portal-message-office': z.object({ name, client: name, fileNumber, link }),
  'portal-message-client': z.object({ name, officeName: name, fileNumber, link }),
} as const;

interface Copy {
  readonly subject: string;
  readonly html: string;
  readonly text: string;
}

export const PORTAL_MESSAGE_COPY: Readonly<
  Record<keyof typeof PORTAL_MESSAGE_TEMPLATES, Readonly<Record<'AR' | 'EN', Copy>>>
> = {
  'portal-message-office': {
    AR: {
      subject: `رسالة جديدة من ${iso('client')} في الملف ${iso('fileNumber')}`,
      html: `<p>مرحبًا <bdi>{{name}}</bdi>،</p>
<p>أرسل الموكل <bdi>{{client}}</bdi> رسالة جديدة عبر بوابة الموكلين في الملف <bdi dir="ltr">{{fileNumber}}</bdi>.</p>
<p>{{> button label="قراءة الرسالة"}}</p>
{{> fallback}}`,
      text: `مرحبًا ${iso('name')}،

أرسل الموكل ${iso('client')} رسالة جديدة عبر بوابة الموكلين في الملف ${iso('fileNumber')}:
{{link}}`,
    },
    EN: {
      subject: `New message from ${iso('client')} on file ${iso('fileNumber')}`,
      html: `<p>Hello <bdi>{{name}}</bdi>,</p>
<p>Your client <bdi>{{client}}</bdi> sent a new message on the client portal about file <bdi dir="ltr">{{fileNumber}}</bdi>.</p>
<p>{{> button label="Read the message"}}</p>
{{> fallback}}`,
      text: `Hello ${iso('name')},

Your client ${iso('client')} sent a new message on the client portal about file ${iso('fileNumber')}:
{{link}}`,
    },
  },
  'portal-message-client': {
    AR: {
      subject: `رسالة جديدة من ${iso('officeName')}`,
      html: `<p>مرحبًا <bdi>{{name}}</bdi>،</p>
<p>لديك رسالة جديدة من <bdi>{{officeName}}</bdi> بخصوص الملف <bdi dir="ltr">{{fileNumber}}</bdi>. حفاظًا على السرية، لا نرسل نص الرسالة بالبريد الإلكتروني؛ يمكنك قراءتها في بوابة الموكلين.</p>
<p>{{> button label="قراءة الرسالة"}}</p>
{{> fallback}}`,
      text: `مرحبًا ${iso('name')}،

لديك رسالة جديدة من ${iso('officeName')} بخصوص الملف ${iso('fileNumber')}. حفاظًا على السرية، لا نرسل نص الرسالة بالبريد الإلكتروني؛ يمكنك قراءتها في بوابة الموكلين:
{{link}}`,
    },
    EN: {
      subject: `New message from ${iso('officeName')}`,
      html: `<p>Hello <bdi>{{name}}</bdi>,</p>
<p>You have a new message from <bdi>{{officeName}}</bdi> about file <bdi dir="ltr">{{fileNumber}}</bdi>. To keep it confidential we do not send the text by email; read it on the client portal.</p>
<p>{{> button label="Read the message"}}</p>
{{> fallback}}`,
      text: `Hello ${iso('name')},

You have a new message from ${iso('officeName')} about file ${iso('fileNumber')}. To keep it confidential we do not send the text by email; read it on the client portal:
{{link}}`,
    },
  },
};
