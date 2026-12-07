import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, Eraser, Send, Trash2 } from 'lucide-react';
import { CanvasStroke } from '../../types';

const CANVAS_BG = '#000000';

const COLOR_DOTS = [
  '#FFFFFF',
  '#0084FF',
  '#31A24C',
  '#FBBF24',
  '#EF4444',
  '#A855F7',
];

const BRUSH_SIZES = [3, 7, 13];

interface PeerCanvasOverlayProps {
  room: string;
  peerName: string;
  strokes: CanvasStroke[];
  onEmitStroke: (stroke: CanvasStroke) => void;
  onClearBoard: (room: string) => void;
  onShareInChat: (imageDataUrl: string) => void;
  onClose: () => void;
}

export const PeerCanvasOverlay: React.FC<PeerCanvasOverlayProps> = ({
  room,
  peerName,
  strokes,
  onEmitStroke,
  onClearBoard,
  onShareInChat,
  onClose,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const lastPointRef = useRef<{ x: number; y: number } | null>(null);
  const isDrawingRef = useRef(false);
  const drawnCountRef = useRef(0);

  const [color, setColor] = useState(COLOR_DOTS[1]);
  const [sizeIdx, setSizeIdx] = useState(1);
  const [isEraser, setIsEraser] = useState(false);

  const brushWidth = BRUSH_SIZES[sizeIdx];

  const drawSegment = useCallback(
    (ctx: CanvasRenderingContext2D, seg: CanvasStroke, w: number, h: number) => {
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(seg.x0 * w, seg.y0 * h);
      ctx.lineTo(seg.x1 * w, seg.y1 * h);
      ctx.strokeStyle = seg.isEraser ? CANVAS_BG : seg.color;
      ctx.lineWidth = seg.width;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.stroke();
      ctx.restore();
    },
    []
  );

  const redrawAll = useCallback(
    (list: CanvasStroke[]) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const targetW = Math.max(1, Math.floor(rect.width * dpr));
      const targetH = Math.max(1, Math.floor(rect.height * dpr));

      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = CANVAS_BG;
      ctx.fillRect(0, 0, rect.width, rect.height);

      for (const seg of list) {
        drawSegment(ctx, seg, rect.width, rect.height);
      }
      drawnCountRef.current = list.length;
    },
    [drawSegment]
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    if (strokes.length < drawnCountRef.current || drawnCountRef.current === 0) {
      redrawAll(strokes);
      return;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    for (let i = drawnCountRef.current; i < strokes.length; i++) {
      drawSegment(ctx, strokes[i], rect.width, rect.height);
    }
    drawnCountRef.current = strokes.length;
  }, [strokes, redrawAll, drawSegment]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => redrawAll(strokes));
    ro.observe(el);
    return () => ro.disconnect();
  }, [redrawAll, strokes]);

  const getNormalizedPoint = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (clientY - rect.top) / rect.height)),
    };
  };

  const pushSegment = (from: { x: number; y: number }, to: { x: number; y: number }) => {
    const seg: CanvasStroke = {
      x0: Number(from.x.toFixed(4)),
      y0: Number(from.y.toFixed(4)),
      x1: Number(to.x.toFixed(4)),
      y1: Number(to.y.toFixed(4)),
      color: isEraser ? CANVAS_BG : color,
      width: isEraser ? Math.max(16, brushWidth * 2.5) : brushWidth,
      room,
      isEraser,
    };

    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (canvas && ctx) {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawSegment(ctx, seg, rect.width, rect.height);
    }

    onEmitStroke(seg);
  };

  const handleMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return;
    const pt = getNormalizedPoint(e.clientX, e.clientY);
    if (!pt) return;
    isDrawingRef.current = true;
    lastPointRef.current = pt;
    pushSegment(pt, { x: pt.x + 0.0004, y: pt.y + 0.0004 });
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!isDrawingRef.current || !lastPointRef.current) return;
    const pt = getNormalizedPoint(e.clientX, e.clientY);
    if (!pt) return;
    pushSegment(lastPointRef.current, pt);
    lastPointRef.current = pt;
  };

  const handleDrawEnd = () => {
    isDrawingRef.current = false;
    lastPointRef.current = null;
  };

  const handleTouchStart = (e: React.TouchEvent<HTMLCanvasElement>) => {
    if (e.touches.length === 0) return;
    const t = e.touches[0];
    const pt = getNormalizedPoint(t.clientX, t.clientY);
    if (!pt) return;
    isDrawingRef.current = true;
    lastPointRef.current = pt;
    pushSegment(pt, { x: pt.x + 0.0004, y: pt.y + 0.0004 });
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLCanvasElement>) => {
    if (!isDrawingRef.current || !lastPointRef.current || e.touches.length === 0) return;
    const t = e.touches[0];
    const pt = getNormalizedPoint(t.clientX, t.clientY);
    if (!pt) return;
    pushSegment(lastPointRef.current, pt);
    lastPointRef.current = pt;
  };

  const handleShareClick = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    // Compress slightly to JPEG so sharing over LAN & saving in IndexedDB is instant
    const dataUrl = canvas.toDataURL('image/jpeg', 0.88);
    onShareInChat(dataUrl);
  };

  return (
    <div
      ref={containerRef}
      className="fixed inset-0 z-40 bg-[#000000] w-full h-[100dvh] overflow-hidden"
      role="dialog"
      aria-modal="true"
      aria-label={`Live Canvas with ${peerName}`}
    >
      {/* 100% Full-Screen Drawing Surface */}
      <canvas
        ref={canvasRef}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleDrawEnd}
        onMouseLeave={handleDrawEnd}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleDrawEnd}
        onTouchCancel={handleDrawEnd}
        className="w-full h-full block canvas-touch-lock cursor-crosshair"
      />

      {/* Minimal Floating Top-Left Back Button */}
      <button
        type="button"
        onClick={onClose}
        className="fixed top-[max(12px,env(safe-area-inset-top))] left-3 z-50 w-10 h-10 rounded-full bg-[#1C1C1E]/85 backdrop-blur-md text-white hover:bg-[#2C2C2E] flex items-center justify-center shadow-lg transition-colors"
        aria-label="Back to chat"
      >
        <ArrowLeft className="w-5 h-5" />
      </button>

      {/* Compact Share Button (Top-Right) */}
      <button
        type="button"
        onClick={handleShareClick}
        className="fixed top-[max(12px,env(safe-area-inset-top))] right-3 z-50 h-8 px-3 rounded-full bg-[#0A84FF] hover:bg-[#0073E6] text-white text-[11px] font-semibold flex items-center gap-1 shadow-lg transition-colors whitespace-nowrap"
        aria-label="Share sketch in chat"
      >
        <Send className="w-3 h-3" />
        <span>Share</span>
      </button>

      {/* Ultra-Compact Floating Bottom Tool Pill */}
      <div className="fixed bottom-[max(12px,env(safe-area-inset-bottom))] left-1/2 -translate-x-1/2 z-50 rounded-full bg-[#1C1C1E]/90 backdrop-blur-md px-2.5 py-1.5 shadow-2xl flex items-center gap-1.5 max-w-[calc(100vw-24px)]">
        {/* Compact Color Dots */}
        <div className="flex items-center gap-1.5 px-1">
          {COLOR_DOTS.map((hex) => {
            const active = !isEraser && color === hex;
            return (
              <button
                key={hex}
                type="button"
                onClick={() => {
                  setColor(hex);
                  setIsEraser(false);
                }}
                style={{ backgroundColor: hex }}
                className={`w-5 h-5 rounded-full shrink-0 transition-transform ${
                  active
                    ? 'scale-115 ring-2 ring-white ring-offset-2 ring-offset-[#1C1C1E]'
                    : 'opacity-80 hover:opacity-100'
                }`}
                aria-label={`Color ${hex}`}
              />
            );
          })}
        </div>

        <span className="w-px h-4 bg-white/15 shrink-0" aria-hidden="true" />

        {/* Compact Brush Size Cycler */}
        <button
          type="button"
          onClick={() => {
            setSizeIdx((i) => (i + 1) % BRUSH_SIZES.length);
            setIsEraser(false);
          }}
          className="w-8 h-8 rounded-full hover:bg-white/10 flex items-center justify-center shrink-0 transition-colors"
          aria-label={`Brush size ${brushWidth}px`}
          title="Change brush thickness"
        >
          <span
            className="rounded-full"
            style={{
              width: `${Math.max(5, brushWidth)}px`,
              height: `${Math.max(5, brushWidth)}px`,
              backgroundColor: isEraser ? '#9CA3AF' : color,
            }}
          />
        </button>

        {/* Compact Eraser Toggle */}
        <button
          type="button"
          onClick={() => setIsEraser((v) => !v)}
          className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 transition-colors ${
            isEraser ? 'bg-[#0084FF] text-white' : 'text-neutral-300 hover:bg-white/10 hover:text-white'
          }`}
          aria-label="Eraser"
          title="Eraser"
        >
          <Eraser className="w-4 h-4" />
        </button>

        {/* Compact Clear Button */}
        <button
          type="button"
          onClick={() => onClearBoard(room)}
          className="w-8 h-8 rounded-full text-neutral-300 hover:bg-red-500/20 hover:text-red-400 flex items-center justify-center shrink-0 transition-colors"
          aria-label="Clear board"
          title="Clear board"
        >
          <Trash2 className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
};
