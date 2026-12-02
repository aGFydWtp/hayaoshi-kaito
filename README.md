<h1><img src="public/logo-mark.svg" width="40" height="40" alt=""> 早押し回答</h1>

クイズイベントで、参加者の筆記回答を届いた順に並べて集めるウェブアプリです。

https://hayaoshi.hr20k.com

<img src="docs/images/top-pc.png" width="720" alt="PC で開いたトップページ。「ルームを作成」ボタンと主催者の使い方が並んでいる">

## こんなときに使う

- クイズイベントで、問題ごとに参加者全員の答えを書いて送ってもらい、届いた順に並べて見たいとき
- 集まった答えに ○ × を付けて、その場で全員に結果を見せたいとき

## 特長

- アカウントは要りません。トップページの「ルームを作成」を押すと、参加者 URL と主催者 URL が発行されます。
- 参加者には参加者 URL か QR コードを共有します。QR コードには参加者 URL だけが入り、画像としてコピーや保存ができます。
- 回答は、送信がシステムに届いた順に並びます。ほぼ同時に送られた回答も、届いた順に順位が付きます。
- 主催者は回答に ○・×・クリアを付けられます。公開するまで、参加者には他の人の回答も回答数も自分の順位も ○ × も送られません。
- 主催者が「回答を公開」を押すと、その問題の受付が終わり、参加者の画面に全員の回答と順位と ○ × が表示されます。公開したあとに付けた ○ × も参加者の画面にすぐ反映されます。
- 回答の送り直しは、新しいルームでは最初から許可されています。主催者は設定で不許可にできます。送り直した回答は最後尾に並びます。
- スマートフォンでも PC でも使えます。画面の幅に合わせて表示が変わります。

## 使い方

画面の例は架空のデモデータです。

### 主催者

1. トップページで「ルームを作成」を押します。
2. 表示された参加者 URL か QR コードを参加者に共有します。主催者 URL は主催者画面を開くための URL です。
3. 主催者画面を開くと、届いた回答が順に並びます。
4. 「回答を公開」を押し、回答に ○ か × を付けます。○ × は公開の前に付けてもかまいません。
5. 「次の問題」を押して次の問題に進みます。前の問題の回答は左上の「第N問」から選んで見直せます。
6. 右上の「順位」（PC では「最終順位」）を押すと、公開した問題の成績で並べた最終順位が出ます。各問で正解した人を回答が届いた順に 1位、2位…と数え、その順位を良いものから並べて比べます。並びがまったく同じ人は同率です。「参加者に発表」を押すと、参加者の画面に順位と自分の順位が出ます。参加者には各問の順位や内訳は出ません。「次の問題」を押したあと、新しい問題にまだ回答が届いていなければ、その問題を数えずに発表できます。発表中はその問題の回答を受け付けず、公開もできません。回答が届いたあとは、その問題を公開すると発表できます。「発表を終える」を押すと、参加者の画面はその問題の回答（公開済みなら結果）に戻ります。「次の問題」を押しても発表は終わります。「ボードに戻る」かブラウザの「戻る」で回答の一覧に戻ります。
7. 問題をはじめからやり直すときは、ルーム設定（右上の歯車）の「問題をリセット」を押します。すべての問題の回答・○ ×・画像が消え、第1問から始まります。参加者と参加者 URL・QR コードはそのままなので、参加者は名前を入れ直さずに続けられます。消したものは元に戻せません。

<p>
<img src="docs/images/top-mobile.png" width="240" alt="スマートフォンで開いたトップページ。「ルームを作成」ボタンと主催者の使い方が並んでいる">
<img src="docs/images/room-created-mobile.png" width="240" alt="ルームを作成した直後の画面。参加者 URL と QR コードが表示されている">
<img src="docs/images/host-answers-mobile.png" width="240" alt="主催者画面。4 人の回答が届いた順に 1 位から 4 位まで並んでいる">
<img src="docs/images/host-published-mobile.png" width="240" alt="回答を公開したあとの主催者画面。回答に ○ と × が付いている">
</p>

PC では、回答が 1 行に並びます。

<img src="docs/images/host-pc.png" width="720" alt="PC で開いた主催者画面。順位、名前、回答、○ × のボタンが 1 行ずつ並んでいる">

### 参加者

1. 主催者から共有された QR コードを読み取るか、参加者 URL を開きます。アプリのインストールもアカウントも要りません。
2. 名前を入力して「参加」を押します。
3. 回答を入力して「送信」を押します。回答は複数行で書けます。
4. 主催者が回答を公開すると、全員の回答と ○ × が並びます。自分の回答は枠で示されます。

<p>
<img src="docs/images/participant-answer-mobile.png" width="240" alt="参加者の回答入力の画面。第1問の回答欄に「伊能忠敬」と入力してある">
<img src="docs/images/participant-submitted-mobile.png" width="240" alt="回答を送信したあとの画面。「送信しました」と送った回答が表示されている">
<img src="docs/images/participant-results-mobile.png" width="240" alt="公開後の参加者の画面。全員の回答と ○ × が並び、自分の行が枠で囲まれている">
</p>

## 知っておいてほしいこと

- ルームは最後の操作から約 1 日（24〜25 時間）で自動的に消えます。主催者か参加者が画面を開いたり、回答や操作を送ったりすると、最後の操作の時刻が更新されます。
- 主催者 URL は再発行できません。なくすと、そのルームの主催者画面は開けなくなります。
- 参加者は同じ端末の同じブラウザで参加者 URL を開き直すと、同じ参加者として続けられます。
- 1 つのルームに同時につなげるのは、参加者 100 人、主催者画面 5 つまでです。
- 回答は 200 文字まで（改行も 1 文字と数えます）、名前は 20 文字までです。同じルームで同じ名前は使えません。

---

## 自分でデプロイする

ここからは、このアプリを自分の Cloudflare アカウントで動かす人向けの説明です。

### 仕組み

- Cloudflare Workers の Worker が 1 つあります（`src/index.ts`）。経路は Hono で書いています。
  - `POST /api/rooms` でルームを作り、`roomId` と `adminToken` を返します。
  - `GET /api/rooms/{roomId}/ws` の WebSocket を、そのルームの Durable Object に渡します。
  - `/api/rooms/{roomId}/rounds/{round}/image` で問題の画像を受け渡します（`PUT` で送る・`DELETE` で消す・`GET` で読む）。送る・消すには主催者トークンを `Authorization: Bearer` で付けます。画像は 1 枚 1.5MB まで（1 つのルームで合計 30MB まで）、JPEG・PNG・WebP だけで、変えられるのは現在の問題だけです。
  - `/r/{roomId}` と `/r/{roomId}/admin` はビルドした参加者画面（`participant.html`）と主催者画面（`admin.html`）を返します。
  - それ以外は Workers Static Assets で、ビルド結果の `dist/client/` を配信します。
- ルームごとに Durable Object（`src/room.ts` の `Room`）が 1 つあり、問題・参加者・回答・問題の画像を SQLite ストレージに保存します。WebSocket は Hibernation API で受け付けます。期限切れのルームは Durable Object の alarm で消します。
- 主催者 URL のトークンは URL のフラグメント（`#` のあと）に置き、サーバーにはハッシュだけを保存します。
- 画面（トップ・参加者・主催者）は Preact と TypeScript で書き（`client/top/`、`client/participant/`、`client/admin/`）、Vite でビルドします。画面の中身はビルド時に HTML に書き出し、ブラウザで引き継いで動かします。
- CSS・フォント・アイコンは `public/` にあり、ビルドで書き換えずにそのまま配信します。
- Worker と画面で共有する通信の型は `src/shared/protocol.ts` にあります。
- ビルドは Vite と `@cloudflare/vite-plugin` で Worker と画面をまとめて行い、`dist/` に書き出します。コードの整形とリントには Biome を使います。

### 必要なもの

- Node.js 22.12 以降の 22 系、24 系、または 26 以降（wrangler と vitest の要件）
- pnpm（`pnpm-workspace.yaml` の `allowBuilds` を使うため v11 以降）
- Cloudflare アカウント（Workers と Durable Objects を使います）。カスタムドメインはなくてもかまいません。カスタムドメインを使うには、そのドメインのゾーンが同じ Cloudflare アカウントにある必要があります。ないときは、下の「デプロイ」にある workers.dev で公開する方法を使います。

### 手元で動かす

```sh
pnpm install
pnpm dev        # vite dev。Worker と画面をまとめて動かします。表示された URL をブラウザで開きます
pnpm build      # vite build。Worker と画面を dist/ に書き出します
pnpm preview    # vite preview。ビルド結果を手元で動かします
pnpm test       # vite build のあと vitest（Durable Object を含むテスト）
pnpm e2e        # Playwright（Chromium）の画面のテスト
pnpm typecheck  # tsc
pnpm lint       # Biome でリントし、整形がそろっているかを確かめます
pnpm format     # Biome で整形します
```

- テストは `wrangler.jsonc` の `assets.directory`（`dist/client`）から画面を配信するので、`pnpm test` は先にビルドします。ビルドせずに `vitest` を直接実行すると、`pnpm test` を使うよう案内するエラーで止まります。
- `pnpm e2e` はビルドしてから `wrangler dev` で動かし、スマートフォン（幅 390px）と PC（幅 1440px）の画面で試します。`E2E_SERVER=dev pnpm e2e` で `vite dev` に向けて試せます。初めて実行するときは、先に `pnpm exec playwright install chromium` でブラウザを入れる必要があるかもしれません。見た目を比べる画像は macOS 用だけです（`tests/e2e/__screenshots__/darwin/`）。

### デプロイ

1. Cloudflare にログインします。

   ```sh
   pnpm exec wrangler login
   ```

2. `wrangler.jsonc` を自分の環境に合わせて書き換えます。
   - `name`: Worker の名前
   - `routes`: 公開するカスタムドメイン（今は `hayaoshi.hr20k.com`）
   - カスタムドメインを使わずに workers.dev で公開するときは、`routes` を消して `workers_dev` を `true` にします。`preview_urls` は必要に応じて設定します。
   - Durable Object のマイグレーション（`tag: "v1"`、`new_sqlite_classes: ["Room"]`）は設定済みです。

3. デプロイします。

   ```sh
   pnpm release    # vite build → ビルド結果の確認 → wrangler deploy
   ```

   デプロイは必ず `pnpm release` で行います。`wrangler deploy` はビルドしないので、単体で実行すると前回の `vite build` の結果（`dist/`）が古いままデプロイされます。`pnpm release` はビルドしたあと、`scripts/check-build.mjs` で `dist/` がソースより新しいことを確かめてからデプロイします。`wrangler.jsonc` は Vite に渡す設定で、デプロイには `vite build` が `dist/` に書き出す `wrangler.json` を使います。

### 任意の作業

- フォントを作り直す: `pnpm fonts`（`scripts/build-fonts.mjs`）は、BIZ UDPGothic と IBM Plex Mono を `public/fonts/` に書き出し、見出しのロゴの文字だけを IBM Plex Sans JP Bold から切り出します。切り出しには Python の fontTools と brotli が要ります（`PYTHON` 環境変数で使う Python を指定できます）。生成したファイルはリポジトリに入っているので、フォントか見出しの文字を変えるときだけ実行します。
- 負荷テスト: `tests/load/run.sh <staggered|burst|resubmit|retry> <対象の URL> <roomId>` で、参加者の同時送信を Artillery で試します。Artillery は `pnpm dlx` で実行するので、プロジェクトの依存には入っていません。

### フォルダ構成

| 場所 | 中身 |
|---|---|
| `src/` | Worker と Durable Object（`index.ts`、`room.ts`、`validation.ts`）。`src/shared/` に Worker と画面で共有する通信の型 |
| `client/` | 画面の Preact と TypeScript のコード。`client/top/`、`client/participant/`、`client/admin/` に各画面、`client/lib/` に接続・回答一覧・残り文字数・QR・コピーなどの共通の処理 |
| `index.html`、`participant.html`、`admin.html` | トップ画面・参加者画面・主催者画面の HTML。Vite はこれらのファイルから画面をビルドします |
| `public/` | CSS、フォント、アイコン、`_headers`。ビルドでそのまま `dist/client/` にコピーします |
| `dist/` | ビルド結果。`pnpm build` で作り、リポジトリには入れません |
| `tests/` | vitest のテスト。`tests/e2e/` に Playwright の画面のテスト、`tests/load/` に負荷テスト |
| `scripts/` | フォントを生成するスクリプトと、デプロイの前にビルド結果を確かめるスクリプト |
| `claudedocs/` | 仕様書（`spec.md`） |

## ライセンス

MIT ライセンスです（[LICENSE](LICENSE)）。

同梱のフォント（IBM Plex Mono、IBM Plex Sans JP、BIZ UDPGothic）は SIL Open Font License 1.1 です。ライセンスの文面は `public/fonts/` の各フォルダの `OFL.txt` にあります。
