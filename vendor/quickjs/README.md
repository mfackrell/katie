# QuickJS, compiled to WebAssembly

The sandbox of the plan writer's simulations (`lib/missions/simulation.ts`). Unchanged files of three MIT packages from
npm, version 0.32.0 (https://github.com/justjake/quickjs-emscripten). They are kept here and not in `package.json` because the
measured acceptance of the document engine is bound to the exact `package-lock.json`, and these files have no part in it.

| File | From | SHA-256 |
| --- | --- | --- |
| `core.js` | `quickjs-emscripten-core/dist/index.js` | `cf8cdd9674a0cf4037d3788dc759cf7820bd7e67c699e9ea54a5a61f10b23a13` |
| `engine.js` | `@jitl/quickjs-singlefile-cjs-release-sync/dist/index.js` | `027f256c48f7f4c74e0d1b2fe4e104827222f83219ecda3d7687c5009d9dc890` |
| `ffi-types.js` | `@jitl/quickjs-ffi-types/dist/index.js` | `3a2796efb42688b5c92c09deca5343bf01fe900cdbfde5f2813c9e98d57b5709` |

To update: take the same three files of one newer release, unchanged, and correct the version and the hashes
(`tests/simulation.test.mjs` compares them).
