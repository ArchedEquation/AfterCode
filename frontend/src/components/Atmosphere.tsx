/**
 * The ground everything sits on: faint sediment lines (history is layered),
 * a slow teal upwelling from below, and film grain. Purely decorative.
 */
export function Atmosphere() {
  return (
    <div aria-hidden className="no-print pointer-events-none fixed inset-0 z-0 overflow-hidden bg-ink">
      <div className="absolute inset-0 bg-[radial-gradient(120%_70%_at_50%_118%,rgb(15_110_103/0.28)_0%,transparent_62%)]" />
      <div className="absolute inset-0 bg-[radial-gradient(60%_45%_at_82%_-8%,rgb(116_226_244/0.07)_0%,transparent_70%)]" />
      <div className="strata animate-strata absolute inset-0" />
      <div className="grain absolute inset-0 opacity-[0.22]" />
      <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_50%_40%,transparent_52%,rgb(0_0_0/0.55)_100%)]" />
    </div>
  );
}
