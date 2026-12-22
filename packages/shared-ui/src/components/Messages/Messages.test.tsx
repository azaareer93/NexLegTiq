import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';

import { NexProvider } from '../NexProvider';
import { MessageComposer, MessageList, useOutbox } from './Messages';
import type { ChatMessage } from './Messages';

const base: ChatMessage = {
  id: 'm1',
  body: 'Hello',
  mine: false,
  senderName: 'Sami',
  createdAt: '2026-12-20T08:00:00.000Z',
  readAt: null,
};

describe('MessageList', () => {
  it('should show the sender of the other side and the state of one own messages', () => {
    const onRetry = vi.fn();
    render(
      <NexProvider userLocale="en">
        <MessageList
          messages={[
            base,
            { ...base, id: 'm2', mine: true, readAt: '2026-12-20T09:00:00.000Z' },
            { ...base, id: 'm3', mine: true },
            { ...base, id: 'm4', mine: true, state: 'sending' },
            { ...base, id: 'm5', mine: true, state: 'failed' },
          ]}
          onRetry={onRetry}
        />
      </NexProvider>,
    );
    expect(screen.getByTestId('message-m1').textContent).toContain('Sami');
    expect(screen.getByTestId('message-m2').textContent).toContain('Read');
    expect(screen.getByTestId('message-m3').textContent).toContain('Sent');
    expect(screen.getByTestId('message-m4').textContent).toContain('Sending');
    expect(screen.getByTestId('message-m5').textContent).toContain('Not sent');
    fireEvent.click(screen.getByTestId('message-retry-m5'));
    expect(onRetry).toHaveBeenCalledWith('m5');
  });

  it('should say when there is nothing yet', () => {
    render(
      <NexProvider userLocale="ar">
        <MessageList messages={[]} />
      </NexProvider>,
    );
    expect(screen.getByTestId('message-list').textContent).toContain('لا توجد رسائل بعد.');
  });
});

describe('MessageComposer', () => {
  it('should send trimmed text with the button or Ctrl+Enter, never blank text', () => {
    const onSend = vi.fn();
    render(
      <NexProvider userLocale="en">
        <MessageComposer onSend={onSend} />
      </NexProvider>,
    );
    const input = screen.getByTestId('message-input');
    expect(screen.getByTestId<HTMLButtonElement>('message-send').disabled).toBe(true);
    fireEvent.change(input, { target: { value: '  Hi  ' } });
    fireEvent.click(screen.getByTestId('message-send'));
    expect(onSend).toHaveBeenLastCalledWith('Hi');
    expect((input as HTMLTextAreaElement).value).toBe('');
    fireEvent.change(input, { target: { value: 'Again' } });
    fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
    expect(onSend).toHaveBeenLastCalledWith('Again');
    fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
    expect(onSend).toHaveBeenCalledTimes(2);
  });

  it('should not send while disabled', () => {
    const onSend = vi.fn();
    render(
      <NexProvider userLocale="en">
        <MessageComposer onSend={onSend} disabled />
      </NexProvider>,
    );
    fireEvent.keyDown(screen.getByTestId('message-input'), { key: 'Enter', metaKey: true });
    expect(onSend).not.toHaveBeenCalled();
  });
});

describe('useOutbox', () => {
  it('should drop a sent message, keep a failed one and send it again on retry', async () => {
    let fail = true;
    const send = vi.fn(() => (fail ? Promise.reject(new Error('offline')) : Promise.resolve()));
    const { result } = renderHook(() => useOutbox(send));

    act(() => result.current.submit('Hello'));
    expect(result.current.pending[0]).toMatchObject({ body: 'Hello', state: 'sending' });
    await waitFor(() => expect(result.current.pending[0]?.state).toBe('failed'));

    fail = false;
    act(() => result.current.retry(result.current.pending[0]?.id ?? ''));
    await waitFor(() => expect(result.current.pending).toEqual([]));
    expect(send).toHaveBeenCalledTimes(2);
    act(() => result.current.retry('unknown'));
    expect(send).toHaveBeenCalledTimes(2);
  });
});
