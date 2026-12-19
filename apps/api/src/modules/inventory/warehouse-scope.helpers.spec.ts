import { ForbiddenException, NotFoundException } from "@nestjs/common";
import type { UserScope } from "../../infrastructure/warehouse-scope/request-warehouse-scope";
import {
  assertRecordInScope,
  assertWarehouseInScope,
  warehouseScopeWhere,
} from "./warehouse-scope.helpers";

/**
 * F3-CORE-03 — el alcance por almacén, primer consumidor real de
 * `@CurrentUserScope()` (existía desde F1-SCOPE sin que nadie lo usara).
 *
 * Tres estados posibles del scope, y los tres importan:
 *  · `"all"`      — sin restricción (el default permisivo de F2-SCOPE-01: un
 *                   tenant chico que nunca asignó alcances ve todo);
 *  · `[a, b]`     — solo esos almacenes;
 *  · `[]`         — ninguno. Es el fail-closed del interceptor, no un "todos".
 */
describe("alcance por almacén (F3-CORE-03)", () => {
  const A = "11111111-1111-4111-8111-111111111111";
  const B = "22222222-2222-4222-8222-222222222222";

  describe("assertWarehouseInScope", () => {
    it("con `all` deja pasar cualquier almacén", () => {
      expect(() => assertWarehouseInScope({ warehouseIds: "all" }, A)).not.toThrow();
    });

    it("con una lista deja pasar los suyos y frena los ajenos", () => {
      const scope: UserScope = { warehouseIds: [A] };

      expect(() => assertWarehouseInScope(scope, A)).not.toThrow();
      expect(() => assertWarehouseInScope(scope, B)).toThrow(ForbiddenException);
    });

    /**
     * El caso que más importa: lista VACÍA no significa "todos". Es el
     * fail-closed del interceptor cuando no pudo resolver el scope, y
     * confundirlo con `all` abriría el inventario entero.
     */
    it("con la lista vacía frena TODO: `[]` no es `all`", () => {
      expect(() => assertWarehouseInScope({ warehouseIds: [] }, A)).toThrow(ForbiddenException);
    });

    it("el 403 dice qué pasó, con clave traducible", () => {
      try {
        assertWarehouseInScope({ warehouseIds: [] }, A);
        throw new Error("debería haber lanzado");
      } catch (error) {
        expect((error as ForbiddenException).getResponse()).toMatchObject({
          message: "inventory.warehouse_out_of_scope",
        });
      }
    });
  });

  describe("warehouseScopeWhere", () => {
    it("con `all` no filtra nada: un `where` vacío", () => {
      expect(warehouseScopeWhere({ warehouseIds: "all" })).toEqual({});
    });

    it("con una lista filtra por ids", () => {
      expect(warehouseScopeWhere({ warehouseIds: [A, B] })).toEqual({ id: { in: [A, B] } });
    });

    it("con la lista vacía devuelve un filtro que no matchea nada", () => {
      expect(warehouseScopeWhere({ warehouseIds: [] })).toEqual({ id: { in: [] } });
    });
  });

  // F10-SEC2-09 — un registro abierto por su id, fuera del alcance, responde
  // igual que uno que no existe.
  describe("assertRecordInScope", () => {
    const NO_EXISTE = "pos.sale_not_found";

    it("sin scope (llamada interna) o con `all` deja pasar", () => {
      expect(() => assertRecordInScope(undefined, B, NO_EXISTE)).not.toThrow();
      expect(() => assertRecordInScope({ warehouseIds: "all" }, B, NO_EXISTE)).not.toThrow();
    });

    it("deja pasar lo de sus sucursales y responde 404 con la clave del recurso en lo ajeno", () => {
      const scope: UserScope = { warehouseIds: [A] };
      expect(() => assertRecordInScope(scope, A, NO_EXISTE)).not.toThrow();
      expect(() => assertRecordInScope(scope, B, NO_EXISTE)).toThrow(NotFoundException);
      try {
        assertRecordInScope(scope, B, NO_EXISTE);
      } catch (e) {
        expect((e as NotFoundException).getResponse()).toEqual({ message: NO_EXISTE });
      }
    });

    it("con varias sucursales basta una en el alcance; las nulas no cuentan", () => {
      const scope: UserScope = { warehouseIds: [A] };
      expect(() => assertRecordInScope(scope, [B, A], NO_EXISTE)).not.toThrow();
      expect(() => assertRecordInScope(scope, [B, null], NO_EXISTE)).toThrow(NotFoundException);
      expect(() => assertRecordInScope(scope, [null, undefined], NO_EXISTE)).toThrow(
        NotFoundException,
      );
    });

    it("con la lista vacía frena todo: `[]` no es `all`", () => {
      expect(() => assertRecordInScope({ warehouseIds: [] }, A, NO_EXISTE)).toThrow(
        NotFoundException,
      );
    });
  });
});
