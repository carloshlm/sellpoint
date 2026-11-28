import { restaurantSettingsUpdateSchema } from "@sellpoint/shared";
import type { z } from "zod";

/**
 * F9-RESTO-07 — el cuerpo de `PUT /restaurant/settings`. El contrato vive en
 * shared (`restaurant.ts`) porque la tarjeta de Mi perfil (F9-RESTO-27) arma
 * el mismo cuerpo; aquí solo se le da nombre del lado del API.
 */
export const restaurantSettingsUpdateDto = restaurantSettingsUpdateSchema;

export type RestaurantSettingsUpdateDto = z.infer<typeof restaurantSettingsUpdateDto>;
