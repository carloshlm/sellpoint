import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { createI18n } from "@/i18n";
import type { Presentation } from "@/lib/products/api";
import { expectRowActionsColumn } from "@/test/row-actions";
import { PresentationsTab } from "./presentations-tab";

/**
 * F2-PRESENT. Lo que se fija acá es que la pantalla hable el idioma del
 * usuario y no el de la base: la tabla decía "Equivale en gr" porque pasaba el
 * CÓDIGO de la unidad a la etiqueta.
 */
const create = vi.fn();
const update = vi.fn();
const remove = vi.fn();

vi.mock("@/lib/products/hooks", () => ({
  useCreatePresentation: () => ({ mutate: create, isPending: false }),
  useUpdatePresentation: () => ({ mutate: update, isPending: false }),
  useDeletePresentation: () => ({ mutate: remove, isPending: false }),
}));

/**
 * NO es la predeterminada a propósito: la predeterminada tiene sus acciones
 * destructivas bloqueadas, así que usarla de fixture haría que los casos de
 * borrado probaran otra cosa. El caso de la predeterminada tiene sus propios
 * tests, con un fixture explícito.
 */
const basePresentation: Presentation = {
  id: "p1",
  productId: "prod-1",
  name: "Unidad",
  factor: "1",
  isPurchasable: true,
  isSellable: true,
  isDefaultSale: false,
  allowFractionalInput: true,
  barcode: null,
  price: "0.02",
  cost: null,
  isActive: true,
};

const defaultPresentation: Presentation = { ...basePresentation, isDefaultSale: true };

function renderTab(baseUnit: string, i18n = createI18n()) {
  render(
    <I18nextProvider i18n={i18n}>
      <PresentationsTab
        productId="prod-1"
        baseUnit={baseUnit}
        presentations={[basePresentation]}
        canManage
      />
    </I18nextProvider>,
  );
}

// Carlos (2026-11-01): toda columna de acciones lleva su título.
describe("PresentationsTab — la columna de acciones", () => {
  it("la última columna se titula «Acciones» y sus botones van en una línea", () => {
    renderTab("unit");

    expectRowActionsColumn(screen.getByRole("button", { name: "Editar" }));
  });
});

describe("PresentationsTab — la unidad base se nombra, no se codifica", () => {
  it("la columna dice el nombre en PLURAL, no el código", () => {
    renderTab("gr");

    expect(screen.getByText("Equivale en gramos")).toBeInTheDocument();
    expect(screen.queryByText("Equivale en gr")).not.toBeInTheDocument();
  });

  it("la ayuda de arriba usa el mismo nombre", () => {
    renderTab("gr");

    expect(
      screen.getByText(
        "Una presentación es un empaque: cuánto trae en gramos, como «Caja con 12» o «Bolsa 10 Kg». No crees una por cada cantidad que vendes: la cantidad se escribe al vender.",
      ),
    ).toBeInTheDocument();
  });

  it("la unidad `unit` se nombra «piezas», no con su código", () => {
    // Se llamaba «Unidad» hasta el 2026-08-20. El cambio es de COPY: el código
    // sigue siendo `unit` y ningún producto guardado se movió.
    renderTab("unit");

    expect(screen.getByText("Equivale en piezas")).toBeInTheDocument();
  });

  it("una unidad desconocida cae al código en vez de dejar la frase coja", () => {
    // Un producto viejo con una unidad retirada del catálogo: ver el código es
    // mejor que ver "Equivale en " y no entender qué pasó.
    renderTab("xx");

    expect(screen.getByText("Equivale en xx")).toBeInTheDocument();
  });
});

/**
 * F10-BULK-13 (Carlos, 2026-11-25): una presentación es un EMPAQUE, nunca una
 * porción de venta. Lo a granel se vende escribiendo la cantidad, así que
 * «Porción 250 g» no hace falta. La ayuda de los empaques y la de la unidad
 * de la equivalencia son UN solo párrafo: dos ayudas seguidas que hablan de lo
 * mismo se leen como una repetida.
 */
describe("PresentationsTab — la ayuda de los empaques (F10-BULK-13)", () => {
  it("arriba de la tabla dice que una presentación es un empaque, en la unidad base", () => {
    renderTab("kg");

    const ayuda = screen.getByText(
      "Una presentación es un empaque: cuánto trae en kilogramos, como «Caja con 12» o «Bolsa 10 Kg». No crees una por cada cantidad que vendes: la cantidad se escribe al vender.",
    );
    // ARRIBA de la tabla: se lee antes de agregar la primera presentación.
    expect(
      ayuda.compareDocumentPosition(screen.getByRole("table")) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("la ayuda de antes ya no se repite aparte", () => {
    renderTab("kg");

    expect(screen.queryByText(/Las equivalencias se expresan/)).not.toBeInTheDocument();
  });

  it("en piezas también se lee bien: la frase no depende del género de la unidad", () => {
    renderTab("unit");

    expect(
      screen.getByText(/^Una presentación es un empaque: cuánto trae en piezas,/),
    ).toBeInTheDocument();
  });

  it("en inglés usa el texto aprobado con la unidad en inglés", async () => {
    const i18n = createI18n();
    await i18n.changeLanguage("en");
    renderTab("unit", i18n);

    expect(
      screen.getByText(
        "A presentation is a package: how many pieces it holds, like “Box of 12” or “Bag 10 Kg”. Don't create one for every amount you sell: you type the amount when you sell.",
      ),
    ).toBeInTheDocument();
  });
});

/**
 * Los tres huecos que reportó Carlos (2026-08-17): la fila se veía pero no se
 * podía tocar. "Se compra" y "Se vende" eran un ✓ pintado, no había forma de
 * corregir un factor mal cargado y tampoco de eliminar la presentación
 * equivocada.
 */
describe("PresentationsTab — la fila se puede operar", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("«Se compra» y «Se vende» se cambian de un clic, sin abrir nada", async () => {
    const user = userEvent.setup();
    renderTab("gr");

    await user.click(screen.getByLabelText("Se vende en «Unidad»"));

    expect(update).toHaveBeenCalledWith(
      { presentationId: "p1", input: { isSellable: false } },
      expect.anything(),
    );
  });

  it("editar manda los cinco datos juntos y solo al confirmar", async () => {
    const user = userEvent.setup();
    renderTab("gr");

    await user.click(screen.getByRole("button", { name: "Editar" }));
    // Mientras se edita NO se guardó nada todavía: el precio se confirma.
    expect(update).not.toHaveBeenCalled();

    const factor = screen.getByLabelText("Equivalencia");
    await user.clear(factor);
    await user.type(factor, "2000");
    await user.click(screen.getByRole("button", { name: "Guardar" }));

    expect(update).toHaveBeenCalledWith(
      {
        presentationId: "p1",
        input: { name: "Unidad", factor: 2000, barcode: null, code: null, price: 0.02 },
      },
      expect.anything(),
    );
  });

  it("un precio con tres decimales bloquea el guardado de la fila", async () => {
    const user = userEvent.setup();
    renderTab("gr");

    await user.click(screen.getByRole("button", { name: "Editar" }));
    const price = screen.getByLabelText("Precio");
    await user.clear(price);
    await user.type(price, "15.555");

    expect(screen.getByRole("button", { name: "Guardar" })).toBeDisabled();
  });

  it("vaciar el código de barras lo BORRA en vez de dejarlo como estaba", async () => {
    const user = userEvent.setup();
    render(
      <I18nextProvider i18n={createI18n()}>
        <PresentationsTab
          productId="prod-1"
          baseUnit="gr"
          presentations={[{ ...basePresentation, barcode: "BOLSA1KG001" }]}
          canManage
        />
      </I18nextProvider>,
    );

    await user.click(screen.getByRole("button", { name: "Editar" }));
    // El campo nace bloqueado: la pistola no puede cambiarlo sin querer
    // (Carlos, 2026-09-17). Corregirlo a propósito sigue costando un clic.
    expect(screen.getByLabelText("Código de barras")).toHaveAttribute("readonly");
    await user.click(screen.getByRole("button", { name: "Cambiar" }));
    await user.clear(screen.getByLabelText("Código de barras"));
    await user.click(screen.getByRole("button", { name: "Guardar" }));

    // `null` explícito: sin esto no habría forma de quitar un código mal puesto.
    expect(update.mock.calls[0]?.[0].input.barcode).toBeNull();
  });

  /**
   * F10-PRESCODE (Carlos, 2026-11-23): «dar la entrada a por ejemplo la bolsa
   * de 1 Kilo o la Bolsa de 10 Kilos, ya sea por código de barra o código
   * interno». La presentación necesita dónde escribir su código interno.
   */
  describe("el código interno", () => {
    function renderCon(presentation: Presentation) {
      render(
        <I18nextProvider i18n={createI18n()}>
          <PresentationsTab
            productId="prod-1"
            baseUnit="kg"
            presentations={[presentation]}
            canManage
          />
        </I18nextProvider>,
      );
    }

    it("la tabla lo muestra en su propia columna", () => {
      renderCon({ ...basePresentation, name: "Bolsa 10 Kilos", factor: "10", code: "BOLSA10K" });

      expect(screen.getByRole("columnheader", { name: "Código interno" })).toBeInTheDocument();
      expect(screen.getByRole("cell", { name: "BOLSA10K" })).toBeInTheDocument();
    });

    it("una presentación sin código muestra la raya", () => {
      renderCon({ ...basePresentation, code: null });

      const encabezados = screen.getAllByRole("columnheader").map((th) => th.textContent);
      const celdas = screen.getAllByRole("cell").map((td) => td.textContent);
      expect(celdas[encabezados.indexOf("Código interno")]).toBe("—");
    });

    it("al editar se escribe en mayúsculas, viaja al guardar y vaciarlo lo borra", async () => {
      const user = userEvent.setup();
      renderCon({ ...basePresentation, code: "BOLSA1K" });

      await user.click(screen.getByRole("button", { name: "Editar" }));
      const codigo = screen.getByLabelText("Código interno");
      expect(codigo).toHaveValue("BOLSA1K");
      await user.clear(codigo);
      await user.type(codigo, "bistek1kilo");
      expect(codigo).toHaveValue("BISTEK1KILO");
      await user.click(screen.getByRole("button", { name: "Guardar" }));
      expect(update.mock.calls[0]?.[0].input.code).toBe("BISTEK1KILO");

      // El guardado del mock no confirma, así que la fila sigue en edición.
      await user.clear(screen.getByLabelText("Código interno"));
      await user.click(screen.getByRole("button", { name: "Guardar" }));
      expect(update.mock.calls[1]?.[0].input.code).toBeNull();
    });

    /**
     * Carlos (2026-11-24): «cuando pones el código correcto el mensaje de
     * error permanece y debería quitarse pues la presentación se agregó
     * correctamente».
     */
    it("el aviso de un alta rechazada se quita cuando la siguiente sale bien", async () => {
      const user = userEvent.setup();
      const rechazo =
        "El código de barras no es válido: su último dígito no coincide con los demás.";
      create
        .mockImplementationOnce((_input, opciones: { onError: (e: unknown) => void }) =>
          opciones.onError({ message: rechazo }),
        )
        .mockImplementationOnce((_input, opciones: { onSuccess: () => void }) =>
          opciones.onSuccess(),
        );
      renderCon(basePresentation);

      await user.click(screen.getByRole("button", { name: "Agregar presentación" }));
      await user.type(screen.getByLabelText("Nombre"), "Bolsa 10Kg");
      await user.type(screen.getByLabelText("Equivalencia"), "10000");
      await user.type(screen.getByLabelText("Código de barras"), "21000000001238");
      await user.click(screen.getByRole("button", { name: "Agregar" }));
      expect(screen.getByTestId("presentations-error")).toHaveTextContent(rechazo);

      const barras = screen.getByLabelText("Código de barras");
      await user.clear(barras);
      await user.type(barras, "21000000001239");
      await user.click(screen.getByRole("button", { name: "Agregar" }));

      expect(screen.queryByTestId("presentations-error")).not.toBeInTheDocument();
    });

    it("el aviso de una edición rechazada se quita cuando la siguiente sale bien", async () => {
      const user = userEvent.setup();
      update
        .mockImplementationOnce((_input, opciones: { onError: (e: unknown) => void }) =>
          opciones.onError({
            message: "Ese código ya es el código interno del producto Arrachera.",
          }),
        )
        .mockImplementationOnce((_input, opciones: { onSuccess: () => void }) =>
          opciones.onSuccess(),
        );
      renderCon({ ...basePresentation, code: "BOLSA1K" });

      await user.click(screen.getByRole("button", { name: "Editar" }));
      const codigo = screen.getByLabelText("Código interno");
      await user.clear(codigo);
      await user.type(codigo, "ARRACHERA");
      await user.click(screen.getByRole("button", { name: "Guardar" }));
      expect(screen.getByTestId("presentations-error")).toBeInTheDocument();

      await user.clear(codigo);
      await user.type(codigo, "BOLSA1KG");
      await user.click(screen.getByRole("button", { name: "Guardar" }));

      expect(screen.queryByTestId("presentations-error")).not.toBeInTheDocument();
    });

    it("una presentación nueva lo manda con el alta, y sin él no lo manda", async () => {
      const user = userEvent.setup();
      renderCon(basePresentation);

      await user.click(screen.getByRole("button", { name: "Agregar presentación" }));
      await user.type(screen.getByLabelText("Nombre"), "Bolsa 10 Kilos");
      await user.type(screen.getByLabelText("Equivalencia"), "10");
      await user.type(screen.getByLabelText("Código interno"), "bolsa10k");
      await user.click(screen.getByRole("button", { name: "Agregar" }));

      expect(create).toHaveBeenCalledWith(
        { name: "Bolsa 10 Kilos", factor: 10, code: "BOLSA10K" },
        expect.anything(),
      );
    });
  });

  /**
   * El borrado es REAL e irreversible (a diferencia de Desactivar, que se puede
   * revertir de un clic), y los dos botones están pegados en la misma fila. Sin
   * confirmación, un clic de más borra una presentación con su código de barras
   * y su precio, y no hay «deshacer».
   */
  describe("confirmación de borrado", () => {
    it("el primer clic PREGUNTA, no borra", async () => {
      const user = userEvent.setup();
      renderTab("gr");

      await user.click(screen.getByRole("button", { name: "Eliminar" }));

      const dialog = await screen.findByTestId("remove-presentation-dialog");
      // Nombra lo que se va a borrar: en una tabla de varias filas, el usuario
      // tiene que poder ver que apuntó a la correcta.
      expect(dialog).toHaveTextContent("Unidad");
      expect(remove).not.toHaveBeenCalled();
    });

    it("recién al confirmar se borra", async () => {
      const user = userEvent.setup();
      renderTab("gr");

      await user.click(screen.getByRole("button", { name: "Eliminar" }));
      await user.click(await screen.findByRole("button", { name: "Eliminar presentación" }));

      expect(remove).toHaveBeenCalledWith("p1", expect.anything());
      expect(update).not.toHaveBeenCalled();
    });

    it("cancelar cierra el diálogo y no toca nada", async () => {
      const user = userEvent.setup();
      renderTab("gr");

      await user.click(screen.getByRole("button", { name: "Eliminar" }));
      await user.click(await screen.findByRole("button", { name: "Cancelar" }));

      expect(screen.queryByTestId("remove-presentation-dialog")).not.toBeInTheDocument();
      expect(remove).not.toHaveBeenCalled();
    });

    /**
     * La predeterminada NO se puede eliminar ni desactivar —el API lo rechaza
     * con 409— pero la tabla mostraba los tres botones iguales en todas las
     * filas: el usuario descubría el límite haciendo clic. Editar SÍ queda
     * disponible: es lo que permite convertir la presentación base en una de
     * lote ("ENGRANERELOJ 100K"), que es un caso real.
     */
    it("en la predeterminada, Eliminar y Desactivar se ven bloqueados y dicen por qué", () => {
      render(
        <I18nextProvider i18n={createI18n()}>
          <PresentationsTab
            productId="prod-1"
            baseUnit="gr"
            presentations={[defaultPresentation]}
            canManage
          />
        </I18nextProvider>,
      );

      const eliminar = screen.getByRole("button", { name: "Eliminar" });
      const desactivar = screen.getByRole("button", { name: "Desactivar" });

      expect(eliminar).toBeDisabled();
      expect(desactivar).toBeDisabled();
      expect(eliminar).toHaveAttribute("title", expect.stringContaining("predeterminada"));
      // Editar NO se bloquea.
      expect(screen.getByRole("button", { name: "Editar" })).toBeEnabled();
    });

    it("una presentación que NO es la predeterminada conserva sus tres acciones", () => {
      renderTab("gr");

      expect(screen.getByRole("button", { name: "Eliminar" })).toBeEnabled();
      expect(screen.getByRole("button", { name: "Desactivar" })).toBeEnabled();
    });

    it("desactivar sigue siendo de un clic: es reversible", async () => {
      // La confirmación va SOLO donde no hay vuelta atrás. Pedirla para todo
      // entrena al usuario a aceptar sin leer.
      const user = userEvent.setup();
      renderTab("gr");

      await user.click(screen.getByRole("button", { name: "Desactivar" }));

      expect(update).toHaveBeenCalledWith(
        { presentationId: "p1", input: { isActive: false } },
        expect.anything(),
      );
      expect(screen.queryByTestId("remove-presentation-dialog")).not.toBeInTheDocument();
    });
  });

  it("sin permiso de gestión no aparece ninguna acción", () => {
    render(
      <I18nextProvider i18n={createI18n()}>
        <PresentationsTab
          productId="prod-1"
          baseUnit="gr"
          presentations={[basePresentation]}
          canManage={false}
        />
      </I18nextProvider>,
    );

    expect(screen.queryByRole("button", { name: "Editar" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Eliminar" })).not.toBeInTheDocument();
    expect(screen.getByLabelText("Se vende en «Unidad»")).toBeDisabled();
  });
});

/**
 * F10-NOPRICE. Carlos (2026-11-24) encontró «Bistec 10Kg» marcada como
 * vendible y sin precio: la caja la cobraba en $0.00. Al agregar no se
 * pregunta si se compra o se vende, así que el precio lo decide —sin precio,
 * solo para compras— y la pantalla lo dice antes de guardar.
 */
describe("PresentationsTab — sin precio, solo para compras", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("al agregar sin precio avisa que queda solo para compras, y con precio el aviso se va", async () => {
    const user = userEvent.setup();
    renderTab("kg");

    await user.click(screen.getByRole("button", { name: "Agregar presentación" }));
    expect(screen.getByText("Sin precio, se usa solo para compras.")).toBeInTheDocument();

    await user.type(screen.getByLabelText("Precio"), "1500");

    expect(screen.queryByText("Sin precio, se usa solo para compras.")).not.toBeInTheDocument();
  });

  it("agregar sin precio no manda «Se vende»: el API la guarda solo para compras", async () => {
    const user = userEvent.setup();
    renderTab("kg");

    await user.click(screen.getByRole("button", { name: "Agregar presentación" }));
    await user.type(screen.getByLabelText("Nombre"), "Bistec 10Kg");
    await user.type(screen.getByLabelText("Equivalencia"), "10");
    await user.click(screen.getByRole("button", { name: "Agregar" }));

    expect(create.mock.calls[0]?.[0]).toEqual({ name: "Bistec 10Kg", factor: 10 });
  });

  it("marcar «Se vende» sin precio muestra el aviso del API", async () => {
    update.mockImplementation((_vars, { onError }) =>
      onError({ status: 422, message: "Ponle precio a «Bistec 10Kg» para venderla." }),
    );
    const user = userEvent.setup();
    render(
      <I18nextProvider i18n={createI18n()}>
        <PresentationsTab
          productId="prod-1"
          baseUnit="kg"
          presentations={[
            { ...basePresentation, name: "Bistec 10Kg", isSellable: false, price: null },
          ]}
          canManage
        />
      </I18nextProvider>,
    );

    await user.click(screen.getByLabelText("Se vende en «Bistec 10Kg»"));

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Ponle precio a «Bistec 10Kg» para venderla.",
    );
  });
});

/**
 * Visto al grabar el tutorial «Vende por peso y por caja» (2026-12-16): en el
 * alta, «Código de barras» va antes que «Precio», y el Enter con que termina
 * cada escaneo enviaba el formulario. La presentación quedaba guardada sin
 * precio —solo para compras— sin que nadie lo hubiera decidido.
 */
describe("PresentationsTab — el Enter del lector en «Código de barras»", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  async function abrirAlta(user: ReturnType<typeof userEvent.setup>) {
    renderTab("unit");
    await user.click(screen.getByRole("button", { name: "Agregar presentación" }));
    await user.type(screen.getByLabelText("Nombre"), "Caja con 12");
    await user.type(screen.getByLabelText("Equivalencia"), "12");
  }

  it("sin precio, escanear NO guarda: el cursor pasa a «Precio» y el código se queda", async () => {
    const user = userEvent.setup();
    await abrirAlta(user);

    await user.type(screen.getByLabelText("Código de barras"), "2000000003023{Enter}");

    expect(create).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Precio")).toHaveFocus();
    expect(screen.getByLabelText("Código de barras")).toHaveValue("2000000003023");
  });

  it("después de escanear, el precio y su Enter la guardan con los dos datos", async () => {
    const user = userEvent.setup();
    await abrirAlta(user);

    await user.type(screen.getByLabelText("Código de barras"), "2000000003023{Enter}");
    await user.keyboard("150{Enter}");

    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0]?.[0]).toEqual({
      name: "Caja con 12",
      factor: 12,
      barcode: "2000000003023",
      price: 150,
    });
  });

  it("con el precio ya puesto, el Enter del lector la guarda al momento, como antes", async () => {
    const user = userEvent.setup();
    await abrirAlta(user);
    await user.type(screen.getByLabelText("Precio"), "150");

    await user.type(screen.getByLabelText("Código de barras"), "2000000003023{Enter}");

    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0]?.[0]).toEqual({
      name: "Caja con 12",
      factor: 12,
      barcode: "2000000003023",
      price: 150,
    });
  });
});
