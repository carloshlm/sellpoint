import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import type { App } from "supertest/types";
import { PrismaService } from "../../../src/infrastructure/prisma/prisma.service";
import { EntitlementsService } from "../../../src/modules/billing/entitlements.service";
import type { NoopMailer } from "../../../src/modules/mail/noop.mailer";
import { type Browser, PASSWORD, type Person } from "./browser";
import { extractTokenFromLink } from "./extract-token-from-link";

const linkFor = (mailer: NoopMailer, email: string) =>
  extractTokenFromLink(mailer.sent.find((mail) => mail.to === email)?.vars.link);

/** Un negocio nuevo, con su dueña ya verificada. */
export async function registerOwner(
  app: INestApplication<App>,
  mailer: NoopMailer,
): Promise<Person> {
  const email = `owner-${randomUUID()}@example.com`;
  const { body } = await request(app.getHttpServer())
    .post("/auth/register-tenant")
    .send({ email, password: PASSWORD, firstName: "Ana", lastName: "Pérez", locale: "es" })
    .expect(201);
  await request(app.getHttpServer())
    .post("/auth/verify-email")
    .send({ token: linkFor(mailer, email) })
    .expect(200);
  return { ...(body as { tenantId: string; userId: string }), email };
}

export async function roleId(owner: Browser, systemKey: string): Promise<string> {
  const { body } = await owner.send("get", "/roles");
  const role = (body as { id: string; systemKey: string | null }[]).find(
    (candidate) => candidate.systemKey === systemKey,
  );
  if (!role) throw new Error(`Falta el rol ${systemKey}`);
  return role.id;
}

/** Luis Gómez, cajero si no se dice otra cosa, invitado por la dueña y con su contraseña puesta. */
export async function invite(
  app: INestApplication<App>,
  mailer: NoopMailer,
  owner: Browser,
  { tenantId }: Person,
  {
    roleKey = "seller",
    ...rule
  }: { roleKey?: string; trustedDeviceRequired?: boolean; passkeyRequired?: boolean } = {},
): Promise<Person> {
  const email = `cashier-${randomUUID()}@example.com`;
  const created = await owner.send("post", "/users", {
    email,
    firstName: "Luis",
    lastName: "Gómez",
    roleIds: [await roleId(owner, roleKey)],
    ...rule,
  });
  expect(created.status).toBe(201);
  await request(app.getHttpServer())
    .post("/auth/reset-password")
    .send({ token: linkFor(mailer, email), password: PASSWORD })
    .expect(204);
  return { tenantId, userId: (created.body as { id: string }).id, email };
}

/** Cambia el plan del negocio, como lo haría su cobro. */
export async function setPlan(
  app: INestApplication<App>,
  person: Person,
  code: string,
  status = "trialing",
): Promise<void> {
  await app.get(PrismaService).withTenantContext(person.tenantId, async (tx) => {
    const plan = await tx.plan.findUniqueOrThrow({ where: { code } });
    await tx.tenantSubscription.update({
      where: { tenantId: person.tenantId },
      data: { planId: plan.id, status, canceledAt: status === "canceled" ? new Date() : null },
    });
  });
  await app.get(EntitlementsService).invalidate(person.tenantId);
}
