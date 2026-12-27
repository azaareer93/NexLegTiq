import type { Meta, StoryObj } from '@storybook/react-vite';
import { Flex } from 'antd';

import { MessageComposer, MessageList } from './Messages';
import type { ChatMessage } from './Messages';

const MESSAGES: ChatMessage[] = [
  {
    id: '1',
    body: 'Good morning, is there news about the hearing?',
    mine: false,
    senderName: 'Sami Nasser',
    createdAt: '2026-12-20T08:00:00.000Z',
    readAt: '2026-12-20T08:05:00.000Z',
  },
  {
    id: '2',
    body: 'نعم، الجلسة القادمة يوم الأحد. Hearing on Sunday.',
    mine: true,
    senderName: 'Layla Haddad',
    createdAt: '2026-12-20T09:00:00.000Z',
    readAt: null,
  },
  {
    id: '3',
    body: 'I will send the receipt.',
    mine: true,
    senderName: 'Layla Haddad',
    createdAt: '2026-12-20T09:10:00.000Z',
    readAt: null,
    state: 'failed',
  },
];

const meta = { title: 'Messages/MessageList', component: MessageList } satisfies Meta<
  typeof MessageList
>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Conversation: Story = {
  args: { messages: MESSAGES },
  render: (args) => (
    <Flex vertical gap={12}>
      <MessageList {...args} onRetry={() => undefined} />
      <MessageComposer onSend={() => undefined} />
    </Flex>
  ),
};

export const Empty: Story = { args: { messages: [] } };
