"use client";

import { createContext, useContext } from "react";

import type { Repository } from "@/lib/types";

export const RepositoryContext = createContext<Repository | null>(null);

/** The repository under investigation. Only valid inside the ghost layout. */
export function useRepository(): Repository {
  const repo = useContext(RepositoryContext);
  if (!repo) throw new Error("useRepository must be used inside the ghost layout");
  return repo;
}

/** Where a record or finding lives in the Living Memory. */
export function graphHref(repoId: string, focus: string): string {
  return `/ghost/${repoId}/graph?focus=${encodeURIComponent(focus)}`;
}
