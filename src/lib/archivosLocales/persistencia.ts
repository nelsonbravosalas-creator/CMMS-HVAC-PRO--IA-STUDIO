/**
 * Almacenamiento persistente: sin esto, el navegador puede borrar IndexedDB (y con ella las fotos,
 * que solo existen en el equipo) cuando falta espacio o la aplicación no se usa por un tiempo.
 */
export interface EstadoAlmacenamiento {
  /** null si el navegador no informa. */
  persistente: boolean | null;
  usado: number | null;
  cuota: number | null;
}

export async function solicitarPersistencia(): Promise<boolean | null> {
  try {
    if (!navigator.storage?.persist) return null;
    if (await navigator.storage.persisted?.()) return true;
    return await navigator.storage.persist();
  } catch {
    return null;
  }
}

export async function estadoAlmacenamiento(): Promise<EstadoAlmacenamiento> {
  try {
    const [persistente, estimado] = await Promise.all([
      navigator.storage?.persisted ? navigator.storage.persisted() : Promise.resolve(null),
      navigator.storage?.estimate ? navigator.storage.estimate() : Promise.resolve(null)
    ]);
    return {
      persistente: persistente ?? null,
      usado: estimado?.usage ?? null,
      cuota: estimado?.quota ?? null
    };
  } catch {
    return { persistente: null, usado: null, cuota: null };
  }
}
