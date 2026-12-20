import { createTurnSchema, listTurnsQuerySchema } from "./dto/turns.dto";
import {
  createCustomerSchema,
  listCustomersQuerySchema,
  updateCustomerSchema,
} from "./dto/upsert-customer.dto";

/**
 * F9-RECEP-05 — los cuerpos de Recepción. El teléfono es E.164 (misma regla
 * que `tenants.phone`), nadie nace mañana, y un update vacío no es un update.
 */
describe("DTOs de Recepción (F9-RECEP-05)", () => {
  const minimo = { firstName: "Ana", lastName: "Pérez" };

  it("un cliente nace con nombres y apellido paterno; lo demás es opcional", () => {
    const parsed = createCustomerSchema.parse(minimo);
    expect(parsed.firstName).toBe("Ana");
    expect(parsed.birthDate).toBeUndefined();
  });

  it("el teléfono es E.164: sin el prefijo internacional rebota con su clave", () => {
    const res = createCustomerSchema.safeParse({ ...minimo, phone: "5512345678" });
    expect(res.success).toBe(false);
    expect(JSON.stringify(res.error?.issues)).toContain("reception.invalid_phone");
    expect(createCustomerSchema.parse({ ...minimo, phone: "+525512345678" }).phone).toBe(
      "+525512345678",
    );
  });

  it("nadie nace mañana", () => {
    const res = createCustomerSchema.safeParse({ ...minimo, birthDate: "2099-01-01" });
    expect(res.success).toBe(false);
    expect(JSON.stringify(res.error?.issues)).toContain("reception.invalid_birth_date");
    expect(createCustomerSchema.parse({ ...minimo, birthDate: "1990-09-02" }).birthDate).toBe(
      "1990-09-02",
    );
    expect(createCustomerSchema.safeParse({ ...minimo, birthDate: "ayer" }).success).toBe(false);
  });

  it("el correo, si viene, tiene que ser un correo", () => {
    expect(createCustomerSchema.safeParse({ ...minimo, email: "nope" }).success).toBe(false);
    expect(createCustomerSchema.parse({ ...minimo, email: "ana@acme.mx" }).email).toBe(
      "ana@acme.mx",
    );
  });

  it("un update vacío rebota con reception.empty_update", () => {
    const res = updateCustomerSchema.safeParse({});
    expect(res.success).toBe(false);
    expect(JSON.stringify(res.error?.issues)).toContain("reception.empty_update");
    expect(updateCustomerSchema.parse({ notes: null }).notes).toBeNull();
  });

  it("la lista pagina con default 20 y tope 100", () => {
    expect(listCustomersQuerySchema.parse({})).toEqual({ page: 1, pageSize: 20 });
    expect(listCustomersQuerySchema.safeParse({ pageSize: 500 }).success).toBe(false);
    expect(listCustomersQuerySchema.parse({ query: "  ana  " }).query).toBe("ana");
  });

  it("un turno se genera sin cliente o con un uuid de cliente", () => {
    expect(createTurnSchema.parse({})).toEqual({});
    expect(createTurnSchema.safeParse({ customerId: "x" }).success).toBe(false);
  });

  it("el filtro de fecha de los turnos es un día del calendario", () => {
    expect(listTurnsQuerySchema.parse({ date: "2026-09-02" }).date).toBe("2026-09-02");
    expect(listTurnsQuerySchema.safeParse({ date: "hoy" }).success).toBe(false);
    expect(listTurnsQuerySchema.parse({}).date).toBeUndefined();
  });

  /**
   * F10-SEC2 lote 6 (r2-4): la forma `AAAA-MM-DD` no alcanza. `new Date`
   * vuelve inválido el mes 13 (y Prisma respondía 500) y corre el 31 de
   * febrero al 3 de marzo (y salían los turnos de otro día sin avisar).
   */
  it("una fecha con la forma correcta pero que no existe rebota con su clave", () => {
    for (const date of ["2026-13-01", "2026-02-31", "2025-02-29", "2026-04-31", "2026-00-10"]) {
      const res = listTurnsQuerySchema.safeParse({ date });
      expect(res.success).toBe(false);
      expect(JSON.stringify(res.error?.issues)).toContain("reception.invalid_date");
    }
    expect(listTurnsQuerySchema.parse({ date: "2024-02-29" }).date).toBe("2024-02-29");
  });

  /**
   * Lo de antes no cambia: una fecha mal ESCRITA (no un día que no existe)
   * sigue respondiendo con la clave de siempre, `reception.invalid_query`.
   * Solo el día inexistente estrena `reception.invalid_date`.
   */
  it("una fecha mal escrita conserva su clave de siempre", () => {
    for (const date of ["hoy", "2026/01/01", "2026-1-1", ""]) {
      const res = listTurnsQuerySchema.safeParse({ date });
      expect(res.success).toBe(false);
      const issues = JSON.stringify(res.error?.issues);
      expect(issues).toContain("reception.invalid_query");
      expect(issues).not.toContain("reception.invalid_date");
    }
  });
});
