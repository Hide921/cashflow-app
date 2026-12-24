# カード引き落とし額のメール自動反映 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** カード会社のお知らせメールの金額を、定期取引の確定額へ自動で入れる。

**Architecture:** Apps Script が Gmail を読み取り専用で検索し、金額だけを JSON で返す。アプリは起動時に受け取り、純粋関数で取引へ反映して既存の保存処理に渡す。

**Tech Stack:** Google Apps Script（V8）、既存の React 18 UMD 単一 HTML、`node --test`

**Spec:** `docs/superpowers/specs/2026-12-24-card-bill-mail-sync-design.md`

## Global Constraints

- Gmail の権限は `https://www.googleapis.com/auth/gmail.readonly` だけ。
- リポジトリは公開なので、実際の金額・氏名・口座・合言葉を入れない。テストは架空の値を使う。
- 手で確定した金額を上書きしない。
- 外部パッケージを増やさない。main へは push しない（push は公開を意味する）。

## Review Focus

1. 仮確定を入れた後、利用者が別の額に直し、その後に確定メールが届く → 利用者の額のまま。
2. 自動で入れた額を利用者が取り消した → 次の起動で入れ直さない。
3. 請求 0 円のメール → 0 円として反映する（「読めない」と混同しない）。
4. 1 枚目の確定だけ届き、同じ取引に対応づけた 2 枚目が未着 → 何枚分かを知らせる。
5. スクリプトの URL が古い・公開設定が違い、JSON でなく HTML が返る → 設定画面に理由が出て、アプリは使える。

### Task 1: メールを読むスクリプト

**Files:** Create `gas/card-bills/Code.gs`, `gas/card-bills/appsscript.json`; Test `tests/card-mail-script.test.mjs`

**Interfaces — Produces:**
- `parseCardMail({from, subject, text}) → [{card, payDate:'YYYY-MM-DD'|'', amount:int|null, provisional:boolean}]`
- `collectCardBills() → [{id, card, payDate, sentDate, receivedAt, amount, provisional}]`
- `doPost(e)`: 本文 `{"key":"…"}`。成功 `{version:1,bills}`、失敗 `{error:'unauthorized'|'not_configured'|'failed'}`

- [ ] 表の 6 種類の書式、0 円、合計額を拾わないこと、金額なし（`amount:null`）、対象外の件名と偽の送信元（`[]`）のテストを書き、失敗を確認する
- [ ] 実装して `node --test tests/card-mail-script.test.mjs` を通す

### Task 2: 取引への反映

**Files:** Modify `index.html`（カード明細の関数の後、`moveScheduledTransaction`、`validateBackup`）; Test `tests/card-mail-sync.test.mjs`

**Interfaces — Produces:**
- `cleanCardBills(data) → bills`（形式が違えば Error）
- `applyCardBills(txs, bills, map, skippedKeys) → {txs, applied:[{txId,label,date,amount,provisional,count,expected}], kept:[同左], unmapped:[card], unreadable:[{card,sentDate}]}`。変更がなければ `txs` は同じ参照
- `clearAutoCardAmounts(txs, bills, card, txId) → txs`
- `fetchCardBills({url,key}) → Promise<bills>`

- [ ] 設計の規則と Review Focus 1〜5 のテストを書き、失敗を確認する
- [ ] 実装して通す

### Task 3: 起動時の反映と設定画面

**Files:** Modify `index.html`（`PreferencesModal`、`CashflowApp`）; Create `scripts/card-mail-smoke.mjs`

**Interfaces — Consumes:** Task 2 の 4 関数

- [ ] 設定に「カードの引き落とし額（メールから自動反映）」を追加する: URL、合言葉、「保存して確認」、カードごとの対応先、直近の結果
- [ ] 起動時に 1 回だけ取得し、反映・未設定・失敗を知らせる
- [ ] 架空の応答を使った画面テストで、設定 → 対応づけ → 反映 → 再起動しても二重に反映しないことを確認する

### Task 4: 手順書

**Files:** Create `docs/card-mail-setup.md`; Modify `README.md`

- [ ] Vpass・スクリプト・アプリの設定、止めるとき、うまくいかないときを書く
