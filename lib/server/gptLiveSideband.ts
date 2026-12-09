import 'server-only';

export type SidebandCloseResult =
  | { closed: true; seconds: number }
  | { closed: false; reason: 'timeout' | 'error' | 'invalid_usage' };

type SocketLike = {
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onclose: ((event: unknown) => void) | null;
  send: (data: string) => void;
  close: () => void;
};

type SocketFactory = (url: string, headers: Record<string, string>) => SocketLike;

// Node の WebSocket は headers を受け付けるが、DOM の型定義には無いため型を合わせる
type NodeWebSocketConstructor = new (url: string, options: { headers: Record<string, string> }) => SocketLike;
const defaultFactory: SocketFactory = (url, headers) => {
  const NodeWebSocket = WebSocket as unknown as NodeWebSocketConstructor;
  return new NodeWebSocket(url, { headers });
};

/**
 * OpenAI のセッションへサーバーから Sideband で接続し、session.close を送って session.closed の最終利用量を得る。
 * ブラウザから送られた値は使わない。確認できなければ closed:false を返す（呼び出し側は予約をそのまま計上する）。
 */
export function closeLiveSessionViaSideband(input: {
  liveSessionId: string;
  apiKey: string;
  timeoutMs?: number;
  createSocket?: SocketFactory;
}): Promise<SidebandCloseResult> {
  const url = `wss://api.openai.com/v1/live/sessions/${encodeURIComponent(input.liveSessionId)}/attach`;
  const create = input.createSocket ?? defaultFactory;
  return new Promise((resolve) => {
    let finished = false;
    const timer = setTimeout(() => finish({ closed: false, reason: 'timeout' }), input.timeoutMs ?? 8_000);
    const socket = create(url, { Authorization: `Bearer ${input.apiKey}` });

    function finish(result: SidebandCloseResult) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      try {
        socket.close();
      } catch {
        // 既に閉じている場合は無視する
      }
      resolve(result);
    }

    socket.onopen = () => {
      socket.send(JSON.stringify({ type: 'session.close' }));
    };
    socket.onmessage = (event) => {
      let message: { type?: unknown; usage?: { seconds?: unknown } };
      try {
        message = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (message.type !== 'session.closed') return;
      const seconds = message.usage?.seconds;
      if (typeof seconds === 'number' && Number.isFinite(seconds) && seconds >= 0) {
        finish({ closed: true, seconds: Math.floor(seconds) });
      } else {
        finish({ closed: false, reason: 'invalid_usage' });
      }
    };
    socket.onerror = () => finish({ closed: false, reason: 'error' });
    socket.onclose = () => finish({ closed: false, reason: 'error' });
  });
}
