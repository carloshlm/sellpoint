/**
 * Largos máximos de los textos que escribe una persona (F10-SEC2-02).
 *
 * Espejo de los topes del API (`apps/api/src/modules/**\/dto`): el API es quien
 * manda y responde 400 si se pasa; aquí solo evitamos que la persona escriba
 * de más sin enterarse. Si cambias un número, cámbialo en los dos lados.
 */
export const TEXT_LIMITS = {
  /** Nombre y apellidos de una persona. */
  personName: 100,
  /**
   * Nombre del negocio y razón social: el mismo tope, porque el onboarding
   * copia la razón social al nombre. 254 es el largo del nombre en un CFDI.
   */
  tenantName: 254,
  legalName: 254,
  /** RFC / identificador fiscal. */
  taxId: 32,
  /** Correo electrónico (el máximo de RFC 5321). */
  email: 254,
  /** Contraseña nueva. */
  password: 256,
  /** Nombre de una passkey («Mi celular»). */
  passkeyName: 60,
  /** Nombre de un equipo autorizado («Caja 1»). */
  deviceName: 60,
  /** Nombre de un rol. */
  roleName: 100,
  /** Referencia de un documento de inventario (folio del proveedor). */
  documentReference: 120,
  /** Nota del motivo de un movimiento o documento de inventario. */
  reasonNote: 500,
} as const;
