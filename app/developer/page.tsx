import { Suspense } from "react";
import { DeveloperScreen } from "@/components/workspace-screens";
export default function Page() {
  return (
    <Suspense fallback={<p className="p-8">Loading…</p>}>
      <DeveloperScreen />
    </Suspense>
  );
}
