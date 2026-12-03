# 組織変革ルームの三表バックアップの確認・暗号化・復号照合（担当者が実行する）
# パスフレーズは、7-Zip が表示する入力欄に直接入力する。このファイル・コマンド・ログには書かない。
# 削除は行わない（平文の削除は、照合の結果を石原が確認したあとに、担当者が手で行う）。
#
# 使い方（PowerShell）:
#   .\20261202_org_alignment_backup_check.ps1 -Mode CheckPlain   # 平文の3表が manifest.json と一致するか（パスフレーズ不要）
#   .\20261202_org_alignment_backup_check.ps1 -Mode Encrypt      # 7z（AES-256・ファイル名も暗号化）。パスフレーズを2回入力
#   .\20261202_org_alignment_backup_check.ps1 -Mode Verify       # 復号して一時フォルダへ展開し、3表のハッシュと件数を照合。パスフレーズを入力

param(
  [ValidateSet('CheckPlain', 'Encrypt', 'Verify')]
  [string]$Mode = 'CheckPlain',
  [string]$SourceDir = 'C:\Users\ishih\org-anon-backup\2026-12-03T03-13-46-441Z',
  [string]$ArchiveDir = 'C:\Users\ishih\org-anon-backup\encrypted',
  [string]$ArchiveName = 'org-room-backup.7z',
  [string]$VerifyDir = 'C:\Users\ishih\org-anon-backup\verify-tmp',
  [string]$SevenZip = 'C:\Program Files\7-Zip\7z.exe'
)

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }
$tables = @('org_alignment_cases', 'org_alignment_requests', 'org_alignment_insight_sources')
$archive = Join-Path $ArchiveDir $ArchiveName

function Get-Manifest {
  $path = Join-Path $SourceDir 'manifest.json'
  if (-not (Test-Path $path)) { throw "manifest.json が見つかりません: $path" }
  return Get-Content -Raw -Encoding UTF8 $path | ConvertFrom-Json
}

function Test-Tables([string]$Dir, $Manifest) {
  $ok = $true
  foreach ($t in $tables) {
    $file = Join-Path $Dir ($t + '.json')
    if (-not (Test-Path $file)) {
      Write-Host ("NG  {0}: ファイルが無い" -f $t); $ok = $false; continue
    }
    $hash = (Get-FileHash -Algorithm SHA256 -Path $file).Hash.ToLower()
    $expectHash = $Manifest.tables.$t.sha256
    $rows = @((Get-Content -Raw -Encoding UTF8 $file | ConvertFrom-Json)).Count
    $expectRows = [int]$Manifest.tables.$t.rows
    $hashOk = ($hash -eq $expectHash)
    $rowsOk = ($rows -eq $expectRows)
    if ($hashOk -and $rowsOk) {
      Write-Host ("OK  {0}: 件数 {1}、SHA-256 一致" -f $t, $rows)
    } else {
      Write-Host ("NG  {0}: 件数 {1}（期待 {2}）、SHA-256 {3}" -f $t, $rows, $expectRows, $(if ($hashOk) { '一致' } else { '不一致' }))
      $ok = $false
    }
  }
  return $ok
}

switch ($Mode) {
  'CheckPlain' {
    $manifest = Get-Manifest
    if (Test-Tables $SourceDir $manifest) {
      Write-Host '結果：平文の3表は manifest.json と一致（暗号化の前の確認）。'
    } else {
      Write-Host '結果：一致しない。暗号化は行わないこと。石原に報告する。'
      exit 1
    }
  }
  'Encrypt' {
    if (-not (Test-Path $SevenZip)) { throw "7-Zip が見つかりません: $SevenZip" }
    New-Item -ItemType Directory -Force $ArchiveDir | Out-Null
    if (Test-Path $archive) { throw "同名の暗号化版が既にあります（上書きしない）: $archive" }
    Write-Host '7-Zip がパスフレーズを2回求めます。パスフレーズは入力欄に直接入力してください。'
    & $SevenZip a -t7z -m0=LZMA2 -mx=9 -mhe=on -p $archive $SourceDir
    if ($LASTEXITCODE -ne 0) { throw "暗号化に失敗（終了コード $LASTEXITCODE）。平文は削除しない。" }
    $size = (Get-Item $archive).Length
    $hash = (Get-FileHash -Algorithm SHA256 -Path $archive).Hash.ToLower()
    Write-Host ("暗号化版を作成：{0}（{1} バイト）" -f $archive, $size)
    Write-Host ("暗号化版の SHA-256：{0}（記録する）" -f $hash)
    Write-Host '次に、Verify で復号して照合する。照合が済むまで平文は消さない。'
  }
  'Verify' {
    if (-not (Test-Path $archive)) { throw "暗号化版が見つかりません: $archive" }
    if (Test-Path $VerifyDir) { throw "一時フォルダが既にあります（上書きしない）: $VerifyDir" }
    Write-Host '7-Zip がパスフレーズを求めます。パスフレーズは入力欄に直接入力してください。'
    & $SevenZip x -p -o"$VerifyDir" $archive
    if ($LASTEXITCODE -ne 0) { throw "復号に失敗（終了コード $LASTEXITCODE）。平文は消さない。パスフレーズを確認する。" }
    $extracted = Get-ChildItem -Path $VerifyDir -Recurse -Filter 'manifest.json' | Select-Object -First 1
    if (-not $extracted) { throw '展開されたフォルダに manifest.json がありません。' }
    $manifest = Get-Content -Raw -Encoding UTF8 $extracted.FullName | ConvertFrom-Json
    if (Test-Tables $extracted.DirectoryName $manifest) {
      Write-Host "結果：復号後の3表は、既存のハッシュ・件数と一致（合格）。一時フォルダ: $VerifyDir"
      Write-Host '一時フォルダは、石原の確認のあとに担当者が手で削除する。'
    } else {
      Write-Host '結果：一致しない。平文・一時フォルダは消さない。石原に報告する。'
      exit 1
    }
  }
}
