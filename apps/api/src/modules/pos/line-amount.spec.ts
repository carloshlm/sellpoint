import { UnprocessableEntityException } from "@nestjs/common";
import { Prisma } from "../../generated/prisma/client";
import { assertLineAmountNotZero } from "./line-amount";

const precio = (n: number | string) => new Prisma.Decimal(n);

/** El error que lanzó la regla, o null si dejó pasar el renglón. */
function rechazo(...args: Parameters<typeof assertLineAmountNotZero>) {
  try {
    assertLineAmountNotZero(...args);
    return null;
  } catch (error) {
    return error as UnprocessableEntityException;
  }
}

describe("assertLineAmountNotZero (F10-SEC2): un renglón con precio no se cobra en $0", () => {
  it("0.0001 de algo de $40 da $0.004, que redondea a $0.00: 422 con su descripción y su renglón", () => {
    const error = rechazo("Queso", precio(40), 0.0001, 3);

    expect(error).toBeInstanceOf(UnprocessableEntityException);
    expect(error?.getResponse()).toEqual({
      message: "pos.line_amount_rounds_to_zero",
      args: { description: "Queso", lineIndex: 3 },
    });
  });

  it("al corregir un solo renglón el error no lleva índice", () => {
    expect(rechazo("Queso", precio(40), "0.0001")?.getResponse()).toEqual({
      message: "pos.line_amount_rounds_to_zero",
      args: { description: "Queso" },
    });
  });

  it("$0.005 ya redondea a un centavo: 0.0001 de algo de $50 pasa", () => {
    expect(rechazo("Queso", precio(50), 0.0001, 0)).toBeNull();
    expect(rechazo("Queso", precio("49.99"), 0.0001, 0)).not.toBeNull();
  });

  it("un producto con precio $0, como un regalo, pasa en cualquier cantidad", () => {
    expect(rechazo("Muestra", precio(0), 0.0001, 0)).toBeNull();
  });

  it("lo cotizado con esa cantidad EXACTA pasa; otra cantidad, no", () => {
    expect(rechazo("Queso", precio(40), 0.0001, 0, precio("0.0001"))).toBeNull();
    expect(rechazo("Queso", precio(40), 0.0001, 0, precio("0.0002"))).not.toBeNull();
  });
});
