import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ApiError } from "@/lib/api";
import {
  approveDevice,
  authorizeThisDevice,
  type DeviceSettings,
  getTrustedDevices,
  removeDevice,
  type TrustedDeviceList,
  updateDevice,
} from "./api";

const DEVICES_QUERY_KEY = ["auth", "devices"] as const;

/** Con la pantalla a la vista, una solicitud nueva aparece sola. */
const REQUESTS_REFRESH_MS = 20_000;

export function useTrustedDevices() {
  return useQuery<TrustedDeviceList, ApiError>({
    queryKey: DEVICES_QUERY_KEY,
    queryFn: getTrustedDevices,
    refetchInterval: REQUESTS_REFRESH_MS,
  });
}

/** Cada cambio responde la lista completa: se guarda y no se vuelve a pedir. */
function useDeviceMutation<Input>(mutationFn: (input: Input) => Promise<TrustedDeviceList>) {
  const queryClient = useQueryClient();
  return useMutation<TrustedDeviceList, ApiError, Input>({
    mutationFn,
    onSuccess: (list) => queryClient.setQueryData(DEVICES_QUERY_KEY, list),
    // Otra persona ya la aprobó o ya lo quitó: la lista se pone al día.
    onError: () => void queryClient.invalidateQueries({ queryKey: DEVICES_QUERY_KEY }),
  });
}

export const useAuthorizeThisDevice = () => useDeviceMutation(authorizeThisDevice);

export const useApproveDevice = () =>
  useDeviceMutation(({ id, settings }: { id: string; settings: DeviceSettings }) =>
    approveDevice(id, settings),
  );

export const useUpdateDevice = () =>
  useDeviceMutation(({ id, settings }: { id: string; settings: DeviceSettings }) =>
    updateDevice(id, settings),
  );

export const useRemoveDevice = () => useDeviceMutation(removeDevice);
