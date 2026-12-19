import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import { localCalendarDate } from "@sellpoint/shared";
import sharp from "sharp";
import request from "supertest";
import type { App } from "supertest/types";
import { AppModule } from "../../src/app.module";
import { PrismaService } from "../../src/infrastructure/prisma/prisma.service";
import { MAILER } from "../../src/modules/mail/mailer.port";
import { NoopMailer } from "../../src/modules/mail/noop.mailer";
import { extractTokenFromLink } from "./support/extract-token-from-link";
import { textoDelPdf, tieneImagen } from "./support/pdf-text";
import { startTestApp } from "./support/start-test-app";

/**
 * F4-QUOTE — la cotización.
 *
 * **Una lista con folio, no una operación.** Lo que se protege acá es
 * exactamente eso: que cotizar no exija caja, no mueva un solo gramo de stock,
 * y que al cargarla en el POS los precios se RELEAN del catálogo vigente en
 * vez de copiarse del papel.
 */
describe("Cotización (F4-QUOTE)", () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const OWNER_PASSWORD = "twelve-characters";

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MAILER)
      .useClass(NoopMailer)
      .compile();
    app = moduleFixture.createNestApplication();
    await startTestApp(app);
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
  });

  const bearer = (t: string) => `Bearer ${t}`;

  async function registerAndLogin(): Promise<{ token: string; tenantId: string }> {
    const email = `quote-${randomUUID()}@example.com`;
    await request(app.getHttpServer())
      .post("/auth/register-tenant")
      .send({
        tenantName: `Tenant quote ${randomUUID()}`,
        email,
        password: OWNER_PASSWORD,
        firstName: "Ana",
        lastName: "Pérez",
        locale: "es",
      })
      .expect(201);

    const mailer = app.get<NoopMailer>(MAILER);
    const link = extractTokenFromLink(mailer.sent.find((m) => m.to === email)?.vars.link);
    await request(app.getHttpServer()).post("/auth/verify-email").send({ token: link }).expect(200);

    const login = await request(app.getHttpServer())
      .post("/auth/login")
      .send({ email, password: OWNER_PASSWORD })
      .expect(200);

    const body = login.body as { accessToken: string };
    const payload = JSON.parse(
      Buffer.from(body.accessToken.split(".")[1] as string, "base64").toString(),
    ) as { tenantId: string };

    return { token: body.accessToken, tenantId: payload.tenantId };
  }

  /** Un producto con stock cargado por el camino REAL: entrada confirmada. */
  async function escenario(cantidad = 100) {
    const { token, tenantId } = await registerAndLogin();

    const { productoId, almacenId, presentacionId, sku } = await prisma.withTenantContext(
      tenantId,
      async (tx) => {
        const almacen = await tx.warehouse.findFirstOrThrow({ select: { id: true } });
        const producto = await tx.product.create({
          data: { tenantId, sku: `Q-${randomUUID().slice(0, 8)}`, name: "Paracetamol" },
        });
        const presentacion = await tx.productPresentation.create({
          data: {
            tenantId,
            productId: producto.id,
            name: "Pieza",
            factor: "1",
            price: "15.00",
            isDefaultSale: true,
            allowFractionalInput: false,
          },
        });
        // El almacén asignado: sin él la cotización pide elegir uno.
        await tx.user.updateMany({ where: { tenantId }, data: { defaultWarehouseId: almacen.id } });
        return {
          productoId: producto.id,
          almacenId: almacen.id,
          presentacionId: presentacion.id,
          sku: producto.sku,
        };
      },
    );

    if (cantidad > 0) {
      const doc = await request(app.getHttpServer())
        .post("/inventory/documents")
        .set("Authorization", bearer(token))
        .send({ type: "entry", warehouseId: almacenId })
        .expect(201);
      const docId = (doc.body as { id: string }).id;
      await request(app.getHttpServer())
        .patch(`/inventory/documents/${docId}`)
        .set("Authorization", bearer(token))
        .send({ reasonCode: "adjustment", reasonNote: "carga inicial" })
        .expect(200);
      await request(app.getHttpServer())
        .post(`/inventory/documents/${docId}/lines`)
        .set("Authorization", bearer(token))
        .send({ productId: productoId, quantity: cantidad })
        .expect(201);
      await request(app.getHttpServer())
        .post(`/inventory/documents/${docId}/confirm`)
        .set("Authorization", bearer(token))
        .send({})
        .expect(201);
    }

    return { token, tenantId, productoId, almacenId, presentacionId, sku };
  }

  const cotizar = (token: string, body: Record<string, unknown>) =>
    request(app.getHttpServer()).post("/pos/quotes").set("Authorization", bearer(token)).send(body);

  const abrirTurno = (token: string) =>
    request(app.getHttpServer()).post("/pos/session").set("Authorization", bearer(token)).send({});

  describe("crear (F4-QUOTE-01)", () => {
    /**
     * ⚠ LA INVARIANTE DEL MÓDULO. Cotizar es responder "¿cuánto me sale?", y
     * eso pasa en el mostrador, por teléfono o caminando por el pasillo.
     * Exigir caja abierta para contestar una pregunta sería burocracia pura.
     */
    it("cotizar SIN turno abierto funciona", async () => {
      const e = await escenario();

      const res = await cotizar(e.token, {
        lines: [{ productId: e.productoId, quantity: 2 }],
      }).expect(201);

      expect((res.body as { status: string }).status).toBe("open");
    });

    it("toma el folio COT y la serie avanza", async () => {
      const e = await escenario();

      const primera = await cotizar(e.token, {
        lines: [{ productId: e.productoId, quantity: 1 }],
      }).expect(201);
      const segunda = await cotizar(e.token, {
        lines: [{ productId: e.productoId, quantity: 1 }],
      }).expect(201);

      expect((primera.body as { folio: string }).folio).toBe("COT-000001");
      expect((segunda.body as { folio: string }).folio).toBe("COT-000002");
    });

    /**
     * ⚠ Una cotización es una LISTA, no una operación: no reserva, no
     * descuenta, no escribe un solo movimiento.
     */
    it("el stock NO cambia y no queda ningún movimiento", async () => {
      const e = await escenario(50);

      await cotizar(e.token, { lines: [{ productId: e.productoId, quantity: 30 }] }).expect(201);

      const { saldo, movimientos } = await prisma.withTenantContext(e.tenantId, async (tx) => ({
        saldo: await tx.stockByWarehouse.findFirstOrThrow({
          where: { productId: e.productoId, warehouseId: e.almacenId },
          select: { quantity: true },
        }),
        // Solo el de la carga inicial: la cotización no agrega ninguno.
        movimientos: await tx.stockMovement.count({ where: { productId: e.productoId } }),
      }));

      expect(saldo.quantity.toString()).toBe("50");
      expect(movimientos).toBe(1);
    });

    it("el precio sale del CATÁLOGO, no del cuerpo del POST", async () => {
      const e = await escenario();

      const res = await cotizar(e.token, {
        // Ni siquiera se manda un precio: el DTO es `.strict()` y lo rechazaría.
        lines: [{ productId: e.productoId, quantity: 3 }],
      }).expect(201);

      const body = res.body as { total: string; lines: { unitPrice: string }[] };
      expect(body.lines[0]?.unitPrice).toBe("15");
      expect(body.total).toBe("45");
    });

    it("la línea guarda una descripción que sobrevive al renombre del producto", async () => {
      const e = await escenario();
      const res = await cotizar(e.token, {
        lines: [{ productId: e.productoId, quantity: 1 }],
      }).expect(201);
      const quoteId = (res.body as { id: string }).id;

      await prisma.withTenantContext(e.tenantId, (tx) =>
        tx.product.update({ where: { id: e.productoId }, data: { name: "OTRO NOMBRE" } }),
      );

      const detalle = await request(app.getHttpServer())
        .get(`/pos/quotes/${quoteId}`)
        .set("Authorization", bearer(e.token))
        .expect(200);

      // El papel que el cliente se llevó decía esto.
      expect(
        (detalle.body as { lines: { description: string }[] }).lines[0]?.description,
      ).toContain("Paracetamol");
    });

    /**
     * ⚠ LA REGLA DE CARLOS (2026-08-20), el lado que F3 no pudo cerrar. La
     * VENTA lo hereda del ledger —FEFO se niega a tomar un lote caducado— pero
     * la cotización no genera movimiento, así que su bloqueo vive en la
     * disponibilidad.
     */
    it("un producto cuyo único stock está VENCIDO no se puede cotizar", async () => {
      const e = await escenario(0);
      // Ayer en el día del NEGOCIO (CDMX), no en el de UTC: la caducidad se
      // corta con ese día (2026-12-18), y de 18:00 a 24:00 de CDMX el «ayer»
      // de UTC todavía es hoy para el negocio: el lote seguiría vigente.
      const ayer = new Date(
        `${localCalendarDate("America/Mexico_City", new Date())}T00:00:00.000Z`,
      );
      ayer.setUTCDate(ayer.getUTCDate() - 1);

      await prisma.withTenantContext(e.tenantId, async (tx) => {
        await tx.product.update({ where: { id: e.productoId }, data: { tracksLots: true } });
        const lote = await tx.productLot.create({
          data: { tenantId: e.tenantId, productId: e.productoId, lotCode: "cad", expiresAt: ayer },
        });
        await tx.stockLot.create({
          data: {
            tenantId: e.tenantId,
            lotId: lote.id,
            warehouseId: e.almacenId,
            location: "",
            quantity: 40,
          },
        });
        await tx.stockByWarehouse.create({
          data: {
            tenantId: e.tenantId,
            productId: e.productoId,
            warehouseId: e.almacenId,
            quantity: 40,
          },
        });
      });

      const res = await cotizar(e.token, {
        lines: [{ productId: e.productoId, quantity: 1 }],
      }).expect(422);

      // Hay 40 en el anaquel y ninguna vendible: el mensaje tiene que nombrar
      // cuál, no decir un "no se puede" que nadie sabe interpretar.
      expect((res.body as { sku: string }).sku).toBe(e.sku);
    });

    /**
     * F4-CONCEPT-04 — el concepto: descripción + precio, sin catálogo ni
     * stock. Se suma al total con el precio que trae, y el producto de al
     * lado sigue pasando por la regla de siempre.
     */
    it("una cotización mixta producto + concepto suma bien y el concepto no toca stock", async () => {
      const { token, productoId } = await escenario(10);

      const res = await cotizar(token, {
        lines: [
          { productId: productoId, quantity: 2 },
          { concept: { description: "Flete a domicilio", unitPrice: 150 }, quantity: 1 },
        ],
      }).expect(201);

      const body = res.body as {
        total: string;
        lines: { kind: string; description: string; unitPrice: string; productId: string | null }[];
      };
      // 2 × 15.00 del catálogo + 150.00 del concepto.
      expect(body.total).toBe("180");
      expect(body.lines[1]).toMatchObject({
        kind: "concept",
        description: "Flete a domicilio",
        unitPrice: "150",
        productId: null,
      });
      expect(body.lines[0]?.kind).toBe("product");
    });

    it("un concepto se cotiza aunque el almacén esté vacío: no depende del stock", async () => {
      const { token } = await escenario(0);
      await cotizar(token, {
        lines: [{ concept: { description: "Anticipo", unitPrice: 200 }, quantity: 1 }],
      }).expect(201);
    });

    it("un producto SIN stock en ese almacén tampoco se cotiza", async () => {
      const e = await escenario(0);

      await cotizar(e.token, { lines: [{ productId: e.productoId, quantity: 1 }] }).expect(422);
    });
  });

  describe("listar, ver y cancelar (F4-QUOTE-01)", () => {
    /**
     * El rango de fechas, con el mismo contrato que ventas, kardex y
     * documentos: días del calendario del NEGOCIO (`YYYY-MM-DD`), traducidos
     * a instantes por el servidor con la zona del tenant.
     */
    const hoyEnCdmx = () =>
      new Intl.DateTimeFormat("en-CA", {
        timeZone: "America/Mexico_City",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(new Date());

    it("una cotización de HOY entra en el rango que termina hoy", async () => {
      const e = await escenario();
      await cotizar(e.token, { lines: [{ productId: e.productoId, quantity: 1 }] }).expect(201);

      const hoy = hoyEnCdmx();
      const res = await request(app.getHttpServer())
        .get("/pos/quotes")
        .query({ from: hoy, to: hoy })
        .set("Authorization", bearer(e.token))
        .expect(200);

      expect((res.body as { total: number }).total).toBe(1);
    });

    it("un rango que termina AYER no la trae", async () => {
      const e = await escenario();
      await cotizar(e.token, { lines: [{ productId: e.productoId, quantity: 1 }] }).expect(201);

      const ayer = new Intl.DateTimeFormat("en-CA", {
        timeZone: "America/Mexico_City",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(new Date(Date.now() - 86_400_000));
      const res = await request(app.getHttpServer())
        .get("/pos/quotes")
        .query({ to: ayer })
        .set("Authorization", bearer(e.token))
        .expect(200);

      expect((res.body as { total: number }).total).toBe(0);
    });

    it("busca por folio PARCIAL: el cliente dicta el número por teléfono", async () => {
      const e = await escenario();
      await cotizar(e.token, { lines: [{ productId: e.productoId, quantity: 1 }] }).expect(201);

      const res = await request(app.getHttpServer())
        .get("/pos/quotes")
        .query({ folio: "00001" })
        .set("Authorization", bearer(e.token))
        .expect(200);

      expect((res.body as { rows: { folio: string }[] }).rows[0]?.folio).toBe("COT-000001");
    });

    /**
     * F9-RESTO-29 — el filtro por ORIGEN. La caja no conoce los módulos: solo
     * distingue si la cotización trae `source_module`. `direct` = del
     * mostrador, `module` = la emitió un módulo, `all` (o sin el parámetro) =
     * todas. Con un folio escrito se busca en todas: quien lo tiene en la mano
     * no sabe de dónde salió.
     */
    describe("el origen de la cotización (F9-RESTO-29)", () => {
      /** Una cotización de mostrador (COT-000001) y una que emitió un módulo (COT-000002). */
      async function deLosDosOrigenes() {
        const e = await escenario();
        await cotizar(e.token, { lines: [{ productId: e.productoId, quantity: 1 }] }).expect(201);
        const delModulo = await cotizar(e.token, {
          lines: [{ productId: e.productoId, quantity: 2 }],
        }).expect(201);
        await prisma.withTenantContext(e.tenantId, (tx) =>
          tx.quote.update({
            where: { id: (delModulo.body as { id: string }).id },
            data: { sourceModule: "restaurant", sourceRef: randomUUID() },
          }),
        );
        return e;
      }

      const folios = async (token: string, query: Record<string, string>) => {
        const res = await request(app.getHttpServer())
          .get("/pos/quotes")
          .query(query)
          .set("Authorization", bearer(token))
          .expect(200);
        const cuerpo = res.body as { rows: { folio: string }[]; total: number };
        return { folios: cuerpo.rows.map((r) => r.folio).sort(), total: cuerpo.total };
      };

      it("direct trae las del mostrador, module las de un módulo, y all o sin el parámetro, todas", async () => {
        const e = await deLosDosOrigenes();

        expect(await folios(e.token, { origin: "direct" })).toEqual({
          folios: ["COT-000001"],
          total: 1,
        });
        expect(await folios(e.token, { origin: "module" })).toEqual({
          folios: ["COT-000002"],
          total: 1,
        });
        expect(await folios(e.token, { origin: "all" })).toEqual({
          folios: ["COT-000001", "COT-000002"],
          total: 2,
        });
        expect(await folios(e.token, {})).toEqual({
          folios: ["COT-000001", "COT-000002"],
          total: 2,
        });
      });

      it("buscar un folio la encuentra sea cual sea su origen: el texto ignora el filtro", async () => {
        const e = await deLosDosOrigenes();

        expect(await folios(e.token, { origin: "direct", folio: "000002" })).toEqual({
          folios: ["COT-000002"],
          total: 1,
        });
        expect(await folios(e.token, { origin: "module", folio: "000001" })).toEqual({
          folios: ["COT-000001"],
          total: 1,
        });
      });

      it("un origen que no existe → 400", async () => {
        const e = await escenario(0);
        await request(app.getHttpServer())
          .get("/pos/quotes")
          .query({ origin: "restaurant" })
          .set("Authorization", bearer(e.token))
          .expect(400);
      });
    });

    it("cancelar la deja `canceled` con su fecha", async () => {
      const e = await escenario();
      const creada = await cotizar(e.token, {
        lines: [{ productId: e.productoId, quantity: 1 }],
      }).expect(201);
      const id = (creada.body as { id: string }).id;

      const res = await request(app.getHttpServer())
        .post(`/pos/quotes/${id}/cancel`)
        .set("Authorization", bearer(e.token))
        .send({ reason: "el cliente se arrepintió" })
        .expect(200);

      expect((res.body as { status: string }).status).toBe("canceled");
      const fila = await prisma.withTenantContext(e.tenantId, (tx) =>
        tx.quote.findUniqueOrThrow({ where: { id }, select: { canceledAt: true } }),
      );
      // El CHECK `quotes_status_coherent` lo exige y el test lo fija.
      expect(fila.canceledAt).not.toBeNull();
    });

    it("cancelar dos veces da 409, no una segunda cancelación", async () => {
      const e = await escenario();
      const creada = await cotizar(e.token, {
        lines: [{ productId: e.productoId, quantity: 1 }],
      }).expect(201);
      const id = (creada.body as { id: string }).id;
      await request(app.getHttpServer())
        .post(`/pos/quotes/${id}/cancel`)
        .set("Authorization", bearer(e.token))
        .send({})
        .expect(200);

      await request(app.getHttpServer())
        .post(`/pos/quotes/${id}/cancel`)
        .set("Authorization", bearer(e.token))
        .send({})
        .expect(409);
    });

    it("una cotización de otro tenant no existe para este: 404", async () => {
      const e = await escenario();
      const ajeno = await escenario();
      const suya = await cotizar(ajeno.token, {
        lines: [{ productId: ajeno.productoId, quantity: 1 }],
      }).expect(201);

      await request(app.getHttpServer())
        .get(`/pos/quotes/${(suya.body as { id: string }).id}`)
        .set("Authorization", bearer(e.token))
        .expect(404);
    });
  });

  describe("cargar en la venta (F4-QUOTE-02)", () => {
    const paraVender = (token: string, folio: string) =>
      request(app.getHttpServer())
        .get(`/pos/quotes/folio/${folio}/for-sale`)
        .set("Authorization", bearer(token));

    it("sin turno abierto no se carga: la disponibilidad no tiene contra qué resolverse", async () => {
      const e = await escenario();
      await cotizar(e.token, { lines: [{ productId: e.productoId, quantity: 1 }] }).expect(201);

      await paraVender(e.token, "COT-000001").expect(409);
    });

    /**
     * ⚠ LA DECISIÓN DE CARLOS: la cotización NO congela precios. Un papel de
     * hace un mes no puede obligar al negocio a un precio que ya no existe.
     */
    it("un precio cambiado entre cotizar y cargar: manda el NUEVO", async () => {
      const e = await escenario();
      await cotizar(e.token, { lines: [{ productId: e.productoId, quantity: 2 }] }).expect(201);
      await abrirTurno(e.token).expect(201);

      await prisma.withTenantContext(e.tenantId, (tx) =>
        tx.productPresentation.update({
          where: { id: e.presentacionId },
          data: { price: "20.00" },
        }),
      );

      const res = await paraVender(e.token, "COT-000001").expect(200);
      const linea = (res.body as { lines: { unitPrice: string; quotedUnitPrice: string }[] })
        .lines[0];

      expect(linea?.unitPrice).toBe("20");
      // Y el del papel viaja igual, para poder EXPLICAR la diferencia en vez
      // de descubrirla en la caja.
      expect(linea?.quotedUnitPrice).toBe("15");
    });

    it("lo que no alcanza viene MARCADO, no escondido", async () => {
      const e = await escenario(5);
      await cotizar(e.token, { lines: [{ productId: e.productoId, quantity: 3 }] }).expect(201);
      await abrirTurno(e.token).expect(201);

      // Se vende casi todo por otro lado: la cotización queda sin cubrir.
      await request(app.getHttpServer())
        .post("/pos/sales")
        .set("Authorization", bearer(e.token))
        .send({ paymentMethod: "cash", lines: [{ productId: e.productoId, quantity: 4 }] })
        .expect(201);

      const res = await paraVender(e.token, "COT-000001").expect(200);
      const linea = (res.body as { lines: { shortfall: string | null }[] }).lines[0];

      // La línea SIGUE ahí; lo que cambia es que dice cuánto falta.
      expect(linea?.shortfall).toBe("2");
    });

    it("con «Mostrar existencias» apagado, ni el faltante ni el disponible viajan a la caja (F4-POSVIS)", async () => {
      const e = await escenario(5);
      await cotizar(e.token, { lines: [{ productId: e.productoId, quantity: 3 }] }).expect(201);
      await abrirTurno(e.token).expect(201);
      await request(app.getHttpServer())
        .post("/pos/sales")
        .set("Authorization", bearer(e.token))
        .send({ paymentMethod: "cash", lines: [{ productId: e.productoId, quantity: 4 }] })
        .expect(201);
      await request(app.getHttpServer())
        .patch("/tenants/me")
        .set("Authorization", bearer(e.token))
        .send({ posShowsStock: false })
        .expect(200);

      const res = await paraVender(e.token, "COT-000001").expect(200);
      const linea = (
        res.body as {
          lines: {
            unavailable: boolean;
            shortfall: string | null;
            item: { type: string; available: string | null; expired: string | null } | null;
          }[];
        }
      ).lines[0];

      // La línea sigue vendible y sigue ahí: lo que no viaja es la cantidad.
      expect(linea?.unavailable).toBe(false);
      expect(linea?.shortfall).toBeNull();
      expect(linea?.item).toMatchObject({ type: "product", available: null, expired: null });
    });

    /**
     * F4-CONCEPT-05 — el concepto es la única línea con precio CONGELADO: no
     * hay catálogo que releer. Vuelve como `LookupConceptItem` con el id de
     * la línea de la cotización, que es lo que la venta va a mandar.
     */
    it("un concepto vuelve disponible, con el precio del papel y el id de su línea", async () => {
      const e = await escenario();
      const creada = await cotizar(e.token, {
        lines: [
          { productId: e.productoId, quantity: 1 },
          { concept: { description: "Flete a domicilio", unitPrice: 150 }, quantity: 1 },
        ],
      }).expect(201);
      const lineaConcepto = (creada.body as { lines: { id: string }[] }).lines[1];
      await abrirTurno(e.token).expect(201);

      const res = await paraVender(e.token, "COT-000001").expect(200);
      const linea = (
        res.body as {
          lines: {
            unavailable: boolean;
            unitPrice: string | null;
            shortfall: string | null;
            item: { type: string; id: string; description?: string; unitPrice?: string } | null;
          }[];
        }
      ).lines[1];

      expect(linea?.unavailable).toBe(false);
      expect(linea?.unitPrice).toBe("150");
      expect(linea?.shortfall).toBeNull();
      expect(linea?.item).toMatchObject({
        type: "concept",
        id: lineaConcepto?.id,
        description: "Flete a domicilio",
        unitPrice: "150",
      });
    });

    it("al cobrarla, la venta queda vinculada y la cotización pasa a `loaded`", async () => {
      const e = await escenario();
      const creada = await cotizar(e.token, {
        lines: [{ productId: e.productoId, quantity: 2 }],
      }).expect(201);
      const quoteId = (creada.body as { id: string }).id;
      await abrirTurno(e.token).expect(201);

      const venta = await request(app.getHttpServer())
        .post("/pos/sales")
        .set("Authorization", bearer(e.token))
        .send({
          paymentMethod: "cash",
          quoteId,
          lines: [{ productId: e.productoId, quantity: 2 }],
        })
        .expect(201);

      expect((venta.body as { quoteId: string }).quoteId).toBe(quoteId);
      const fila = await prisma.withTenantContext(e.tenantId, (tx) =>
        tx.quote.findUniqueOrThrow({
          where: { id: quoteId },
          select: { status: true, loadedAt: true },
        }),
      );
      expect(fila.status).toBe("loaded");
      expect(fila.loadedAt).not.toBeNull();
    });

    /**
     * ⚠ El papel se canjea UNA vez. Sin esto, un cliente con el folio en la
     * mano podría cobrarlo dos veces.
     */
    it("una cotización ya cargada no se cobra de nuevo", async () => {
      const e = await escenario();
      const creada = await cotizar(e.token, {
        lines: [{ productId: e.productoId, quantity: 1 }],
      }).expect(201);
      const quoteId = (creada.body as { id: string }).id;
      await abrirTurno(e.token).expect(201);
      await request(app.getHttpServer())
        .post("/pos/sales")
        .set("Authorization", bearer(e.token))
        .send({ paymentMethod: "cash", quoteId, lines: [{ productId: e.productoId, quantity: 1 }] })
        .expect(201);

      const segunda = await request(app.getHttpServer())
        .post("/pos/sales")
        .set("Authorization", bearer(e.token))
        .send({ paymentMethod: "cash", quoteId, lines: [{ productId: e.productoId, quantity: 1 }] })
        .expect(409);

      expect((segunda.body as { message: string }).message).toContain("ya se usó");
      // Y el rechazo no dejó media venta ni gastó stock de más.
      const ventas = await prisma.withTenantContext(e.tenantId, (tx) => tx.sale.count());
      expect(ventas).toBe(1);
    });

    it("una cotización CANCELADA tampoco se carga", async () => {
      const e = await escenario();
      const creada = await cotizar(e.token, {
        lines: [{ productId: e.productoId, quantity: 1 }],
      }).expect(201);
      await request(app.getHttpServer())
        .post(`/pos/quotes/${(creada.body as { id: string }).id}/cancel`)
        .set("Authorization", bearer(e.token))
        .send({})
        .expect(200);
      await abrirTurno(e.token).expect(201);

      await paraVender(e.token, "COT-000001").expect(409);
    });

    it("el folio en minúsculas resuelve igual: el cajero no teclea mayúsculas", async () => {
      const e = await escenario();
      await cotizar(e.token, { lines: [{ productId: e.productoId, quantity: 1 }] }).expect(201);
      await abrirTurno(e.token).expect(201);

      await paraVender(e.token, "cot-000001").expect(200);
    });
  });

  /**
   * F9-RESTO-37 — la marca «se cobra tal cual».
   *
   * Es del núcleo y genérica: la pone el MÓDULO que crea la cotización (el
   * restaurante, en cada cuenta a pagar) y la caja la obedece sin saber de
   * qué módulo vino. Quien cotiza en caja no la pone: su cotización nace sin
   * ella y el `POST` la rechaza.
   */
  describe("se cobra tal cual (F9-RESTO-37 y 39)", () => {
    const paraVender = (token: string, folio: string) =>
      request(app.getHttpServer())
        .get(`/pos/quotes/folio/${folio}/for-sale`)
        .set("Authorization", bearer(token));
    const detalle = (token: string, id: string) =>
      request(app.getHttpServer()).get(`/pos/quotes/${id}`).set("Authorization", bearer(token));
    /** Lo que hace un módulo al crear su cotización: ponerle la marca. */
    const marcarTalCual = (tenantId: string, id: string) =>
      prisma.withTenantContext(tenantId, (tx) =>
        tx.quote.update({ where: { id }, data: { chargeAsIs: true } }),
      );

    it("la del mostrador nace sin la marca: el detalle y la caja dicen `chargeAsIs: false`", async () => {
      const e = await escenario();
      const creada = await cotizar(e.token, {
        lines: [{ productId: e.productoId, quantity: 1 }],
      }).expect(201);
      const id = (creada.body as { id: string }).id;
      await abrirTurno(e.token).expect(201);

      const ver = await detalle(e.token, id).expect(200);
      expect((ver.body as { chargeAsIs: boolean }).chargeAsIs).toBe(false);
      const carga = await paraVender(e.token, "COT-000001").expect(200);
      expect((carga.body as { chargeAsIs: boolean }).chargeAsIs).toBe(false);
    });

    it("la caja recibe la marca de la cotización que la trae, en `for-sale` y en el detalle", async () => {
      const e = await escenario();
      const creada = await cotizar(e.token, {
        lines: [{ productId: e.productoId, quantity: 1 }],
      }).expect(201);
      const id = (creada.body as { id: string }).id;
      await marcarTalCual(e.tenantId, id);
      await abrirTurno(e.token).expect(201);

      const carga = await paraVender(e.token, "COT-000001").expect(200);
      expect(carga.body).toMatchObject({ id, folio: "COT-000001", chargeAsIs: true });
      const ver = await detalle(e.token, id).expect(200);
      expect((ver.body as { chargeAsIs: boolean }).chargeAsIs).toBe(true);
    });

    it("`POST /pos/quotes` no acepta la marca: 400 y ninguna cotización", async () => {
      const e = await escenario();

      await cotizar(e.token, {
        lines: [{ productId: e.productoId, quantity: 1 }],
        chargeAsIs: true,
      }).expect(400);

      const cotizaciones = await prisma.withTenantContext(e.tenantId, (tx) => tx.quote.count());
      expect(cotizaciones).toBe(0);
    });

    /**
     * F9-RESTO-39 — y la venta la hace cumplir: con `quoteId` de una cotización
     * tal cual, la venta trae exactamente sus renglones (el mismo número y,
     * emparejados por tipo + producto o servicio + presentación, la misma
     * cantidad, en cualquier orden) y ningún descuento. Si no, 422 y no se
     * guarda nada. El PRECIO no se compara: la caja cobra el de hoy.
     */
    describe("la venta trae exactamente sus renglones (F9-RESTO-39)", () => {
      interface RenglonCotizado {
        id: string;
        kind: string;
        productId: string | null;
        quantity: string;
      }
      /** Los canales del negocio: «Mostrador» es el por omisión. */
      interface Canales {
        mesa: string;
        llevar: string;
        mostrador: string;
      }
      interface TalCual {
        e: Awaited<ReturnType<typeof escenario>>;
        quoteId: string;
        /** Los renglones como la caja los manda tal cual: el producto ×2, el flete y el producto ×1. */
        renglones: Record<string, unknown>[];
        canales: Canales | null;
      }

      const crearCanal = async (token: string, cuerpo: Record<string, unknown>) =>
        (
          (
            await request(app.getHttpServer())
              .post("/pos/sale-channels")
              .set("Authorization", bearer(token))
              .send(cuerpo)
              .expect(201)
          ).body as { id: string }
        ).id;

      /**
       * Una cotización de producto ×2, un flete y producto ×1, con la marca y
       * el turno abierto. Con `canal`, el negocio tiene «En mesa», «Para
       * llevar» y «Mostrador» (el por omisión), y la cotización lleva «En
       * mesa» o ninguno.
       */
      async function cotizacionTalCual(
        marcada = true,
        canal?: "mesa" | "ninguno",
      ): Promise<TalCual> {
        const e = await escenario();
        const canales =
          canal === undefined
            ? null
            : {
                mesa: await crearCanal(e.token, { name: "En mesa", kind: "dine_in" }),
                llevar: await crearCanal(e.token, { name: "Para llevar", kind: "takeout" }),
                mostrador: await crearCanal(e.token, {
                  name: "Mostrador",
                  kind: "counter",
                  isDefault: true,
                }),
              };
        const creada = await cotizar(e.token, {
          lines: [
            { productId: e.productoId, quantity: 2 },
            { concept: { description: "Flete", unitPrice: 50 }, quantity: 1 },
            { productId: e.productoId, quantity: 1 },
          ],
          ...(canal === "mesa" && canales !== null && { channelId: canales.mesa }),
        }).expect(201);
        const cuerpo = creada.body as { id: string; lines: RenglonCotizado[] };
        if (marcada) {
          await marcarTalCual(e.tenantId, cuerpo.id);
        }
        await abrirTurno(e.token).expect(201);
        const renglones = cuerpo.lines.map((l) =>
          l.kind === "concept"
            ? { quoteLineId: l.id, quantity: Number(l.quantity) }
            : { productId: l.productId, quoteLineId: l.id, quantity: Number(l.quantity) },
        );
        return { e, quoteId: cuerpo.id, renglones, canales };
      }

      const cobrar = (t: TalCual, extra: Record<string, unknown>) =>
        request(app.getHttpServer())
          .post("/pos/sales")
          .set("Authorization", bearer(t.e.token))
          .send({ paymentMethod: "cash", quoteId: t.quoteId, ...extra });

      /** Lo que un rechazo no debe dejar: la cotización abierta, ninguna venta, ningún movimiento. */
      async function nadaGuardado(t: TalCual, movimientosAntes: number) {
        const quedo = await prisma.withTenantContext(t.e.tenantId, async (tx) => ({
          cotizacion: (
            await tx.quote.findUniqueOrThrow({ where: { id: t.quoteId }, select: { status: true } })
          ).status,
          ventas: await tx.sale.count(),
          movimientos: await tx.stockMovement.count(),
        }));
        expect(quedo).toEqual({ cotizacion: "open", ventas: 0, movimientos: movimientosAntes });
      }

      const movimientosDe = (t: TalCual) =>
        prisma.withTenantContext(t.e.tenantId, (tx) => tx.stockMovement.count());

      /** El 422 de la regla, con su texto. */
      const esElRechazo = (body: unknown) =>
        expect(body).toMatchObject({
          code: "pos.quote_charge_as_is",
          message: "Esta cotización se cobra tal cual: corrígela en su origen.",
        });

      it("tal cual, en otro orden, se cobra: 201 y la cotización queda `loaded`", async () => {
        const t = await cotizacionTalCual();
        const [doble, flete, sencillo] = t.renglones;

        const venta = await cobrar(t, { lines: [flete, sencillo, doble] }).expect(201);

        expect((venta.body as { quoteId: string }).quoteId).toBe(t.quoteId);
        const fila = await prisma.withTenantContext(t.e.tenantId, (tx) =>
          tx.quote.findUniqueOrThrow({ where: { id: t.quoteId }, select: { status: true } }),
        );
        expect(fila.status).toBe("loaded");
      });

      it("un renglón de más → 422 pos.quote_charge_as_is; la cotización sigue abierta y no hay venta ni movimientos", async () => {
        const t = await cotizacionTalCual();
        const antes = await movimientosDe(t);

        const res = await cobrar(t, {
          lines: [...t.renglones, { productId: t.e.productoId, quantity: 1 }],
        }).expect(422);

        esElRechazo(res.body);
        await nadaGuardado(t, antes);
      });

      it("un renglón de menos → 422", async () => {
        const t = await cotizacionTalCual();
        const antes = await movimientosDe(t);

        const res = await cobrar(t, { lines: t.renglones.slice(0, 2) }).expect(422);

        esElRechazo(res.body);
        await nadaGuardado(t, antes);
      });

      it("otra cantidad en un renglón → 422", async () => {
        const t = await cotizacionTalCual();
        const antes = await movimientosDe(t);
        const [doble, flete, sencillo] = t.renglones;

        const res = await cobrar(t, { lines: [{ ...doble, quantity: 3 }, flete, sencillo] }).expect(
          422,
        );

        esElRechazo(res.body);
        await nadaGuardado(t, antes);
      });

      it("con descuento: el del ticket → 422; el del renglón, 400 desde el esquema", async () => {
        const t = await cotizacionTalCual();
        const antes = await movimientosDe(t);
        const [doble, flete, sencillo] = t.renglones;
        await request(app.getHttpServer())
          .patch("/tenants/me")
          .set("Authorization", bearer(t.e.token))
          .send({ discountCode: "1234" })
          .expect(200);

        // El del renglón ni siquiera pasa del esquema (F10-SEC2-04): ninguna
        // venta lo acepta, con cotización o sin ella.
        await cobrar(t, {
          lines: [{ ...doble, discount: 1 }, flete, sencillo],
        }).expect(400);
        const delTicket = await cobrar(t, {
          lines: t.renglones,
          discount: { amount: 5, code: "1234" },
        }).expect(422);
        esElRechazo(delTicket.body);
        await nadaGuardado(t, antes);
      });

      it("sin la marca, la caja la cobra con cambios como siempre", async () => {
        const t = await cotizacionTalCual(false);
        const [doble, flete] = t.renglones;

        await cobrar(t, {
          lines: [{ ...doble, quantity: 3 }, flete, { productId: t.e.productoId, quantity: 4 }],
        }).expect(201);
      });

      /**
       * B6-FIX-1 — el rastro de cada renglón (`quoteLineId`) también es parte
       * de la firma: lo cobrado por renglón se atribuye por ese rastro
       * (`sale_items.source_ref`), así que cobrar los mismos productos sin él,
       * o con el de otro renglón, atribuiría mal lo vendido.
       */
      it("un producto sin su rastro, o con el rastro de otro renglón → 422 (B6-FIX-1)", async () => {
        const t = await cotizacionTalCual();
        const antes = await movimientosDe(t);
        const [doble, flete, sencillo] = t.renglones as [
          Record<string, unknown>,
          Record<string, unknown>,
          Record<string, unknown>,
        ];
        const sinRastro = ({ quoteLineId: _rastro, ...resto }: Record<string, unknown>) => resto;

        const rastroCruzado = await cobrar(t, {
          lines: [sinRastro(doble), flete, { ...sencillo, quoteLineId: doble.quoteLineId }],
        }).expect(422);
        esElRechazo(rastroCruzado.body);
        const rastrosTrocados = await cobrar(t, {
          lines: [
            { ...doble, quoteLineId: sencillo.quoteLineId },
            flete,
            { ...sencillo, quoteLineId: doble.quoteLineId },
          ],
        }).expect(422);
        esElRechazo(rastrosTrocados.body);
        const sinNingunRastro = await cobrar(t, {
          lines: [sinRastro(doble), flete, sinRastro(sencillo)],
        }).expect(422);
        esElRechazo(sinNingunRastro.body);
        await nadaGuardado(t, antes);
      });

      const canalDeLaVenta = (t: TalCual, saleId: string) =>
        prisma.withTenantContext(t.e.tenantId, async (tx) => {
          const venta = await tx.sale.findUniqueOrThrow({
            where: { id: saleId },
            select: { channelId: true },
          });
          return venta.channelId;
        });

      /**
       * B6-FIX-2 — el canal de una cotización tal cual es el suyo: la caja lo
       * muestra fijo y el API lo hace cumplir. Sin `channelId`, la venta lo
       * hereda como siempre.
       */
      it("el canal es el de la cotización: otro → 422; el suyo, mandado o no, se cobra (B6-FIX-2)", async () => {
        const t = await cotizacionTalCual(true, "mesa");
        const canales = t.canales as Canales;
        const antes = await movimientosDe(t);

        for (const channelId of [canales.llevar, canales.mostrador]) {
          const res = await cobrar(t, { lines: t.renglones, channelId }).expect(422);
          esElRechazo(res.body);
        }
        await nadaGuardado(t, antes);

        const conElSuyo = await cobrar(t, {
          lines: t.renglones,
          channelId: canales.mesa,
        }).expect(201);
        expect(await canalDeLaVenta(t, (conElSuyo.body as { id: string }).id)).toBe(canales.mesa);

        const otra = await cotizacionTalCual(true, "mesa");
        const sinCanal = await cobrar(otra, { lines: otra.renglones }).expect(201);
        expect(await canalDeLaVenta(otra, (sinCanal.body as { id: string }).id)).toBe(
          (otra.canales as Canales).mesa,
        );
      });

      it("una cotización tal cual sin canal se cobra con el por omisión, mandado o no; otro → 422 (B6-FIX-2)", async () => {
        const t = await cotizacionTalCual(true, "ninguno");
        const canales = t.canales as Canales;
        const antes = await movimientosDe(t);

        const res = await cobrar(t, { lines: t.renglones, channelId: canales.llevar }).expect(422);
        esElRechazo(res.body);
        await nadaGuardado(t, antes);

        const conElPorOmision = await cobrar(t, {
          lines: t.renglones,
          channelId: canales.mostrador,
        }).expect(201);
        expect(await canalDeLaVenta(t, (conElPorOmision.body as { id: string }).id)).toBe(
          canales.mostrador,
        );
      });

      it("sin la marca, la venta de una cotización con canal toma el que mande la caja, como siempre", async () => {
        const t = await cotizacionTalCual(false, "mesa");
        const canales = t.canales as Canales;

        const venta = await cobrar(t, { lines: t.renglones, channelId: canales.llevar }).expect(
          201,
        );

        expect(await canalDeLaVenta(t, (venta.body as { id: string }).id)).toBe(canales.llevar);
      });
    });
  });

  /**
   * F4-TICKET-01 — el papel.
   *
   * El e2e verifica el TRANSPORTE (que baje un `application/pdf` de verdad);
   * QUÉ dice el papel lo fija `ticket.renderer.spec.ts` sobre la definición,
   * que es donde se puede leer en vez de comparar bytes.
   */
  describe("el ticket (F4-TICKET-01)", () => {
    it("la cotización baja un PDF con su folio en el nombre", async () => {
      const e = await escenario();
      const creada = await cotizar(e.token, {
        lines: [{ productId: e.productoId, quantity: 2 }],
      }).expect(201);

      const res = await request(app.getHttpServer())
        .get(`/pos/quotes/${(creada.body as { id: string }).id}/ticket`)
        .set("Authorization", bearer(e.token))
        .expect(200);

      expect(res.headers["content-type"]).toContain("application/pdf");
      expect(res.headers["content-disposition"]).toContain("COT-000001.pdf");
      // Un PDF real empieza con `%PDF`. Sin esto, un cuerpo vacío con el header
      // correcto pasaría el test.
      expect(res.body.subarray(0, 4).toString()).toBe("%PDF");
    });

    it("obedece la configuración: logotipo incrustado, RFC apagado y mensaje propio (F4-TICKETCFG-05)", async () => {
      const e = await escenario();
      await request(app.getHttpServer())
        .patch("/tenants/me")
        .set("Authorization", bearer(e.token))
        .send({ taxId: "XAXX010101000" })
        .expect(200);
      await request(app.getHttpServer())
        .put("/tenants/me/ticket-settings")
        .set("Authorization", bearer(e.token))
        .send({ showTaxId: false, footerMessage: "Vuelva pronto" })
        .expect(200);
      const png = await sharp({
        create: { width: 300, height: 120, channels: 3, background: "#444" },
      })
        .png()
        .toBuffer();
      await request(app.getHttpServer())
        .put("/tenants/me/ticket-settings/logo")
        .set("Authorization", bearer(e.token))
        .send({ content: png.toString("base64") })
        .expect(200);
      await abrirTurno(e.token).expect(201);
      const venta = await request(app.getHttpServer())
        .post("/pos/sales")
        .set("Authorization", bearer(e.token))
        .send({ paymentMethod: "cash", lines: [{ productId: e.productoId, quantity: 1 }] })
        .expect(201);

      const res = await request(app.getHttpServer())
        .get(`/pos/sales/${(venta.body as { id: string }).id}/ticket`)
        .set("Authorization", bearer(e.token))
        .expect(200);
      const pdf = res.body as Buffer;
      // El papel, no sus cabeceras: lleva la imagen, dice el mensaje propio y
      // NO dice el RFC que el negocio apagó.
      expect(tieneImagen(pdf)).toBe(true);
      const texto = textoDelPdf(pdf);
      expect(texto).toContain("Vuelva pronto");
      expect(texto).not.toContain("XAXX010101000");

      // La cotización también lleva el logotipo, y su leyenda no se apaga.
      const creada = await cotizar(e.token, {
        lines: [{ productId: e.productoId, quantity: 1 }],
      }).expect(201);
      const cot = await request(app.getHttpServer())
        .get(`/pos/quotes/${(creada.body as { id: string }).id}/ticket`)
        .set("Authorization", bearer(e.token))
        .expect(200);
      expect(tieneImagen(cot.body as Buffer)).toBe(true);
      expect(textoDelPdf(cot.body as Buffer)).toContain("Vuelva pronto");
    });

    it("la venta también, y en el ancho pedido", async () => {
      const e = await escenario();
      await abrirTurno(e.token).expect(201);
      const venta = await request(app.getHttpServer())
        .post("/pos/sales")
        .set("Authorization", bearer(e.token))
        .send({ paymentMethod: "cash", lines: [{ productId: e.productoId, quantity: 1 }] })
        .expect(201);

      const res = await request(app.getHttpServer())
        .get(`/pos/sales/${(venta.body as { id: string }).id}/ticket`)
        .query({ width: "80mm" })
        .set("Authorization", bearer(e.token))
        .expect(200);

      expect(res.headers["content-type"]).toContain("application/pdf");
      expect(res.body.subarray(0, 4).toString()).toBe("%PDF");
    });

    /**
     * Un ancho que no existe cae a 58 mm en vez de reventar: un ticket angosto
     * se lee, un 500 en la caja no.
     */
    it("un ancho inválido no rompe la caja", async () => {
      const e = await escenario();
      const creada = await cotizar(e.token, {
        lines: [{ productId: e.productoId, quantity: 1 }],
      }).expect(201);

      await request(app.getHttpServer())
        .get(`/pos/quotes/${(creada.body as { id: string }).id}/ticket`)
        .query({ width: "300mm" })
        .set("Authorization", bearer(e.token))
        .expect(200);
    });

    it("un ticket de otro tenant no existe para este", async () => {
      const e = await escenario();
      const ajeno = await escenario();
      const suya = await cotizar(ajeno.token, {
        lines: [{ productId: ajeno.productoId, quantity: 1 }],
      }).expect(201);

      await request(app.getHttpServer())
        .get(`/pos/quotes/${(suya.body as { id: string }).id}/ticket`)
        .set("Authorization", bearer(e.token))
        .expect(404);
    });

    /**
     * F10-MANFIX-07 — la hora del papel es la del NEGOCIO, en la venta y en la
     * cotización. El renderer la prueba con fechas fijas; esto prueba que el
     * servicio le pasa `tenants.timezone` y no deja mandar a la zona del
     * proceso (en producción, UTC). Terranova va a media hora del resto: ni el
     * CI ni una computadora de desarrollo caen en ella por accidente.
     */
    it("la venta y la cotización imprimen la hora en la zona del negocio (F10-MANFIX-07)", async () => {
      const e = await escenario();
      const zona = "America/St_Johns";
      await prisma.tenant.update({ where: { id: e.tenantId }, data: { timezone: zona } });
      // F10-MANFIX-19: la HORA ya no lleva «a.m./p.m.» — sale en el idioma
      // PLANO («es»), no en «es-MX». La fecha sigue con región (conserva el
      // cero a la izquierda del mes), como `fechaCorta` en `ticket.renderer.ts`.
      const horaDelNegocio = (instante: Date) => {
        const fecha = new Intl.DateTimeFormat("es-MX", {
          dateStyle: "short",
          timeZone: zona,
        }).format(instante);
        const hora = new Intl.DateTimeFormat("es", { timeStyle: "short", timeZone: zona }).format(
          instante,
        );
        return `${fecha}, ${hora}`;
      };

      await abrirTurno(e.token).expect(201);
      const venta = await request(app.getHttpServer())
        .post("/pos/sales")
        .set("Authorization", bearer(e.token))
        .send({ paymentMethod: "cash", lines: [{ productId: e.productoId, quantity: 1 }] })
        .expect(201);
      const cotizacion = await cotizar(e.token, {
        lines: [{ productId: e.productoId, quantity: 1 }],
      }).expect(201);
      const ventaId = (venta.body as { id: string }).id;
      const cotizacionId = (cotizacion.body as { id: string }).id;
      const creadas = await prisma.withTenantContext(e.tenantId, async (tx) => ({
        venta: await tx.sale.findUniqueOrThrow({
          where: { id: ventaId },
          select: { createdAt: true },
        }),
        cotizacion: await tx.quote.findUniqueOrThrow({
          where: { id: cotizacionId },
          select: { createdAt: true },
        }),
      }));

      // En 80 mm la fecha y la sucursal caben en un renglón: el texto no se parte.
      const papel = async (ruta: string) => {
        const res = await request(app.getHttpServer())
          .get(ruta)
          .query({ width: "80mm" })
          .set("Authorization", bearer(e.token))
          .expect(200);
        return textoDelPdf(res.body as Buffer);
      };

      expect(await papel(`/pos/sales/${ventaId}/ticket`)).toContain(
        horaDelNegocio(creadas.venta.createdAt),
      );
      expect(await papel(`/pos/quotes/${cotizacionId}/ticket`)).toContain(
        horaDelNegocio(creadas.cotizacion.createdAt),
      );
    });
  });
});
