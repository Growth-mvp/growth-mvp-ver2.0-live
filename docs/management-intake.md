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
