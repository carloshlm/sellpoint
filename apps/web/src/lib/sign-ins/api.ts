import { api } from "@/lib/api";

/** F10-SIGNINS — espejo de `GET /auth/sign-ins` y de `GET /admin/tenants/:id/sign-ins`. */
export type SignInResult =
  | "entered"
  | "wrong_password"
  | "passkey_failed"
  | "passkey_pending"
  | "passkey_setup_pending"
  | "device_not_authorized"
  | "device_not_for_user"
  | "suspended";

export interface SignIn {
  id: string;
  at: string;
  /** De soporte (`isSupport`) solo llegan al backoffice. */
  user: { id: string; name: string; email: string; isSupport: boolean } | null;
  result: SignInResult;
  /** Con qué confirmó su identidad después de la contraseña, si se le pidió. */
  secondStep: "passkey" | "recovery_code" | "new_passkey" | null;
  browser: string | null;
  os: string | null;
  /** El nombre del equipo autorizado, si entró desde uno. */
  deviceName: string | null;
  ip: string | null;
  /** «MX». `null` si no se sabe. */
  country: string | null;
}

export interface SignInPage {
  rows: SignIn[];
  total: number;
  page: number;
  pageSize: number;
}

export interface SignInFilters {
  from?: string;
  to?: string;
  userId?: string;
  result?: "entered" | "refused";
  page: number;
}

export async function getSignIns(filters: SignInFilters, path: string): Promise<SignInPage> {
  const { data } = await api.get<SignInPage>(path, { params: filters });
  return data;
}
