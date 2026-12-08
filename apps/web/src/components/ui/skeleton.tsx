import type * as React from "react";

import { cn } from "@/lib/utils";

/**
 * Un recuadro sin contenido que late mientras llega el dato (Carlos,
 * 2026-12-08): ocupa el lugar de lo que va a aparecer, para que la pantalla
 * no se vea en blanco ni salte cuando llega.
 *
 * - **Es un dibujo, no un dato**: va escondido del lector de pantalla. Quien
 *   lo usa avisa la carga una sola vez, en su contenedor (`aria-busy` y un
 *   «Cargando…» `sr-only`).
 * - **Late solo con `motion-safe:`**: con «reducir movimiento» queda quieto.
 * - **El color es un token del tema**: `muted-foreground` a baja opacidad. Un
 *   `bg-muted` pelón casi no se distingue de la tarjeta en el tema oscuro
 *   (#212326 sobre #1d1f22), y al latir se borraba del todo.
 */
function Skeleton({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="skeleton"
      className={cn("rounded-md bg-muted-foreground/15 motion-safe:animate-pulse", className)}
      {...props}
      aria-hidden
    />
  );
}

export { Skeleton };
