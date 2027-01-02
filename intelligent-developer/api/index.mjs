import { waitUntil } from '@vercel/functions';
import { getVercelOidcToken } from '@vercel/oidc';
import { Sandbox } from '@vercel/sandbox';
import { createRuntime } from '../src/runtime.mjs';
import version from '../src/version.mjs';

export default {
  fetch: createRuntime({
    url: `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`,
    recordsUrl: process.env.ID_RECORDS_URL ?? 'https://barclcqataqyvifoeyop.supabase.co/functions/v1/intelligent-developer-records',
    identity: () => getVercelOidcToken(),
    after: waitUntil,
    closed: process.env.ID_CLOSED?.split(/[\s,]+/).filter(Boolean),
    version,
    Sandbox,
  }),
};
