# パソコン向けホームの作り替え Implementation Plan

**Goal:** ホームを一画面で見渡せる配置にし、取引の追加と一覧を速く使えるようにする。

**Architecture:** 既存の `index.html` 内の React 部品を直す。並べ替えや候補の決め方は純粋な関数に分けてテストする。保存データの形は変えない。

**Spec:** [設計](../specs/2026-12-24-desktop-home-design.md)

**Global Constraints:** 外部パッケージを増やさない。`npm run check` を通す。既存の計算関数は変えない。

**Review Focus**（いずれも `tests/desktop-home.test.mjs` で確かめる）
- 削除済みの口座を使う取引は、よく使う取引に出さない。
- 入力欄やダイアログの操作中は `N` で開かない。
- 保存された表示単位が不正な値なら、初期値に戻す。
- 終了した定期取引を並べ替えても最後に残る。
- 続けて追加したとき、前の取引の金額が残らない。

### Task 1: 判断のための関数
- [x] `homeTasks({shortfalls,bills,staleAccounts,unconfiguredRepayments,today})` → `[{kind,date?,...}]`
- [x] `quickTemplates(txs,accounts,limit=6)` → `[{key,label,tx}]`
- [x] `sortTransactions(txs,sort,{accountName,nextDate})`、`nextSort(sort,key)`
- [x] `isAddShortcut(event,dialogOpen)`、`savedBalanceView()`

### Task 2: 残高表の初期表示と記憶（`BalanceTable`）
### Task 3: 取引の追加（`AddTxModal`、`TxManager` のフォーム、`N` キー）
### Task 4: 取引一覧の並べ替え（`TxManager`）
### Task 5: ホームの配置（`Dashboard`、`UpcomingPayments`）
- [x] フルHD（1920×950）で、口座3つのとき残高表の合計行まで見える。
- [x] スマホ幅（375px）で横にはみ出さない。
### Task 6: `npm run check` と画面の確認
