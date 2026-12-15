import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle, ArrowUpRight, Check, Circle, Eraser, Ruler, Redo2, Scaling, Square, Type, Undo2, X
} from 'lucide-react';
import {
  type AnnotationScale, type AnnotationShape, type ImageAnnotations, type ScaleUnit,
  computeScale, containRect, createShapeId, distancePx, formatDimension, imageToScreen, parseRealLength, screenToImage
} from '../lib/imageAnnotations';

interface Props {
  open: boolean;
  src: string;
  initial?: ImageAnnotations | null;
  readOnly?: boolean;
  onCancel(): void;
  onSave(result: { flattenedSrc: string; annotations: ImageAnnotations }): void;
}

type Tool = 'dimension' | 'calibrate' | 'arrow' | 'rect' | 'ellipse' | 'text';
type Snapshot = { shapes: AnnotationShape[]; scale?: AnnotationScale };
type Pending =
  | { kind: 'calibrate'; shape: Extract<AnnotationShape, { type: 'dimension' }> }
  | { kind: 'label'; shape: Extract<AnnotationShape, { type: 'dimension' }> }
  | { kind: 'text'; x: number; y: number };

const COLORS = [
  { value: '#ef4444', name: 'Rojo' },
  { value: '#facc15', name: 'Amarillo' },
  { value: '#22c55e', name: 'Verde' },
  { value: '#ffffff', name: 'Blanco' },
  { value: '#111827', name: 'Negro' }
];
const THICKNESS = [
  { mult: 1, name: 'Fino' },
  { mult: 2, name: 'Medio' },
  { mult: 3.5, name: 'Grueso' }
];
// El informe viaja como JSON en un push de máx. 1 MiB: se limita el tamaño exportado.
const MAX_EXPORT = 1600;

const TOOLS: { id: Tool; label: string; icon: React.ReactNode }[] = [
  { id: 'dimension', label: 'Cota', icon: <Ruler className="h-5 w-5" /> },
  { id: 'calibrate', label: 'Calibrar', icon: <Scaling className="h-5 w-5" /> },
  { id: 'arrow', label: 'Flecha', icon: <ArrowUpRight className="h-5 w-5" /> },
  { id: 'rect', label: 'Rectángulo', icon: <Square className="h-5 w-5" /> },
  { id: 'ellipse', label: 'Círculo', icon: <Circle className="h-5 w-5" /> },
  { id: 'text', label: 'Texto', icon: <Type className="h-5 w-5" /> }
];

const fontFor = (stroke: number) => Math.max(10, stroke * 6);

function drawLabel(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, color: string, stroke: number) {
  if (!text) return;
  const size = fontFor(stroke);
  ctx.font = `700 ${size}px system-ui, sans-serif`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  const w = ctx.measureText(text).width;
  const padX = size * 0.4;
  const h = size * 1.4;
  ctx.fillStyle = color === '#111827' ? 'rgba(255,255,255,0.88)' : 'rgba(15,23,42,0.82)';
  ctx.fillRect(x - w / 2 - padX, y - h / 2, w + padX * 2, h);
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
}

/** Dibuja en coordenadas de la imagen original (el ctx ya debe estar escalado). */
function drawShape(ctx: CanvasRenderingContext2D, s: AnnotationShape, scale?: AnnotationScale) {
  ctx.save();
  ctx.strokeStyle = s.color;
  ctx.fillStyle = s.color;
  ctx.lineWidth = s.stroke;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (s.type === 'text') {
    ctx.textAlign = 'left';
    const size = fontFor(s.stroke);
    ctx.font = `700 ${size}px system-ui, sans-serif`;
    ctx.textBaseline = 'middle';
    const w = ctx.measureText(s.text).width;
    const pad = size * 0.4;
    ctx.fillStyle = s.color === '#111827' ? 'rgba(255,255,255,0.88)' : 'rgba(15,23,42,0.82)';
    ctx.fillRect(s.x1, s.y1 - size * 0.7, w + pad * 2, size * 1.4);
    ctx.fillStyle = s.color;
    ctx.fillText(s.text, s.x1 + pad, s.y1);
  } else if (s.type === 'rect') {
    ctx.strokeRect(Math.min(s.x1, s.x2), Math.min(s.y1, s.y2), Math.abs(s.x2 - s.x1), Math.abs(s.y2 - s.y1));
  } else if (s.type === 'ellipse') {
    ctx.beginPath();
    ctx.ellipse((s.x1 + s.x2) / 2, (s.y1 + s.y2) / 2, Math.abs(s.x2 - s.x1) / 2, Math.abs(s.y2 - s.y1) / 2, 0, 0, Math.PI * 2);
    ctx.stroke();
  } else {
    ctx.beginPath();
    ctx.moveTo(s.x1, s.y1);
    ctx.lineTo(s.x2, s.y2);
    ctx.stroke();
    const ang = Math.atan2(s.y2 - s.y1, s.x2 - s.x1);
    if (s.type === 'arrow') {
      const head = s.stroke * 5;
      ctx.beginPath();
      ctx.moveTo(s.x2, s.y2);
      ctx.lineTo(s.x2 - head * Math.cos(ang - Math.PI / 6), s.y2 - head * Math.sin(ang - Math.PI / 6));
      ctx.moveTo(s.x2, s.y2);
      ctx.lineTo(s.x2 - head * Math.cos(ang + Math.PI / 6), s.y2 - head * Math.sin(ang + Math.PI / 6));
      ctx.stroke();
    } else {
      const tick = s.stroke * 3.5;
      const nx = -Math.sin(ang) * tick;
      const ny = Math.cos(ang) * tick;
      ctx.beginPath();
      ctx.moveTo(s.x1 - nx, s.y1 - ny);
      ctx.lineTo(s.x1 + nx, s.y1 + ny);
      ctx.moveTo(s.x2 - nx, s.y2 - ny);
      ctx.lineTo(s.x2 + nx, s.y2 + ny);
      ctx.stroke();
      const text = formatDimension(s, scale);
      // etiqueta desplazada perpendicularmente hacia arriba de la línea
      const off = fontFor(s.stroke) * 0.9 + s.stroke * 2;
      const mx = (s.x1 + s.x2) / 2 + Math.sin(ang) * off;
      const my = (s.y1 + s.y2) / 2 - Math.cos(ang) * off;
      drawLabel(ctx, text, mx, my, s.color, s.stroke);
    }
  }
  ctx.restore();
}

export default function ImageAnnotationEditor({ open, src, initial, readOnly = false, onCancel, onSave }: Props) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  // Puntero que dibuja la forma en curso: un segundo dedo no la altera.
  const activePointerRef = useRef<number | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);

  const [imgSize, setImgSize] = useState<{ w: number; h: number } | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [box, setBox] = useState({ w: 0, h: 0 });
  const [hist, setHist] = useState<Snapshot[]>([{ shapes: [] }]);
  const [idx, setIdx] = useState(0);
  const [tool, setTool] = useState<Tool>('dimension');
  const [color, setColor] = useState(COLORS[0].value);
  const [thickIdx, setThickIdx] = useState(1);
  const [draft, setDraft] = useState<AnnotationShape | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [realLen, setRealLen] = useState('');
  const [unit, setUnit] = useState<ScaleUnit>('cm');
  const [textValue, setTextValue] = useState('');
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  const current = hist[idx];
  const dirty = idx !== 0 || pending !== null || draft !== null;
  const requestClose = () => {
    if (!readOnly && dirty) setConfirmDiscard(true);
    else onCancel();
  };

  // Cargar imagen y estado inicial al abrir.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setImgSize(null);
    setLoadError(false);
    setPending(null);
    setDraft(null);
    setSaveError('');
    setConfirmDiscard(false);
    activePointerRef.current = null;
    setHist([{ shapes: initial?.shapes ? [...initial.shapes] : [], scale: initial?.scale }]);
    setIdx(0);
    setTool('dimension');
    const img = new Image();
    if (!src.startsWith('data:')) img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (cancelled) return;
      imgRef.current = img;
      setImgSize({ w: img.naturalWidth, h: img.naturalHeight });
    };
    img.onerror = () => { if (!cancelled) setLoadError(true); };
    img.src = src;
    // Foco en el diálogo para teclado y lectores de pantalla.
    requestAnimationFrame(() => dialogRef.current?.focus());
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, src]);

  // Dimensionar el canvas al contenedor.
  useEffect(() => {
    if (!open || !wrapRef.current) return;
    const el = wrapRef.current;
    const update = () => setBox({ w: el.clientWidth, h: el.clientHeight });
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [open, imgSize]);

  const strokeFor = useCallback((mult: number) => {
    if (!imgSize) return 2;
    return (Math.max(imgSize.w, imgSize.h) / 700) * mult;
  }, [imgSize]);

  // Redibujar.
  useEffect(() => {
    const canvas = canvasRef.current;
    const img = imgRef.current;
    if (!open || !canvas || !img || !imgSize || box.w === 0) return;
    const dpr = window.devicePixelRatio || 1;
    const targetW = Math.round(box.w * dpr);
    const targetH = Math.round(box.h * dpr);
    // Reasignar el tamaño reinicia el buffer: solo cuando cambia.
    if (canvas.width !== targetW) canvas.width = targetW;
    if (canvas.height !== targetH) canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, box.w, box.h);
    const { k, offX, offY, w, h } = containRect({ left: 0, top: 0, width: box.w, height: box.h }, imgSize.w, imgSize.h);
    ctx.drawImage(img, offX, offY, w, h);
    ctx.save();
    ctx.translate(offX, offY);
    ctx.scale(k, k);
    ctx.beginPath();
    ctx.rect(0, 0, imgSize.w, imgSize.h);
    ctx.clip();
    current.shapes.forEach(s => drawShape(ctx, s, current.scale));
    if (pending?.kind !== 'text') {
      const live = draft ?? (pending ? pending.shape : null);
      if (live) drawShape(ctx, live, current.scale);
    }
    ctx.restore();
  }, [open, imgSize, box, current, draft, pending]);

  const commit = (next: Snapshot) => {
    setHist(h => [...h.slice(0, idx + 1), next]);
    setIdx(i => i + 1);
  };

  const pointFromEvent = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return screenToImage(
      { x: e.clientX - r.left, y: e.clientY - r.top },
      { left: 0, top: 0, width: r.width, height: r.height },
      imgSize!.w, imgSize!.h
    );
  };

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (readOnly || !imgSize || pending || draft || activePointerRef.current !== null) return;
    e.preventDefault();
    const p = pointFromEvent(e);
    if (tool === 'text') {
      setTextValue('');
      setPending({ kind: 'text', x: p.x, y: p.y });
      return;
    }
    activePointerRef.current = e.pointerId;
    e.currentTarget.setPointerCapture(e.pointerId);
    const stroke = strokeFor(THICKNESS[thickIdx].mult);
    const type = tool === 'calibrate' ? 'dimension' : tool;
    setDraft({ id: createShapeId(), type, x1: p.x, y1: p.y, x2: p.x, y2: p.y, color, stroke } as AnnotationShape);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!draft || draft.type === 'text' || !imgSize || e.pointerId !== activePointerRef.current) return;
    const p = pointFromEvent(e);
    setDraft({ ...draft, x2: p.x, y2: p.y });
  };

  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.pointerId !== activePointerRef.current) return;
    activePointerRef.current = null;
    if (!draft || draft.type === 'text') return;
    const d = draft;
    setDraft(null);
    const minLen = Math.max(imgSize!.w, imgSize!.h) * 0.008;
    if (distancePx(d) < minLen) return;
    setFormError('');
    if (tool === 'calibrate' && d.type === 'dimension') {
      setRealLen('');
      setPending({ kind: 'calibrate', shape: d });
    } else if (d.type === 'dimension' && !current.scale) {
      setTextValue('');
      setPending({ kind: 'label', shape: d });
    } else {
      commit({ shapes: [...current.shapes, d], scale: current.scale });
    }
  };

  const confirmPending = () => {
    if (!pending) return;
    if (pending.kind === 'calibrate') {
      const parsed = parseRealLength(realLen);
      if ('error' in parsed) {
        setFormError(parsed.error);
        return;
      }
      try {
        const scale = computeScale(distancePx(pending.shape), parsed.value, unit);
        commit({ shapes: [...current.shapes, pending.shape], scale });
        setPending(null);
      } catch {
        setFormError('Ingrese un largo real mayor que cero.');
      }
    } else if (pending.kind === 'label') {
      const label = textValue.trim();
      commit({ shapes: [...current.shapes, label ? { ...pending.shape, label } : pending.shape], scale: current.scale });
      setPending(null);
    } else {
      const text = textValue.trim();
      if (text) {
        const shape: AnnotationShape = {
          id: createShapeId(), type: 'text', x1: pending.x, y1: pending.y, text, color,
          stroke: strokeFor(THICKNESS[thickIdx].mult)
        };
        commit({ shapes: [...current.shapes, shape], scale: current.scale });
      }
      setPending(null);
    }
  };

  const undo = () => setIdx(i => Math.max(0, i - 1));
  const redo = () => setIdx(i => Math.min(hist.length - 1, i + 1));
  const clearAll = () => {
    if (current.shapes.length === 0 && !current.scale) return;
    commit({ shapes: [] });
  };

  const save = async () => {
    const img = imgRef.current;
    if (!img || !imgSize) return;
    setSaving(true);
    setSaveError('');
    try {
      const k = Math.min(1, MAX_EXPORT / Math.max(imgSize.w, imgSize.h));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(imgSize.w * k);
      canvas.height = Math.round(imgSize.h * k);
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('canvas');
      // JPEG no tiene transparencia: fondo blanco para PNG/WebP con canal alfa.
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      ctx.scale(k, k);
      current.shapes.forEach(s => drawShape(ctx, s, current.scale));
      const flattenedSrc = canvas.toDataURL('image/jpeg', 0.8);
      const annotations: ImageAnnotations = {
        version: 1, width: imgSize.w, height: imgSize.h, shapes: current.shapes,
        ...(current.scale ? { scale: current.scale } : {})
      };
      onSave({ flattenedSrc, annotations });
    } catch {
      setSaveError('No se pudo exportar la imagen. Si la foto proviene de otro servidor, vuelva a cargarla.');
    } finally {
      setSaving(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (confirmDiscard) setConfirmDiscard(false);
      else if (pending) setPending(null);
      else requestClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const textPos = useMemo(() => {
    if (pending?.kind !== 'text' || !imgSize) return null;
    const p = imageToScreen({ x: pending.x, y: pending.y }, { left: 0, top: 0, width: box.w, height: box.h }, imgSize.w, imgSize.h);
    return { left: Math.min(Math.max(p.x, 8), Math.max(8, box.w - 220)), top: Math.min(Math.max(p.y, 8), Math.max(8, box.h - 56)) };
  }, [pending, imgSize, box]);

  if (!open) return null;

  const iconBtn = 'flex h-11 w-11 items-center justify-center rounded-xl transition-colors disabled:opacity-30';
  const hint = readOnly ? 'Vista de anotaciones (solo lectura)' : current.scale
    ? `Escala calibrada (${current.scale.unit}). Medidas aproximadas.`
    : 'Sin calibrar: las cotas piden un texto. Use Calibrar para medir.';

  return (
    <div ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label="Editor de anotaciones y cotas" className="fixed inset-0 z-[100] flex flex-col bg-slate-950 text-white outline-none">
      <div className="flex items-center justify-between gap-2 border-b border-white/10 px-3 py-2">
        <button type="button" aria-label="Cerrar sin guardar" title="Cerrar sin guardar" onClick={requestClose} className={`${iconBtn} bg-white/10 hover:bg-white/20`}>
          <X className="h-5 w-5" />
        </button>
        <div className="min-w-0 flex-1 text-center">
          <p className="text-[10px] font-black uppercase tracking-widest">Anotar / cotas</p>
          <p className="truncate text-[10px] text-slate-400">{hint}</p>
        </div>
        {!readOnly ? (
          <button type="button" aria-label="Guardar anotaciones" title="Guardar anotaciones" onClick={save} disabled={saving || !imgSize || pending !== null}
            className="flex h-11 items-center gap-1 rounded-xl bg-blue-600 px-4 text-[11px] font-black uppercase hover:bg-blue-500 disabled:opacity-40">
            <Check className="h-4 w-4" /> Guardar
          </button>
        ) : <div className="w-11" />}
      </div>

      {!readOnly && (
        <div className="flex flex-wrap items-center gap-1 border-b border-white/10 px-3 py-2">
          {TOOLS.map(t => (
            <button key={t.id} type="button" aria-label={t.label} title={t.label} aria-pressed={tool === t.id}
              onClick={() => setTool(t.id)}
              className={`${iconBtn} ${tool === t.id ? 'bg-blue-600' : 'bg-white/10 hover:bg-white/20'}`}>
              {t.icon}
            </button>
          ))}
          <span className="mx-1 h-6 w-px bg-white/20" />
          {COLORS.map(c => (
            <button key={c.value} type="button" aria-label={`Color ${c.name}`} title={`Color ${c.name}`} aria-pressed={color === c.value}
              onClick={() => setColor(c.value)}
              className={`h-8 w-8 rounded-full border-2 ${color === c.value ? 'border-blue-400 ring-2 ring-blue-400/50' : 'border-white/40'}`}
              style={{ backgroundColor: c.value }} />
          ))}
          <span className="mx-1 h-6 w-px bg-white/20" />
          {THICKNESS.map((t, i) => (
            <button key={t.name} type="button" aria-label={`Grosor ${t.name}`} title={`Grosor ${t.name}`} aria-pressed={thickIdx === i}
              onClick={() => setThickIdx(i)}
              className={`${iconBtn} ${thickIdx === i ? 'bg-blue-600' : 'bg-white/10 hover:bg-white/20'}`}>
              <span className="rounded-full bg-white" style={{ width: 16, height: 2 + i * 2 }} />
            </button>
          ))}
          <span className="mx-1 h-6 w-px bg-white/20" />
          <button type="button" aria-label="Deshacer" title="Deshacer" onClick={undo} disabled={idx === 0} className={`${iconBtn} bg-white/10 hover:bg-white/20`}><Undo2 className="h-5 w-5" /></button>
          <button type="button" aria-label="Rehacer" title="Rehacer" onClick={redo} disabled={idx >= hist.length - 1} className={`${iconBtn} bg-white/10 hover:bg-white/20`}><Redo2 className="h-5 w-5" /></button>
          <button type="button" aria-label="Borrar todo" title="Borrar todo" onClick={clearAll} disabled={current.shapes.length === 0 && !current.scale} className={`${iconBtn} bg-white/10 hover:bg-red-600`}><Eraser className="h-5 w-5" /></button>
        </div>
      )}

      {confirmDiscard && (
        <div role="alertdialog" aria-label="Descartar cambios" className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-400/30 bg-amber-900/60 px-3 py-2 text-xs">
          <span>Hay anotaciones sin guardar. ¿Descartarlas?</span>
          <span className="flex gap-2">
            <button type="button" autoFocus onClick={() => setConfirmDiscard(false)} className="h-9 rounded-lg bg-white/10 px-3 font-bold">Seguir editando</button>
            <button type="button" onClick={onCancel} className="h-9 rounded-lg bg-red-600 px-3 font-bold">Descartar</button>
          </span>
        </div>
      )}

      <div ref={wrapRef} className="relative min-h-0 flex-1 overflow-hidden">
        {loadError && <p className="absolute inset-0 flex items-center justify-center text-sm text-red-300">No se pudo cargar la imagen.</p>}
        {!imgSize && !loadError && <p className="absolute inset-0 flex items-center justify-center text-sm text-slate-400">Cargando imagen...</p>}
        <canvas
          ref={canvasRef}
          aria-label="Lienzo de anotación"
          style={{ width: box.w, height: box.h, touchAction: 'none' }}
          className="absolute inset-0 block"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={e => {
            if (e.pointerId !== activePointerRef.current) return;
            activePointerRef.current = null;
            setDraft(null);
          }}
        />

        {pending?.kind === 'text' && textPos && (
          <form className="absolute flex items-center gap-1 rounded-xl bg-slate-900 p-2 shadow-xl" style={textPos}
            onSubmit={e => { e.preventDefault(); confirmPending(); }}>
            <input autoFocus value={textValue} onChange={e => setTextValue(e.target.value)} aria-label="Texto de la etiqueta" placeholder="Texto..."
              className="h-9 w-40 rounded-lg bg-white/10 px-2 text-sm outline-none" />
            <button type="submit" aria-label="Aceptar texto" title="Aceptar texto" className="flex h-9 w-9 items-center justify-center rounded-lg bg-blue-600"><Check className="h-4 w-4" /></button>
            <button type="button" aria-label="Cancelar texto" title="Cancelar texto" onClick={() => setPending(null)} className="flex h-9 w-9 items-center justify-center rounded-lg bg-white/10"><X className="h-4 w-4" /></button>
          </form>
        )}

        {pending && pending.kind !== 'text' && (
          <form className="absolute inset-x-2 bottom-2 mx-auto max-w-md space-y-2 rounded-2xl bg-slate-900 p-3 shadow-xl"
            onSubmit={e => { e.preventDefault(); confirmPending(); }}>
            {pending.kind === 'calibrate' ? (
              <>
                <p className="text-xs font-bold">Largo real de la línea trazada</p>
                <div className="flex gap-2">
                  <input autoFocus inputMode="decimal" value={realLen} onChange={e => setRealLen(e.target.value)} aria-label="Largo real" placeholder="Ej: 60"
                    className="h-10 min-w-0 flex-1 rounded-lg bg-white/10 px-3 text-sm outline-none" />
                  <select value={unit} onChange={e => setUnit(e.target.value as ScaleUnit)} aria-label="Unidad"
                    className="h-10 rounded-lg bg-white/10 px-2 text-sm outline-none">
                    <option value="mm" className="text-black">mm</option>
                    <option value="cm" className="text-black">cm</option>
                    <option value="m" className="text-black">m</option>
                  </select>
                </div>
                <p className="flex items-start gap-1 text-[11px] text-amber-300">
                  <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
                  La medida solo es válida si el objeto de referencia está en el mismo plano y a la misma distancia que lo medido.
                </p>
                {formError && <p className="text-[11px] text-red-300">{formError}</p>}
              </>
            ) : (
              <>
                <p className="text-xs font-bold">Texto de la cota (opcional)</p>
                <input autoFocus value={textValue} onChange={e => setTextValue(e.target.value)} aria-label="Texto de la cota" placeholder="Ej: 1,2 m"
                  className="h-10 w-full rounded-lg bg-white/10 px-3 text-sm outline-none" />
              </>
            )}
            <div className="flex justify-end gap-2">
              <button type="button" aria-label="Cancelar" title="Cancelar" onClick={() => setPending(null)} className="h-9 rounded-lg bg-white/10 px-3 text-xs font-bold">Cancelar</button>
              <button type="submit" aria-label="Aceptar" title="Aceptar" className="h-9 rounded-lg bg-blue-600 px-3 text-xs font-bold">Aceptar</button>
            </div>
          </form>
        )}
      </div>
      {saveError && <p role="alert" className="bg-red-900/60 px-3 py-2 text-xs text-red-100">{saveError}</p>}
    </div>
  );
}
