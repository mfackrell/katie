import { bridgeConfig } from "@/lib/independent-time/owner-signing";
import { IndependentTimeOwner } from "@/components/independent-time-owner";

export const dynamic="force-dynamic";

export default function IndependentTimePage(){
  // Only booleans cross to the client; never serialize the endpoint or keys.
  const config=bridgeConfig();
  return <div className="mx-auto max-w-5xl px-5 py-10 sm:px-10">
    <h1 className="mb-3 text-3xl font-semibold tracking-tight">Independent Time</h1>
    <p className="mb-8 text-sm text-zinc-400">Manage the isolated exploration trial. Actual records are supplied by its separate control plane.</p>
    {config ? <IndependentTimeOwner mutationsEnabled={config.mutationsEnabled} activationEnabled={config.activationEnabled}/> : <p role="status" className="rounded-xl border border-white/15 p-6 text-zinc-300">Independent Time is not enabled or configured. No execution has been authorized by this interface.</p>}
  </div>;
}
