import { createHash, createHmac, randomUUID } from "node:crypto";

export const OWNER_KEY_ENV = "KATIE_IT_OWNER_BRIDGE_KEY";
export const EXPECTED_CONTROL_ORIGIN = "https://katie-independent-time-control.vercel.app";
export type BridgeConfig = {
  origin: string; key: Uint8Array; ownerId: string; mutationsEnabled: boolean; activationEnabled: boolean;
};
/** The dedicated project and exact HTTPS alias are tied to the independently
 * commissioned control service. Never derive the outbound target from an
 * owner request, model, DB row, redirect, or arbitrary configured host. A
 * replacement isolated project requires a separately reviewed source change. */
export function bridgeConfig(env: NodeJS.ProcessEnv = process.env): BridgeConfig | null {
  if (env.KATIE_INDEPENDENT_TIME_ENABLED !== "true" || env.VERCEL !== "1" || env.VERCEL_ENV !== "production") return null;
  const endpoint=env.KATIE_IT_CONTROL_ORIGIN, encoded=env[OWNER_KEY_ENV];
  const ownerId=env.KATIE_OWNER_AUTH_USER_ID;
  if (endpoint!==EXPECTED_CONTROL_ORIGIN || !encoded || !/^[A-Za-z0-9_-]{43,128}$/.test(encoded) ||
      !ownerId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(ownerId)) return null;
  const key=Buffer.from(encoded,"base64url");
  if (key.byteLength < 32 || key.toString("base64url") !== encoded) return null;
  const mutationsEnabled=env.KATIE_IT_ALLOW_OWNER_MUTATIONS==="true";
  return { origin:EXPECTED_CONTROL_ORIGIN,key,ownerId,mutationsEnabled,activationEnabled:mutationsEnabled&&env.KATIE_IT_ALLOW_TRIAL_ACTIVATION==="true" };
}
/** Canonical assertion bound to exact endpoint, operation and bytes. The isolated
 * service MUST verify constant-time signature, short time window and persist the
 * nonce once before processing; this helper alone is NOT replay protection. */
export function signOwnerRequest(config: BridgeConfig, method: "GET"|"POST", path: string, body: string, now = Date.now(), nonce = randomUUID()) {
  const timestamp=String(Math.floor(now/1000));
  const payloadHash=createHash("sha256").update(body,"utf8").digest("hex");
  const canonical=["katie-independent-time-owner-v1",config.origin,method,path,timestamp,nonce,payloadHash].join("\n");
  return {
    "x-it-owner-version":"1",
    "x-it-owner-timestamp":timestamp,
    "x-it-owner-nonce":nonce,
    "x-it-owner-signature":createHmac("sha256",config.key).update(canonical,"utf8").digest("hex"),
  };
}
/** Vercel Trusted Sources verifies the short-lived workload token against the
 * target's exact production-to-production rule. HMAC separately authorizes the
 * bounded control request. The verified token comes from platform context only. */
export function controlHeaders(config:BridgeConfig,method:"GET"|"POST",path:string,body:string,verifiedToken:string):Record<string,string>{
  const headers:Record<string,string>={
    ...signOwnerRequest(config,method,path,body),
    "x-vercel-trusted-oidc-idp-token":verifiedToken,
    Accept:"application/json",
  };
  if(method==="POST")headers["Content-Type"]="application/json";
  return headers;
}
