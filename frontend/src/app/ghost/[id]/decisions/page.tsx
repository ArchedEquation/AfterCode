import DecisionChamberView from "./view";

// This screen loads its data in the browser after navigation, so it is opted out of
// Next's instant-navigation validation rather than pretending to be prerenderable.
export const instant = false;

export default function DecisionChamberPage() {
  return <DecisionChamberView />;
}
