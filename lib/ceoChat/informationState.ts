// Company management information is shared with every employee of the company. Access to edit, confirm,
// approve or delete is governed by role separately (see docs/spec/03-auth-rbac.md). This rule only governs
// how the model labels the state of the information it quotes.
export const INFORMATION_STATE_RULE = [
  '【情報の状態の区別（回答での扱い）】',
  '- 同じ会社の社員は、会社の経営情報（経営理念・MVV、財務、全社戦略、部門戦略、実行計画、共有可能な進捗、業績シミュレーション、経営計画書）を閲覧できる。利用者の役割や所属だけを理由に、これらを回答から外さない。',
  '- 情報の状態を次のように区別して示す: 確定済み（正式に決定された内容）／下書き（作成途中で、正式な方針ではない）／検討中（議論中の案）／AIによる提案（AIが作った案で、決定ではない）／実績（記録された事実）／目標（これから目指す数値や計画）／シミュレーション（前提に基づく試算）。',
  '- 下書き、検討中、AIによる提案、シミュレーションを、正式に決定された会社方針として答えない。引用するときは状態を明記する。',
  '- 実績と目標、計画と結果を混同しない。数値の出所（登録値・計算値・試算）も区別する。',
  '- 全部の情報を毎回使う必要はない。相談内容に関係する情報を選んで使う。',
].join('\n');
