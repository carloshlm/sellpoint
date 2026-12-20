import type { CallHandler, ExecutionContext } from "@nestjs/common";
import { lastValueFrom, Subject, throwError } from "rxjs";
import type { FloorMemo } from "./floor-memo";
import { InvalidateFloorMemoInterceptor } from "./invalidate-floor-memo.interceptor";

/**
 * F10-SEC2-17 — lo que escribe el restaurante tira las lecturas del salón de
 * su negocio al terminar; lo que solo lee, no.
 */
describe("InvalidateFloorMemoInterceptor (F10-SEC2-17)", () => {
  const invalidate = jest.fn();
  const interceptor = new InvalidateFloorMemoInterceptor({ invalidate } as unknown as FloorMemo);

  function contextOf(method: string, tenantId?: string): ExecutionContext {
    const req = { method, user: tenantId === undefined ? undefined : { tenantId } };
    return { switchToHttp: () => ({ getRequest: () => req }) } as unknown as ExecutionContext;
  }

  beforeEach(() => invalidate.mockClear());

  it("una lectura no tira nada", async () => {
    const handlerResult = new Subject<unknown>();
    const result = lastValueFrom(
      interceptor.intercept(contextOf("GET", "t1"), { handle: () => handlerResult }),
    );
    handlerResult.next(["Mesa 1"]);
    handlerResult.complete();

    await expect(result).resolves.toEqual(["Mesa 1"]);
    expect(invalidate).not.toHaveBeenCalled();
  });

  it("una escritura tira las lecturas de su negocio cuando termina, no antes", async () => {
    const handlerResult = new Subject<unknown>();
    const result = lastValueFrom(
      interceptor.intercept(contextOf("POST", "t1"), { handle: () => handlerResult }),
    );

    handlerResult.next({ id: "o-1" });
    expect(invalidate).not.toHaveBeenCalled();
    handlerResult.complete();

    await expect(result).resolves.toEqual({ id: "o-1" });
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(invalidate).toHaveBeenCalledWith("t1");
  });

  it("una escritura que falla también las tira: pudo cambiar algo antes del error", async () => {
    const handler: CallHandler = { handle: () => throwError(() => new Error("409")) };

    await expect(
      lastValueFrom(interceptor.intercept(contextOf("PATCH", "t1"), handler)),
    ).rejects.toThrow("409");
    expect(invalidate).toHaveBeenCalledWith("t1");
  });

  it("sin usuario no hay negocio que tirar", async () => {
    const handlerResult = new Subject<unknown>();
    const result = lastValueFrom(
      interceptor.intercept(contextOf("DELETE"), { handle: () => handlerResult }),
    );
    handlerResult.next(null);
    handlerResult.complete();

    await result;
    expect(invalidate).not.toHaveBeenCalled();
  });
});
