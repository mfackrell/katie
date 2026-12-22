// Function bodies exactly as the migrations define them (the newest definition wins), for tests that load single
// functions into an isolated PostgreSQL.
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';

const dir = 'supabase/migrations/';
export const files = readdirSync(dir).filter(file => file.endsWith('.sql')).sort();
export const source = file => readFileSync(dir + file, 'utf8');

/** The definition of a function in a migration's text, or null. */
export const definition = (sql, name) => {
  const start = sql.indexOf(`create or replace function public.${name}(`);
  if (start < 0) return null;
  const end = sql.indexOf('$function$;', start);
  assert.ok(end > start, `${name} is terminated`);
  return sql.slice(start, end + '$function$;'.length);
};

/** The newest migration that defines a function as a whole. */
export const newestFile = name => {
  const found = files.filter(file => definition(source(file), name));
  assert.ok(found.length, `${name} is defined by a migration`);
  return found.at(-1);
};

/** The recovery of parked dispatches as its own migration defines it and the later migrations patched it. */
export const dispatchRecovery = () => {
  const own = source('20261027201000_development_dispatch_recovery.sql'), start = own.indexOf('CREATE FUNCTION public.recover_project_development_dispatch(');
  let body = own.slice(start, own.indexOf('END $$;', start) + 'END $$;'.length);
  for (const [file, pattern] of [
    ['20261110010000_provider_controlled_game_trial.sql', /'public\.recover_project_development_dispatch\(uuid\)',\$old\$([\s\S]*?)\$old\$,\$new\$([\s\S]*?)\$new\$/],
    ['20261203234500_ordinary_native_dispatch_wait.sql', /'public\.recover_project_development_dispatch\(uuid\)'[\s\S]*?\$old\$([\s\S]*?)\$old\$[\s\S]*?\$new\$([\s\S]*?)\$new\$/]]) {
    const [, anchor, patch] = source(file).match(pattern);
    assert.equal(body.split(anchor).length, 2, `${file} patches one line`);
    // The second one keeps its line and adds the exclusion after it.
    body = body.replace(anchor, () => patch.includes(anchor.trim().slice(0, 12)) ? patch : anchor + patch);
  }
  return body;
};
