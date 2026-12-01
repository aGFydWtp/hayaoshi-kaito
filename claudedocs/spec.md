# 早押し回答（hayaoshi-kaito）MVP 仕様書

作成日: 2026-11-30 / 状態: MVP ドラフト（レビュー反映版）

## 1. 概要・用語

クイズイベント用の Web アプリである。
参加者が自由記述の回答を送信し、管理者はそれをサーバー到着順（順位・名前・回答）の一覧で見る。

| 用語 | 定義 |
|---|---|
| ルーム | 1 回のイベント単位。1 ルーム = 1 Durable Object（DO）。アカウント不要で作成できる |
| 管理者 | 管理者 URL（`adminToken` を含む）を持つ者。複数端末で同時に開ける |
| 参加者 | 参加者 URL から入り、名前を登録した者。同一性は `clientId`（localStorage）で識別し、表示名とは別に扱う |
| 問題（ラウンド） | 「第1問」「第2問」… と番号で区別する回答受付の単位。問題文はアプリで扱わない（司会が読み上げる） |
| 公開 | 管理者がその問題の全回答一覧を参加者に見せる操作。公開と同時に受付を終了する |
| 順位 | 問題内で、DO が付与する連番 `seq` の昇順に 1 から振る番号。クライアントの時刻は使わない |

### 技術前提（決定済み）

- Cloudflare Workers（Free プラン）+ Durable Objects（SQLite バックエンド）。
- Worker が静的 HTML/JS（フレームワークなし）を配信し、`idFromName(roomId)` で DO にルーティングする。
- リアルタイム通信は WebSocket Hibernation API を使う。
- 順序はサーバー到着順のみ。画面には「サーバー到着順」と明記する。

## 2. 画面一覧

### 2.1 トップ / ルーム作成（`/`）

- 「ルームを作成」ボタン。押すと `POST /api/rooms` を呼ぶ。
- 作成後に表示する要素:
  - 参加者 URL（コピーボタン付き）
  - 管理者 URL（コピーボタン付き）
  - 警告「管理者 URL をブックマークしてください。再発行できません」
  - 「管理者画面を開く」リンク

### 2.2 管理者画面（`/r/{roomId}/admin#{adminToken}`）

- ヘッダ: 参加者 URL（コピー）、設定トグル「回答の送り直し: 許可 / 不許可」。
- 問題切替: 「第N問」の見出しを兼ねたセレクト（第1問〜現在の問題。現在の問題には「（現在）」を付ける）。既定は現在の問題を表示する。
- 表示中の問題の回答数。公開済みかどうかは「回答を公開」ボタンが押せないことで示す（状態バッジは置かない）。
- 回答一覧: 列は 順位・名前・回答・正誤（○ / × / クリア）。見出しに「サーバー到着順」と表示する。受付中はリアルタイムに増減する。
- 「回答を公開」ボタン: 現在の問題が受付中のときだけ押せる。確認ダイアログを出す。
- 「次の問題」ボタン: 現在の問題が公開済みのときだけ押せる。
- エラー表示: トークン不正・欠落時は「管理者 URL が無効です」、ルームがない場合は「ルームが存在しないか期限切れです」。

### 2.3 参加者画面（`/r/{roomId}`）

状態遷移:

```
接続中       → 名前入力      : clientId が未登録
接続中       → 回答入力 / 送信済み / 公開後の一覧 : 登録済み（現在の状態を復元）
名前入力     → 回答入力      : 登録成功
回答入力     → 送信済み      : 送信成功（ack 受信）
送信済み     → 回答入力      : 「修正して送り直す」（送り直し許可時のみ。現在の回答を入力欄に入れる）
回答入力     → 公開後の一覧  : 未送信のまま公開された
送信済み     → 公開後の一覧  : 公開
公開後の一覧 → 回答入力      : 次の問題
```

| 状態 | 表示要素 |
|---|---|
| 接続中 / エラー | 「接続中…」。ルームなし・期限切れ・満員・別タブで開かれた場合はそれぞれのメッセージ |
| 名前入力 | 名前欄（20 文字以内）、「参加」ボタン。重複時は「その名前は使われています。別の名前を入力してください」 |
| 回答入力 | 「第N問」、複数行の回答欄（Enter は改行。送信は「送信」ボタンだけ）、残り文字数の表示（残り 20 文字以下で数値を出し、超過時は「送信」を押せない）、「送信」ボタン |
| 送信済み | 「送信しました」と自分の回答。送り直し許可時のみ「修正して送り直す」ボタンと注意書き「送り直すと到着順は最後になります」。自分の順位は表示しない |
| 公開後の一覧 | 「第N問」、全回答（順位・名前・回答・正誤）、自分の行を強調、「サーバー到着順」と表示 |

- 名前入力以外の全状態で、ヘッダから名前を変更できる。

## 3. 問題ごとの状態機械

```
[受付中 open] ──公開──> [公開済み published（受付終了）] ──次の問題──> 新ラウンド [受付中]
```

- ルーム作成時に第1問を受付中で作成する。
- 受付中になれるのは現在の問題だけである。過去の問題はすべて公開済みである。
- 公開済みから受付中には戻らない。

| 状態 | 管理者が見るもの | 参加者が見るもの |
|---|---|---|
| 受付中 | 全回答（順位・名前・回答・正誤）をリアルタイムで見る。正誤を付けられる | 自分の現在の回答と「送信しました」だけ。他人の回答・回答数・自分の順位・正誤は見えない |
| 公開済み | 同上（増減しない）。正誤は引き続き変更できる | 全回答（順位・名前・回答・正誤）。正誤と名前の変更はリアルタイムで反映する |
| 過去の問題 | 問題切替から閲覧でき、正誤も変更できる | 見えない（参加者は現在の問題だけを見る） |

## 4. 機能要件

### ルーム・管理者

- **FR-1** `POST /api/rooms` はランダムな `roomId` と 128 ビット以上の `adminToken` を返す。DO は `adminToken` の SHA-256 ハッシュだけを保存する。
- **FR-2** 管理者は WebSocket 接続後の最初のメッセージ（`hello`）で `adminToken` を送る。ハッシュが一致しなければ 4401 で切断する。
- **FR-3** 複数の管理者接続を同時に受け付け、すべての管理者に更新を配信する。
- **FR-4** 「公開」と「次の問題」は対象のラウンド番号を伴う。現在の状態と合わない要求（公開済みへの公開、現在でないラウンドからの次の問題）は何もせず、最新状態を返す。複数端末の二重押しで問題が 2 つ増えることはない。
- **FR-5** 「次の問題」は現在の問題が公開済みのときだけ受け付け、`round = 現在 + 1` を受付中で作成する。参加者の入力欄はリセットされる。全管理者接続の表示中ラウンド（`viewRound`）は新しい問題に切り替わる。
- **FR-6** 管理者が `get_round` で過去の問題を指定すると、その接続の `viewRound` を更新し、そのラウンドの回答一覧を含む `state` を返す。存在しないラウンドは `not_found` で拒否する。

### 参加者の登録・名前

- **FR-7** 参加者端末は初回に `clientId`（`crypto.randomUUID()`）を生成し、ルームごとに localStorage に保存する。再訪時は同じ `clientId` で接続する。
- **FR-8** 登録済みの `clientId` で接続した場合、名前入力を省き、登録済みの名前と現在の状態を復元する。登録済みの接続からの `join` は `bad_request` で拒否する。
- **FR-9** 名前は次の順で整える: 制御文字を空白に置換 → Unicode の Cf 文字（ゼロ幅文字など）を除去 → 前後の空白を除去。結果が空、または 20 文字を超える場合は `invalid_name` で拒否する。
- **FR-10** 名前はルーム内で一意とする。比較は FR-9 適用後の名前の正規化名（NFKC → 連続空白を 1 つに → 小文字化）で行う。他者が使用中なら `name_taken` で拒否し、名前の再入力を促す。
- **FR-11** 名前変更にも FR-9・FR-10 を適用する。自分の現在の名前と正規化名が同じ変更（大文字小文字の違いなど）は許可する。
- **FR-12** 回答は `clientId` で参加者と結び付け、表示時に現在の名前を引く。名前変更後は過去の回答も新しい名前で表示する。

### 回答の送信

- **FR-13** `submit` は次の順で判定し、最初に該当した結果を返す。
  1. 名前未登録の接続 → `not_joined`
  2. 入力検証（FR-14） → `invalid_answer`
  3. 冪等チェック: `submit.round` と自分の `clientId` に対応する回答の `submit_id` が `submitId` と一致 → 何も変更せず `ack`
  4. `submit.round` が現在の問題でない、または公開済み → `not_accepting`
  5. 既存回答あり・送り直し不許可 → `already_submitted`、送り直し許可 → 再送信（FR-17）
  6. 既存回答なし → 挿入
- **FR-14** 回答は改行を残す（CRLF / CR / U+2028 / U+2029 は LF にそろえる）。改行以外の制御文字は空白に置換し、3 つ以上続く改行（間が空白だけのものを含む）は 2 つにまとめ、前後の空白・改行を除いたうえで 1〜200 文字（改行も 1 文字と数える）とする。範囲外は `invalid_answer` で拒否する。
- **FR-15** 受け付けた回答には DO が単調増加の `seq` を付与する。順位は問題内の `seq` 昇順で 1 から振る。
- **FR-16** 送り直し不許可のとき、回答済みの参加者からの新しい送信は `already_submitted` で拒否する。参加者画面は送信後に入力欄をロックする。
- **FR-17** 送り直し許可のとき、再送信は旧回答の行を削除してから新回答を挿入する。両者は `ctx.storage.transactionSync()` 内で実行し、`DELETE` と `INSERT` の間に `await` を挟まない。新回答は新しい `seq` を得て最後尾に移る。旧回答の正誤マークは引き継がない。
- **FR-18** 送り直し設定の変更は、変更後に届いた送信から適用する。許可→不許可にすると回答済みの参加者はロックされ、不許可→許可にするとロックが解除される。既存の回答と順位は変わらない。
- **FR-19** 冪等キー `submitId` は送信操作ごとに端末が生成する。FR-13 の順序により、公開直前に受理された回答の再送は公開後でも `ack` を受け取る。冪等一致では新しい `seq` を消費しない。

### 正誤マーク

- **FR-20** 管理者は任意の問題の任意の回答に ○（`correct`）/ ×（`wrong`）/ クリア（`null`）を付けられる。公開の前後を問わない。
- **FR-21** 受付中の問題の正誤マークは参加者に一切送らない。公開後は全参加者に送り、変更をリアルタイムで反映する。

### 接続・同期

- **FR-22** `hello` の認証が済むと、サーバーはロールに応じた全量 `state` を送る（6 章）。クライアントは `state` で画面を全面的に置き換える。
- **FR-23** 参加者へ送るデータに、他の参加者の回答（公開前）と他の参加者の `clientId`（常時）を含めない。受付中は他の参加者の操作を契機に参加者へ送信しない（6.3 節）。
- **FR-24** 端末は切断を検知すると指数バックオフで再接続する。送信中に切れた回答は同じ `submitId` で再送する。44xx の切断コード（4401・4404・4408・4409・4410）では自動再接続せず、対応するメッセージを表示する。

### 有効期限

- **FR-25** ルームは最終アクティビティから 24 時間以上経つと失効する。
  - ルーム作成時に alarm を `created_at + 24h` に設定する。
  - alarm 発火時に `last_activity_at` を読み直す。`now < last_activity_at + 25h` なら alarm をその時刻に再設定して終わる（24h に `last_activity_at` 更新間引きの 1 時間を足した値。8 章）。
  - 失効と判定したら全接続を 4410 で閉じ、`deleteAll()` の後に `deleteAlarm()` を呼ぶ。
- **FR-26** 失効または存在しない `roomId` への WebSocket 接続は、受け付けた直後に 4404 で閉じる。画面は「ルームが存在しないか期限切れです」と表示する。

### 制限

- **FR-27** 同時接続数の上限は参加者 100、管理者 5 とする。
  - `hello` 処理時に、各接続の attachment の `authed` と `role` を数えて判定する。超過した接続は 4409（`room_full`）で切断する。
  - 参加者の `hello` で同じ `clientId` の既存接続があれば、上限判定の前に既存接続を 4408 で閉じて置き換える。
- **FR-28** 接続ごとにレート制限をかける（初期値: 毎秒 5 メッセージ、バースト 10）。超過したメッセージは `rate_limited` で拒否し、超過が続く接続は切断する。

## 5. データモデル（DO 内 SQLite）

```sql
CREATE TABLE meta (            -- key/value
  key   TEXT PRIMARY KEY,      -- admin_token_hash, created_at, last_activity_at,
  value TEXT NOT NULL          -- allow_resubmit ('0'|'1', 既定 '0'), current_round
);

CREATE TABLE participants (
  id              INTEGER PRIMARY KEY,      -- 公開用の参加者 ID（pid）。秘密ではない
  client_id       TEXT NOT NULL UNIQUE,     -- 秘密。クライアントへは本人以外に出さない
  name            TEXT NOT NULL,            -- 表示名（FR-9 適用後）
  normalized_name TEXT NOT NULL UNIQUE,     -- FR-10 の正規化名
  created_at      INTEGER NOT NULL
);

CREATE TABLE questions (
  round        INTEGER PRIMARY KEY,         -- 1, 2, 3, …
  status       TEXT NOT NULL CHECK (status IN ('open','published')),
  created_at   INTEGER NOT NULL,
  published_at INTEGER
);

CREATE TABLE answers (
  seq         INTEGER PRIMARY KEY AUTOINCREMENT,  -- サーバー到着順。再利用しない
  round       INTEGER NOT NULL REFERENCES questions(round),
  client_id   TEXT NOT NULL REFERENCES participants(client_id),
  answer      TEXT NOT NULL,
  mark        TEXT CHECK (mark IN ('correct','wrong')),  -- NULL = 未判定
  submit_id   TEXT NOT NULL,                      -- FR-13 の冪等キー
  received_at INTEGER NOT NULL,                   -- 保存のみ。表示しない
  UNIQUE (round, client_id)
);
```

- 再送信は `DELETE` → `INSERT` の順で行うため、`UNIQUE(round, client_id)` は常に成り立つ。`AUTOINCREMENT` により削除済みの `seq` は再利用されない。
- 順位は `ROW_NUMBER() OVER (PARTITION BY round ORDER BY seq)` で求め、保存しない。
- 時刻はすべて UNIX ミリ秒である。

## 6. WebSocket メッセージ仕様

エンドポイントは `GET /api/rooms/{roomId}/ws`。メッセージは JSON で、`type` で種別を表す。

### 6.1 クライアント → サーバー

| type | 送信者 | フィールド | 説明 |
|---|---|---|---|
| `hello` | 全員 | `role: "participant"\|"admin"`、`clientId`（参加者）/ `adminToken`（管理者） | 接続後最初に必ず送る。それ以外を先に送ると切断する |
| `join` | 参加者 | `name` | 名前登録。登録済みの接続からは `bad_request` |
| `rename` | 参加者 | `name` | 名前変更 |
| `submit` | 参加者 | `round`、`answer`、`submitId` | 回答送信。判定順は FR-13 |
| `publish` | 管理者 | `round` | 公開（受付終了） |
| `next_question` | 管理者 | `fromRound` | 次の問題 |
| `set_mark` | 管理者 | `seq`、`mark: "correct"\|"wrong"\|null` | 正誤マーク。`seq` がなければ `not_found` |
| `set_settings` | 管理者 | `allowResubmit: boolean` | 送り直し設定 |
| `get_round` | 管理者 | `round` | 表示中ラウンドの切替。存在しなければ `not_found` |

### 6.2 サーバー → クライアント

差分配信はせず、配信先（6.3 節）にロール別の全量 `state` を送る。

| type | 宛先 | フィールド |
|---|---|---|
| `state`（参加者） | 参加者 | `roomId`、`allowResubmit`、`me: {pid, name} \| null`、`question: {round, status}`、`myAnswer: {answer, submitId} \| null`、`results`（公開済みのときだけ。`[{rank, pid, name, answer, mark, mine}]`） |
| `state`（管理者） | 管理者 | `roomId`、`allowResubmit`、`currentRound`、`rounds: [{round, status, answerCount}]`、`viewRound`、`answers`（`viewRound` の回答。`[{seq, rank, pid, name, answer, mark}]`） |
| `ack` | 送信元 | `for`（元の `type`）、`submitId`（submit のとき） |
| `error` | 送信元 | `code`、`message` |

- 参加者向け `state` の `results` は公開済みのときだけ含める。受付中は `myAnswer` だけを含め、順位も正誤も含めない（FR-21、FR-23）。
- `error.code`: `bad_request`、`unauthorized`、`not_joined`、`invalid_name`、`name_taken`、`invalid_answer`、`not_accepting`、`already_submitted`、`not_found`、`rate_limited`、`room_full`。
- 独自の切断コード: 4401（認証失敗）、4404（ルームなし）、4408（同じ `clientId` の新しい接続に置き換えられた）、4409（満員）、4410（期限切れ）。

### 6.3 配信先

受付中の問題について、参加者が `state` を受け取るのは「自分の操作」「設定変更」「公開」「次の問題」のときだけである。
他の参加者の送信・名前変更や正誤マークを契機に送ると、受信回数から回答数や自分の順位が推測できるためである。

| 契機 | 送信元 | 他の参加者 | 管理者（全接続） |
|---|---|---|---|
| `hello` | `state` | なし | なし |
| `join` | `state` + `ack` | なし | なし |
| `rename` | `state` + `ack` | 現在の問題が公開済みなら全員に `state` | `state` |
| `submit`（挿入・再送信） | `state` + `ack` | なし | `state` |
| `submit`（冪等一致） | `ack` | なし | なし |
| `set_mark` | — | 現在の問題が公開済みで、対象がその問題なら全員に `state` | `state` |
| `set_settings` | — | 全員に `state` | `state` |
| `publish` | — | 全員に `state` | `state` |
| `next_question` | — | 全員に `state` | `state`（`viewRound` は新しい問題） |
| `get_round` | — | なし | 要求した接続だけに `state` |
| エラー | `error` | なし | なし |

## 7. HTTP エンドポイント

| メソッド・パス | 応答 |
|---|---|
| `GET /` | トップ画面（HTML） |
| `GET /r/{roomId}` | 参加者画面（HTML） |
| `GET /r/{roomId}/admin` | 管理者画面（HTML）。トークンはフラグメントにあるためサーバーには届かない |
| `POST /api/rooms` | `201 {roomId, adminToken}` |
| `GET /api/rooms/{roomId}/ws` | WebSocket アップグレード。`Upgrade` ヘッダがなければ `426`、`Origin` が自ホストと異なれば `403`。ルームの有無にかかわらず受け付け、ないときは 4404 で閉じる（FR-26） |

- `roomId` は 12 文字のランダム英数字（小文字 base32）とする。

## 8. 非機能要件

### Free プランの制約

- DO のリクエスト数・実行時間・SQLite の行読み書き数には日次上限がある。具体値は実装前に公式ドキュメントで確認する。
- 行書き込みを節約するため、`last_activity_at` は前回の記録から 1 時間以上経ったときだけ更新する。アクティビティでは alarm を再設定しない。記録値は実際の最終アクティビティより最大 1 時間古いため、FR-25 は 25 時間で判定する（失効は最終アクティビティの 24〜25 時間後）。
- Hibernation を前提とし、接続ごとの属性（`role`、`authed`、`clientId`、`pid`、`viewRound`）は `serializeAttachment` で保持する。レート制限のカウンタはメモリ上に置き、ハイバネーションで消えてもよい。

### セキュリティ

- `adminToken` は 32 バイトの乱数を base64url で表す。保存するのは SHA-256 ハッシュだけとし、比較は定数時間で行う。
- `adminToken` は URL フラグメントと WebSocket メッセージでのみ扱い、クエリ文字列やログに出さない。
- `clientId` は本人確認の鍵を兼ねるため、本人以外に送らない。他者の識別には `pid` を使う。
- ユーザー入力（名前・回答）は `textContent` で描画し、`innerHTML` を使わない。
- WebSocket アップグレード時に `Origin` を検証する。

### 入力制限

- 名前 20 文字、回答 200 文字（いずれも FR-9・FR-14 の整形後、Unicode コードポイント数）。
- クライアントから受け取るメッセージは 4 KB を上限とし、超過時は `bad_request` で拒否する。

## 9. MVP 対象外

- 問題文の入力・表示
- タイムスタンプ・回答時間差の表示
- CSV などへのエクスポート
- 公開とは別の受付締切操作
- アカウント・ログイン
- Turnstile などのボット対策
- 回答の削除、参加者の退出処理・キック
- 参加者による過去の問題の閲覧
- 同じ参加者の複数タブ同時接続（新しい接続が古い接続を置き換える）

## 10. 未決事項

- 受付中のまま次の問題へ進む操作を認めるか。本仕様では認めず、公開後にのみ次の問題へ進める（FR-5）。
- `POST /api/rooms` の乱用対策（IP 単位のレート制限など）。Turnstile は対象外のため、別手段が要るかを決める。
