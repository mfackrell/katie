// Every project works on a machine of its own, and every verification on a fresh one. Once a minute
// the records say which machine should be running; this starts, keeps or stops it. What happens on
// the machine is not decided here.
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { networkPolicy } from './network.mjs';

const IMAGE = 'vercel/sandbox/universal@sha256:78064682bc28570147a4a9fb0f16cab97ae260cee2bfc94c82ed03a3f5827a3b';
const MINUTE = 60000, DAY = 24 * 60 * MINUTE;
// A machine that is no longer looked after stops by itself within this time.
const SESSION = 60 * MINUTE, EXTENSION = 40 * MINUTE;
const HOME = '/vercel/id';
const files = ['supervisor.mjs', 'instructions.mjs'].map((name) => ({ path: `${HOME}/${name}`, content: readFileSync(new URL(`../machine/${name}`, import.meta.url)) }));

export const digest = (token) => createHash('sha256').update(token).digest('hex');
const missing = (error) => error?.response?.status === 404 || /not.?found/i.test(`${error?.json?.error?.code ?? ''} ${error?.message ?? ''}`);

export function machineKeeper({ records, Sandbox, url, closed, log = console }) {
  const find = (name) => Sandbox.get({ name }).catch((error) => { if (missing(error)) return null; throw error; });

  async function start({ project, role, name }) {
    // Every start begins with a clean boot, and every verification on a machine nobody has used.
    const earlier = await find(name);
    if (earlier && role === 'verifier') await earlier.delete({ deleteOrphanSnapshots: true });
    else if (earlier?.status === 'running') await earlier.stop();
    const token = randomBytes(32).toString('base64url');
    const networkPolicyNow = networkPolicy({ url, token, role, closed, secrets: await records('credentials', { project, role }) });
    let fresh = false;
    const machine = await Sandbox.getOrCreate({
      name, image: IMAGE, region: 'iad1', resources: { vcpus: role === 'developer' ? 4 : 2 }, timeout: SESSION, networkPolicy: networkPolicyNow, tags: { agent: 'intelligent-developer', role },
      ...(role === 'developer' ? { persistent: true, snapshotExpiration: 90 * DAY, keepLastSnapshots: { count: 1 } } : { persistent: false }),
      resume: true, onCreate: async () => { fresh = true; },
    });
    if (!fresh) await machine.update({ networkPolicy: networkPolicyNow, timeout: SESSION });
    await machine.writeFiles(files);
    // The records know the access before the machine uses it.
    await records('machine_result', { project, role, state: 'started', access: digest(token), session: machine.currentSession().sessionId, expires: machine.expiresAt?.toISOString() });
    await machine.runCommand({ cmd: 'bash', args: ['-c', `exec node ${HOME}/supervisor.mjs >> ${HOME}/supervisor.log 2>&1`], env: { ID_URL: url }, detached: true });
  }

  async function stop({ role, name, ended, is_test: test }) {
    const machine = await find(name);
    if (!machine) return;
    if (role === 'verifier' || (ended && test)) { await machine.delete({ deleteOrphanSnapshots: true }); return; }
    // Credentials are at a machine's network only while it works. The files of an ended project are kept for a week.
    await machine.update({ networkPolicy: 'deny-all', ...(ended && { snapshotExpiration: 7 * DAY }) });
    if (machine.status === 'running') await machine.stop();
  }

  async function act(claim) {
    const { project, role, action, name } = claim, result = (state, more = {}) => records('machine_result', { project, role, state, ...more });
    try {
      if (action === 'stop') { await stop(claim); await result('stopped'); return; }
      if (action === 'extend') {
        const machine = await find(name);
        if (machine?.status !== 'running') throw new Error('The machine had stopped');
        await machine.extendTimeout(EXTENSION);
        await result('extended', { expires: machine.expiresAt.toISOString() });
        return;
      }
      await start(claim);
    } catch (error) {
      log.error('machine', action, name, error.message);
      // A machine that could not be stopped stays on the records and is tried again when the claim lapses.
      if (action !== 'stop') await result('failed', { error: `${action}: ${error.message}` }).catch((e) => log.error('machine result', name, e.message));
    }
  }

  return async function tick() {
    if (!await records('tick')) return { ticked: false };
    const claims = [], work = [];
    for (let claim; claims.length < 20 && (claim = await records('claim_machine'));) { claims.push(claim); work.push(act(claim)); }
    await Promise.all(work);
    return { ticked: true, machines: claims.map(({ action, role }) => `${action} ${role}`) };
  };
}
