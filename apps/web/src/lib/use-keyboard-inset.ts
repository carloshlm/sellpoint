import { type RefObject, useEffect } from "react";

/**
 * Menos que esto no es un teclado: es la barra del navegador que se encoge al
 * deslizar. El teclado más bajo de un teléfono pasa de 200 px.
 */
const KEYBOARD_MIN_PX = 120;

/**
 * F10-DIALOG-PHONE — en un teléfono el teclado se dibuja ENCIMA de la página: lo
 * que está fijo abajo queda detrás. Esto mide lo que tapa y lo deja en dos
 * variables del fondo de la ventana, `--dialog-inset-top` y
 * `--dialog-inset-bottom`, que su CSS usa como margen.
 *
 * `offsetTop` cuenta porque el iPhone, para enseñar el campo, sube la página en
 * vez de encogerla.
 */
export function useKeyboardInset(active: boolean, overlayRef: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const overlay = overlayRef.current;
    const viewport = window.visualViewport;
    if (!active || !overlay || !viewport) {
      return;
    }

    const measure = () => {
      const { height, offsetTop, scale } = viewport;
      const full = overlay.offsetHeight;
      // Acercar con los dedos también encoge lo visible; por eso se multiplica
      // por la escala antes de decidir si hay un teclado.
      const hasKeyboard = full - height * scale > KEYBOARD_MIN_PX;
      const top = hasKeyboard ? Math.max(0, offsetTop) : 0;
      const bottom = hasKeyboard ? Math.max(0, full - offsetTop - height) : 0;
      overlay.style.setProperty("--dialog-inset-top", `${Math.round(top)}px`);
      overlay.style.setProperty("--dialog-inset-bottom", `${Math.round(bottom)}px`);
      return hasKeyboard;
    };

    const onResize = () => {
      const focused = document.activeElement;
      // La ventana se acaba de encoger: el campo pudo quedar bajo los botones.
      if (measure() && focused && overlay.contains(focused)) {
        focused.scrollIntoView?.({ block: "nearest" });
      }
    };

    measure();
    viewport.addEventListener("resize", onResize);
    viewport.addEventListener("scroll", measure);
    return () => {
      viewport.removeEventListener("resize", onResize);
      viewport.removeEventListener("scroll", measure);
    };
  }, [active, overlayRef]);
}
