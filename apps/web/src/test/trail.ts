import { screen, within } from "@testing-library/react";

/**
 * F10-TRAIL — la ruta de la barra de arriba, como se lee: los niveles de arriba
 * con su dirección y, al final, la pantalla abierta (si ya dijo su nombre).
 */
export async function findTrail(current: string) {
  const nav = await screen.findByRole("navigation", { name: "Niveles de esta pantalla" });
  const list = within(nav).getByRole("list");
  await within(list).findByText(current);
  return {
    parents: within(list)
      .getAllByRole("link")
      .map((link) => [link.textContent, link.getAttribute("href")]),
    current: list.querySelector('[aria-current="page"]')?.textContent,
  };
}
