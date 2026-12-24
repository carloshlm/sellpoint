import { randomUUID } from "node:crypto";
import { ConfigService } from "@nestjs/config";
import { calculateMargin, splitLineTax, type TaxComponent, type TaxMode } from "@sellpoint/shared";
import type { Env } from "../../config/env.schema";
import { Prisma } from "../../generated/prisma/client";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";
import type { AuthUser } from "../auth/types/auth-user";
import { netUnitCost } from "../cost/cost-tax";
import { marginPct } from "./items-ranking.service";
import {
  LOW_MARGIN_PCT,
  type MarginsReportRow,
  MarginsReportService,
} from "./margins-report.service";

/**
 * Integration (Postgres REAL) — S6: «Costo contra precio» quita el impuesto en
 * SQL, porque ordena y pagina por el margen. La venta lo quita en enteros con
 * `splitLineTax` y `netUnitCost` (shared). Son dos escrituras de la MISMA
 * cuenta: esta prueba compara las dos con precios que caen en medio centavo y
 * con tasas de tres decimales, para que nadie cambie una sin la otra.
 */
describe("MarginsReportService: la cuenta en SQL es la de la venta (S6)", () => {
  let prisma: PrismaService;
  let service: MarginsReportService;
  let tenantId: string;

  const TAX_GROUPS: { code: string; rates: { code: string; rate: string }[] }[] = [
    { code: "VAT16", rates: [{ code: "VAT", rate: "16" }] },
    { code: "VAT8", rates: [{ code: "VAT", rate: "8" }] },
    { code: "ZERO", rates: [{ code: "VAT", rate: "0" }] },
    { code: "EXEMPT", rates: [] },
    {
      code: "GST_QST",
      rates: [
        { code: "GST", rate: "5" },
        { code: "QST", rate: "9.975" },
      ],
    },
  ];
  /** De un centavo a millones, con muchos que caen cerca de medio centavo. */
  const AMOUNTS = [
    "0.00",
    "0.01",
    "0.03",
    "0.58",
    "0.87",
    "1.00",
    "1.45",
    "9.99",
    "11.59",
    "11.60",
    "15.01",
    "23.20",
    "99.99",
    "100.05",
    "1234.57",
    "33333.33",
    "9999999.99",
    "123456789012.34",
  ];

  const user = () => ({ tenantId }) as AuthUser;
  const filters = { sortBy: "name", sortDir: "asc" } as const;

  beforeAll(async () => {
    prisma = new PrismaService(
      new ConfigService<Env, true>({ DATABASE_URL: process.env.DATABASE_URL }),
    );
    await prisma.onModuleInit();
    service = new MarginsReportService(prisma);
    const tenant = await prisma.tenant.create({ data: { name: `Tenant margen ${randomUUID()}` } });
    tenantId = tenant.id;

    await prisma.withTenantContext(tenantId, async (tx) => {
      for (const [g, group] of TAX_GROUPS.entries()) {
        const { id: taxGroupId } = await tx.taxGroup.create({
          data: {
            tenantId,
            code: group.code,
            name: group.code,
            isDefault: g === 0,
            rates: {
              create: group.rates.map((r, sortOrder) => ({
                tenantId,
                code: r.code,
                name: r.code,
                rate: r.rate,
                sortOrder,
              })),
            },
          },
        });
        const product = await tx.product.create({
          data: {
            tenantId,
            sku: group.code,
            name: group.code,
            // El del grupo por omisión no lo nombra: tiene que heredarlo.
            ...(g !== 0 && { taxGroupId }),
          },
        });
        await tx.productPresentation.createMany({
          data: AMOUNTS.map((price, i) => ({
            tenantId,
            productId: product.id,
            name: `P${i}`,
            factor: 1,
            allowFractionalInput: false,
            isDefaultSale: i === 0,
            price,
            // El costo recorre los mismos montos en otro orden.
            cost: AMOUNTS[(i * 7 + 3) % AMOUNTS.length] as string,
          })),
        });
      }
    });
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  const modes: [TaxMode, TaxMode][] = [
    ["included", "included"],
    ["included", "excluded"],
    ["excluded", "included"],
    ["excluded", "excluded"],
  ];

  it.each(modes)(
    "con el precio en «%s» y el costo en «%s» da los centavos de la venta",
    async (taxMode, costTaxMode) => {
      await prisma.tenant.update({ where: { id: tenantId }, data: { taxMode, costTaxMode } });

      const rows = await service.all(user(), filters);

      expect(rows).toHaveLength(TAX_GROUPS.length * AMOUNTS.length);
      const expected = rows.map((row): Partial<MarginsReportRow> => {
        const i = Number(row.presentation.slice(1));
        const components: TaxComponent[] = (
          TAX_GROUPS.find((g) => g.code === row.sku)?.rates ?? []
        ).map((r) => ({ ...r, name: r.code }));
        const catalogPrice = new Prisma.Decimal(AMOUNTS[i] as string);
        const { netCents, taxCents } = splitLineTax({
          amountCents: catalogPrice.times(100).toNumber(),
          mode: taxMode,
          components,
        });
        // La utilidad de la venta es total − impuesto − costo: en «excluded» el
        // impuesto se suma aparte y la base sigue siendo el importe.
        expect(taxMode === "included" ? netCents + taxCents : netCents).toBe(
          catalogPrice.times(100).toNumber(),
        );
        const price = new Prisma.Decimal(netCents).dividedBy(100);
        const cost = netUnitCost(
          new Prisma.Decimal(AMOUNTS[(i * 7 + 3) % AMOUNTS.length] as string),
          components,
          costTaxMode,
        );
        const profit = price.minus(cost).toFixed(2);
        return {
          presentation: row.presentation,
          price: price.toFixed(2),
          cost: cost.toFixed(2),
          profit,
          margin: marginPct(profit, price.toFixed(2)),
        };
      });
      expect(
        rows.map(({ presentation, price, cost, profit, margin }) => ({
          presentation,
          price,
          cost,
          profit,
          margin,
        })),
      ).toEqual(expected);

      // La ventana «Editar» del reporte dice el margen mientras se escribe, con
      // lo capturado y la tasa del renglón: tiene que dar lo mismo que el SQL.
      const netCents = (amount: string | null, mode: TaxMode, rate: string) =>
        splitLineTax({
          amountCents: new Prisma.Decimal(amount as string).times(100).toNumber(),
          mode,
          components: [{ code: "TAX", name: "TAX", rate }],
        }).netCents;
      expect(
        rows.map((row) =>
          calculateMargin({
            netPriceCents: netCents(row.catalogPrice, taxMode, row.taxRate),
            netCostCents: netCents(row.catalogCost, costTaxMode, row.taxRate),
            lowMarginPct: LOW_MARGIN_PCT,
          }),
        ),
      ).toEqual(
        rows.map((row) => ({
          profitCents: new Prisma.Decimal(row.profit as string).times(100).toNumber(),
          marginPct: row.margin,
          status: row.status,
        })),
      );
    },
  );
});
