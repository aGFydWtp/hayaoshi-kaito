// 使い方（主催者・参加者）と画面の見本。見本の動きは style.css の 12 秒ループのアニメーションで、
// 読み込み時から表示しておき（ビルド時に HTML へ書き出す）、すべて同時に始まるようにする。

const NOTE_EXPIRY = "ルームは最後の操作からおよそ 24 時間で自動的に消えます。";

/** 判定ボタンの ○（見本用 18px） */
function MaruSmall() {
  return (
    <svg
      aria-hidden="true"
      width="18"
      height="18"
      viewBox="0 0 22 22"
      fill="none"
      stroke="currentColor"
      stroke-width="3"
    >
      <circle cx="11" cy="11" r="7.5" />
    </svg>
  );
}

/** 判定ボタンの ×（見本用 18px） */
function BatsuSmall() {
  return (
    <svg
      aria-hidden="true"
      width="18"
      height="18"
      viewBox="0 0 22 22"
      fill="none"
      stroke="currentColor"
      stroke-width="3"
      stroke-linecap="square"
    >
      <path d="M5 5l12 12M17 5L5 17" />
    </svg>
  );
}

/** 一覧の ○（見本用 24px） */
function Maru() {
  return (
    <svg
      aria-hidden="true"
      width="24"
      height="24"
      viewBox="0 0 28 28"
      fill="none"
      stroke="currentColor"
      stroke-width="3.5"
    >
      <circle cx="14" cy="14" r="10" />
    </svg>
  );
}

/** 一覧の ×（見本用 24px） */
function Batsu() {
  return (
    <svg
      aria-hidden="true"
      width="24"
      height="24"
      viewBox="0 0 28 28"
      fill="none"
      stroke="currentColor"
      stroke-width="3.5"
      stroke-linecap="square"
    >
      <path d="M7 7l14 14M21 7L7 21" />
    </svg>
  );
}

function Check() {
  return (
    <svg
      aria-hidden="true"
      width="22"
      height="22"
      viewBox="0 0 18 18"
      fill="none"
      stroke="currentColor"
      stroke-width="2.25"
      stroke-linecap="square"
    >
      <path d="M3 9.5l4 4 8-9" />
    </svg>
  );
}

function Round3() {
  return (
    <>
      第<span class="num">3</span>問
    </>
  );
}

function Step({ num, numClass, title, desc }: { num: number; numClass?: string; title: string; desc: string }) {
  return (
    <>
      <span class={numClass ? `howto-num ${numClass}` : "howto-num"}>{num}</span>
      <div class="howto-text">
        <p class="howto-title">{title}</p>
        <p class="howto-desc">{desc}</p>
      </div>
    </>
  );
}

/** 主催者の判定ボタン（見本）。mark: どちらが押されているか、anim: 押される動きのクラス */
function MiniMarks({ mark, anim }: { mark: "maru" | "batsu"; anim: string }) {
  return (
    <span class="mini-marks">
      <span class={mark === "maru" ? `mini-mark is-maru mini-anim ${anim}` : "mini-mark"}>
        <MaruSmall />
      </span>
      <span class={mark === "batsu" ? `mini-mark is-batsu mini-anim ${anim}` : "mini-mark"}>
        <BatsuSmall />
      </span>
      <span class="mini-clear">クリア</span>
    </span>
  );
}

function MiniRow(props: { row: number; name: string; answer: string; mark: "maru" | "batsu" }) {
  return (
    <div class={`mini-row mini-anim mini-row${props.row}`}>
      <span class="mini-rank">{props.row}</span>
      <span class="mini-who">
        <span class="mini-name">{props.name}</span>
        <span class="mini-answer">{props.answer}</span>
      </span>
      <MiniMarks mark={props.mark} anim={`mini-mark${props.row}`} />
    </div>
  );
}

/** 主催者 手順 3 の見本（回答が届き、公開して判定する） */
function MiniBoard() {
  return (
    <div class="mini mini-board mini-anim mini-hp" aria-hidden="true">
      <div class="mini-board-head">
        <span class="mini-picker">
          <Round3 />
        </span>
        <span class="mini-count">
          回答数:{" "}
          <span class="mini-count-digits">
            <span class="mini-anim mini-c0">0</span>
            <span class="mini-anim mini-c1">1</span>
            <span class="mini-anim mini-c2">2</span>
            <span class="mini-anim mini-c3">3</span>
          </span>
        </span>
      </div>
      <div class="mini-rows">
        <MiniRow row={1} name="高橋 健太" answer="伊能忠敬" mark="maru" />
        <MiniRow row={2} name="佐藤 美咲" answer="伊能忠敬" mark="maru" />
        <MiniRow row={3} name="山本 大輔" answer="間宮林蔵" mark="batsu" />
      </div>
      <div class="mini-actions">
        <span class="mini-btn mini-btn-primary mini-anim mini-pub">回答を公開</span>
        <span class="mini-btn mini-btn-disabled">次の問題</span>
      </div>
    </div>
  );
}

function MiniAnswerCard() {
  return (
    <span class="mini-card">
      <span class="mini-card-head">
        <span>回答</span>
        <span>
          <Round3 />
        </span>
      </span>
      <span class="mini-card-answer">伊能忠敬</span>
    </span>
  );
}

function MiniDone() {
  return (
    <span class="mini-done">
      <Check />
      <span>送信しました</span>
    </span>
  );
}

/** 参加者 手順 2 の見本（回答を入力して送信する） */
function MiniPhone() {
  return (
    <div class="mini mini-phone mini-anim mini-p2" aria-hidden="true">
      <div class="mini-phone-head">
        <span class="mini-brand">
          <img src="/logo-mark.svg" alt="" width="14" height="14" />
          早押し回答
        </span>
        <span class="mini-me">佐藤 美咲</span>
      </div>
      <div class="mini-phone-body">
        <span class="mini-round">
          <Round3 />
        </span>
        <div class="mini-stack">
          <div class="mini-layer mini-form mini-anim mini-f">
            <span class="mini-label">回答</span>
            <span class="mini-input">
              <span class="mini-anim mini-ftext">伊能忠敬</span>
            </span>
            <span class="mini-btn mini-btn-primary mini-send mini-anim mini-sendpress">送信</span>
          </div>
          <div class="mini-layer mini-anim mini-d">
            <MiniDone />
            <MiniAnswerCard />
          </div>
        </div>
      </div>
    </div>
  );
}

function MiniResult(props: {
  rank: number;
  name: string;
  answer: string;
  mark: "maru" | "batsu";
  anim: string;
  mine?: boolean;
}) {
  return (
    <div class={props.mine ? "mini-result is-mine" : "mini-result"}>
      <span class="mini-rank">{props.rank}</span>
      <span class="mini-who">
        <span class="mini-name">{props.name}</span>
        <span class="mini-answer">{props.answer}</span>
      </span>
      <span class={`mini-result-mark is-${props.mark} mini-anim ${props.anim}`}>
        {props.mark === "maru" ? <Maru /> : <Batsu />}
      </span>
    </div>
  );
}

/** 参加者 手順 3 の見本（公開された結果を見る） */
function MiniResults() {
  return (
    <div class="mini mini-results mini-anim mini-p3" aria-hidden="true">
      <span class="mini-round">
        <Round3 />
      </span>
      <div class="mini-stack">
        <div class="mini-layer mini-anim mini-w">
          <MiniDone />
          <MiniAnswerCard />
        </div>
        <div class="mini-layer mini-result-list mini-anim mini-r">
          <MiniResult rank={1} name="高橋 健太" answer="伊能忠敬" mark="maru" anim="mini-m1" />
          <MiniResult rank={2} name="佐藤 美咲" answer="伊能忠敬" mark="maru" anim="mini-m3" mine />
          <MiniResult rank={3} name="山本 大輔" answer="間宮林蔵" mark="batsu" anim="mini-m2" />
        </div>
      </div>
    </div>
  );
}

/** 使い方。参加者の使い方を先に、主催者の使い方をあとに置く */
export function Howto() {
  return (
    <div id="howto">
      <section class="howto howto-join" aria-labelledby="join-heading">
        <h2 id="join-heading">参加者の使い方</h2>
        <ol class="howto-steps">
          <li class="howto-step">
            <Step num={1} title="QR を読み取るか URL を開く" desc="アプリもアカウントも不要です。" />
          </li>
          <li class="howto-step">
            <span class="howto-num mini-anim mini-n2">2</span>
            <div class="howto-text">
              <p class="howto-title">名前を入れて回答を送る</p>
              <p class="howto-desc mob-only">送信すると主催者の画面に届きます。</p>
              <p class="howto-desc desk-only">
                主催者が不許可にしていなければ、修正して送り直せます（到着順は最後になります）。
              </p>
            </div>
            <MiniPhone />
          </li>
          <li class="howto-step">
            <Step
              num={3}
              numClass="mini-anim mini-n3"
              title="公開されたら結果を見る"
              desc="全員の回答と ○× が並び、自分の回答は枠で示されます。"
            />
            <MiniResults />
          </li>
        </ol>
        <p class="top-note mob-only">
          主催者が不許可にしていなければ、送信後に修正して送り直せます（到着順は最後になります）。
        </p>
      </section>

      <section class="howto howto-host" aria-labelledby="how-heading">
        <h2 id="how-heading">主催者の使い方</h2>
        <ol class="howto-steps">
          <li class="howto-step">
            <Step num={1} title="ルームを作る" desc="参加者 URL と主催者 URL が発行されます。" />
          </li>
          <li class="howto-step">
            <Step num={2} title="URL か QR を参加者に共有" desc="参加者は名前と回答を入力するだけです。" />
          </li>
          <li class="howto-step">
            <Step num={3} numClass="mini-anim mini-hn" title="回答が届いた順に並ぶ" desc="公開して ○ × を付けます。" />
            <MiniBoard />
          </li>
        </ol>
        <p class="top-note mob-only">{NOTE_EXPIRY}</p>
      </section>
    </div>
  );
}

export { NOTE_EXPIRY };
