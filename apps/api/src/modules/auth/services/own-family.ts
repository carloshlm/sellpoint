import type { AuthRepository } from "../repositories/auth.repository";
import type { OneTimeTokenService } from "./one-time-token.service";

/**
 * La familia de la cookie `sp_refresh` de ESTE request, o `null` si no hay
 * cookie, el token no existe, o la fila pertenece a OTRO usuario. Ese último
 * chequeo no es paranoia decorativa: sin él, presentar la cookie de un tercero
 * decidiría qué familia se preserva / se marca como «esta sesión».
 */
export async function resolveOwnFamilyId(
  authRepository: Pick<AuthRepository, "findRefreshTokenByHash">,
  oneTimeTokenService: Pick<OneTimeTokenService, "hash">,
  rawRefreshToken: string | undefined,
  userId: string,
): Promise<string | null> {
  if (!rawRefreshToken) {
    return null;
  }
  const row = await authRepository.findRefreshTokenByHash(
    oneTimeTokenService.hash(rawRefreshToken),
  );
  return row && row.userId === userId ? row.familyId : null;
}
