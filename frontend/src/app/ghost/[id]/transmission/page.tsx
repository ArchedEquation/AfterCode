import TransmissionView from "./view";

// Loaded in the browser after navigation (the reconstruction may be built on first visit), so it
// is opted out of Next's instant-navigation validation rather than pretending to be prerenderable.
export const instant = false;

export default function TransmissionPage() {
  return <TransmissionView />;
}
