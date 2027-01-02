// What a machine may reach. Credentials never enter it: its firewall adds them to requests on the
// way out. No machine can buy anything or touch its own boundaries, and the verifier can look at
// everything and change nothing.
const READ = ['GET', 'HEAD', 'OPTIONS'], WRITE = ['POST', 'PUT', 'PATCH', 'DELETE'];
const add = (headers, match) => ({ ...(match && { match }), transform: [{ headers }] });
const refuse = (message, match) => ({ ...(match && { match }), response: { statusCode: 403, contentType: 'application/json', body: JSON.stringify({ error: { code: 'not_allowed', message }, message }) } });
const at = (regex) => ({ path: { regex } });

// ID's records live in Katie's database and its machines in its own Vercel project. Whoever could
// write there could lift ID's limits or approve its own work, so both are closed to every machine.
const KATIE_DATABASE = 'barclcqataqyvifoeyop', KATIE = '(prj_HuonAMnD6OhPAZ8tYVlyqQ5OjcEL|katie)', OWN = '(prj_ls0ZTbC5GAclFGbBhiYpwLEInTwX|intelligent-developer)';

// For each host of the services ID knows: the credential and where it goes, what is closed, what
// counts as a purchase, where credentials could be read, and what the verifier may send there.
const services = {
  github: (secret) => {
    const headers = { authorization: `Bearer ${secret}` };
    return [
      { host: 'api.github.com', headers }, { host: 'uploads.github.com', headers }, { host: 'raw.githubusercontent.com', headers },
      // Git itself, not the pages of github.com.
      { host: 'github.com', headers: { authorization: `Basic ${Buffer.from(`x-access-token:${secret}`).toString('base64')}` }, only: '/(info/refs|git-upload-pack|git-receive-pack|info/lfs/.+)$', reading: '/git-upload-pack$' },
    ];
  },
  vercel: (secret) => [{
    host: 'api.vercel.com', headers: { authorization: `Bearer ${secret}` }, closed: `^/v[0-9]+/sandboxes(/|$)|/${OWN}(/|$)|/${KATIE}/env(/|$)|/env/pull/${KATIE}(/|$)`,
    purchase: '^/v[0-9]+/(billing/buy|domains/buy|registrar/domains/(buy|[^/]+/(buy|transfer|renew|auto-renew)))$', secrets: '^/v[0-9]+/(projects/[^/]+/)?env(/|$)',
  }],
  supabase: (secret) => [{
    host: 'api.supabase.com', headers: { authorization: `Bearer ${secret}` }, closed: `^/v1/projects/${KATIE_DATABASE}(/|$)`,
    purchase: '^/v1/projects/[^/]+/billing/', secrets: '^/v1/projects/[^/]+/(api-keys|config/auth)(/|$)', reading: '/database/query/read-only$',
  }],
};

// `closed` names further systems of the owner that no machine may touch, by the names in their addresses.
export function networkPolicy({ url, token, role, secrets, closed = [] }) {
  const others = closed.length ? `/(${closed.map((name) => name.replace(/[^\w-]/g, '\\$&')).join('|')})(\\.git)?(/|$)` : null;
  const allow = { [new URL(url).host]: [add({ authorization: `Bearer ${token}` })] };
  for (const { service, host, header, prefix, secret } of secrets) {
    const hosts = services[service]?.(secret) ?? [{ host, headers: { [header.toLowerCase()]: prefix ? `${prefix} ${secret}` : secret } }];
    for (const { host: name, headers, only, closed: own, purchase, secrets: keys, reading } of hosts) {
      const rules = [own, others].filter(Boolean).map((path) => refuse('This belongs to another system of the owner and is closed to you.', at(path)));
      if (role === 'verifier') {
        if (keys) rules.push(refuse('The verification does not read credentials.', at(keys)));
        rules.push(add(headers, { method: READ, ...(only && at(only)) }));
        if (reading) rules.push(add(headers, { method: ['POST'], ...at(reading) }));
        rules.push(refuse('The verification is read-only. GitHub can be read with git clone and the REST paths of gh api.', only && { method: WRITE }));
      } else {
        if (purchase) rules.push(refuse('The owner decides about purchases. Use ask_owner.', { method: WRITE, ...at(purchase) }));
        rules.push(add(headers, only && at(only)));
      }
      allow[name] = rules;
    }
  }
  allow['*'] = [];
  return { allow };
}
