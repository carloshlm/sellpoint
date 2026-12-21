import { useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { useScrollIntoView } from "@/lib/use-scroll-into-view";

interface ConfirmDialogProps {
  /** Qué se va a hacer. Va como `aria-label` del diálogo. */
  title: string;
  /** Qué se pierde y, si existe, cuál es la alternativa no destructiva. */
  body: string;
  /** Texto del botón que ejecuta. Nunca "Aceptar": nombra la acción. */
  confirmLabel: string;
  cancelLabel: string;
  busy?: boolean;
  /**
   * Contenido extra ENTRE el cuerpo y los botones: una justificación
   * obligatoria, una casilla de "entiendo". No sustituye al `body` — el texto
   * que explica qué se pierde sigue siendo obligatorio.
   */
  children?: React.ReactNode;
  /**
   * Bloquea el confirmar cuando falta algo que el diálogo mismo pide. Decirlo
   * ANTES del clic es mejor que dejar chocar con el 400 del API.
   */
  confirmDisabled?: boolean;
  /**
   * El rojo dice «esto no tiene vuelta atrás». Un diálogo que solo pide un dato
   * antes de seguir («Ver como») usa `default`.
   */
  confirmVariant?: "destructive" | "default";
  /** Un fallo del servidor, contado DENTRO del diálogo y no en otra parte. */
  error?: string;
  "data-testid"?: string;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * Confirmación para acciones DESTRUCTIVAS.
 *
 * Nació de tener el mismo bloque copiado en el editor de campos y en la tabla
 * de presentaciones, un `window.confirm` en el editor de roles —que no se puede
 * traducir ni estilar y bloquea el hilo— y NADA en el borrado de producto, que
 * es el más caro de todos. Cuatro formas distintas de preguntar lo mismo.
 *
 * Reglas de uso, y son la parte importante:
 *
 * 1. **Solo donde no hay vuelta atrás.** Desactivar, archivar y ocultar se
 *    revierten de un clic y NO llevan confirmación: pedirla para todo entrena
 *    al usuario a aceptar sin leer, y el día que importa ya no lee.
 * 2. **El `body` nombra lo que se va a borrar.** En una tabla de varias filas,
 *    el usuario tiene que poder ver que apuntó a la correcta.
 * 3. **El `confirmLabel` nombra la acción**, no dice "Aceptar". Quien lee solo
 *    los botones tiene que entender qué va a pasar.
 * 4. **Dentro de una tabla, va SOLO en una fila a lo ancho** (una única
 *    `<td colSpan>`): la caja con scroll lo ancla a lo que se ve, y en un
 *    celular con la tabla deslizada sus botones siguen a la vista
 *    (`TABLE_PIN_FULL_WIDTH_ROW` en `ui/table.tsx`, F10-MANFIX-18).
 */
function ConfirmDialog({
  title,
  body,
  confirmLabel,
  cancelLabel,
  busy = false,
  children,
  confirmDisabled = false,
  confirmVariant = "destructive",
  error,
  "data-testid": testId,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  // El diálogo es INLINE (no un modal centrado): puede montarse fuera del
  // viewport y el clic que lo abrió parecería no hacer nada. El scroll lo trae
  // a la vista y el foco va al CONTENEDOR, nunca al botón destructivo — un
  // Enter por inercia no debe borrar nada.
  const dialogRef = useScrollIntoView<HTMLDivElement>();

  // Clic FUERA = cancelar (Carlos, 2026-08-25): sin esto, el diálogo seguía
  // abierto mientras el usuario ya editaba o desactivaba otra fila — una
  // confirmación destructiva olvidada en pantalla es una trampa. En ref y no
  // en deps: el listener vive una sola vez, el callback puede cambiar.
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;
  useEffect(() => {
    // mousedown y no click: el click que MONTÓ el diálogo todavía puede estar
    // burbujeando cuando el listener se registra; su mousedown ya pasó.
    function cancelOnOutside(event: MouseEvent) {
      const node = dialogRef.current;
      if (node && event.target instanceof Node && !node.contains(event.target)) {
        onCancelRef.current();
      }
    }
    document.addEventListener("mousedown", cancelOnOutside);
    return () => document.removeEventListener("mousedown", cancelOnOutside);
  }, [dialogRef]);

  return (
    <div
      ref={dialogRef}
      role="alertdialog"
      aria-label={title}
      data-testid={testId}
      tabIndex={-1}
      className="flex flex-col gap-3 rounded-md border border-border bg-muted/40 p-3"
    >
      <p className="text-sm">{body}</p>
      {children}
      {error !== undefined && (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        {/* `type="button"` NO es opcional: un `<button>` sin type dentro de un
            `<form>` es `submit`. Con el diálogo montado dentro del formulario
            de producto, confirmar disparaba TAMBIÉN el submit — que empieza
            limpiando el error y se comía el mensaje del rechazo. Lo cazó el
            test del 409 "es componente de otro". */}
        <Button
          type="button"
          size="sm"
          variant={confirmVariant}
          disabled={busy || confirmDisabled}
          onClick={onConfirm}
        >
          {confirmLabel}
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={onCancel}>
          {cancelLabel}
        </Button>
      </div>
    </div>
  );
}

export { ConfirmDialog };
