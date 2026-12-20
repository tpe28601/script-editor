# Script Editor

用拖曳區塊的方式組出 Windows 工具腳本，匯出成單一 `.bat`，拷到 SUT（受測機）就能執行。

[文件](https://tpe28601.github.io/Dev-Toolbox/script-editor) · [下載最新版](https://github.com/tpe28601/script-editor/releases/latest) · [CHANGELOG](CHANGELOG.md)

![Script Editor 主畫面](https://tpe28601.github.io/Dev-Toolbox/shots/script-editor/editor-1.png)

## 功能

- 從區塊庫拖區塊到任務，設定參數、可接受的 exit code 和失敗時的處理。邊改邊自動檢查，匯出前可以預覽主選單和執行流程。
- 匯出選單版 `.bat`，或有按鈕和彩色輸出的視窗版 `.bat`。匯出的檔案只用 Windows 內建的 cmd 和 PowerShell。
- 步驟需要外部工具時，自動在桌面或腳本旁尋找工具包。
- 自訂區塊和專案可以打包成 `.sepack.json` 分享。

## 需求

- Windows 10 或 11，Windows PowerShell 5.1。
- Python 3，只用標準函式庫。完整版自帶 Python。SUT 不需要 Python。

## 安裝與更新

- **透過 [Dev-Toolbox Hub](https://github.com/tpe28601/Dev-Toolbox)**：在「管理工具」安裝，更新也由 Hub 管理。
- **單獨使用**：到 [Releases](https://github.com/tpe28601/script-editor/releases/latest) 下載 ZIP，解壓後執行 `Run-Script-Editor.bat`。完整版自帶 Python；檔名有 `-lite` 的輕量版使用電腦上的 Python。有新版時頁首會出現下載圖示。

## 快速開始

1. 執行 `Run-Script-Editor.bat`，瀏覽器會開啟網頁（預設 port 8785）。
2. 點頁首的專案名稱 →「從範例開始…」→「Windows Quick Tool」，把假的工具路徑換成自己的。
3. 按「儲存」（`Ctrl+S`），第一次儲存時取名字（ASCII）。還沒做完也可以先存。
4. 頁首顯示「可以匯出」後按「匯出」，選選單版、視窗版或兩種都要。

## 文件

- [畫面導覽](https://tpe28601.github.io/Dev-Toolbox/script-editor#畫面導覽)、[匯出的腳本](https://tpe28601.github.io/Dev-Toolbox/script-editor#匯出的腳本)、[自訂區塊格式](https://tpe28601.github.io/Dev-Toolbox/script-editor#自訂區塊格式)
- [已知限制](https://tpe28601.github.io/Dev-Toolbox/script-editor#已知限制)、[疑難排解](https://tpe28601.github.io/Dev-Toolbox/script-editor#疑難排解)

## 資料存放位置

`%LOCALAPPDATA%\DevToolbox\script-editor\`，包含專案、自訂區塊和匯入時的備份（保留最近 10 份）。可以用環境變數 `DEVTOOLBOX_DATA` 或 `--data-dir` 換位置。

## 開發與測試

```powershell
py -3 -m unittest discover -s tests
```

測試會實際執行匯出的選單版 `.bat`（只跑無害指令），需要 Windows。

## 授權

[MIT](LICENSE)。介面圖示來自 [Lucide](https://lucide.dev)（ISC 授權）。
