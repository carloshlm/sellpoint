/**
 * A qué elementos se desplazó la pantalla, por su etiqueta: «HTML» es el
 * principio de la página. jsdom no implementa `scrollIntoView`:
 * sin esto no hay nada que mirar.
 */
export function spyOnScroll() {
  const original = Element.prototype.scrollIntoView;
  const scroll = vi.fn();
  Element.prototype.scrollIntoView = scroll;
  onTestFinished(() => {
    Element.prototype.scrollIntoView = original;
  });
  return () => (scroll.mock.instances as unknown as Element[]).map((element) => element.tagName);
}
