import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import type { App } from "supertest/types";

export const PASSWORD = "twelve-characters";
export const CHROME_WINDOWS =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
export const SAFARI_IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";

export interface Person {
  tenantId: string;
  userId: string;
  email: string;
}

type Method = "get" | "post" | "put" | "patch" | "delete";

/** Un navegador: guarda sus cookies y su sesión, como lo haría Chrome en una caja. */
export class Browser {
  readonly cookies = new Map<string, string>();
  accessToken: string | undefined;

  constructor(
    private readonly app: INestApplication<App>,
    private readonly userAgent = CHROME_WINDOWS,
  ) {}

  async send(method: Method, path: string, body?: object): Promise<request.Response> {
    const call = request(this.app.getHttpServer())[method](path).set("User-Agent", this.userAgent);
    if (this.accessToken) call.set("Authorization", `Bearer ${this.accessToken}`);
    if (this.cookies.size > 0) {
      call.set("Cookie", [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; "));
    }
    const response = await (body ? call.send(body) : call);
    for (const line of (response.headers["set-cookie"] as unknown as string[] | undefined) ?? []) {
      const [pair = ""] = line.split(";");
      const [name = "", value = ""] = pair.split("=");
      if (value === "") this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    const { accessToken } = response.body as { accessToken?: string };
    if (accessToken) this.accessToken = accessToken;
    return response;
  }

  /** La contraseña y nada más: lo que siga lo decide quien llama. */
  async signIn(person: Person): Promise<request.Response> {
    this.accessToken = undefined;
    const response = await this.send("post", "/auth/login", {
      email: person.email,
      password: PASSWORD,
    });
    expect(response.status).toBe(200);
    return response;
  }

  async signOut(): Promise<void> {
    expect((await this.send("post", "/auth/logout")).status).toBe(204);
    this.accessToken = undefined;
  }

  deviceCookie(person: Person): string | undefined {
    return this.cookies.get(`sp_device_${person.tenantId}`);
  }

  setDeviceCookie(person: Person, value: string): void {
    this.cookies.set(`sp_device_${person.tenantId}`, value);
  }
}
