# Milestone 3 routed tic-tac-toe opponent acceptance evidence

## Implemented acceptance scope

- Browser route remains `/milestone-3-tic-tac-toe` with required anchors (`h1`, mode controls, `#status`, `#board`, `#new-game`).
- Two-player mode remains unchanged (alternating turns, overwrite prevention, win/draw detection, terminal lock, reset behavior).
- Vs-AI mode sends each O turn to server route `/api/milestone-3-tic-tac-toe` and applies O only from validated server success.
- Vs-AI defaults to `anthropic/claude-sonnet-5-5` and exposes `#ai-model` with multi-provider options including `openai/gpt-6.2-sol`.
- API success payloads include top-level `turnId`, `provider`, `model`, and validated `move`.
- Signed-out/unauthorized AI requests return explicit auth-required outcomes and keep the board at the last legal human state.

## Checks run in this worker

- `node --import 'data:text/javascript,import dns from "node:dns";const o=dns.lookup.bind(dns);dns.lookup=(h,a,b)=>{if(typeof a==="function"){b=a;a={};}if(h==="localhost"){if(typeof b==="function")return b(null,"127.0.0.1",4);return;}return o(h,a,b);};const op=dns.promises.lookup.bind(dns.promises);dns.promises.lookup=async(h,...r)=>h==="localhost"?{address:"127.0.0.1",family:4}:op(h,...r);' node_modules/vitest/vitest.mjs run --cache=false tests/milestone-3-tic-tac-toe/game.spec.ts tests/integration/milestone-3-tic-tac-toe/tic-tac-toe.spec.ts`
- Result: `2` files passed, `16` tests passed.

## Independent QA package requirements

- Browser contract execution for all approved scenarios bound to contract hash `52bd503876655f18b9c8914f559ef62645b8e2729aed075eaf39dfaa9d7bcfe1`.
- API evidence showing malformed output retries, illegal-move rejection, bounded retry exhaustion, and auth-protection behavior.
- Authenticated production provenance correlation records for routed O turns (see `provenance-competitive-play.md`).
- Observed competitive-play assessment tied to the same routed production turn records.
- Governed release linkage between tested immutable revision and deployed production revision, with independent reviewer sign-off.
