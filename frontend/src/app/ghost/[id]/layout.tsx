import { Suspense, type ReactNode } from "react";

import { GhostShell } from "@/components/shell/GhostShell";

export default function GhostLayout({ children }: { children: ReactNode }) {
  // The shell reads the repository id from the URL on the client, so it sits in a Suspense boundary.
  return (
    <Suspense fallback={<div className="min-h-screen" />}>
      <GhostShell>{children}</GhostShell>
    </Suspense>
  );
}
