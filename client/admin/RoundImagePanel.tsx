import { useRef, useState } from "preact/hooks";
import type { AdminState } from "../../src/shared/protocol";
import { ImageIcon, SwapIcon, TrashIcon } from "../lib/icons";
import { RoundImageButton, roundImageUrl } from "../lib/RoundImage";
import { deleteRoundImage, ImageError, prepareImage, StaleEpochError, uploadRoundImage } from "./image";

/** 画像として選べるファイル（image/* も足して、端末の写真の選択画面を出しやすくする） */
const ACCEPT = "image/jpeg,image/png,image/webp,image/*";

/**
 * 問題の画像（問題切替の行の下）。現在の問題では追加・差し替え・削除ができ、過去の問題は画像を見るだけ。
 * 送信中はボタンを押せなくし、切断中も押せない（判定ボタンと同じ）
 */
export function RoundImagePanel({
  state,
  adminToken,
  connected,
}: {
  state: AdminState;
  adminToken: string;
  connected: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<"upload" | "delete" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const editable = state.viewRound === state.currentRound;
  const image = state.image;
  if (!image && !editable) return null;

  const round = state.viewRound;
  const epoch = state.epoch;
  const run = async (kind: "upload" | "delete", task: () => Promise<void>) => {
    setBusy(kind);
    setError(null);
    try {
      await task();
    } catch (e) {
      // リセットと行き違った（この欄は第1問の欄に作り直される）ときは何も出さない
      if (e instanceof StaleEpochError) return;
      setError(e instanceof ImageError ? e.message : "画像を送れませんでした。もう一度お試しください");
    } finally {
      setBusy(null);
    }
  };

  const onFile = (file: File | undefined) => {
    if (input.current) input.current.value = "";
    if (!file) return;
    void run("upload", async () => uploadRoundImage(state.roomId, round, epoch, adminToken, await prepareImage(file)));
  };

  const onDelete = () => {
    if (!confirm(`第${round}問の画像を削除します。よろしいですか？`)) return;
    void run("delete", () => deleteRoundImage(state.roomId, round, epoch, adminToken));
  };

  const disabled = !connected || busy !== null;
  const fileInput = editable && (
    <input
      ref={input}
      type="file"
      accept={ACCEPT}
      hidden
      aria-hidden="true"
      tabIndex={-1}
      onChange={(ev) => onFile(ev.currentTarget.files?.[0])}
    />
  );
  const errorText = (
    <p class="error image-error" role="alert" hidden={!error}>
      {error ?? ""}
    </p>
  );

  if (!image) {
    return (
      <div class="image-panel">
        <button
          class="image-add"
          type="button"
          disabled={disabled}
          aria-busy={busy === "upload"}
          onClick={() => input.current?.click()}
        >
          <ImageIcon />
          {busy === "upload" ? "送信中…" : "画像を追加"}
        </button>
        {fileInput}
        {errorText}
      </div>
    );
  }

  return (
    <div class="image-panel">
      {/* biome-ignore lint/a11y/useSemanticElements: 見た目は横並びの 1 組（fieldset の既定の枠や余白を持ち込まない） */}
      <div class="image-group" role="group" aria-label="問題画像">
        <div class="image-thumb">
          <RoundImageButton src={roundImageUrl(state.roomId, round, image.rev)} variant="thumb" />
        </div>
        {editable && (
          <div class="image-actions">
            <button
              type="button"
              disabled={disabled}
              aria-busy={busy === "upload"}
              onClick={() => input.current?.click()}
            >
              <SwapIcon />
              {busy === "upload" ? "送信中…" : "差し替え"}
            </button>
            <button
              class="image-delete"
              type="button"
              disabled={disabled}
              aria-busy={busy === "delete"}
              onClick={onDelete}
            >
              <TrashIcon />
              {busy === "delete" ? "削除中…" : "削除"}
            </button>
          </div>
        )}
        {fileInput}
      </div>
      {errorText}
    </div>
  );
}
