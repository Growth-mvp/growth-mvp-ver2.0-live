/* 検証用の生成（評価専用）：固定の応答を返す。生成の保留（hold）を有効にすると、解除まで応答を返さない。 */
export const aiGate = {
  hold: false,
  waiting: [] as Array<() => void>,
  requests: [] as Array<{ notes: string }>,
};

export const openai: any = {
  chat: {
    completions: {
      create: async (params: { messages: Array<{ role: string; content: string }> }) => {
        const user = params.messages.find((m) => m.role === 'user')?.content ?? '{}';
        const notes = String((JSON.parse(user) as { meetingNotes?: string }).meetingNotes ?? '');
        aiGate.requests.push({ notes });
        if (aiGate.hold) await new Promise<void>((resolve) => aiGate.waiting.push(resolve));
        const lines = notes.split('\n').map((l) => l.trim()).filter(Boolean);
        const minutes = {
          progress: `会議メモを反映（${lines.length}行）：${lines.join(' / ')}`,
          decisions: '決定（検証）',
          nextActions: '次の一手（検証）',
          helpRequest: '社内の協力依頼（検証）',
        };
        return { choices: [{ message: { content: JSON.stringify(minutes) } }] };
      },
    },
  },
};
