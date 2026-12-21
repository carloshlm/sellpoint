/**
 * Los enlaces dentro de una vista de «Ver como» (2026-12-20).
 *
 * La marca de la vista vive en `sessionStorage`, y una pestaña que abre el
 * NAVEGADOR (Cmd+clic, clic central) nace con ese almacén vacío: arrancaría con
 * la cookie del operador y pintaría su propio negocio, con permiso de escribir
 * y sin la franja. Quien la abrió creería que sigue en la cuenta del cliente.
 *
 * Una pestaña que abre la PÁGINA con `window.open` sí recibe una copia. Por eso
 * esos clics los atiende la app: la pestaña nueva nace siendo la misma vista.
 */

/** El enlace a otra pantalla de la app sobre el que cayó el evento, si lo hay. */
function internalLink(event: Event): HTMLAnchorElement | null {
  const link = event.target instanceof Element ? event.target.closest("a") : null;
  const isInternal =
    link?.href && link.origin === window.location.origin && !link.hasAttribute("download");
  return isInternal ? link : null;
}

function cancel(event: Event): void {
  event.preventDefault();
  event.stopPropagation();
}

function onClick(event: MouseEvent): void {
  const link = internalLink(event);
  if (!link) return;
  const opensNewTab =
    event.type === "auxclick"
      ? event.button === 1
      : event.metaKey || event.ctrlKey || event.shiftKey || link.target === "_blank";
  if (!opensNewTab) return;

  cancel(event);
  // Sin «noopener»: con él la pestaña nueva nace sin la copia.
  window.open(link.href, "_blank");
}

/** «Abrir en una pestaña nueva» del menú no avisa a la página: aquí ese menú no sale. */
function onContextMenu(event: MouseEvent): void {
  if (internalLink(event)) {
    cancel(event);
  }
}

/** Empieza a atender los enlaces; devuelve cómo dejar de hacerlo. */
export function keepLinksInView(): () => void {
  // En captura: antes que el router y que cualquier botón de la pantalla.
  document.addEventListener("click", onClick, true);
  document.addEventListener("auxclick", onClick, true);
  document.addEventListener("contextmenu", onContextMenu, true);
  return () => {
    document.removeEventListener("click", onClick, true);
    document.removeEventListener("auxclick", onClick, true);
    document.removeEventListener("contextmenu", onContextMenu, true);
  };
}
