/**
 * Module overrides for tests that run the mission worker without a database and whose plans have room for their
 * starts. `load` is a module loader of load-project-modules.mjs.
 */
export const planRoom=load=>({
 '@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>({from:()=>({select:()=>({in:async()=>({data:[],error:null})})})})},
 '@/lib/projects/start-capacity':{...load('@/lib/projects/start-capacity'),planCapacityOfProject:async()=>({version:1,fits:true,checks:[]})},
});
