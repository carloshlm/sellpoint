import { useEffect, useState } from "react";

/**
 * Si el equipo cree tener red. Un `true` no promete nada: hay red y el servidor
 * puede no contestar (ver `isServerUnreachable`).
 */
export function useOnline(): boolean {
  // `navigator.onLine` como estado INICIAL y no solo por eventos: si la pestaña
  // se abre ya sin red, ningún `offline` va a dispararse nunca.
  const [online, setOnline] = useState(() => navigator.onLine);

  useEffect(() => {
    const read = () => setOnline(navigator.onLine);
    const goOnline = () => setOnline(true);
    const goOffline = () => setOnline(false);
    // Pudo cambiar entre el primer pintado y este efecto.
    read();
    window.addEventListener("online", goOnline);
    window.addEventListener("offline", goOffline);
    return () => {
      window.removeEventListener("online", goOnline);
      window.removeEventListener("offline", goOffline);
    };
  }, []);

  return online;
}
