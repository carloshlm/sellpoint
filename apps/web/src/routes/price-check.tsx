import { createFileRoute } from "@tanstack/react-router";
import { PriceCheckScreen } from "@/components/offline/price-check-screen";

/**
 * F10-OFFLINE-03 — sin el candado de sesión a propósito: al abrir la app sin
 * red no hay token ni usuario, y esta pantalla existe para ese momento. Solo
 * lee la copia del equipo; ver `lib/offline/price-snapshot.ts`.
 */
export const Route = createFileRoute("/price-check")({
  // Sin partir: va en el archivo de entrada, que el worker guarda junto con el
  // HTML. En un archivo propio, un equipo que nunca la abrió no la tendría.
  codeSplitGroupings: [],
  component: PriceCheckScreen,
});
