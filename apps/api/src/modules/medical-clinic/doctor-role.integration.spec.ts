import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PrismaPg } from "@prisma/adapter-pg";
import { replayScopedToTenants } from "../../../test/support/scoped-migration";
import { type Prisma, PrismaClient } from "../../generated/prisma/client";

const MIGRATION = join(
  __dirname,
  "../../../prisma/migrations/20261226200000_f10_doctor_role/migration.sql",
);

/** Lanzarla dentro de la transacción del replay es lo que la revierte. */
class Revertir extends Error {}

interface FotoRol {
  name: string;
  systemKey: string | null;
  codes: string[];
  users: string[];
}
type Foto = Record<string, FotoRol[]>;

const CONSULTORIO = ["medical_clinic:attend", "medical_clinic:manage", "medical_clinic:read"];

/**
 * Integration (Postgres real) — F10-SEC2-30: los expedientes son del médico y
 * del administrador (Carlos, 2026-12-26).
 *
 * Un negocio que enciende el Consultorio desde hoy recibe el Médico de
 * `TenantModulesService.enable`; este spec fija la otra mitad, la migración,
 * en los negocios que YA existen:
 *  - al Encargado se le quita `medical_clinic:attend` en todos, y nada más;
 *  - el que tiene el Consultorio (o ya tuvo expedientes) recibe el Médico;
 *  - quien ya abrió consultas siendo Encargado recibe ADEMÁS el Médico: sin
 *    eso, el médico del cliente amanece sin poder atender;
 *  - un rol propio llamado «Médico» se respeta, y correrla dos veces no
 *    duplica nada.
 *
 * Mismo molde que `waiter-role.integration.spec.ts`: el replay corre dentro
 * de una transacción que se revierte y solo ve los negocios de esta prueba.
 */
describe("el rol de fábrica «Médico», por migración (F10-SEC2-30)", () => {
  let admin: PrismaClient;
  const stamp = Date.now();
  const sql = readFileSync(MIGRATION, "utf8");
  /** Solo las de DATOS: el CHECK ya lo aplicó `migrate deploy`. */
  const deDatos = sql
    .split(/;\s*\n/)
    .map((s) =>
      s
        .split("\n")
        .filter((l) => !l.trimStart().startsWith("--"))
        .join("\n")
        .trim(),
    )
    .filter((s) => /^(WITH|UPDATE|INSERT|DELETE)\b/.test(s));

  const negocios: Record<string, string> = {};
  const permisos = new Map<string, string>();
  let antes: Foto;
  let primera: Foto;
  let segunda: Foto;
  let notasPrimera: Record<string, number>;
  let notasSegunda: Record<string, number>;
  let cheque: string;

  const replay = (tx: Prisma.TransactionClient) =>
    replayScopedToTenants(tx, Object.values(negocios), ["tenants", "roles"], async () => {
      for (const sentencia of deDatos) {
        await tx.$executeRawUnsafe(sentencia);
      }
    });

  const foto = async (tx: Prisma.TransactionClient): Promise<Foto> => {
    const resultado: Foto = {};
    for (const [escenario, tenantId] of Object.entries(negocios)) {
      const roles = await tx.role.findMany({
        where: { tenantId },
        select: {
          name: true,
          systemKey: true,
          permissions: { select: { permission: { select: { code: true } } } },
          users: { select: { user: { select: { firstName: true } } } },
        },
        orderBy: { name: "asc" },
      });
      resultado[escenario] = roles.map((r) => ({
        name: r.name,
        systemKey: r.systemKey,
        codes: r.permissions.map((p) => p.permission.code).sort(),
        users: r.users.map((u) => u.user.firstName).sort(),
      }));
    }
    return resultado;
  };

  const notas = async (tx: Prisma.TransactionClient): Promise<Record<string, number>> => {
    const filas = await tx.auditLog.groupBy({
      by: ["action"],
      where: {
        tenantId: { in: Object.values(negocios) },
        action: { in: ["role.doctor_provisioned", "user.doctor_role_assigned"] },
      },
      _count: { _all: true },
    });
    return Object.fromEntries(filas.map((f) => [f.action, f._count._all]));
  };

  const rol = (f: Foto, escenario: string, clave: string) =>
    f[escenario]?.find((r) => r.systemKey === clave);

  async function sembrar(
    escenario: string,
    opciones: {
      locale?: "es" | "en";
      consultorio?: boolean;
      /**
       * Personas por nombre, con las claves de sus roles; `abrio` = tiene un
       * expediente suyo; `receto` y `captura` = emitió una orden o guardó una
       * sección en el último que abrió otra persona.
       */
      personas?: {
        nombre: string;
        roles: string[];
        abrio?: boolean;
        receto?: boolean;
        captura?: boolean;
      }[];
      propios?: { name: string; codes: string[] }[];
      sinPermisoElEncargado?: boolean;
    } = {},
  ): Promise<void> {
    const tenantId = (await admin.tenant.create({ data: { name: `Medico ${escenario} ${stamp}` } }))
      .id;
    negocios[escenario] = tenantId;
    const porClave = new Map<string, string>();
    const crear = async (name: string, systemKey: string | null, codes: string[]) => {
      const r = await admin.role.create({ data: { tenantId, name, systemKey } });
      await admin.rolePermission.createMany({
        data: codes.map((c) => ({ roleId: r.id, permissionId: permisos.get(c) as string })),
      });
      porClave.set(systemKey ?? name, r.id);
    };
    await crear("Administrador", "admin", [...CONSULTORIO, "users:manage"]);
    await crear(
      "Encargado",
      "manager",
      opciones.sinPermisoElEncargado ? ["pos:sell"] : [...CONSULTORIO, "pos:sell"],
    );
    for (const p of opciones.propios ?? []) await crear(p.name, null, p.codes);
    if (opciones.consultorio) {
      await admin.tenantModule.create({ data: { tenantId, moduleKey: "medical_clinic" } });
    }
    let folio = 0;
    let expediente = "";
    for (const persona of opciones.personas ?? []) {
      const user = await admin.user.create({
        data: {
          tenantId,
          email: `medico-${escenario}-${persona.nombre.toLowerCase()}-${stamp}@example.com`,
          firstName: persona.nombre,
          lastName: "Pérez",
          locale: opciones.locale ?? "es",
        },
      });
      await admin.userRole.createMany({
        data: persona.roles.map((r) => ({ userId: user.id, roleId: porClave.get(r) as string })),
      });
      if (persona.abrio) {
        folio += 1;
        const { id } = await admin.medicalClinicRecord.create({
          data: {
            tenantId,
            folio: `HCL-${String(folio).padStart(6, "0")}`,
            patientName: "Paciente de prueba",
            doctorUserId: user.id,
            consultationDate: new Date("2026-12-20"),
          },
        });
        expediente = id;
      }
      if (persona.receto) {
        await admin.medicalClinicOrder.create({
          data: {
            tenantId,
            recordId: expediente,
            kind: "prescription",
            folio: `ORM-${String(folio).padStart(6, "0")}`,
            createdBy: user.id,
          },
        });
      }
      if (persona.captura) {
        await admin.medicalClinicRecordSection.create({
          data: {
            tenantId,
            recordId: expediente,
            sectionKey: "chief_complaint",
            data: { complaint: "Tos" },
            updatedBy: user.id,
          },
        });
      }
    }
  }

  beforeAll(async () => {
    const url = process.env.DATABASE_URL_ADMIN ?? process.env.DATABASE_URL;
    if (!url) throw new Error("Falta DATABASE_URL_ADMIN para replayar la migración");
    admin = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    for (const p of await admin.permission.findMany({
      where: { code: { in: [...CONSULTORIO, "users:manage", "pos:sell"] } },
    })) {
      permisos.set(p.code, p.id);
    }

    await sembrar("farmacia", {
      consultorio: true,
      personas: [
        { nombre: "Ana", roles: ["admin"], abrio: true },
        { nombre: "Diego", roles: ["manager"], abrio: true },
        { nombre: "Eva", roles: ["manager"] },
      ],
    });
    await sembrar("consultorio-en", {
      consultorio: true,
      locale: "en",
      personas: [{ nombre: "Ben", roles: ["admin"] }],
    });
    await sembrar("sin-consultorio", { personas: [{ nombre: "Ana", roles: ["admin"] }] });
    // Lo apagó, pero sus expedientes siguen ahí: si lo enciende de nuevo, su
    // médico tiene que poder entrar.
    await sembrar("lo-apago", {
      personas: [{ nombre: "Diego", roles: ["manager"], abrio: true }],
    });
    // El rol que el comentario del código recomendaba armar a mano.
    await sembrar("medico-propio", {
      consultorio: true,
      propios: [{ name: "Médico", codes: ["medical_clinic:attend"] }],
      personas: [
        { nombre: "Diego", roles: ["manager"], abrio: true },
        { nombre: "Rosa", roles: ["Médico"], abrio: true },
      ],
    });
    // Tiene un rol llamado «Médico», pero no abre expedientes: darle ese a quien
    // atiende lo dejaría afuera, y agregarle el permiso abriría las historias a
    // quien ya lo tenía.
    await sembrar("medico-propio-sin-atender", {
      consultorio: true,
      propios: [{ name: "Médico", codes: ["pos:sell"] }],
      personas: [
        { nombre: "Diego", roles: ["manager"], abrio: true },
        { nombre: "Rosa", roles: ["Médico"] },
      ],
    });
    // La asistente abre la consulta y el médico, también Encargado, receta.
    await sembrar("abre-la-asistente", {
      consultorio: true,
      personas: [
        { nombre: "Irene", roles: ["manager"], abrio: true },
        { nombre: "Hugo", roles: ["manager"], receto: true },
        { nombre: "Sara", roles: ["manager"], captura: true },
      ],
    });
    // Y si hasta el nombre de respaldo está ocupado, la migración no truena.
    await sembrar("los-dos-nombres", {
      consultorio: true,
      propios: [
        { name: "Médico", codes: ["pos:sell"] },
        { name: "Médico (Consultorio)", codes: ["pos:sell"] },
      ],
    });
    await sembrar("encargado-ya-sin-permiso", { consultorio: true, sinPermisoElEncargado: true });

    await admin
      .$transaction(
        async (tx) => {
          antes = await foto(tx);
          await replay(tx);
          primera = await foto(tx);
          notasPrimera = await notas(tx);
          await replay(tx);
          segunda = await foto(tx);
          notasSegunda = await notas(tx);
          const [fila] = await tx.$queryRaw<{ def: string }[]>`
            SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
            WHERE conname = 'roles_system_key_check'`;
          cheque = fila?.def ?? "";
          throw new Revertir();
        },
        { maxWait: 30_000, timeout: 120_000 },
      )
      .catch((error: unknown) => {
        if (!(error instanceof Revertir)) throw error;
      });
  });

  afterAll(async () => {
    for (const tenantId of Object.values(negocios)) {
      await admin.tenant.update({
        where: { id: tenantId },
        data: { suspendedAt: new Date(), suspendedReason: "fin del spec" },
      });
      await admin.$queryRaw`SELECT purge_tenant(${tenantId}::uuid)`;
    }
    await admin.$disconnect();
  });

  it("es SQL de conjunto, sin bloques DO, y el CHECK de las claves admite «doctor» y conserva las cinco de antes", () => {
    expect(sql).not.toMatch(/DO \$\$/);
    for (const clave of ["admin", "manager", "seller", "viewer", "waiter", "doctor"]) {
      expect(cheque).toContain(`'${clave}'`);
    }
  });

  it("al Encargado se le quita atender pacientes en TODOS los negocios, y conserva lo demás", () => {
    for (const escenario of Object.keys(negocios)) {
      const previos = rol(antes, escenario, "manager")?.codes ?? [];
      expect(rol(primera, escenario, "manager")?.codes).toEqual(
        previos.filter((c) => c !== "medical_clinic:attend"),
      );
    }
    expect(rol(primera, "farmacia", "manager")?.codes).toEqual([
      "medical_clinic:manage",
      "medical_clinic:read",
      "pos:sell",
    ]);
  });

  it("el Administrador y los roles propios no pierden nada", () => {
    for (const escenario of Object.keys(negocios)) {
      expect(rol(primera, escenario, "admin")?.codes).toEqual(
        rol(antes, escenario, "admin")?.codes,
      );
    }
    expect(primera["medico-propio"]?.find((r) => r.name === "Médico")?.codes).toEqual([
      "medical_clinic:attend",
    ]);
  });

  it("el negocio con Consultorio recibe el «Médico», con su clave y solo sus dos permisos; en inglés, «Doctor»", () => {
    expect(rol(primera, "farmacia", "doctor")).toMatchObject({
      name: "Médico",
      codes: ["medical_clinic:attend", "medical_clinic:read"],
    });
    expect(rol(primera, "consultorio-en", "doctor")?.name).toBe("Doctor");
    expect(rol(primera, "sin-consultorio", "doctor")).toBeUndefined();
  });

  it("quien ya abría consultas siendo Encargado recibe además el Médico; el que nunca abrió una, no", () => {
    expect(rol(primera, "farmacia", "doctor")?.users).toEqual(["Diego"]);
    expect(rol(primera, "farmacia", "manager")?.users).toEqual(["Diego", "Eva"]);
    expect(rol(primera, "lo-apago", "doctor")?.users).toEqual(["Diego"]);
  });

  it("con un «Médico» propio no se crea otro, y su Encargado que atendía recibe ese", () => {
    expect(rol(primera, "medico-propio", "doctor")).toBeUndefined();
    expect(primera["medico-propio"]?.filter((r) => r.name === "Médico")).toHaveLength(1);
    expect(primera["medico-propio"]?.find((r) => r.name === "Médico")?.users).toEqual([
      "Diego",
      "Rosa",
    ]);
  });

  it("si su «Médico» propio no atiende, nace otro con nombre distinto: quien atendía no se queda afuera", () => {
    expect(rol(primera, "medico-propio-sin-atender", "doctor")).toEqual({
      name: "Médico (Consultorio)",
      systemKey: "doctor",
      codes: ["medical_clinic:attend", "medical_clinic:read"],
      users: ["Diego"],
    });
    const propio = primera["medico-propio-sin-atender"]?.find((r) => r.name === "Médico");
    expect(propio).toMatchObject({ systemKey: null, codes: ["pos:sell"], users: ["Rosa"] });
    expect(rol(primera, "los-dos-nombres", "doctor")).toBeUndefined();
  });

  it("también lo recibe quien receta en una consulta que abrió otra persona; quien solo captura, no", () => {
    expect(rol(primera, "abre-la-asistente", "doctor")?.users).toEqual(["Hugo", "Irene"]);
  });

  it("correrla dos veces no cambia nada más: ni roles, ni permisos, ni notas de bitácora", () => {
    expect(segunda).toEqual(primera);
    expect(notasSegunda).toEqual(notasPrimera);
    // farmacia, consultorio-en, lo-apago, medico-propio-sin-atender,
    // abre-la-asistente y encargado-ya-sin-permiso.
    expect(notasPrimera["role.doctor_provisioned"]).toBe(6);
    // Diego en farmacia, en lo-apago y en los dos «medico-propio»; Hugo e Irene.
    expect(notasPrimera["user.doctor_role_assigned"]).toBe(6);
  });
});
