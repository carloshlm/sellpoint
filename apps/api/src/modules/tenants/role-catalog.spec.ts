import { resolveRolePermissionCodes, TENANT_ROLE_KEYS, TENANT_ROLES } from "./role-catalog";

/**
 * F10-MANFIX-22 — los cuatro roles de fábrica: una CLAVE fija, que es su
 * identidad (`roles.system_key`), y un NOMBRE en el idioma del negocio, que el
 * negocio puede cambiar. Los nombres son la decisión de Carlos del 2026-09-24;
 * este test es el que impide cambiarlos sin decidirlo.
 */
describe("TENANT_ROLES (F10-MANFIX-22)", () => {
  it("cada rol de fábrica tiene su clave y su nombre en español y en inglés", () => {
    expect(TENANT_ROLES).toEqual([
      { key: "admin", name: { es: "Administrador", en: "Admin" } },
      { key: "manager", name: { es: "Encargado", en: "Manager" } },
      { key: "seller", name: { es: "Cajero", en: "Cashier" } },
      { key: "viewer", name: { es: "Consulta", en: "Viewer" } },
    ]);
  });

  it("las claves, en el orden en que nacen, son las cuatro que admite el CHECK de roles.system_key", () => {
    expect(TENANT_ROLE_KEYS).toEqual(["admin", "manager", "seller", "viewer"]);
  });
});

describe("resolveRolePermissionCodes", () => {
  const catalog = [
    "users:read",
    "users:manage",
    "roles:read",
    "roles:manage",
    "products:read",
    "products:manage",
    "pos:sell",
    "reports:read",
    "tenants:manage",
    // F2-DB-10
    "catalogs:read",
    "catalogs:write",
    "catalogs:manage",
    "warehouses:read",
    "warehouses:manage",
  ];

  it("Admin recibe TODOS los codes del catálogo", () => {
    const result = resolveRolePermissionCodes(catalog);
    expect(result.admin).toEqual(catalog);
  });

  it("Manager no administra usuarios, roles, el negocio ni la ESTRUCTURA del catálogo", () => {
    const result = resolveRolePermissionCodes(catalog);
    expect(result.manager).not.toContain("users:manage");
    expect(result.manager).not.toContain("roles:manage");
    // F1-WEB-ONBOARD-01 (D4 del design): configurar el negocio tampoco es
    // tarea de Manager.
    expect(result.manager).not.toContain("tenants:manage");
    // F2-DB-10: definir qué campos existen cambia la forma de los datos de
    // todo el negocio — no es operación diaria.
    expect(result.manager).not.toContain("catalogs:manage");
  });

  it("Manager SÍ opera el día a día: registros, productos y almacenes", () => {
    const result = resolveRolePermissionCodes(catalog);
    expect(result.manager).toContain("products:manage");
    expect(result.manager).toContain("catalogs:write");
    expect(result.manager).toContain("warehouses:manage");
  });

  it("Seller solo recibe pos:sell y products:read (si existen en el catálogo)", () => {
    const result = resolveRolePermissionCodes(catalog);
    expect(result.seller.sort()).toEqual(["pos:sell", "products:read"]);
  });

  it("Viewer recibe solo codes que terminan en :read", () => {
    const result = resolveRolePermissionCodes(catalog);
    expect(result.viewer.sort()).toEqual([
      "catalogs:read",
      "products:read",
      "reports:read",
      "roles:read",
      "users:read",
      "warehouses:read",
    ]);
  });

  /**
   * F9-CLINIC-05 — tres permisos: `:read` (catálogos), `:manage` (CRUD) y
   * `:attend` (expedientes). Viewer solo lee; Manager los tres (el médico
   * suele ser Manager); el vendedor ninguno.
   */
  describe("permisos del Consultorio Médico (F9-CLINIC-05)", () => {
    const clinico = [
      ...catalog,
      "medical_clinic:read",
      "medical_clinic:manage",
      "medical_clinic:attend",
    ];

    it("Manager recibe los tres, incluido :attend", () => {
      const result = resolveRolePermissionCodes(clinico);
      expect(result.manager).toEqual(
        expect.arrayContaining([
          "medical_clinic:read",
          "medical_clinic:manage",
          "medical_clinic:attend",
        ]),
      );
    });

    it("Viewer recibe :read y NO :attend", () => {
      const result = resolveRolePermissionCodes(clinico);
      expect(result.viewer).toContain("medical_clinic:read");
      expect(result.viewer).not.toContain("medical_clinic:attend");
      expect(result.viewer).not.toContain("medical_clinic:manage");
    });

    it("Seller no recibe ninguno", () => {
      const result = resolveRolePermissionCodes(clinico);
      expect(result.seller.some((c) => c.startsWith("medical_clinic:"))).toBe(false);
    });
  });

  /**
   * F9-PLANMOD-02 — Compras, Gastos y Proveedores: la regla implícita reparte
   * sola (`:read` a Viewer, el resto a Manager, nada a Seller). Este test fija
   * que nadie meta un `:manage` de estos en MANAGER_EXCLUDED_CODES por error.
   */
  describe("permisos de Compras, Gastos y Proveedores (F9-PLANMOD-02)", () => {
    const conEgresos = [
      ...catalog,
      "purchases:read",
      "purchases:manage",
      "purchases:cancel",
      "expenses:read",
      "expenses:manage",
      "expenses:cancel",
      "suppliers:read",
      "suppliers:manage",
    ];

    it("Manager recibe los ocho, incluidos :manage y :cancel", () => {
      const result = resolveRolePermissionCodes(conEgresos);
      expect(result.manager).toEqual(
        expect.arrayContaining([
          "purchases:manage",
          "purchases:cancel",
          "expenses:manage",
          "expenses:cancel",
          "suppliers:manage",
        ]),
      );
    });

    it("Viewer recibe solo los tres :read; Seller ninguno", () => {
      const result = resolveRolePermissionCodes(conEgresos);
      expect(result.viewer).toEqual(
        expect.arrayContaining(["purchases:read", "expenses:read", "suppliers:read"]),
      );
      expect(result.viewer).not.toContain("purchases:manage");
      expect(result.viewer).not.toContain("expenses:cancel");
      expect(
        result.seller.some(
          (c) =>
            c.startsWith("purchases:") || c.startsWith("expenses:") || c.startsWith("suppliers:"),
        ),
      ).toBe(false);
    });
  });

  /**
   * F9-RESTO-03 — tres permisos: `:read` (ver mesas y cuentas), `:manage`
   * (las mesas y la configuración) y `:attend` (abrir cuentas, pedir y
   * dividir). Decisión de Carlos del 2026-11-27: el Cajero ATIENDE mesas —a
   * diferencia del consultorio, aquí quien cobra es quien atiende—, pero no
   * configura el salón. Cada rol recibe EXACTAMENTE lo suyo.
   */
  describe("permisos del Restaurante (F9-RESTO-03)", () => {
    const RESTAURANTE = ["restaurant:read", "restaurant:manage", "restaurant:attend"];
    const conRestaurante = [...catalog, ...RESTAURANTE];
    const delRestaurante = (codes: string[]) =>
      codes.filter((c) => c.startsWith("restaurant:")).sort();

    it("Admin recibe los tres", () => {
      const result = resolveRolePermissionCodes(conRestaurante);
      expect(delRestaurante(result.admin)).toEqual([...RESTAURANTE].sort());
    });

    it("Manager recibe los tres: configurar las mesas es tarea diaria del encargado", () => {
      const result = resolveRolePermissionCodes(conRestaurante);
      expect(delRestaurante(result.manager)).toEqual([...RESTAURANTE].sort());
    });

    it("el Cajero recibe exactamente :read y :attend, nunca :manage", () => {
      const result = resolveRolePermissionCodes(conRestaurante);
      expect(delRestaurante(result.seller)).toEqual(["restaurant:attend", "restaurant:read"]);
    });

    it("Consulta recibe solo :read", () => {
      const result = resolveRolePermissionCodes(conRestaurante);
      expect(delRestaurante(result.viewer)).toEqual(["restaurant:read"]);
    });
  });

  it("catálogo vacío → todos los roles nacen sin permisos (degradación aceptada)", () => {
    const result = resolveRolePermissionCodes([]);
    for (const role of TENANT_ROLE_KEYS) {
      expect(result[role]).toEqual([]);
    }
  });
  /**
   * F3-DB-05. Los tres permisos de inventario reparten así:
   *
   *  · `inventory:read`     — kardex, stock, traspasos, documentos (Viewer lo
   *    recibe solo porque termina en `:read`, que es la regla implícita).
   *  · `inventory:movement` — crear y confirmar movimientos.
   *  · `inventory:manage`   — cancelar un traspaso (el stock NO vuelve) y
   *    aprobar un inventario físico (reescribe el saldo contra lo contado).
   *    Las dos son decisiones que un Manager no debería poder tomar solo, por
   *    eso entra a `MANAGER_EXCLUDED_CODES`.
   */
  describe("permisos de inventario (F3-DB-05)", () => {
    const CODES = ["inventory:read", "inventory:movement", "inventory:manage"];

    it("Admin recibe los tres", () => {
      const result = resolveRolePermissionCodes(CODES);
      expect(result.admin).toEqual(expect.arrayContaining(CODES));
    });

    it("Manager mueve inventario pero NO aprueba conteos ni cancela traspasos", () => {
      const result = resolveRolePermissionCodes(CODES);

      expect(result.manager).toEqual(
        expect.arrayContaining(["inventory:read", "inventory:movement"]),
      );
      expect(result.manager).not.toContain("inventory:manage");
    });

    it("Viewer solo lee", () => {
      const result = resolveRolePermissionCodes(CODES);

      expect(result.viewer).toEqual(["inventory:read"]);
    });

    it("Seller no recibe ninguno: F4 decide qué necesita el POS", () => {
      const result = resolveRolePermissionCodes(CODES);

      expect(result.seller).toEqual([]);
    });
  });

  /**
   * F3-SVC-02 — el catálogo de servicios.
   *
   * A diferencia de `inventory:manage`, gestionar servicios NO entra a
   * `MANAGER_EXCLUDED_CODES`: dar de alta un corte de pelo o cambiarle el
   * precio es tarea diaria, y nada de eso reescribe historia.
   *
   * La excepción real está en Seller: es el ÚNICO set explícito, y sin
   * `services:read` el vendedor no tendría qué vender cuando llegue F4.
   */
  describe("permisos de servicios (F3-SVC-02)", () => {
    const CODES = ["services:read", "services:manage"];

    it("Admin recibe los dos", () => {
      expect(resolveRolePermissionCodes(CODES).admin).toEqual(expect.arrayContaining(CODES));
    });

    it("Manager también los dos: gestionar servicios es tarea diaria", () => {
      expect(resolveRolePermissionCodes(CODES).manager).toEqual(expect.arrayContaining(CODES));
    });

    it("Viewer solo lee", () => {
      expect(resolveRolePermissionCodes(CODES).viewer).toEqual(["services:read"]);
    });

    it("Seller LEE servicios: en F4 los vende, y sin leerlos no hay qué vender", () => {
      const result = resolveRolePermissionCodes(CODES);

      expect(result.seller).toEqual(["services:read"]);
      // Pero no los administra: cambiar un precio no es tarea de mostrador.
      expect(result.seller).not.toContain("services:manage");
    });
  });

  /**
   * F4-DB-03. `pos:view` no es un permiso nuevo inventado acá: VISTAS §9.3 lo
   * exigía desde el diseño original y NO existía en el catálogo — un permiso
   * fantasma que la atomización de F4 detectó y que nace aquí en vez de
   * heredarse el hueco.
   */
  /**
   * F9-RECEP-04. Recepción reparte por las reglas que ya existen: Admin y
   * Manager los dos codes, Viewer el `:read`. Seller NINGUNO — `POS_SELLER_CODES`
   * es una lista cerrada, y la recepcionista es un rol propio que el negocio
   * arma con roles personalizados, o un Manager. Este test es lo que impide
   * que alguien «le agregue Recepción al vendedor» sin decidirlo.
   */
  describe("permisos de Recepción (F9-RECEP-04)", () => {
    const CODES = ["reception:read", "reception:manage"];

    it("Admin y Manager reciben los dos; Viewer solo lee; Seller ninguno", () => {
      const result = resolveRolePermissionCodes(CODES);
      expect(result.admin.sort()).toEqual(["reception:manage", "reception:read"]);
      expect(result.manager.sort()).toEqual(["reception:manage", "reception:read"]);
      expect(result.viewer).toEqual(["reception:read"]);
      expect(result.seller).toEqual([]);
    });
  });

  describe("permisos del punto de venta (F4-DB-03)", () => {
    const CODES = ["pos:sell", "pos:quote", "pos:view"];

    it("Admin recibe los tres", () => {
      expect(resolveRolePermissionCodes(CODES).admin.sort()).toEqual([
        "pos:quote",
        "pos:sell",
        "pos:view",
      ]);
    });

    it("Manager también: cotizar y consultar el historial son tarea diaria", () => {
      expect(resolveRolePermissionCodes(CODES).manager.sort()).toEqual([
        "pos:quote",
        "pos:sell",
        "pos:view",
      ]);
    });

    it("Seller recibe los tres: vende, cotiza y reimprime", () => {
      expect(resolveRolePermissionCodes(CODES).seller.sort()).toEqual([
        "pos:quote",
        "pos:sell",
        "pos:view",
      ]);
    });

    /**
     * **El caso que la regla del `:read` no alcanzaba.** `pos:view` es lectura
     * pura pero se llama `:view`, así que `readCodes` lo dejaba fuera y el
     * auditor no podía ver las ventas que vino a auditar. Va explícito en
     * `VIEWER_EXTRA_CODES`; este test es lo que impide que alguien lo saque
     * "porque no termina en :read".
     */
    it("Viewer VE el historial aunque el code no termine en `:read`", () => {
      const result = resolveRolePermissionCodes(CODES);

      expect(result.viewer).toEqual(["pos:view"]);
      // Pero no cotiza: emitir un documento no es leer.
      expect(result.viewer).not.toContain("pos:quote");
      expect(result.viewer).not.toContain("pos:sell");
    });

    /**
     * El caso de Carlos: una recepción que cotiza sin poder cobrar. No lo
     * resuelve un rol base sino un rol CUSTOM con un solo permiso — y el
     * catálogo tiene que permitirlo sin trucos.
     */
    it("`pos:quote` es independiente de `pos:sell`: se puede cotizar sin cobrar", () => {
      const soloCotizar = resolveRolePermissionCodes(["pos:quote"]);

      expect(soloCotizar.admin).toEqual(["pos:quote"]);
      expect(soloCotizar.seller).toEqual(["pos:quote"]);
      expect(soloCotizar.seller).not.toContain("pos:sell");
    });
  });
});
