/** 通常の経営相談で、APIへ送る会話の末尾に付加する独立した開発者指示。保存する履歴・画面表示には含めない。 */
export const CONSULT_TONE_INSTRUCTION =
  '専門性と判断に必要な根拠、数値の正確性を維持しながら、相手の具体的な事情を理解し、親しみやすい自然な言葉で、一緒に考えるように話してください。難しい経営用語や専門用語は、相手が普段使う言葉に置き換えてください。一度にすべてを説明する必要はありません。システム内部の用語は、必要な場合を除き使わないでください。利用者が回答形式や口調を指定した場合は、正確性などの制約を守ったうえで尊重してください。';

export function withConsultTone<T extends { role: string }>(
  messages: readonly T[]
): Array<T | { role: 'developer'; content: string }> {
  return [...messages, { role: 'developer', content: CONSULT_TONE_INSTRUCTION }];
}
