import { useEffect, useMemo, useRef, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import {
  AlertTriangle, ChevronRight, FileImage, Folder, FolderOpen, HardDrive, Pencil, Plus, Share2, ShieldCheck, Trash2
} from "lucide-react";
import { useAuth } from "../context/AuthContext";
import { confirmAction } from "../lib/confirmAction";
import {
  ArchivoLocal, archivosDB, borrarArchivo, exportarArchivo, guardarArchivo, renombrarArchivo
} from "../lib/archivosLocales/almacen";
import { arbolDeCarpetas, carpetaSugerida, formatoTamano, NodoCarpeta, nombreSugerido } from "../lib/archivosLocales/nombres";
import { estadoAlmacenamiento, EstadoAlmacenamiento, solicitarPersistencia } from "../lib/archivosLocales/persistencia";

const campo = "w-full p-2.5 rounded-xl border border-slate-200 text-sm font-medium focus:ring-2 focus:ring-blue-500 bg-white";
const boton = "px-3 py-2 rounded-xl text-xs font-bold uppercase tracking-wider transition active:scale-95 inline-flex items-center gap-1.5";

const marcaDeTiempo = (d = new Date()) =>
  `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}-` +
  `${String(d.getHours()).padStart(2, "0")}${String(d.getMinutes()).padStart(2, "0")}${String(d.getSeconds()).padStart(2, "0")}`;

export default function ArchivosEquipo() {
  const { user } = useAuth();
  const clienteId = localStorage.getItem("active_client") || (user as any)?.cliente_id || "";
  const usuarioId = user?.id || "";
  const [carpeta, setCarpeta] = useState<string>("");
  const [estado, setEstado] = useState<EstadoAlmacenamiento | null>(null);
  const [mensaje, setMensaje] = useState("");
  const entrada = useRef<HTMLInputElement>(null);

  const archivos = useLiveQuery(
    async () => (usuarioId && clienteId
      ? (await archivosDB.archivos.where("[usuario_id+cliente_id]").equals([usuarioId, clienteId]).toArray())
          .sort((a, b) => b.creado_en - a.creado_en)
      : []),
    [usuarioId, clienteId]
  ) || [];

  useEffect(() => { void estadoAlmacenamiento().then(setEstado); }, [archivos.length]);

  const arbol = useMemo(() => arbolDeCarpetas(archivos.map((a) => a.carpeta)), [archivos]);
  const visibles = archivos.filter((a) => !carpeta || a.carpeta === carpeta || a.carpeta.startsWith(`${carpeta}/`));
  const sinPdf = archivos.filter((a) => !a.en_pdf).length;
  const ocupado = archivos.reduce((s, a) => s + a.tamano, 0);

  const agregar = async (lista: FileList | null) => {
    if (!lista || !usuarioId || !clienteId) return;
    const destino = carpeta || carpetaSugerida({ cliente: clienteId, ubicacion: "Fotos de terreno" });
    let n = 0;
    for (const archivo of Array.from(lista)) {
      const ext = archivo.name.includes(".") ? archivo.name.split(".").pop() : "jpg";
      await guardarArchivo({
        usuario_id: usuarioId, cliente_id: clienteId, contenido: archivo, carpeta: destino,
        nombre: nombreSugerido({ documento: "FOTO", referencia: marcaDeTiempo(), extension: ext })
      });
      n++;
    }
    setMensaje(`${n} ${n === 1 ? "foto guardada" : "fotos guardadas"} en ${destino}`);
    if (entrada.current) entrada.current.value = "";
  };

  const pedirPersistencia = async () => {
    const r = await solicitarPersistencia();
    setEstado(await estadoAlmacenamiento());
    setMensaje(r ? "El navegador mantendrá las fotos aunque falte espacio" : "El navegador no aceptó guardar de forma persistente. Instale la aplicación en la pantalla de inicio y vuelva a intentarlo");
  };

  if (!usuarioId || !clienteId) {
    return <div className="p-8 text-slate-500">Inicie sesión y elija un cliente para ver los archivos de este equipo.</div>;
  }

  return (
    <div className="p-6 md:p-8 space-y-6 bg-slate-50 min-h-screen text-slate-800">
      <header className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-slate-200 pb-5">
        <div>
          <h1 className="text-2xl md:text-3xl font-black text-slate-900 tracking-tight flex items-center gap-2">
            <HardDrive className="w-8 h-8 text-blue-600" /> Archivos del equipo
          </h1>
          <p className="text-slate-500 font-medium max-w-2xl">
            Las fotos quedan solo en este equipo. Lo que se sincroniza es el PDF del documento. Exporte las que quiera conservar fuera de la aplicación.
          </p>
        </div>
        <div>
          <input ref={entrada} id="archivos-agregar" type="file" accept="image/*" multiple className="sr-only" onChange={(e) => agregar(e.target.files)} />
          <label htmlFor="archivos-agregar" className="cursor-pointer bg-blue-600 text-white px-5 py-3 rounded-2xl font-bold tracking-wider hover:bg-blue-700 transition inline-flex items-center gap-2">
            <Plus className="w-4 h-4" /> Agregar fotos
          </label>
        </div>
      </header>

      <section aria-label="Estado del almacenamiento" className="grid gap-3 sm:grid-cols-3">
        <div className="bg-white rounded-3xl border border-slate-200/80 p-4">
          <p className="text-[10px] font-black uppercase tracking-widest text-slate-500">Fotos de este cliente</p>
          <p className="text-2xl font-black tabular-nums">{archivos.length}</p>
          <p className="text-xs text-slate-500">{formatoTamano(ocupado)}{estado?.usado != null && estado?.cuota ? ` · navegador: ${formatoTamano(estado.usado)} de ${formatoTamano(estado.cuota)}` : ""}</p>
        </div>
        <div className={`rounded-3xl border p-4 ${sinPdf ? "bg-amber-50 border-amber-200" : "bg-white border-slate-200/80"}`}>
          <p className="text-[10px] font-black uppercase tracking-widest text-slate-500">Sin PDF todavía</p>
          <p className="text-2xl font-black tabular-nums">{sinPdf}</p>
          <p className="text-xs text-slate-600">{sinPdf ? "Si se pierde el equipo, estas fotos se pierden" : "Todas están dentro de un PDF"}</p>
        </div>
        <div className={`rounded-3xl border p-4 ${estado?.persistente ? "bg-white border-slate-200/80" : "bg-amber-50 border-amber-200"}`}>
          <p className="text-[10px] font-black uppercase tracking-widest text-slate-500">Protección del navegador</p>
          {estado?.persistente
            ? <p className="text-sm font-bold text-green-700 flex items-center gap-1 mt-1"><ShieldCheck className="w-4 h-4" /> Almacenamiento persistente</p>
            : <>
                <p className="text-sm font-bold text-amber-700 flex items-center gap-1 mt-1"><AlertTriangle className="w-4 h-4" /> El navegador puede borrar las fotos si falta espacio</p>
                <button className={`${boton} mt-2 bg-amber-100 text-amber-800 hover:bg-amber-200`} onClick={pedirPersistencia}>Proteger fotos</button>
              </>}
        </div>
      </section>

      {mensaje && <p role="status" className="text-sm font-medium bg-white border border-slate-200 rounded-2xl p-3">{mensaje}</p>}

      <div className="grid gap-6 lg:grid-cols-[260px_minmax(0,1fr)]">
        <nav aria-label="Carpetas" className="bg-white rounded-3xl border border-slate-200/80 p-3 self-start">
          <button className={`w-full text-left px-3 py-2 rounded-xl text-sm font-bold flex items-center gap-2 ${carpeta === "" ? "bg-blue-50 text-blue-700" : "hover:bg-slate-50"}`} onClick={() => setCarpeta("")}>
            <FolderOpen className="w-4 h-4" /> Todas <span className="ml-auto text-xs text-slate-400 tabular-nums">{archivos.length}</span>
          </button>
          <ArbolCarpetas nodos={arbol.hijos} actual={carpeta} onElegir={setCarpeta} nivel={0} />
        </nav>

        <section aria-label="Archivos" className="min-w-0">
          {carpeta && <p className="text-xs font-bold text-slate-500 mb-3 flex flex-wrap items-center gap-1">{carpeta.split("/").map((s, i) => <span key={i} className="inline-flex items-center gap-1">{i > 0 && <ChevronRight className="w-3 h-3" />}{s}</span>)}</p>}
          {visibles.length === 0
            ? <div className="bg-white rounded-3xl border border-dashed border-slate-300 p-10 text-center text-slate-500">
                No hay fotos aquí. Use «Agregar fotos»; quedarán guardadas solo en este equipo.
              </div>
            : <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {visibles.map((a) => <TarjetaArchivo key={a.uuid} archivo={a} onMensaje={setMensaje} />)}
              </ul>}
        </section>
      </div>
    </div>
  );
}

function ArbolCarpetas({ nodos, actual, onElegir, nivel }: { nodos: NodoCarpeta[]; actual: string; onElegir: (r: string) => void; nivel: number }) {
  return (
    <ul>
      {nodos.map((n) => (
        <li key={n.ruta}>
          <button
            className={`w-full text-left py-2 pr-3 rounded-xl text-sm flex items-center gap-2 ${actual === n.ruta ? "bg-blue-50 text-blue-700 font-bold" : "hover:bg-slate-50"}`}
            style={{ paddingLeft: `${12 + nivel * 14}px` }}
            onClick={() => onElegir(n.ruta)}
          >
            <Folder className="w-4 h-4 shrink-0" />
            <span className="truncate">{n.nombre}</span>
            <span className="ml-auto text-xs text-slate-400 tabular-nums">{n.archivos}</span>
          </button>
          {n.hijos.length > 0 && <ArbolCarpetas nodos={n.hijos} actual={actual} onElegir={onElegir} nivel={nivel + 1} />}
        </li>
      ))}
    </ul>
  );
}

function TarjetaArchivo({ archivo, onMensaje }: { archivo: ArchivoLocal; onMensaje: (m: string) => void }) {
  const [url, setUrl] = useState("");
  const [editando, setEditando] = useState(false);
  const [nombre, setNombre] = useState(archivo.nombre);
  const [carpeta, setCarpeta] = useState(archivo.carpeta);

  useEffect(() => {
    if (!archivo.tipo.startsWith("image/")) return;
    const u = URL.createObjectURL(archivo.contenido);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [archivo.contenido, archivo.tipo]);

  const guardar = async () => {
    try {
      const r = await renombrarArchivo(archivo.uuid, nombre, carpeta);
      setEditando(false);
      onMensaje(r.nombre !== nombre.trim() ? `Ya existía ese nombre; quedó como ${r.nombre}` : "Cambios guardados");
    } catch (e: any) {
      onMensaje(e?.message || "No se pudo guardar el cambio");
    }
  };

  const borrar = async () => {
    const ok = await confirmAction(`Se borrará «${archivo.nombre}» de este equipo. No hay copia en el servidor.`, {
      title: "Borrar foto", confirmLabel: "Borrar", tone: "danger"
    });
    if (!ok) return;
    await borrarArchivo(archivo.uuid);
    onMensaje(`Se borró ${archivo.nombre}`);
  };

  const exportar = async () => {
    const r = await exportarArchivo(archivo);
    if (r !== "cancelado") onMensaje(r === "compartido" ? `Se compartió ${archivo.nombre}` : `Se descargó ${archivo.nombre}`);
  };

  const idBase = `arch-${archivo.uuid.slice(0, 8)}`;
  return (
    <li className="bg-white rounded-3xl border border-slate-200/80 overflow-hidden flex flex-col">
      <div className="aspect-[4/3] bg-slate-100 flex items-center justify-center">
        {url ? <img src={url} alt={archivo.nombre} className="w-full h-full object-cover" /> : <FileImage className="w-10 h-10 text-slate-300" />}
      </div>
      <div className="p-4 space-y-2 min-w-0">
        {editando ? (
          <>
            <label htmlFor={`${idBase}-nombre`} className="text-xs font-bold text-slate-600">Nombre</label>
            <input id={`${idBase}-nombre`} className={campo} value={nombre} onChange={(e) => setNombre(e.target.value)} />
            <label htmlFor={`${idBase}-carpeta`} className="text-xs font-bold text-slate-600">Carpeta</label>
            <input id={`${idBase}-carpeta`} className={campo} value={carpeta} onChange={(e) => setCarpeta(e.target.value)} />
            <div className="flex gap-2">
              <button className={`${boton} bg-blue-600 text-white hover:bg-blue-700`} onClick={guardar}>Guardar</button>
              <button className={`${boton} bg-slate-100 text-slate-600 hover:bg-slate-200`} onClick={() => { setEditando(false); setNombre(archivo.nombre); setCarpeta(archivo.carpeta); }}>Cancelar</button>
            </div>
          </>
        ) : (
          <>
            <p className="font-mono text-xs font-bold text-slate-800 break-all">{archivo.nombre}</p>
            <p className="text-xs text-slate-500 break-words">{archivo.carpeta}</p>
            <p className="text-xs text-slate-500">
              {formatoTamano(archivo.tamano)} · {new Date(archivo.creado_en).toLocaleString("es-CL", { dateStyle: "short", timeStyle: "short" })}
              {archivo.edicion ? ` · edición ${archivo.edicion}` : ""}
              {!archivo.en_pdf && <span className="text-amber-700 font-bold"> · sin PDF</span>}
            </p>
            <div className="flex flex-wrap gap-2 pt-1">
              <button className={`${boton} bg-slate-100 text-slate-700 hover:bg-slate-200`} onClick={exportar}><Share2 className="w-3.5 h-3.5" /> Exportar</button>
              <button className={`${boton} bg-slate-100 text-slate-700 hover:bg-slate-200`} onClick={() => setEditando(true)}><Pencil className="w-3.5 h-3.5" /> Renombrar</button>
              <button className={`${boton} bg-red-50 text-red-600 hover:bg-red-100`} onClick={borrar} aria-label={`Borrar ${archivo.nombre}`}><Trash2 className="w-3.5 h-3.5" /></button>
            </div>
          </>
        )}
      </div>
    </li>
  );
}
