# FireLens 交接｜2026-12-27（台北時間）

**最近需求為照片瀏覽設備操作（TASKS 的 M21）。** 照片牆與左樹設備列可使用「移動設備」跨年、跨月份／批次、搜尋棟別及快速新增目的地，限同根目錄和類別。前端見 `frontend/src/DeviceMoveDialog.tsx`、`App.tsx`、`TreeView.tsx` 與 `api.ts`，後端見 `backend/app/main.py`、`tree_folders.py`。POST `/api/items/{item_id}/move` 使用 revision、year、period、building 預覽（省略 year 與 period 則沿用原批次），確認再附 preview_revision。開啟資料夾沿用 open-folder。保留尚未提交的新檔，勿用舊版覆蓋。

## 1. 可直接貼給接手 AI 的指令

> 請先在我指定的 Orca 專案根目錄完整讀完 `AGENTS.md`、`TASKS.md`，再讀 `HANDOFF.md`、`SPEC.md`、`README.md` 的重複照片及資料樹段落。檔案太長請分段讀到末行。第一步只做下方唯讀盤點，依 DEST、MOVE、PANEL、TINT、DEL、DIRECT、NOTE、TREE、DUP、CMP、PG、M20 十節核對目前程式、測試與尚未驗收事項。先回報目前工作樹、HEAD、原始碼版號、最後正式版、缺檔與未提交差異、目前阻礙、建議下一件事，到此停止。若拿到的只有舊提交，先指出遺失的路徑，不要用舊版覆蓋或重做。未收到新任務前不要動程式、資料、Git 或發版。後續有實作要求時仍要先寫 TASKS 並回讀，再測試及施工。

在專案根目錄的 PowerShell 執行。指令不讀現場資料，也不需要連網。

```powershell
Get-Location
git worktree list
git branch --show-current
git rev-parse HEAD
git status --short --untracked-files=all
git diff --stat
git diff --cached --stat
git ls-files --others --exclude-standard
Get-Content -Encoding utf8 desktop/version.py
Select-String -Path TASKS.md -Encoding utf8 -Pattern '^狀態：目前版本','^- \[ \] (PANEL|TINT|DEL|DIRECT|NOTE|TREE|DUP|CMP|PG|M20)-'
Select-String -Path frontend/src/DuplicatePhotoPanel.tsx -Encoding utf8 -Pattern 'devicePhotoSummary','不同設備使用同一張照片'
Get-Command node,npm.cmd,uv | Select-Object Name,Source
node -v
npm.cmd -v
```

## 2. 先辨認哪一份能繼續開發

| 項目 | 本次核對結果 |
|---|---|
| 唯一開發目錄 | 使用者指定的整併工作樹。請從 `git worktree list` 確認分支與路徑，不把個人絕對路徑寫進 Git。 |
| 分支與基準 | 發版來源分支 `kobojp/滅火器燈具水帶管理照片`。本輪基準 `54e4f00`，正式 Release 見 R14。 |
| 工作目錄 | 原始碼 v1.15.0 本機開發版，SQLite schema 14，M21 未發布。以當下 git status 及 TASKS 為準。 |
| 另一工作樹 | 原始目錄的本機 main 在 `15796e4`，TASKS 仍為歷史 v1.12.0 開發狀態，簡短狀態 55 列，含其自己的後端、設定及 CI 修改。唯讀保留。兩處是同一 Git 儲存庫的不同工作樹，未提交檔案各自獨立。無證據可推論 Orca 何時或為何建立工作樹。 |
| 正式發版 | [Release v1.14.0](https://github.com/kobojp/FireLens/releases/tag/v1.14.0) 指向 `4f37b1b`。已回讀 Latest 與五項資產並通過簽章及雜湊核對，正式雜湊與 CI 見 TASKS 的 R14。本次說明見 `docs/releases/v1.14.0.md`。 |

**換對話請沿用同一資料夾。** 從其他機器接手請核對正式 Tag、下列來源及測試。檢查本機尚未提交的工作，不得直接覆蓋或清理另一工作樹。

### 上次 Release 新增來源清單（另有 HANDOFF.md 與 SPEC.md）

```text
backend/app/tree_folders.py
frontend/src/DeviceDeleteDialog.tsx
frontend/src/DuplicateCompare.tsx
frontend/src/DuplicatePhotoView.tsx
frontend/src/FolderIssue.tsx
frontend/src/StartupDuplicateScan.tsx
frontend/src/duplicateCompare.css
frontend/src/duplicateCompare.test.tsx
frontend/src/m20.test.tsx
frontend/src/treeFolders.test.tsx
tests/test_duplicate_compare.py
tests/test_duplicate_paging.py
tests/test_duplicate_queue.py
tests/test_m20_folders.py
tests/test_m20_pairs.py
tests/test_tree_folders.py
```

`.codex/config.toml` 是本機專案指令容量設定，只留本機。`docs/` 多數內容、`dist/`、`graphify-out/` 是本機產物，另一台電腦可能沒有。正式說明 `docs/releases/v*.md` 例外。

## 3. 現況與查找入口

以下相對於 `frontend/src/`、`backend/app/`，測試見上方清單與 `tests/`。TASKS 的勾選是唯一進度來源。

| TASKS | 本機已做與接手檔案 | 還差的證據 |
|---|---|---|
| PANEL-1～3 | `App.tsx`、`tree.ts`、`TreeView.tsx`、`styles.css`。左樹批次切換依根目錄隔離，搜尋時暫存。右側資訊欄啟動收合，切頁保留，深色對比及縮放限瀏覽頁調整。 | PANEL-4 其他電腦實體 DPI、現場清單與 Drive。 |
| TINT-1～2 | `styles.css`、`browseScrollLayout.test.ts`。只套用 A 方案標準濃度，預覽控制項未加入程式。高亮新節點時保留原樣。 | TINT-3 其他 Windows DPI 與現場長清單。 |
| DEL-1～3 | `DeviceDeleteDialog.tsx`、`App.tsx`、`api.ts`、`main.py`、`tree_folders.py`、`storage.py`。GET 設備 delete-preview 後 DELETE 需同版設備、預覽版本、完整名稱及非空時明確勾選。只接受索引照片與一般 desktop.ini，其他內容繼續阻擋。設備與上層走不同 API。 | DEL-4 另一台 Windows 及 Drive。 |
| DIRECT-1～3 | `App.tsx`、`StartupDuplicateScan.tsx`、`DuplicatePhotoView.tsx`、`DuplicatePhotoPanel.tsx`、`styles.css` 及 `startupGuide.test.tsx`、`taskCompletion.test.tsx`。只有手動點擊才送出掃描，完整模式需二次確認，按來源追蹤。切回同一來源可繼續看進度。 | DIRECT-4 現場、不同 DPI、Drive 與 LINE。 |
| NOTE-1／2 | `DuplicatePhotoPanel.tsx` 的 `deviceKey`、`devicePhotoSummary`、`PairReview`，`styles.css`、`m20.test.tsx`。群組上方提示不同設備共用相同照片，列至多四張，僅排除已核准的配對。 | NOTE-3 其他電腦與真實資料。 |
| TREE-1～4、2a | `TreeView.tsx`、`tree.ts`、`App.tsx`、`api.ts`；`tree_folders.py`、`folder_catalog.py`、`tree.py`、`scanner.py`、`storage.py`、`main.py`。左樹四層操作及殘留修正。 | TREE-5 原回報電腦升級後能否清掉舊登記仍待驗證。 |
| DUP-1～4、PG-1～3 | `DuplicatePhotoView.tsx`、`DuplicatePhotoPanel.tsx`、`RetainedView.tsx`、`duplicates.py`、`scan_jobs.py`、`cache.py`。獨立頁、建議模式、排隊、索引分頁。 | DUP-5、PG-4 大型 Drive 與實際翻頁體感。 |
| CMP-1～3 | `DuplicateCompare.tsx`、`duplicateCompare.css`、`InspectorImageViewer.tsx`、`main.py`、`storage.py`。設備比對彈窗、跨頁、例外和照片操作。 | CMP-4 真實 LINE、Drive、多機與操作手感。 |
| M20 | `FolderIssue.tsx`、`slots.ts`、`SettingsView.tsx`、`App.tsx`、`issues.py`、`settings.py`、`item_folders.py`、`reconcile.py`。條件槽位、異常單選、貼圖來源返回及共用例外。 | M20-6 實機與雙機同步。 |

**待驗收不等於缺程式。** 下次可併驗 DEL-4 與 TREE-5，先以合成設備核對隱藏 desktop.ini、含照片勾選與上層完全空白限制。建議在有授權的另一台 Windows 用可丟棄的測試根目錄建立空棟別與設備，先在程式刪除空設備，再從檔案總管移除空棟別，連線後按「重新掃描」並重啟。確認兩列均不再出現、仍存在的空年月與其他設備保留。只在取得測試環境後執行。若仍殘留，記下安裝包雜湊、啟動方式、是否連線、掃描結果與去識別化的節點層級，回報後再依 TASKS 開缺陷。不要先解除安裝、清 DB 或操作現場資料。

## 4. 排錯紀錄與不要重走的路

| 現象 | 查到的原因、已排除的做法與現況 |
|---|---|
| 右鍵執行 `run-desktop.ps1` 後 FireLens 視窗閃退，舊腳本卻退出 0 | TASKS L-02a～c 用隔離快照重現「資料庫 schema 版本 14 高於程式支援版本 13」。不同工作樹預設共用開發資料。已補增量遷移與原生命令退出碼檢查。日誌在資料目錄 `logs/desktop-launch-*.log`。不要降 user_version、刪庫、放行未知版本或只看 PowerShell 有沒有關閉。 |
| 功能像被覆蓋，TASKS 卻已打勾 | 曾有不同 HEAD 及各自未提交的來源，舊版號與打勾數無法證明功能相同。見「兩工作目錄正式整併」I-01～05b。勿整檔覆蓋，亦勿把兩處進度直接相加。 |
| 設備顯示 0 張卻報「設備內含未列出的檔案，無法安全刪除」 | 張數只計索引照片。曾確認有隱藏 desktop.ini，現已加入預覽與明確勾選。不能直接忽略未知檔案或遞迴刪除。設備 DELETE 缺少預覽及確認一律阻擋，前後端須一起更新。 |
| 空資料夾刪後仍在，或最後一台刪除後棟別變設備 | 空節點登記沒核對磁碟、空棟別分類錯誤、舊登記可能缺年份。TREE 先有 2/3 案失敗，修正後專項 10 項通過。程式內成功即刷新，外部刪除後連線重掃。離線或掃描取消不能據此清除記錄。 |
| 135 組翻頁慢 | 舊查詢每頁對 2,925 張查檔。改由 SQLite 查詢，合成第二頁中位數 1,130.35 → 13.71 ms，安全查檔 2,925 → 0。首次末頁含畫面兩幀仍曾花 1,129 ms，另三次 96／95／96 ms，首次較慢原因未定。查詢耗時不等於現場渲染時間。 |
| 「原照片索引正在掃描，請完成後再執行」 | 同根目錄掃描衝突。手動重複掃描已能等一般索引成功再接續，取消排隊不取消原工作。不要同時起兩個掃描或把所有失敗都改成重試。 |
| 比對彈窗、貼上提示或返回位置異常 | 同頁曾保留舊設備，多層對話框曾共用 z-index 50。已修正目標、層序和焦點。隱藏 WebView2 測試曾不發 scroll 事件，可見視窗重測通過。涉及捲動時須真的觸發事件。 |
| Google 授權碼交換／續期 `invalid_request` | 歷史 M17-D 回報。已提供分階段診斷與本機可選 Secret。缺 secret 僅為當時假設，不能從 HTTP 400 定因。實機權限仍待確認。只收集去識別化階段與安全錯誤碼。 |
| Node、指令截斷 | 本機預設 Node v25.9.0，Vitest 5.0.3 的 engines 不含 25。CI 選 24，本輪用 24.24.0 與 npm 11.12.1。`npm.cmd` 可能優先找同目錄 node.exe，要核對實際執行版本。AGENTS 長度超過舊 32 KiB 限制，DOC-LIMIT 本機設為 131072。其他 AI 不一定採用此設定，確認讀到 M19-M～M19-S 末段。 |

## 5. 證據與重跑方式

**最新 M21 本機驗證**見 TASKS 的 LINK 與 DEST。設定頁手動下載連結見 `frontend/src/SettingsView.tsx` 和 `frontend/src/updateLink.test.tsx`。最新輸出為 dist/FireLens.exe 與 dist/installer 下的同版號安裝包。dist/1.15.0/FireLens.exe 已同步至跨年版，舊同批次包保留為 FireLens.exe.same-batch.bak。若重新建置，請以 dist/FireLens.exe 為準。

**先前 MOVE 驗證**見 TASKS 的 MOVE。合成資料測試曾發現異常路徑未更新，需對 item_relative_path 用設備完整路徑比對。外部新增照片必須先重掃。窄版工具請在 Edge 825×680 同時核對編號和按鈕。舊版 dist/FireLens.exe 被使用時，PyInstaller 會遇到 WinError 5。當時保留原程序，改用 dist/1.15.0/FireLens.exe，安裝包仍位於 dist/installer。勿拿舊執行檔驗收新版。

**歷史 Release 前本機建置**見 TASKS「PANEL-3」及本機 `docs/panel-final.log`、`docs/panel-final.exit`。退出碼 0，pytest 346 通過、1 警告，Vitest 42 檔 255 通過。Ruff 格式 104 檔與 check、npm lint、TS／Vite、版本、隔離 EXE self-test、繁中 Setup、portable／installer 更新 READY／HEALTHY、7 種故障注入與復原通過。Graphify 1,508 節點、3,830 邊、91 社群。下表為發版前本機建置的 SHA-256。正式下載檔請以 TASKS 的 R14 為準。

| 本機產物 | SHA-256 |
|---|---|
| `dist/FireLens.exe` | `888D6165C9C4AAEF910D7728AD8FC5D3B8C40560E043A2643F507584399E7A7D` |
| `dist/installer/FireLens-1.14.0-setup.exe` | `41F9D6BF060C387261DBCC1F2BA34C36CF31659FB3D746DCF5753F86BF9A5E7E` |

- PANEL 在 Edge 以 970 筆合成設備驗證搜尋、全展開／收合、鍵盤、捲動與資訊切換。1100 × 700 套用 body zoom 125% 時曾水平溢出，調整後 100%／125%／150% 及窄視窗重測通過。隱藏 WebView2 也驗證 970 筆全展開／收合及資訊開關。本機截圖見 `docs/panel-closed.png`、`docs/panel-open.png`。
- TINT 以合成資料在 Edge 驗證淺色、深色、系統切換、展開與選取、工具焦點、定位樣式和 100%／125%／150% CSS 縮放。Windows WebView2 隱藏視窗驗證明暗三色與展開收合，不代表其他機器的實體 DPI 驗收。
- DEL 用合成資料重現保護缺口與隱藏檔阻擋，修正前 4 項失敗，後端專項修正後 15 項、前端專項 7 項通過。Edge 實際點選兩種設備刪除均成功，Windows WebView2 隱藏視窗驗證攔截非空棟別、取消重開清除勾選、刪除測試設備及保留相鄰照片。現場目錄未刪除。
- DIRECT 使用隔離的 40 張合成照片測試。Edge 確認掃描時仍是照片瀏覽，Windows WebView2 隱藏視窗在 8／40 時點取消，後端回覆 cancelled。重載後增量掃描沿用 9 張，40／40 完成並自動收起。測試有刻意放慢讀取，不能當現場吞吐量。
- 歷史 NOTE 改動前，新增的跨設備 6 案都失敗，原 4 案通過。改後 WebView2 使用合成滅火器、燈具、水帶共 6 張，提示 3 組 → 允許一對後 2 組 → 撤銷後 3 組。這不證明實體設備或現場 Drive 已通過。
- 交接文件建立時另重跑下列 7 個 pytest 檔 **45 通過、1 警告**，5 個 Vitest 檔 **28 通過**，版本一致性通過。無未解決的測試失敗。警告原文為 ``StarletteDeprecationWarning: Using `httpx` with `starlette.testclient` is deprecated; install `httpx2` instead.``。封裝紀錄亦有 pycparser.lextab、pycparser.yacctab、tzdata 的 hidden import 警告。未因警告更動依賴。
- 後續獲交辦驗證時，在已配置 Node 24、uv 與 npm 的專案根目錄開獨立 PowerShell。先核對 `node -v` 及 `npm.cmd version` 的 node 欄位。若版本不符先切換。以下建立新的暫存資料目錄，請勿代入正式路徑。

```powershell
$env:FIRELENS_DATA_DIR = Join-Path $env:TEMP ("FireLens-check-" + [guid]::NewGuid())
uv run --locked python packaging/check_version_consistency.py
if ($LASTEXITCODE) { throw '版本檢查失敗' }
uv run --locked pytest -q tests/test_m19_p_folderpicker.py tests/test_issue_export_guard.py tests/test_shared_issues.py tests/test_duplicate_paging.py tests/test_tree_folders.py tests/test_duplicate_queue.py tests/test_m20_pairs.py
if ($LASTEXITCODE) { throw '後端驗證失敗' }
Push-Location frontend
try {
    npm.cmd ci
    if ($LASTEXITCODE) { throw '前端安裝失敗' }
    npm.cmd run test -- --run src/browseScrollLayout.test.ts src/startupGuide.test.tsx src/taskCompletion.test.tsx src/m19gLedgerActions.test.tsx src/inspectorGuide.test.tsx src/m19pRootPicker.test.ts src/m20.test.tsx src/duplicateCompare.test.tsx src/duplicateDetection.test.tsx src/treeFolders.test.tsx
    if ($LASTEXITCODE) { throw '前端驗證失敗' }
} finally {
    Pop-Location
}
```

新環境需先 `uv sync --locked`。上方 npm ci 是供乾淨環境準備，交接重測沿用已安裝依賴。若需在同一隔離環境啟動，用 `.\run-desktop.ps1 -NoPause`，腳本會再執行 npm ci、build 與 uv sync，請勿與建置並行。程式修改後的全套要求見 AGENTS，專項測試無法替代。

## 6. 原文件調整建議（尚未套用）

**AGENTS.md** 已有安全、工作樹、版本、測試與發布規則。只建議補下列長期做法，無需重寫全文。

1. 前端驗收參照 CI 與鎖檔選相容 Node，並核對 npm 使用的 Node，避免預設 Node 25 與暫時 PATH 不一致。
2. 長文件須主動讀取到末段。換模型不能假設自動載入完整，專案指令容量與文件編碼都要核對。
3. 交接盤點同時列未追蹤、已暫存及未暫存檔，分開記錄 HEAD、工作樹版本、包雜湊及正式 Tag。若採用這兩份文件，需求變更同步 SPEC，交接時更新 HANDOFF，進度仍只記 TASKS。
4. 捲動、視窗焦點和真正滑鼠操作以可見視窗驗證，隱藏視窗只記錄能觀測到的結果。

**TASKS.md** 交接與打包分別記於 DOC-HANDOFF、PACK-LOCAL。原待辦沒有整項自動改勾。下表的勾選為建議分拆結果。

| 原章節 | 建議可標 `[x]` 的範圍 | 保留或新增 `[ ]` 的範圍 |
|---|---|---|
| M19-P 的 P-03 | `desktop/folder_picker.py`、`frontend/src/rootFolderPicker.ts`、App 的「瀏覽…」只填值與取消保留，橋接及前端測試通過 | Windows 原生選擇器、UNC、Drive、無權限與中斷連線，併 I-05b 驗收。 |
| M17 歷史異常匯出、多人同步 | CSV／XLSX 同步欄位、合成合併與備份預覽已有 `tests/test_issue_export_guard.py`、`tests/test_shared_issues.py` 及 M19-H 證據 | 真實雙機傳輸、離線衝突與復原保留 H-05b。舊「尚未做合成驗證」加註已被後續紀錄取代。 |
| M17「開發流程確認」 | 先 TASKS 後施工已是長期規則，可標已納入 AGENTS | 不需要重開同一實作任務。 |
| 舊「2. 已定案決策」「8. 核對狀態」及 M20-4 | 加註舊「僅滅火器有清冊」由 M17-H 的三類限定核對取代，舊品質子分頁由 DUP 主分頁取代 | 建議新增一次文件一致性整理，分開程式驗收與現場驗收，保留歷史證據。 |
| M20 十節、I-05b、K-03 | 保留現有程式與自動化勾選 | 各節現場待驗項仍開放。舊 Release 補說明要另外授權。 |

`[待確認]` 下一輪優先順序、另一台 Windows 測試環境與可用的授權副本。使用者曾肯定既有預覽可用，仍不能據此代勾所有 DPI、LINE、Drive 與雙機案例。請勿索取密碼、私鑰、Token 或正式資料庫。
