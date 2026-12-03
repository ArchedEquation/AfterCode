import type { Shape } from "@/lib/entities";

/**
 * The SVG form of each entity shape. The Living Memory draws the same shapes on canvas
 * (see drawShape in lib/memory/render.ts); keep the two in step.
 */
export function EntityGlyph({ shape, color, size = 14, fill = 0.5, className }: { shape: Shape; color: string; size?: number; fill?: number; className?: string }) {
  const common = { stroke: color, strokeWidth: 1.4, fill: "none", strokeLinejoin: "round" as const, strokeLinecap: "round" as const };
  let body: React.ReactNode;
  switch (shape) {
    case "dot":
      body = <circle cx="10" cy="10" r="4" fill={color} />;
      break;
    case "ring":
      body = <circle cx="10" cy="10" r="6" {...common} />;
      break;
    case "merge":
      body = (
        <>
          <circle cx="10" cy="10" r="6" {...common} />
          <circle cx="10" cy="10" r="2" fill={color} />
        </>
      );
      break;
    case "diamond":
      body = <path d="M10 2.5 17.5 10 10 17.5 2.5 10Z" {...common} fill={color} fillOpacity="0.35" />;
      break;
    case "hex":
      body = <path d="M10 2.5 16.5 6.25v7.5L10 17.5 3.5 13.75v-7.5Z" {...common} fill={color} fillOpacity="0.22" />;
      break;
    case "partial": {
      // an arc filled only as far as the work got; a dashed outline for the rest
      const f = Math.max(0, Math.min(1, fill));
      const angle = f * Math.PI * 2 - Math.PI / 2;
      const x = 10 + 6.5 * Math.cos(angle);
      const y = 10 + 6.5 * Math.sin(angle);
      body = (
        <>
          <circle cx="10" cy="10" r="6.5" {...common} strokeDasharray="2 2.4" opacity="0.7" />
          {f >= 1 ? (
            <circle cx="10" cy="10" r="6.5" fill={color} fillOpacity="0.5" />
          ) : f > 0 ? (
            <path d={`M10 10 L10 3.5 A6.5 6.5 0 ${f > 0.5 ? 1 : 0} 1 ${x.toFixed(2)} ${y.toFixed(2)} Z`} fill={color} fillOpacity="0.55" />
          ) : null}
        </>
      );
      break;
    }
    case "beacon":
      body = (
        <>
          <path d="M10 2 12.2 7.8 18 10 12.2 12.2 10 18 7.8 12.2 2 10 7.8 7.8Z" fill={color} fillOpacity="0.85" />
        </>
      );
      break;
    case "identity":
      body = (
        <>
          <circle cx="10" cy="10" r="7" {...common} />
          <circle cx="10" cy="10" r="3.4" fill={color} fillOpacity="0.6" />
        </>
      );
      break;
    case "block":
      body = <rect x="4" y="4" width="12" height="12" {...common} fill={color} fillOpacity="0.2" />;
      break;
    case "sheet":
      body = <path d="M5 3h7l3 3v11H5Z M12 3v3h3" {...common} />;
      break;
    case "tick":
      body = <path d="M5 5l10 10M15 5 5 15" {...common} />;
      break;
    case "origin":
      body = (
        <>
          <circle cx="10" cy="10" r="7.5" {...common} opacity="0.5" />
          <circle cx="10" cy="10" r="4.5" {...common} />
          <circle cx="10" cy="10" r="1.6" fill={color} />
        </>
      );
      break;
  }
  return (
    <svg aria-hidden viewBox="0 0 20 20" width={size} height={size} className={className}>
      {body}
    </svg>
  );
}
