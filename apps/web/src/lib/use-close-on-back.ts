import { useRouter } from "@tanstack/react-router";
import { useEffect, useRef } from "react";

/** Las ventanas abiertas, de abajo hacia arriba: regresar cierra solo la última. */
const openStack: symbol[] = [];

/**
 * F10-DIALOG-PHONE — mientras `active`, el botón (o el gesto) de regresar llama
 * a `onBack` en vez de salir de la pantalla. En un teléfono es lo que cualquiera
 * hace para cerrar algo que se abrió encima; antes sacaba del reporte y perdía
 * lo escrito.
 *
 * Usa el bloqueo del historial del enrutador y no una entrada de más: al cerrar
 * con la X o al guardar no queda nada que deshacer. Solo mira REGRESAR; pasar a
 * otra pantalla desde la ventana sigue igual.
 *
 * Si la pantalla es la primera que se abrió, el navegador no tiene a dónde
 * regresar dentro de la app y no avisa: ahí sale, como siempre.
 *
 * Sin enrutador (las pruebas de un componente suelto) no hace nada.
 */
export function useCloseOnBack(active: boolean, onBack: () => void) {
  const router = useRouter({ warn: false });
  // En una ref: quien la usa pasa una función nueva en cada render.
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;

  useEffect(() => {
    if (!active || !router) {
      return;
    }
    const id = Symbol("dialog");
    openStack.push(id);
    const unblock = router.history.block({
      // Recargar o cerrar la pestaña no pregunta nada: igual que antes.
      enableBeforeUnload: false,
      blockerFn: ({ action }) => {
        if (action !== "BACK" || openStack.at(-1) !== id) {
          return false;
        }
        onBackRef.current();
        return true;
      },
    });
    return () => {
      unblock();
      openStack.splice(openStack.indexOf(id), 1);
    };
  }, [active, router]);
}
