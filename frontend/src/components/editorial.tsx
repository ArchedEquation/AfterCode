"use client";

import { motion, useReducedMotion } from "motion/react";
import type { ReactNode } from "react";

/** Content that rises into place the first time it scrolls into view. */
export function Reveal({ as = "div", className, children, delay = 0 }: { as?: "div" | "section" | "article" | "li"; className?: string; children: ReactNode; delay?: number }) {
  const reduce = useReducedMotion();
  const Component = motion[as];
  return (
    <Component
      className={className}
      initial={reduce ? false : { opacity: 0, y: 22 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, margin: "-60px" }}
      transition={{ duration: 0.7, delay, ease: [0.2, 0.7, 0.2, 1] }}
    >
      {children}
    </Component>
  );
}

/** A numbered editorial section head, set in the margin column. */
export function SectionHead({ index, title, note }: { index: string; title: string; note?: string }) {
  return (
    <header className="lg:sticky lg:top-[100px] lg:self-start">
      <p className="code text-teal">{index}</p>
      <h2 className="display mt-2 text-[2rem] text-ivory">{title}</h2>
      {note && <p className="mt-3 text-[13px] leading-relaxed text-mist">{note}</p>}
    </header>
  );
}

/** A page's opening: an eyebrow, a large title, and a standfirst. */
export function PageOpening({ eyebrow, title, children, aside }: { eyebrow: string; title: ReactNode; children?: ReactNode; aside?: ReactNode }) {
  return (
    <header className="grid gap-8 pb-10 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-end">
      <div>
        <motion.p initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="meta text-teal">
          {eyebrow}
        </motion.p>
        <motion.h1 initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.7, delay: 0.1 }} className="display mt-3 text-[clamp(2.4rem,5vw,4.4rem)] text-ivory">
          {title}
        </motion.h1>
        {children && (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.3 }} className="mt-4 max-w-2xl text-[15px] leading-relaxed text-parchment">
            {children}
          </motion.div>
        )}
      </div>
      {aside}
    </header>
  );
}
