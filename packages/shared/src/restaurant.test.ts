import { describe, expect, it } from "vitest";
import {
  bulkTableNames,
  DEFAULT_RESTAURANT_SETTINGS,
  findCustomSplitProblem,
  RESTAURANT_CHECKS_MAX,
  RESTAURANT_LINE_NOTE_MAX,
  RESTAURANT_ORDER_STATUSES,
  RESTAURANT_REASON_MAX,
  RESTAURANT_ROUND_LINES_MAX,
  RESTAURANT_SEATS_MAX,
  RESTAURANT_TABLES_MAX,
  restaurantOrderLineSchema,
  restaurantOrderLineUpdateSchema,
  restaurantOrderMoveSchema,
  restaurantOrderOpenSchema,
  restaurantOrderRoundSchema,
  restaurantReasonSchema,
  restaurantSettingsUpdateSchema,
  restaurantSplitSchema,
  restaurantTableInputSchema,
  restaurantTablesBulkSchema,
  restaurantTableUpdateSchema,
} from "./restaurant";

/**
 * F9-RESTO-04 — los contratos del Restaurante en shared: lo que el API valida
 * y el web arma con la MISMA forma. Cada esquema con sus válidos y sus
 * inválidos; la división `custom` es la regla que más importa: un renglón se
 * cobra en UNA cuenta, ni en dos ni en ninguna.
 */
const ALMACEN = "6f1c2b3a-4d5e-4f60-8a7b-9c0d1e2f3a4b";
const PRODUCTO = "0b9f8e7d-6c5b-4a39-8281-7f6e5d4c3b2a";
const SERVICIO = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
const PRESENTACION = "2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e";
const R1 = "3c4d5e6f-7a8b-4c9d-8e1f-2a3b4c5d6e7f";
const R2 = "4d5e6f7a-8b9c-4d0e-9f2a-3b4c5d6e7f8a";
const R3 = "5e6f7a8b-9c0d-4e1f-a03b-4c5d6e7f8a9b";

const mensajes = (result: { success: boolean; error?: { issues: { message: string }[] } }) =>
  result.error?.issues.map((i) => i.message) ?? [];

describe("los topes y los estados (F9-RESTO-04)", () => {
  it("una cuenta abierta está abierta, cerrada o cancelada", () => {
    expect(RESTAURANT_ORDER_STATUSES).toEqual(["open", "closed", "canceled"]);
  });

  it("200 mesas por sucursal, 30 comensales por mesa, 12 cuentas por división y notas de 140", () => {
    expect(RESTAURANT_TABLES_MAX).toBe(200);
    expect(RESTAURANT_SEATS_MAX).toBe(30);
    expect(RESTAURANT_CHECKS_MAX).toBe(12);
    expect(RESTAURANT_LINE_NOTE_MAX).toBe(140);
  });
});

describe("la mesa", () => {
  it("acepta sucursal, nombre y comensales; recorta los espacios del nombre", () => {
    expect(
      restaurantTableInputSchema.parse({ warehouseId: ALMACEN, name: "  Terraza 1 ", seats: 4 }),
    ).toEqual({ warehouseId: ALMACEN, name: "Terraza 1", seats: 4 });
  });

  it.each([
    ["sin nombre", { warehouseId: ALMACEN, name: "   ", seats: 4 }],
    ["un nombre de 41", { warehouseId: ALMACEN, name: "M".repeat(41), seats: 4 }],
    ["0 comensales", { warehouseId: ALMACEN, name: "Mesa 1", seats: 0 }],
    ["31 comensales", { warehouseId: ALMACEN, name: "Mesa 1", seats: 31 }],
    ["comensales con decimales", { warehouseId: ALMACEN, name: "Mesa 1", seats: 2.5 }],
    ["sin sucursal", { name: "Mesa 1", seats: 4 }],
    ["un campo de más", { warehouseId: ALMACEN, name: "Mesa 1", seats: 4, tenantId: ALMACEN }],
  ])("rechaza %s", (_caso, input) => {
    expect(restaurantTableInputSchema.safeParse(input).success).toBe(false);
  });

  it("editar: cualquier campo menos la sucursal, y al menos uno", () => {
    expect(restaurantTableUpdateSchema.parse({ isActive: false })).toEqual({ isActive: false });
    expect(restaurantTableUpdateSchema.safeParse({ warehouseId: ALMACEN }).success).toBe(false);
    expect(mensajes(restaurantTableUpdateSchema.safeParse({}))).toEqual([
      "restaurant.empty_update",
    ]);
  });
});

describe("el alta en serie", () => {
  it("acepta cuántas, prefijo, desde qué número y comensales", () => {
    expect(
      restaurantTablesBulkSchema.parse({
        warehouseId: ALMACEN,
        count: 12,
        prefix: " Mesa ",
        startAt: 1,
        seats: 4,
      }),
    ).toEqual({ warehouseId: ALMACEN, count: 12, prefix: "Mesa", startAt: 1, seats: 4 });
  });

  it.each([
    ["0 mesas", { count: 0 }],
    ["201 mesas", { count: 201 }],
    ["un número inicial negativo", { startAt: -1 }],
    ["un prefijo de 31", { prefix: "P".repeat(31) }],
    ["31 comensales", { seats: 31 }],
  ])("rechaza %s", (_caso, cambio) => {
    const base = { warehouseId: ALMACEN, count: 12, prefix: "Mesa", startAt: 1, seats: 4 };
    expect(restaurantTablesBulkSchema.safeParse({ ...base, ...cambio }).success).toBe(false);
  });

  it("los nombres: «Mesa 1» a «Mesa 12»; sin prefijo, solo el número", () => {
    expect(bulkTableNames({ prefix: "Mesa", startAt: 1, count: 3 })).toEqual([
      "Mesa 1",
      "Mesa 2",
      "Mesa 3",
    ]);
    expect(bulkTableNames({ prefix: "Barra", startAt: 10, count: 2 })).toEqual([
      "Barra 10",
      "Barra 11",
    ]);
    expect(bulkTableNames({ prefix: "", startAt: 1, count: 2 })).toEqual(["1", "2"]);
  });
});

describe("el renglón de la cuenta", () => {
  it("un producto con presentación, cantidad, comensal y nota", () => {
    expect(
      restaurantOrderLineSchema.parse({
        productId: PRODUCTO,
        presentationId: PRESENTACION,
        quantity: "2",
        seat: 3,
        note: " sin cebolla ",
      }),
    ).toEqual({
      productId: PRODUCTO,
      presentationId: PRESENTACION,
      quantity: 2,
      seat: 3,
      note: "sin cebolla",
    });
  });

  it("un servicio para compartir (`seat` null) y sin nota", () => {
    expect(
      restaurantOrderLineSchema.parse({ serviceId: SERVICIO, quantity: 1, seat: null }),
    ).toEqual({ serviceId: SERVICIO, quantity: 1, seat: null });
  });

  it("producto y servicio a la vez, o ninguno, rebotan con su clave", () => {
    expect(
      mensajes(
        restaurantOrderLineSchema.safeParse({
          productId: PRODUCTO,
          serviceId: SERVICIO,
          quantity: 1,
        }),
      ),
    ).toContain("restaurant.line_kind_invalid");
    expect(mensajes(restaurantOrderLineSchema.safeParse({ quantity: 1 }))).toContain(
      "restaurant.line_kind_invalid",
    );
  });

  it.each([
    ["cantidad cero", { productId: PRODUCTO, quantity: 0 }],
    ["cinco decimales", { productId: PRODUCTO, quantity: 0.12345 }],
    ["comensal 0", { productId: PRODUCTO, quantity: 1, seat: 0 }],
    ["comensal 31", { productId: PRODUCTO, quantity: 1, seat: 31 }],
    ["una nota de 141", { productId: PRODUCTO, quantity: 1, note: "n".repeat(141) }],
    [
      "presentación en un servicio",
      { serviceId: SERVICIO, presentationId: PRESENTACION, quantity: 1 },
    ],
    ["un precio (lo pone la caja)", { productId: PRODUCTO, quantity: 1, unitPrice: "10" }],
  ])("rechaza %s", (_caso, input) => {
    expect(restaurantOrderLineSchema.safeParse(input).success).toBe(false);
  });
});

describe("la división de la cuenta", () => {
  it("una sola cuenta, o una por comensal con lo compartido a uno de ellos", () => {
    expect(restaurantSplitSchema.parse({ mode: "single" })).toEqual({ mode: "single" });
    expect(restaurantSplitSchema.parse({ mode: "by_seat", sharedToSeat: 2 })).toEqual({
      mode: "by_seat",
      sharedToSeat: 2,
    });
    expect(restaurantSplitSchema.parse({ mode: "by_seat" })).toEqual({ mode: "by_seat" });
  });

  it("armada a mano: grupos de renglones con su etiqueta", () => {
    const split = {
      mode: "custom",
      checks: [{ label: "Ana", lineIds: [R1, R2] }, { lineIds: [R3] }],
    };
    expect(restaurantSplitSchema.parse(split)).toEqual(split);
  });

  it("un renglón en dos cuentas se rechaza con su clave", () => {
    const resultado = restaurantSplitSchema.safeParse({
      mode: "custom",
      checks: [{ lineIds: [R1, R2] }, { lineIds: [R2, R3] }],
    });
    expect(resultado.success).toBe(false);
    expect(mensajes(resultado)).toContain("restaurant.line_in_two_checks");
  });

  it.each([
    ["un modo inventado", { mode: "equal" }],
    ["una cuenta vacía", { mode: "custom", checks: [{ lineIds: [] }] }],
    ["sin cuentas", { mode: "custom", checks: [] }],
    [
      "13 cuentas",
      {
        mode: "custom",
        checks: Array.from({ length: 13 }, () => ({ lineIds: [crypto.randomUUID()] })),
      },
    ],
    ["un comensal 0 para lo compartido", { mode: "by_seat", sharedToSeat: 0 }],
    ["cuentas en el modo single", { mode: "single", checks: [{ lineIds: [R1] }] }],
  ])("rechaza %s", (_caso, input) => {
    expect(restaurantSplitSchema.safeParse(input).success).toBe(false);
  });

  describe("contra los renglones pendientes de la cuenta", () => {
    const pendientes = [R1, R2, R3];

    it("todos los pendientes, cada uno en una cuenta: no hay problema", () => {
      expect(findCustomSplitProblem([{ lineIds: [R1, R3] }, { lineIds: [R2] }], pendientes)).toBe(
        null,
      );
    });

    it("dejar un renglón fuera se rechaza y dice cuál", () => {
      expect(findCustomSplitProblem([{ lineIds: [R1] }, { lineIds: [R3] }], pendientes)).toEqual({
        problem: "unassigned_lines",
        lineIds: [R2],
      });
    });

    it("repetir un renglón en dos cuentas se rechaza y dice cuál", () => {
      expect(
        findCustomSplitProblem([{ lineIds: [R1, R2] }, { lineIds: [R2, R3] }], pendientes),
      ).toEqual({ problem: "line_in_two_checks", lineIds: [R2] });
    });

    it("un renglón que no está pendiente (ya cobrado, anulado o de otra cuenta) se rechaza", () => {
      const ajeno = crypto.randomUUID();
      expect(findCustomSplitProblem([{ lineIds: [R1, R2, R3, ajeno] }], pendientes)).toEqual({
        problem: "unknown_line",
        lineIds: [ajeno],
      });
    });
  });
});

describe("la configuración del módulo", () => {
  it("sin fila: se lleva la cuenta por persona y sin canal de mesa", () => {
    expect(DEFAULT_RESTAURANT_SETTINGS).toEqual({ useSeats: true, dineInChannelId: null });
  });

  it("cambiarla: cualquiera de los dos campos, y al menos uno", () => {
    expect(restaurantSettingsUpdateSchema.parse({ useSeats: false })).toEqual({ useSeats: false });
    expect(restaurantSettingsUpdateSchema.parse({ dineInChannelId: null })).toEqual({
      dineInChannelId: null,
    });
    expect(restaurantSettingsUpdateSchema.parse({ dineInChannelId: ALMACEN })).toEqual({
      dineInChannelId: ALMACEN,
    });
    expect(mensajes(restaurantSettingsUpdateSchema.safeParse({}))).toEqual([
      "restaurant.empty_update",
    ]);
    expect(restaurantSettingsUpdateSchema.safeParse({ dineInChannelId: "uber" }).success).toBe(
      false,
    );
  });
});

describe("abrir la cuenta, pedir y corregir (F9-RESTO-09 a 13)", () => {
  const MESA = "6a7b8c9d-0e1f-4a2b-8c3d-4e5f6a7b8c9d";
  const renglon = { productId: PRODUCTO, quantity: 1 };

  it("abrir: la mesa y de 1 a 30 personas", () => {
    expect(restaurantOrderOpenSchema.parse({ tableId: MESA, guests: 4 })).toEqual({
      tableId: MESA,
      guests: 4,
    });
    expect(restaurantOrderOpenSchema.safeParse({ tableId: MESA, guests: 0 }).success).toBe(false);
    expect(
      restaurantOrderOpenSchema.safeParse({ tableId: MESA, guests: RESTAURANT_SEATS_MAX + 1 })
        .success,
    ).toBe(false);
    expect(restaurantOrderOpenSchema.safeParse({ tableId: "mesa-1", guests: 2 }).success).toBe(
      false,
    );
  });

  it("una ronda lleva de 1 a 50 renglones; vacía rebota con su clave", () => {
    expect(restaurantOrderRoundSchema.parse({ lines: [renglon, renglon] }).lines).toHaveLength(2);
    expect(mensajes(restaurantOrderRoundSchema.safeParse({ lines: [] }))).toEqual([
      "restaurant.round_needs_lines",
    ]);
    const demasiados = Array.from({ length: RESTAURANT_ROUND_LINES_MAX + 1 }, () => renglon);
    expect(restaurantOrderRoundSchema.safeParse({ lines: demasiados }).success).toBe(false);
  });

  it("corregir un renglón: cantidad, persona (null = para compartir) o nota (null la quita), y al menos uno", () => {
    expect(restaurantOrderLineUpdateSchema.parse({ quantity: "2.5" })).toEqual({ quantity: 2.5 });
    expect(restaurantOrderLineUpdateSchema.parse({ seat: null, note: null })).toEqual({
      seat: null,
      note: null,
    });
    expect(mensajes(restaurantOrderLineUpdateSchema.safeParse({}))).toEqual([
      "restaurant.empty_update",
    ]);
    expect(restaurantOrderLineUpdateSchema.safeParse({ quantity: 0 }).success).toBe(false);
    expect(restaurantOrderLineUpdateSchema.safeParse({ seat: 0 }).success).toBe(false);
    expect(restaurantOrderLineUpdateSchema.safeParse({ productId: PRODUCTO }).success).toBe(false);
  });

  it("el motivo es opcional en el esquema (lo exige el API con 422) y tiene tope", () => {
    expect(restaurantReasonSchema.parse({})).toEqual({});
    expect(restaurantReasonSchema.parse({ reason: "  Se equivocó  " })).toEqual({
      reason: "Se equivocó",
    });
    expect(
      restaurantReasonSchema.safeParse({ reason: "x".repeat(RESTAURANT_REASON_MAX + 1) }).success,
    ).toBe(false);
  });

  it("cambiar de mesa: solo el id de la otra mesa", () => {
    expect(restaurantOrderMoveSchema.parse({ tableId: MESA })).toEqual({ tableId: MESA });
    expect(restaurantOrderMoveSchema.safeParse({ tableId: MESA, guests: 2 }).success).toBe(false);
  });
});
