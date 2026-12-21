/**
 * «Ver como este usuario» (2026-12-20): el token lleva la identidad de la
 * persona vista en `sub`/`tenantId`, y acá quién está mirando de verdad.
 */
export interface ViewAsClaim {
  adminId: string;
  adminTenantId: string;
}

export interface JwtPayload {
  sub: string;
  tenantId: string;
  permissions: string[];
  locale: "es" | "en";
  /** Solo en un token de «Ver como»; una sesión normal no lo lleva. */
  viewAs?: ViewAsClaim;
  iss: string;
  aud: string;
  iat: number;
  exp: number;
}

export type AccessTokenClaims = Pick<
  JwtPayload,
  "sub" | "tenantId" | "permissions" | "locale" | "viewAs"
>;
