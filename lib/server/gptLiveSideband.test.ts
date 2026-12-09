export {};
jest.mock('server-only', () => ({}));

import { closeLiveSessionViaSideband } from './gptLiveSideband';

type Handlers = { onopen?: () => void; onmessage?: (e: { data: unknown }) => void; onerror?: () => void; onclose?: () => void };

function fakeSocket() {
  const sent: string[] = [];
  const socket = {
    onopen: null as null | (() => void),
    onmessage: null as null | ((e: { data: unknown }) => void),
    onerror: null as null | (() => void),
    onclose: null as null | (() => void),
    send: (data: string) => { sent.push(data); },
    close: jest.fn(),
  };
  return { socket, sent, open: () => socket.onopen?.(), receive: (msg: unknown) => socket.onmessage?.({ data: JSON.stringify(msg) }) as void, handlers: socket as Handlers };
}

describe('closeLiveSessionViaSideband', () => {
  it('sends session.close on the sideband and returns the final usage from session.closed', async () => {
    const fake = fakeSocket();
    const factory = jest.fn(() => fake.socket);
    const pending = closeLiveSessionViaSideband({ liveSessionId: 'sess_abc', apiKey: 'k', createSocket: factory });
    expect(factory).toHaveBeenCalledWith(
      'wss://api.openai.com/v1/live/sessions/sess_abc/attach',
      { Authorization: 'Bearer k' },
    );
    fake.open();
    expect(JSON.parse(fake.sent[0])).toEqual({ type: 'session.close' });
    fake.receive({ type: 'session.usage.updated', usage: { seconds: 99 } });
    fake.receive({ type: 'session.closed', usage: { seconds: 180.7 } });
    expect(await pending).toEqual({ closed: true, seconds: 180 });
    expect(fake.socket.close).toHaveBeenCalled();
  });

  it('does not trust a session.closed without a valid usage value', async () => {
    const fake = fakeSocket();
    const pending = closeLiveSessionViaSideband({ liveSessionId: 'sess_abc', apiKey: 'k', createSocket: () => fake.socket });
    fake.open();
    fake.receive({ type: 'session.closed' });
    expect(await pending).toEqual({ closed: false, reason: 'invalid_usage' });
  });

  it('reports a timeout when OpenAI does not confirm the close', async () => {
    const fake = fakeSocket();
    const result = await closeLiveSessionViaSideband({ liveSessionId: 'sess_abc', apiKey: 'k', timeoutMs: 10, createSocket: () => fake.socket });
    expect(result).toEqual({ closed: false, reason: 'timeout' });
  });

  it('reports an error when the sideband connection fails', async () => {
    const fake = fakeSocket();
    const pending = closeLiveSessionViaSideband({ liveSessionId: 'sess_abc', apiKey: 'k', createSocket: () => fake.socket });
    fake.handlers.onerror?.();
    expect(await pending).toEqual({ closed: false, reason: 'error' });
  });

  it('ignores malformed frames and waits for session.closed', async () => {
    const fake = fakeSocket();
    const pending = closeLiveSessionViaSideband({ liveSessionId: 'sess_abc', apiKey: 'k', createSocket: () => fake.socket });
    fake.open();
    fake.handlers.onmessage?.({ data: 'not json' });
    fake.receive({ type: 'session.closed', usage: { seconds: 5 } });
    expect(await pending).toEqual({ closed: true, seconds: 5 });
  });
});
