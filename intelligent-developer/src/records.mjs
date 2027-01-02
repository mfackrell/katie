// ID's records live behind a gateway that knows this runtime by the identity its host gives it,
// so the runtime holds no database credential.
export class RecordsError extends Error {
  constructor(message, code) { super(message); this.code = code; }
}
// Calls that may be sent again when no answer came: doing them twice changes nothing.
const repeatable = new Set(['settle', 'machine_result', 'brief', 'resources', 'recall', 'credentials', 'remember', 'forget']);
// What the database refused stays refused; a lost connection or a busy database is worth another attempt.
const passing = (code) => !code || /^(PGRST0|08|40|53|55P03|57)/.test(code);

export function recordsClient({ url, identity, pause = (ms) => new Promise((done) => setTimeout(done, ms)) }) {
  return async function records(call, args = {}) {
    for (let attempt = 1; ; attempt++) {
      let response, answer;
      try {
        response = await fetch(url, {
          method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${await identity()}` },
          body: JSON.stringify({ call, args }), signal: AbortSignal.timeout(20000),
        });
        answer = await response.json();
      } catch (error) { answer = { error: { message: `The records could not be reached: ${error.message}` } }; }
      if (response?.ok && answer && 'result' in answer) return answer.result;
      const code = answer?.error?.code;
      if (passing(code) && repeatable.has(call) && attempt < 4) { await pause(400 * attempt); continue; }
      throw new RecordsError(answer?.error?.message ?? `The records answered ${response?.status}`, code);
    }
  };
}
