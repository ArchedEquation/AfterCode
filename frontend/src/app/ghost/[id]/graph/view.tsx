"use client";

import { useSearchParams } from "next/navigation";

import { LivingMemory } from "@/components/memory/LivingMemory";
import { ShellMessage } from "@/components/shell/GhostShell";
import { Specter } from "@/components/Specter";
import { useApi } from "@/lib/api";
import { useRepository } from "@/lib/repository";
import type { Graph } from "@/lib/types";

const QUERY = "max_nodes=2500&include=decision&include=ambition&include=milestone&include=contributor";

export default function MemoryGraphView() {
  const repo = useRepository();
  const params = useSearchParams();
  const focus = params.get("focus");
  const region = params.get("region");
  const graph = useApi<Graph>(`/repositories/${repo.id}/graph?${QUERY}`);

  if (graph.loading) {
    return (
      <div role="status" className="absolute inset-0 flex flex-col items-center justify-center gap-5">
        <Specter size={130} presence={0.5} active />
        <p className="meta text-mist">
          Recovering the living memory<span className="animate-caret">_</span>
        </p>
      </div>
    );
  }
  if (graph.error || !graph.data) {
    return (
      <div className="px-6 pt-24">
        <ShellMessage title="The memory could not be drawn" body={graph.error?.message ?? "No graph was returned."} />
      </div>
    );
  }
  if (graph.data.nodes.length === 0) {
    return (
      <div className="px-6 pt-24">
        <ShellMessage title="Nothing connects yet" body="No recorded link joins any two records of this repository, so there is no memory to draw." />
      </div>
    );
  }
  return <LivingMemory key={repo.id} graph={graph.data} repoId={repo.id} focus={focus} region={region} />;
}
