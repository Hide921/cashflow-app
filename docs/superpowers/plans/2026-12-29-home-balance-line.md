# ホームの残高の線 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** ホームを、使えるお金と残高の線が主役の画面にする。

**Architecture:** 線の位置と文字の重なりは純粋な関数で決め、`BalanceLine` が描く。残高の編集は残高表の「今日」の列から開くダイアログへ移す。配色はCSS変数で、ホームだけ差し替える。

**Tech Stack:** `index.html` 内のReact 18（JSXなし）、Tailwind 3.4、`node --test`

**Spec:** `docs/superpowers/specs/2026-12-29-home-balance-line-design.md`

## Global Constraints

- ホーム以外の見た目、計算方法、保存データ、`N` キーを変えない。
- 赤は不足と警告だけ。支出の金額は普通の文字色。
- `index.html` を変えたら `npm run css` を実行する。

## Review Focus

- 残高がマイナスになる・ずっと同じ: 線が枠からはみ出さず、0の線が見える。
- 振替だけの日: 合計は動かないので、線の上に名前を出さない。
- 狭い画面・1年表示: 文字が重ならない。
- 表示する口座を隠しているとき: 「残高をまとめて直す」から直せる。
- 残高の入力中に外側を押す: 入力が消えない。

### Task 1: 残高の線

**Files:** Modify `index.html` / Test `tests/balance-line.test.mjs`

**Interfaces:** Produces `balanceLineEvents(txEventMap)` → `{日付:{label,amount,items}}`、`balanceLineLayout({data,events,shortfalls,lowLine,width,height})` → `{path,area,labels,marks,ticks,dates,x,y,zeroY}`、`BalanceLine({data,txEventMap,shortfalls,lowLine,isPast,onDateClick})`

- [x] 重なり、不足の優先、振替、マイナス、同額のテストを書いて失敗を確かめる
- [x] 実装して `node --test tests/balance-line.test.mjs` が通る

### Task 2: 残高表の「今日」で残高を直す

**Files:** Modify `index.html` (`BalanceTable`, `Dashboard`) / Test `tests/balance-line.test.mjs`、既存の残高編集テスト

**Interfaces:** Produces `BalanceTable` の `onEditBalance(account)` と `balanceNotes: {[id]:{text,stale}}`。渡さないときは今までどおり動く

- [x] 今日の列だけに編集ボタンが出て、予定の内訳も開けるテストを書く
- [x] 実装し、既存の残高編集テストを新しい入口に合わせて通す

### Task 3: ホームの並びと配色

**Files:** Modify `index.html`, `tailwind.config.cjs`, `app.css`（生成）

- [x] 並びと色を変え、`npm run css`、`npm run check` を通す
- [x] 明・暗、1920px・1366px・390pxで表示し、ほかの画面が変わっていないことを画像で比べる
