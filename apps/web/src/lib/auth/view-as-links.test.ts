import { keepLinksInView } from "./view-as-links";

/** jsdom no abre pestañas: se mira qué hizo la app y si dejó actuar al navegador. */
describe("los enlaces dentro de una vista de «Ver como»", () => {
  const open = vi.spyOn(window, "open");
  let stop: () => void;

  beforeEach(() => {
    open.mockReset().mockReturnValue(null);
    stop = keepLinksInView();
  });

  afterEach(() => {
    stop();
    document.body.replaceChildren();
  });

  /** Devuelve `true` si el navegador habría hecho lo suyo con el enlace. */
  function press(html: string, type: string, init: MouseEventInit = {}): boolean {
    document.body.innerHTML = html;
    const target = document.querySelector("span") ?? document.querySelector("a");
    // Corre al final, si nadie cortó el evento: evita que jsdom intente navegar.
    let browserActs = false;
    const last = (event: Event) => {
      browserActs = !event.defaultPrevented;
      event.preventDefault();
    };
    window.addEventListener(type, last);
    target?.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, ...init }));
    window.removeEventListener(type, last);
    return browserActs;
  }

  const INTERNAL = '<a href="/products"><span>Productos</span></a>';

  it.each([
    ["Cmd+clic", "click", { metaKey: true }],
    ["Ctrl+clic", "click", { ctrlKey: true }],
    ["Mayús+clic", "click", { shiftKey: true }],
    ["clic central", "auxclick", { button: 1 }],
  ])("%s abre la pestaña desde la vista, para que nazca marcada", (_, type, init) => {
    expect(press(INTERNAL, type, init)).toBe(false);

    // Sin «noopener»: con él la pestaña nueva nace sin la marca de la vista.
    expect(open).toHaveBeenCalledExactlyOnceWith(`${window.location.origin}/products`, "_blank");
  });

  it("un enlace interno que abre otra pestaña por su cuenta, también", () => {
    expect(press('<a href="/terms" target="_blank" rel="noopener">Términos</a>', "click")).toBe(
      false,
    );

    expect(open).toHaveBeenCalledTimes(1);
  });

  it("el menú del clic derecho no sale en un enlace interno: su «Abrir en otra pestaña» no se puede interceptar", () => {
    expect(press(INTERNAL, "contextmenu", { button: 2 })).toBe(false);
    expect(open).not.toHaveBeenCalled();
  });

  it.each([
    ["un clic normal", INTERNAL, "click", {}],
    ["el botón derecho", INTERNAL, "auxclick", { button: 2 }],
    ["otro sitio", '<a href="https://example.com/x">x</a>', "click", { metaKey: true }],
    ["el menú en otro sitio", '<a href="https://example.com/x">x</a>', "contextmenu", {}],
    ["una descarga", '<a href="/x.pdf" download>x</a>', "click", { metaKey: true }],
    ["lo que no es enlace", "<span>texto</span>", "click", { metaKey: true }],
  ])("no toca %s", (_, html, type, init) => {
    expect(press(html, type, init)).toBe(true);
    expect(open).not.toHaveBeenCalled();
  });

  it("al terminar la vista deja de intervenir", () => {
    stop();

    expect(press(INTERNAL, "click", { metaKey: true })).toBe(true);
    expect(open).not.toHaveBeenCalled();
  });
});
