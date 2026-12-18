import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
test('serverless preview retains packaged Chromium flags and isolates each scenario in a new browser',()=>{
 const s=readFileSync('scripts/project-browser-engine.mjs','utf8');
 assert.match(s,/args:\s*deployed\s*\?\s*chromium\.args\s*:\s*chromium\.args\.filter/);
 assert.match(s,/if \(!deployed\) browser = await launchLocalChromium\(launch,deadline\)/);
 // A caller-owned browser (unit execution) is the only exception, and unit
 // execution itself gives every unit its own browser on the deployed path.
 assert.match(s,/if\(deployed && !shared\) browser = await launch\(\)/);
 assert.match(s,/if\(deployed && !shared\) \{ await browser\?\.close/);
 assert.match(s,/const isolate=freshBrowserPerUnit\?\?Boolean\(options\.deployed\);/);
 assert.match(s,/if\(isolate&&browser\)\{await browser\.close\(\)\.catch\(\(\)=>\{\}\);browser=null;\}\n\s*if\(!browser\?\.isConnected\(\)\)/);
 assert.match(s,/\n    context = await browser\.newContext\(/);
 assert.match(s,/serviceWorkers: 'block'/);
 assert.match(s,/localRequestAllowed\(request\.url\(\), origin, request\.method\(\)\)/);
});
