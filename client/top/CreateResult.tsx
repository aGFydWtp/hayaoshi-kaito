import { useEffect, useRef } from "preact/hooks";
import { ArrowIcon } from "../lib/icons";
import { QrBlock } from "../lib/QrBlock";
import { useCopyStatus } from "../lib/useCopyStatus";

export interface CreatedRoom {
  roomId: string;
  participantUrl: string;
  /** トークン入り（フラグメント）。画面に出すだけで、サーバーには送らない */
  adminUrl: string;
}

function CopyField({ id, label, value }: { id: string; label: string; value: string }) {
  const [status, copy] = useCopyStatus();
  return (
    <>
      <label for={id}>{label}</label>
      <div class="copy-row">
        <input id={id} class="url-line" type="text" readOnly spellcheck={false} value={value} />
        <button id={`copy-${id.replace(/-url$/, "")}`} type="button" onClick={() => copy(value)}>
          コピー
        </button>
      </div>
      <p
        id={`copy-${id.replace(/-url$/, "")}-status`}
        class={status.error ? "copy-status is-error" : "copy-status"}
        role="status"
        aria-live="polite"
      >
        {status.text}
      </p>
    </>
  );
}

/** 作成結果（URL・QR・主催者画面へのリンク）。表示したら読み上げのため見出しへフォーカスを移す */
export function CreateResult({ room }: { room: CreatedRoom }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);

  return (
    <section id="result" class="create-result" aria-labelledby="result-heading">
      <h2 id="result-heading" ref={heading} tabIndex={-1}>
        ルームを作成しました
      </h2>
      <div class="result-grid">
        <section class="result-panel result-share" aria-label="参加者に共有">
          <div class="field">
            <CopyField id="participant-url" label="参加者 URL" value={room.participantUrl} />
            <div id="participant-qr">
              {/* QR には参加者 URL だけを載せる（主催者トークンは入れない） */}
              <QrBlock url={room.participantUrl} roomId={room.roomId} />
            </div>
          </div>
        </section>
        <section class="result-panel result-admin" aria-label="主催者用">
          <div class="field">
            <CopyField id="admin-url" label="主催者 URL" value={room.adminUrl} />
          </div>
          <div class="open-admin-row">
            <a id="open-admin" class="button primary block" href={room.adminUrl}>
              主催者画面を開く
              <ArrowIcon />
            </a>
          </div>
        </section>
      </div>
    </section>
  );
}
