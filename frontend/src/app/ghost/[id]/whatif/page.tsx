import WhatIfView from "./view";

// Loaded in the browser after navigation (it reads the URL and the saved scenarios), so it is
// opted out of Next's instant-navigation validation rather than pretending to be prerenderable.
export const instant = false;

export default function WhatIfPage() {
  return <WhatIfView />;
}
