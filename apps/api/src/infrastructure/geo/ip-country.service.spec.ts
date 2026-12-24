import { IpCountryService } from "./ip-country.service";

describe("IpCountryService", () => {
  const service = new IpCountryService();

  it.each([
    ["189.203.0.1", "MX"],
    ["142.112.0.1", "CA"],
    ["8.8.8.8", "US"],
    ["2806:2f0::1", "MX"],
  ])("%s es de %s", (ip, country) => {
    expect(service.lookup(ip)).toBe(country);
  });

  // La base trae redes locales con país (192.168.1.20 «es» de Australia).
  it.each([
    null,
    "",
    "127.0.0.1",
    "10.0.0.5",
    "172.16.4.9",
    "192.168.1.20",
    "100.64.0.7",
    "169.254.10.1",
    "::1",
    "fd00::12",
    "fe80::1",
    "no es una dirección",
  ])("de %p no inventa un país", (ip) => {
    expect(service.lookup(ip)).toBeNull();
  });
});
