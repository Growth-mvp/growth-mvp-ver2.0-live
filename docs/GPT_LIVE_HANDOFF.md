# GPT-Live 音声対話の引き継ぎ

更新日: 2026-12-09

## ブランチとコミット

- ブランチ: `feat/gpt-live-voice`
- 実装開始時のmain SHA: `2d46925a04024284e3b91baa10207dffdd3d3480`
- 引き継ぎ文書追加前のHEAD: `73cad132d92fb576688aeb1aeb1b4755d2d49661`
- 実装コミット: `833ff51c`、`4ab4193b`、`68a9a698`、`73cad132`
- mainへのマージ、本番デプロイ、本番DB変更は行っていない。

## 実装済み

- `POST /api/live/session` を追加。Bearer認証、企業membership、strategyの企業スコープ、企業許可リストを検査してから、サーバー側のOpenAI APIキーでSDP offerを `/v1/live/sessions` へ転送する。
- GPT-Live 1.1を使うWebRTCクライアントを追加。マイク許可、PeerConnection、DataChannel、受信音声再生、接続状態表示を実装した。
- GPT-Live専用の開始・終了ボタンを既存のAI経営コンサルタント音声領域に追加した。クリックされるまではLiveセッションを作らない。既存のブラウザー標準音声認識・読み上げ経路は残している。
- Live側の `consult_existing_ai` 関数呼び出しを受け、既存の相談送信処理に渡して結果をLive会話へ返す。既存の相談API側の認証・権限制御・操作承認を再利用し、Live側からデータ保存はしない。
- 直近最大9件のテキスト会話をセッション指示へ渡す。確定した文字起こしだけをUI履歴へ追加し、委譲したユーザー発言や既存回答の重複を抑える。
- 30秒無音でLiveのstandbyへ移行し、2分間利用がない場合と30分経過時に切断するクライアント制御を追加した。終了時は `session.close` を送り、`session.closed` を最大1.5秒待ってからマイク、DataChannel、PeerConnection、音声再生を解放する。
- アカウント、企業、対象画面の切替でもLive接続を終了する。接続中にユーザーが終了した場合の非同期開始レースも抑止する。
- セッションAPIの企業許可・認証・membership検査テストを追加した。

## 変更ファイル

- `app/api/live/session/route.ts`
- `app/api/live/session/route.test.ts`
- `hooks/useGptLiveConversation.ts`
- `components/CEOChatPanel.tsx`
- `components/CEOChatVoiceControls.tsx`
- `lib/operationKnowledge/operations.ts`。既存UIラベルの参照行を更新。

## 環境変数

- `OPENAI_API_KEY`。サーバー専用。ブラウザーへ渡さない。
- `GPT_LIVE_ENABLED=true`。この値がない場合はLive接続を無効にする。
- `GPT_LIVE_COMPANY_IDS`。カンマ区切りの企業ID許可リスト。空の場合はすべて拒否する。
- `GPT_LIVE_MODEL`。任意。未指定時は `gpt-live-1.1`。
- 既存Supabase接続用の環境変数。認証とmembership検査に既存構成を使う。
- 既存のUI停止用 `NEXT_PUBLIC_CEO_VOICE_DISABLED` と `NEXT_PUBLIC_CEO_VOICE_DISABLED_COMPANY_IDS` は既存音声領域の表示制御に使われる。これらはサーバーの企業許可リストの代替ではない。

## 公式仕様の調査結果

- Liveセッション作成は `POST https://api.openai.com/v1/live/sessions`。WebRTCでは `transport.type: "webrtc"` とSDP offerを渡し、応答の `transport.sdp` をPeerConnectionへ適用する。セッション作成応答にはsession IDが含まれる。
- GPT-LiveのモデルIDは `gpt-live-1.1`。旧Realtime APIの短期クライアントシークレット方式と混同せず、サーバー側でofferを交換する仕様を採用した。
- `session.delegation.type: "client"` はアプリがバックエンド処理を実行する方式。会話中の関数結果は `response.item.create` の `function_call_output` で返し、続けて `response.create` を送る。
- 無音時のstandbyはsession設定の `idle_timeout_s` と `wake_policy.type: "speech"` を利用できる。現行API資料に従いidle timeoutを30秒にしている。
- 明示終了では `session.close` を送り、`session.closed` で終了と最終usageのイベントを確認する。現在の実装は応答を待つ時間を1.5秒に制限してからクライアント接続を閉じる。
- 参照した資料はモデル、Liveガイド、Live委譲、Liveプロンプト、Live session create API、価格、Live会話管理の公式ページ。実装時に確認したURLは以下。
  - https://developers.openai.com/api/docs/models/gpt-live-1.1
  - https://developers.openai.com/api/docs/guides/live
  - https://developers.openai.com/api/docs/guides/live-delegation
  - https://developers.openai.com/api/docs/guides/live-prompting
  - https://developers.openai.com/api/reference/resources/live/methods/create
  - https://developers.openai.com/api/docs/pricing
  - https://developers.openai.com/api/docs/guides/live-conversations

## 重大な残課題

### セッション終了と課金停止

- 終了時のWebRTC切断と `session.close` は実装済みだが、終了確認はブラウザーで最大1.5秒だけ待つ。`session.closed` が返らない場合もクライアント資源を解放するため、OpenAI側の最終終了と課金停止は未検証。
- タブ強制終了、ブラウザー異常終了、ネットワーク断でのAPI側終了時間と最終請求を照合していない。孤立セッションが必ず規定時間内に終了することは確認できていない。
- 30分上限と2分無操作切断はクライアント制御であり、サーバーで強制する上限ではない。OpenAI側の制約は最大2時間と公式資料に記載があるが、アプリの30分上限をAPI側で保証していない。

### 利用量・月間枠

- 月間利用量、ユーザー別・企業別の利用時間、推定費用、委譲回数、セッション終了理由を記録する仕組みは未実装。
- 企業ごとの月間枠、ユーザー別枠、同時接続数枠をサーバー側で判定する機能も未実装。環境変数の企業許可リストは利用量上限ではない。
- 30秒待機、2分切断、30分上限以外の利用量制御や料金推定はない。価格はコードに固定していない。

### 既存相談APIへの委譲

- GPT-Liveから `consult_existing_ai` を呼び出し、既存の画面送信処理を通す経路を実装した。
- Liveの関数呼び出しイベント形式、委譲結果を受けた音声応答、複数ターンの文脈整合性は実APIで確認していない。
- Liveの初期指示には短い音声用方針と直近テキスト履歴を渡す。既存のAI人格や相談プロンプトそのものをLiveセッションへ完全複製したものではないため、人格・回答品質の比較は未実施。

## 未実装・未検証

- PHASE1は未合格。実AI・実ブラウザー、マイク拒否、割り込み、画面遷移、セッション終了、OpenAI usageとの照合を検証していない。
- 音声による自律操作、操作案カードとLive表示の連携は未実装。PHASE2に着手していない。
- 利用量監査記録、月間枠・ユーザー枠・同時接続制御、サーバー強制のセッション制限は未実装。
- OpenAI/Supabaseの接続環境変数が開発環境になかったため実AI検証とログイン後のブラウザーテストは実行できなかった。
- `npm run type-check` は通過。関連テストは最終変更後に485件通過。全Jestは8,464件通過した時点で操作登録簿の4件が古い参照行番号により失敗し、その後参照を更新して関連スイートは通過した。全件の再実行は未実施。
- `npm run build` はコンパイル後、既存API初期化時に必要な `OPENAI_API_KEY` がないためページデータ収集で失敗。ESLint 9用設定がなく、`npx eslint` は実行できなかった。
- DB変更と追加インフラはない。機能を許可リストで有効にすると通常のGPT-Live API料金が発生する。実環境の請求確認はしていない。

## 2026-12-09 の最終状態（本番反映の記録は DB_CHANGE_HISTORY.md 参照）

- 予約: `gpt_live_reserve` は `p_allow_partial`（既定 false）を持つ。旧アプリの10引数の呼び出しは従来どおり、新アプリは残り利用時間の範囲で予約する。
- 精算: `settlement_basis` で確定精算（`openai_confirmed`）と暫定精算（`provisional_heartbeat`）を区別する。暫定精算は、OpenAI のセッションを終了できないことが3回以上・10分以上にわたって確認された予約だけ。秒数は最終確認時刻から保守的に算定し、確認時刻が分からなければ予約全額を使う。
- ハートビート: 45秒ごとに期限を延長（最大3分）。期限は予約の最大時間（作成時刻＋予約秒数）を超えない。
- 利用上限: 個人60分/月、企業600分/月、同時接続 個人1・企業5、最大30分、無操作2分。コードの既定値も同じ。

## 今回の課題（次回以降の改善課題）

- 応答速度: 既存AIの推論が支配的（約8〜13秒）。委譲の受信から音声開始までは約0.2〜0.7秒。
- 音声認識精度: 例「今期の売上は」→「今日はちょっと余裕が」のような誤認識がある。
- GPT-Live の直接回答の履歴保存: 確定の文字起こしイベントが届かないため、直接の回答は履歴に残らない（回答の重複を避けるため、今回は保存しない）。
- 発話の区切り: 2.5秒の空白で区切る。日本語の長い考え込みは別の発話として扱われる可能性がある。

## Claude Codeでの再開時

この文書と `app/api/live/session/route.ts`、`hooks/useGptLiveConversation.ts` を先に読み、まずLiveイベントの実API挙動、セッション終了とサーバー側上限、月間利用量管理を検証・補完する。PHASE1の受け入れ条件が満たされるまでPHASE2へ進めない。本番反映やmainマージは、別途明示承認を得る。
