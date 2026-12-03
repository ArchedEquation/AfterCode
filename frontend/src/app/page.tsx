import { Suspense } from "react";

import { SummoningChamber } from "@/components/SummoningChamber";

export default function Home() {
  return (
    <Suspense fallback={<div className="min-h-screen" />}>
      <SummoningChamber />
    </Suspense>
  );
}
