/**
 * La leyenda de las gráficas del tablero, en HTML y fuera del `img`: así un
 * lector de pantalla la lee y la tarjeta mide lo mismo que su vecina. La usan
 * la de barras (con su referencia) y la de líneas, para que «Hoy» y «Mes
 * actual» se dibujen igual en las dos tarjetas.
 */
interface ChartLegendItem {
  name: string;
  color: string;
  /** `box` para una barra; `line` y `dashed` para una línea continua o punteada. */
  swatch: "box" | "line" | "dashed";
}

const SWATCH_CLASS: Record<ChartLegendItem["swatch"], string> = {
  box: "size-2.5 rounded-sm",
  line: "w-4 border-t-2",
  dashed: "w-4 border-t-2 border-dashed",
};

function ChartLegend({ items }: { items: ChartLegendItem[] }) {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground text-xs">
      {items.map((item) => (
        <li key={item.name} className="flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className={SWATCH_CLASS[item.swatch]}
            style={item.swatch === "box" ? { background: item.color } : { borderColor: item.color }}
          />
          {item.name}
        </li>
      ))}
    </ul>
  );
}

export { ChartLegend, type ChartLegendItem };
