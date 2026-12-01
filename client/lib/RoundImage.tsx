// 問題の画像: 画像のボタン（押すと拡大表示）と、参加者・主催者で共通の拡大表示（ビューア）
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { ExpandIcon, MinusIcon, PlusIcon } from "./icons";

/** 問題の画像の URL。rev が変わると URL も変わるので、サーバーは長くキャッシュさせる */
export function roundImageUrl(roomId: string, round: number, rev: number): string {
  return `/api/rooms/${roomId}/rounds/${round}/image?v=${rev}`;
}

/**
 * 画像のボタン。variant は question（参加者の問題の下）・thumb（主催者のサムネイル）。
 * 押すと拡大表示を開き、閉じたらこのボタンにフォーカスを戻す
 */
export function RoundImageButton({ src, variant }: { src: string; variant: "question" | "thumb" }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={button}
        type="button"
        class={`image-button ${variant}`}
        aria-label="画像を拡大"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <img src={src} alt="問題の画像" decoding="async" draggable={false} />
        <span class="image-expand" aria-hidden="true">
          <ExpandIcon />
        </span>
      </button>
      {open && (
        <ImageViewer
          src={src}
          onClose={() => {
            setOpen(false);
            button.current?.focus();
          }}
        />
      )}
    </>
  );
}

const MIN_SCALE = 1;
const MAX_SCALE = 5;
/** ダブルタップ・ダブルクリックで切り替える倍率 */
const DOUBLE_SCALE = 2;
/** PC の −・＋ ボタンの 1 回の倍率 */
const STEP_SCALE = 1.25;
/** これより動いたらタップではなくドラッグとみなす（px） */
const TAP_SLOP = 8;
/** ダブルタップとみなす間隔（ms）と距離（px） */
const DOUBLE_TAP_MS = 300;
const DOUBLE_TAP_SLOP = 30;

interface View {
  /** 倍率（1 = 枠に収めた大きさ） */
  s: number;
  /** 枠の中央からのずれ（px） */
  x: number;
  y: number;
}

interface Point {
  x: number;
  y: number;
}

/** 1 回の操作（最初の指・ボタンを置いてから全部離すまで） */
interface Gesture {
  start: Point;
  last: Point;
  /** ドラッグ・ピンチをした（タップではない） */
  moved: boolean;
  /** 置いたのが画像の外（背景）だった */
  onBackdrop: boolean;
  /** ピンチの開始時の 2 本の指の距離・倍率と、直前の中点 */
  pinch: { dist: number; scale: number; mid: Point } | null;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const midpoint = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

/**
 * 拡大表示。モーダルの <dialog> で、閉じるボタンは置かない（画像の外をタップ・クリック、または Esc で閉じる）。
 * 拡大・移動は transform で行う: タッチはピンチと 1 本指のドラッグ、PC はホイール（トラックパッドのピンチを含む）と
 * ドラッグ。ダブルタップ・ダブルクリックで枠に収めた大きさと 2 倍を切り替える。倍率は 1〜5 倍、移動は画像が枠から
 * 外れない範囲に限る。ドラッグ・ピンチの終わりは背景のタップとみなさない（移動で閉じない）
 */
function ImageViewer({ src, onClose }: { src: string; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const img = useRef<HTMLImageElement>(null);
  const view = useRef<View>({ s: 1, x: 0, y: 0 });
  /** 枠に収めたときの画像の大きさ（px） */
  const base = useRef({ w: 0, h: 0 });
  const [scale, setScale] = useState(1);

  const apply = (next: View) => {
    const f = frame.current;
    const s = clamp(next.s, MIN_SCALE, MAX_SCALE);
    // 画像が枠より大きい分だけ動かせる（小さい向きは中央に固定）。元の大きさ（1 倍）では画像は枠に収まって
    // 動かせないので、枠の外の背景（閉じるためにタップする所）は必ず残る
    const maxX = f ? Math.max(0, (base.current.w * s - f.clientWidth) / 2) : 0;
    const maxY = f ? Math.max(0, (base.current.h * s - f.clientHeight) / 2) : 0;
    const v = { s, x: clamp(next.x, -maxX, maxX), y: clamp(next.y, -maxY, maxY) };
    view.current = v;
    if (img.current) img.current.style.transform = `translate(${v.x}px, ${v.y}px) scale(${v.s})`;
    setScale(v.s);
  };

  /** 画面上の点（clientX・clientY）を動かさずに倍率を変える */
  const zoomAt = (nextScale: number, at: Point) => {
    const f = frame.current;
    if (!f) return;
    const r = f.getBoundingClientRect();
    const qx = at.x - (r.left + r.width / 2);
    const qy = at.y - (r.top + r.height / 2);
    const v = view.current;
    const s = clamp(nextScale, MIN_SCALE, MAX_SCALE);
    const k = s / v.s;
    apply({ s, x: qx - k * (qx - v.x), y: qy - k * (qy - v.y) });
  };

  const frameCenter = (): Point => {
    const r = frame.current?.getBoundingClientRect();
    return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : { x: 0, y: 0 };
  };

  /** 画像を枠に収める大きさを決める（読み込み時・画面の大きさが変わったとき） */
  const fitToFrame = () => {
    const f = frame.current;
    const i = img.current;
    if (!f || !i?.naturalWidth || !i.naturalHeight) return;
    const k = Math.min(f.clientWidth / i.naturalWidth, f.clientHeight / i.naturalHeight);
    base.current = { w: i.naturalWidth * k, h: i.naturalHeight * k };
    i.style.width = `${base.current.w}px`;
    i.style.height = `${base.current.h}px`;
    apply(view.current);
  };

  const close = () => dialog.current?.close();

  useLayoutEffect(() => {
    const d = dialog.current;
    if (!d) return;
    d.showModal();
    // 後ろのページをスクロールさせない
    document.documentElement.classList.add("viewer-open");
    if (img.current?.complete) fitToFrame();

    const pointers = new Map<number, Point>();
    let gesture: Gesture | null = null;
    let lastTap: { time: number; at: Point } | null = null;
    /**
     * 背景をタップした。閉じるのは続く click で行う（pointerup で閉じると、その click が後ろのページ
     * （画像のボタンなど）に届いてしまう）
     */
    let closeOnClick = false;

    const onImage = (p: Point) => {
      const r = img.current?.getBoundingClientRect();
      return Boolean(r && p.x >= r.left && p.x <= r.right && p.y >= r.top && p.y <= r.bottom);
    };
    const inControls = (target: EventTarget | null) =>
      target instanceof Element && target.closest(".viewer-controls") !== null;

    const startPinch = () => {
      const [a, b] = [...pointers.values()];
      if (!gesture || !a || !b) return;
      gesture.pinch = { dist: Math.max(1, distance(a, b)), scale: view.current.s, mid: midpoint(a, b) };
      gesture.moved = true;
    };

    const onDown = (e: PointerEvent) => {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      closeOnClick = false;
      if (inControls(e.target)) return;
      e.preventDefault();
      d.setPointerCapture?.(e.pointerId);
      const p = { x: e.clientX, y: e.clientY };
      pointers.set(e.pointerId, p);
      if (pointers.size === 1 || !gesture) {
        gesture = { start: p, last: p, moved: false, onBackdrop: !onImage(p), pinch: null };
      } else if (pointers.size === 2) {
        startPinch();
      }
    };

    const onMove = (e: PointerEvent) => {
      if (!pointers.has(e.pointerId) || !gesture) return;
      const p = { x: e.clientX, y: e.clientY };
      pointers.set(e.pointerId, p);
      if (gesture.pinch && pointers.size >= 2) {
        const [a, b] = [...pointers.values()];
        if (!a || !b) return;
        const mid = midpoint(a, b);
        const v = view.current;
        // 中点の移動の分だけ動かしてから、中点を中心に倍率を変える
        apply({ s: v.s, x: v.x + mid.x - gesture.pinch.mid.x, y: v.y + mid.y - gesture.pinch.mid.y });
        zoomAt((gesture.pinch.scale * distance(a, b)) / gesture.pinch.dist, mid);
        gesture.pinch.mid = mid;
        return;
      }
      if (!gesture.moved && distance(p, gesture.start) > TAP_SLOP) gesture.moved = true;
      if (gesture.moved) {
        const v = view.current;
        apply({ s: v.s, x: v.x + p.x - gesture.last.x, y: v.y + p.y - gesture.last.y });
      }
      gesture.last = p;
    };

    const onTap = (p: Point, startedOnBackdrop: boolean) => {
      // 背景のタップ（置いた所も離した所も画像の外）で閉じる
      if (startedOnBackdrop && !onImage(p)) {
        closeOnClick = true;
        return;
      }
      if (startedOnBackdrop) return;
      const now = performance.now();
      if (lastTap && now - lastTap.time < DOUBLE_TAP_MS && distance(p, lastTap.at) < DOUBLE_TAP_SLOP) {
        lastTap = null;
        if (view.current.s > MIN_SCALE + 0.01) apply({ s: MIN_SCALE, x: 0, y: 0 });
        else zoomAt(DOUBLE_SCALE, p);
        return;
      }
      lastTap = { time: now, at: p };
    };

    const onUp = (e: PointerEvent) => {
      if (!pointers.delete(e.pointerId) || !gesture) return;
      const remaining = [...pointers.values()];
      if (remaining.length === 1 && remaining[0]) {
        // ピンチから 1 本指に戻ったら、残った指の位置からドラッグを続ける
        gesture.pinch = null;
        gesture.last = remaining[0];
        return;
      }
      if (remaining.length >= 2) {
        startPinch();
        return;
      }
      const g = gesture;
      gesture = null;
      if (e.type === "pointerup" && !g.moved) onTap({ x: e.clientX, y: e.clientY }, g.onBackdrop);
    };

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      // トラックパッドのピンチは ctrlKey 付きのホイールとして届く（細かい値なので強めに効かせる）
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
      const k = e.ctrlKey ? 0.01 : 0.002;
      zoomAt(view.current.s * Math.exp(-e.deltaY * unit * k), { x: e.clientX, y: e.clientY });
    };

    const onClick = () => {
      if (!closeOnClick) return;
      closeOnClick = false;
      close();
    };

    const onResize = () => fitToFrame();

    d.addEventListener("pointerdown", onDown);
    d.addEventListener("pointermove", onMove);
    d.addEventListener("pointerup", onUp);
    d.addEventListener("pointercancel", onUp);
    d.addEventListener("click", onClick);
    d.addEventListener("wheel", onWheel, { passive: false });
    window.addEventListener("resize", onResize);
    return () => {
      d.removeEventListener("pointerdown", onDown);
      d.removeEventListener("pointermove", onMove);
      d.removeEventListener("pointerup", onUp);
      d.removeEventListener("pointercancel", onUp);
      d.removeEventListener("click", onClick);
      d.removeEventListener("wheel", onWheel);
      window.removeEventListener("resize", onResize);
      document.documentElement.classList.remove("viewer-open");
    };
  }, []);

  const percent = `${Math.round(scale * 100)}%`;
  const zoomed = scale > MIN_SCALE + 0.005;
  return (
    <dialog
      ref={dialog}
      class="viewer"
      aria-label="問題画像"
      // 開いたらダイアログ自身にフォーカスする（PC の −・＋ ボタンに当てない）
      autofocus
      tabIndex={-1}
      onClose={() => {
        document.documentElement.classList.remove("viewer-open");
        onClose();
      }}
    >
      <div ref={frame} class="viewer-frame">
        <img ref={img} src={src} alt="問題の画像" draggable={false} onLoad={fitToFrame} />
      </div>
      {/* 狭い画面: 拡大しているときだけ倍率を出す */}
      <output class="viewer-zoom" aria-live="polite" hidden={!zoomed}>
        {percent}
      </output>
      {/* PC: −・倍率・＋ */}
      {/* biome-ignore lint/a11y/useSemanticElements: 見た目は 1 つの箱（fieldset の既定の枠や余白を持ち込まない） */}
      <div class="viewer-controls" role="group" aria-label="拡大率">
        <button
          type="button"
          aria-label="縮小"
          title="縮小"
          disabled={!zoomed}
          onClick={() => zoomAt(view.current.s / STEP_SCALE, frameCenter())}
        >
          <MinusIcon />
        </button>
        <output aria-live="polite">{percent}</output>
        <button
          type="button"
          aria-label="拡大"
          title="拡大"
          disabled={scale >= MAX_SCALE - 0.005}
          onClick={() => zoomAt(view.current.s * STEP_SCALE, frameCenter())}
        >
          <PlusIcon />
        </button>
      </div>
    </dialog>
  );
}
