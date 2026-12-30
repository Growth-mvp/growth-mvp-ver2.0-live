# 経営情報取得の調査・検証記録

## 基準版 c5a702fc

origin/main と新規 checkout の main は同じ。作業開始時に差分なし。既存の登録・公開検索・資料経路を追跡した。

- ①② pdfImporter の既定値は先頭25ページ。candidateBuilder は文中の数も含めて年度に順番に割り当て、同年度を上書きし confidence は一律 0.5。publicCandidate の AutoPilot 用フィルタは 0.7 未満と単位不明を除外する。
- ③④ publicCandidate の PROFILE_LINE は7項目。publicSearch は公式URLを検索に使うがリンク先の本文や表を系統的に読まない。
- ⑤⑥⑦ report → segments → assemble は説明順と最新期のみ。AutoPilot の reportableSegments・filingSegmentTable・filingOverview はラベルと見出し、調整額、概要を扱えるが publicData は1書類のみ。
- ⑧⑨ financeWrite・publicCandidate・documentInputs・stage1InputsSchema・applyStage1 が別々の項目集合を使い、事業別は最長2期。通常は概要と名称が一緒に渡らない。
- ⑩⑪ publicData は actuals が1行あると財務取得を省略。AutoPilot は公開値保存後に添付を処理し空欄のみ補完する。
- ⑫⑬ CEOChatPanel の添付は runDocumentFinance 専用。stage2WorkingDraft は正式原文取得前に未入力を仮案化し、同時に12問を準備する。

## 正本・受け渡し方針

既存の ApplicableCandidate を拡張。資料ごとの出典、事業名、年度、項目で照合し、同じキーを正本まで渡す。strategyStore の保存・revision 管理を使用。DB変更なし。

|取得対象|反映先・単位|
|---|---|
|企業基本情報|companyName, industry, location, employees, fiscalYearEnd, isListed, ticker, businessContent|
|事業|businessSegments の id を維持。name, summary, mainProductsServices, keyCustomers, expansionScope。revenue/profit は百万円|
|全社・事業PL|financePL, segmentPL の year, revenue, cogs, grossProfit, sga, operatingIncome, depreciation, interest, tax, netIncome。円|
|全社BS|financeBS の year, totalAssets, netAssets, cash, interestBearingDebt, ar, inventory, ap, fixedAssets, investedCapital, equity, nopat。円|
|事業BS|segmentBS は上記のうち netAssets, cash, nopat を除く。全社値から配賦しない|
|方針・理念・中計|ceoIntent, thought, mission, vision, value, companyTargets。提案は原文と区別。strength, weakness は根拠付き仮説|

## 独立照合の準備

先に pdftotext -layout で第121期有報の連結PL・BS・キャッシュフロー・セグメント注記を読み eval/intake/reference.json に転記。対象は比較表示2期の小計を含まない直接対応項目の抜き取り。注記は利益を営業利益ベースと明記。基準版の実行では98ページ中25ページ、解析結果12行、AutoPilot 財務候補0件。2026年売上高は11,442と抽出、正解は11,442,246千円。2026年3月期短信は17ページ、中計のお知らせは1ページでともに解析候補0件。

## 検証結果と判定

**本番リリースは保留。** 日本製罐の比較財務諸表とNGKの理念ページで改善を確認した。画像短信では文字層から財務値を取得できなかった。全社・事業別95%以上、正式MVV100%などの合格基準について、対象資料全体での達成は確認できていない。

|原資料と検証項目|基準版|改修版|確認の範囲|
|---|---|---|---|
|[日本製罐 第121期有報](https://www.nihonseikan.co.jp/ir/pdf/20260625_yuho.pdf) 2025・2026年3月期|25/98ページ。自動候補は全社0/32、事業別0/16|98/98ページ。全社32/32、事業別16/16。2事業とも名称・概要あり|比較表示の各年で全社PL9、BS7、2事業の売上・営業利益・減価償却・資産を照合。円換算、負数、年、紐づけの誤りはこの48値で0件|
|日本製罐 S100YK2J、丹青社 S100Y04L|各5/5|各5/5|リポジトリのEDINET実データ抜粋。各社の当期売上高、営業利益、純利益、総資産、純資産を比較。訂正を含むオンライン取得は未測定|
|[NGK 事業概要](https://www.ngk.co.jp/info/division/)・[理念](https://www.ngk.co.jp/info/philosophy/)・[ビジョン](https://www.ngk.co.jp/info/vision/)|旧Web候補に構造化先なし|名称3/3、概要3/3、MVV3/3|HTML本文と画像の代替テキストを利用。Mission、Valuesの記載とグループビジョンの説明文を採用。該当文言を照合し、全文の逐語一致は未採点|
|[NGK](https://www.ngk.co.jp/info/outline/)・[丹青社](https://www.tanseisha.co.jp/company/about)・[日本製罐](https://www.nihonseikan.co.jp/company/index.html)・[竹中工務店](https://www.takenaka.co.jp/corp/outline/)|検索結果を要約。旧検索の実測なし|4社とも社名・所在地・人数を取得。人数は順に19,869、1,579、102、7,907|公開HTMLを保存してトップページからのリンク選択を再生。日本製罐のHP記載人数102名と有報の189名は範囲や基準日を揃えた比較が必要。別名照合1件を拒否|
|[藤田建装](https://www.fujitakenso.co.jp/)|未測定|未測定|検証環境からHTTP 503。非開示とは扱わない|
|[日本製罐 2026年3月期決算短信](https://www.nihonseikan.co.jp/ir/pdf/20260430_tanshin.pdf)|文字層0/10|文字層0/10。17ページ中4ページを画像化|冒頭2期の主要5指標を目視確認。当期は順に11,442、△307、△346、12,975、4,856百万円。画像認識は未実行|
|[日本製罐 中期経営計画のお知らせ](https://www.nihonseikan.co.jp/ir/pdf/20250203_etc1.pdf)|文字化けで候補なし|画像1/1ページを作成。本文の自動取得未確認|千葉工場閉鎖・固定費削減等の方針は目視。後日発表の数値目標は分母外|
|標準Excel test-files/test-05-all-sheets.xlsx|72/72|72/72|3期・全社と2事業の表を比較。純資産と純資産合計が異なる各期の3組は別扱い。合計を先に表示し差額も保持|
|英語縦持ちCSVの回帰用データ|表解析で0/3|3/3|缶事業の売上2期と営業損失。空白を維持し予想列を除外。Excel・CSVとも顧客実績ではない|

この表は採点した項目数を示す。収録されている全期間・全項目を分母とする全体取得率や誤登録率には換算しない。企業別の専用ルールは設けていない。原本・顧客情報・認証情報はコミット対象外。

## 受け渡しと安全性

- PDF・表・EDINET・Webは既存の候補型を基に、事業名・年度・項目を対応付ける。通常入力とAutoPilotは有報の取得・照合、添付読取、サイト取得、方針の不足補完を共有する。手動承認と自動補完は別の反映処理を維持した。
- 日本製罐は正解表を先に作成。解析後に手動用と自動用の候補を個別に作り、手動反映計画、財務書き込み、保存行のJSON往復で48値を照合した。AutoPilot反映後にも同じ値を検証し再適用は変更なし。次工程のスナップショットで当期売上11,442.246百万円、営業利益△307.863百万円と2事業を確認した。
- NGKではSTAGE2のMVVを空欄に反映し、保存行の復元と後続のスナップショットで値を確認した。通常の不足補完は管理者に限定し12問を要求しない。AI原案の企業固有性と有用性は未評価。
- 対象企業・戦略の照合、権限、古いrevision、ゼロ、登録済み方針、重複、異なる連結区分、未確定利益の除外、URL制限をテストした。元資料を会社ナレッジに登録しない。添付本文は検索語に含めない。Web取得は同一オリジンのHTML最大9件、リンク先PDF最大2件。HTTPSと公開IPv4に限定し、検証したIPを接続時に固定する。
- 対応する変更値の取込根拠は既存の csv_finance_data.intakeSources に記録する。対象は承認済み添付、通常承認した全社EDINET値、自動補完で採用した添付値など。既存値や金額を編集した値に原資料の根拠を付けない。事業別注記は円換算後の値や表名しか残らない場合がある。全経路の全セルの履歴管理には未対応。保留候補はブラウザのメモリ内に限る。
- 上限は添付PDF500ページ、EDINET公開PDF320ページ。視覚入力は1回最大4画像、テキストと合わせ16抜粋。長大資料、画像だけの資料、未対応の表構造、任意の企業固有タグ、探索期間外の訂正には取りこぼしがあり得る。利益定義が不明なセグメント利益は営業利益として登録しない。事業別に計上されていないBSを配賦しない。

## 測定条件・再現方法

公開原本をローカルに置き、APIを呼ばずに計測した。日本製罐の有報は解析開始から候補化、反映、保存行変換、再適用まで6.77秒。HTML再生はNGK 28ms、丹青社7ms、日本製罐2ms、竹中工務店5ms。各1回の参考値で、通信、ログイン、AI、実DB保存時間は含まない。測定中に有料モデル呼び出しは0回。オンラインでの企業1社の処理時間・費用は未測定。

原本を can.pdf、results.pdf、plan.pdf として配置し、各サイトのトップと関連HTMLを eval/intake/real.test.ts の fixtures のファイル名に合わせる。再生は次のコマンドで行う。

```sh
INTAKE_MATERIALS=/path/to/originals node --experimental-vm-modules node_modules/jest/bin/jest.js --runInBand --runTestsByPath eval/intake/real.test.ts
```

- 実資料再生3件、PDF専用2件、関連テスト836件が成功。対象を絞った最終確認52件も成功。件数は重複する。型チェックとビルドは成功。ビルド時のみ外部サービス設定に無効な仮値を使用した。
- 全体Jestの実行では9,219件成功、3件失敗、162件スキップ、2件todo。app/api/live/sweep の時間差1秒は再実行で解消。app/execution/stage5LegacyDisplay の文言2件は基準版の page.tsx にも存在しない。該当画面・テストには変更なし。
- npm run rbac:check は4検査中3件成功。基準版と同じ instrumentation.ts、lib/envGuard.ts、lib/envGuard.test.ts の環境変数名の参照7か所で検出。実際のキー値の流出を示す検査ではない。
- 検証用DB・AI・EDINETの接続設定がないため、実際の保存・再ログイン後の復元、実RLS、ブラウザ操作、認証済みの戦略・部門・実行計画生成、モデルへの画像入力可否・上限と使用量は未検証。会社案内PDFと利用許可のある社内Excel・CSV、藤田建装の資料を追加し、独立した検証環境で原資料全体を再採点するまでリリースしない。
