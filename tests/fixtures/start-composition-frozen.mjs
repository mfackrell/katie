import {createHash} from 'node:crypto';

// The start texts of a project and the two project markers as they were composed before they had one shared builder.
// They are frozen: the tests compare the shared builder with them character for character. Nothing else uses them.
// The coding start of a project without a game, and the assessment of one, have the form in which they cite the saved records.
const canonical = v => v === null || typeof v !== 'object' ? JSON.stringify(v) : Array.isArray(v) ? '[' + v.map(canonical).join(',') + ']' : '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
const digest = v => createHash('sha256').update(canonical(v)).digest('hex');

export const frozenSource = (p, organization, providerControlled) => `ORIGINAL USER OUTCOME (must remain authoritative):\n${p.objective}\n${p.clarifications}`+(p.organization_version===1?`\nDIRECTOR STRATEGY AND ACCEPTED COMPONENT EVIDENCE (data, within original scope):\n${JSON.stringify(organization)}`:'') + (providerControlled?'\nTrial boundary: one coding milestone at /milestone-3-tic-tac-toe. Write only under app/milestone-3-tic-tac-toe/, lib/milestone-3-tic-tac-toe/, or tests/milestone-3-tic-tac-toe/. Browser checks stay on the trial route.':'');
const planning = p => { const game = p.profile === 'game'; return game?'\nGAME SPECIALIST CONTRACT: Identify explicit edition and original versus reproduction. Preserve rule provenance, approved interpretations, unresolved mechanics, turn/phase transitions, legal/illegal actions, terminal states, player modes, persistence, and reset. Do not invent missing rules. Original user-defined games may use the original brief as their primary rules source. Architecture must separate a pure deterministic transition(state,action) engine from UI/persistence/bot/network behavior.':''; };
export const frozenResearch = (p, source, priorProject) => { const gamePlanning = planning(p); return `${source}\n\nPHASE: Research only; this is not project completion. ${priorProject?'Prior source, approved requirements and any approved game rules are supplied in projectEvidence.priorProject. Preserve those paths and requirements; investigate the requested change and unresolved material questions only. Prior acceptance does not authorize this change.':''} ${gamePlanning} Find primary-source rules, APIs and constraints needed for this exact outcome. Do not invent requirements. Identify edition/version ambiguities or missing material decisions as essential clarification. Give concise source-supported findings in at most 700 words. Do not implement or change repositories.`; };
export const frozenSpecification = (p, source, priorProject) => { const game = p.profile === 'game', gamePlanning = planning(p); return `${source}\n\nPRIOR PROJECT: ${priorProject?'projectEvidence.priorProject retains exact source, all prior requirements and any approved game rules. Preserve them unless this current request explicitly changes them. This new scope requires its own approval.':'No source-bound predecessor.'}\n\nREVIEWED RESEARCH: The complete independently reviewed research is supplied in projectEvidence.reviewedResearch; use it without repeating it in the instruction.\n\n${gamePlanning} Produce ONLY the requested project specification JSON, not code. Preserve every original requirement. Use the fewest necessary cumulative coding milestones (one to six); prefer one complete increment when sufficient. Optional enhancements are not acceptance requirements. Each milestone needs a phase-specific real browser contract for that increment; the final milestone contract MUST equal finalContract and cover the entire integrated original goal, including all required AI, human play, persistence and backend behavior. Earlier contracts may test partial milestones; they never replace the final requirements. Use isolated app/source/test paths, no dependencies/secrets/production resources. Include concrete DOM selectors and expected exact rendered states, interaction sequences, invalid-action boundaries and reload behavior as appropriate. Each scenario must assert actual application state. Each scenario starts in a fresh browser context with empty application storage; navigation within the same scenario preserves localStorage, so test persistence with multiple steps in that one scenario. Output {name,summary,requirements,allowedPaths,milestones:[{title,instruction,contract:{path,scenarios:[{name,steps:[{action,selector?,value?,path?}]}]}}],finalContract}. Actions: goto(path), click(selector), fill(selector,value), expectVisible(selector), expectText(selector,value). At most 100 steps per contract, 20 scenarios, each scenario at least one assertion. All navigation local paths only. allowedPaths must be narrow filenames or isolated directory prefixes ending in /. Do not scope the entire Katie application. ${game?'Include game:{enginePath,rules,acceptance} validated by the server. Implement a pure transition(state,action) engine in a self-contained .ts or .mjs file without imports or side effects. Register full rules, sources, unknowns, invariants, state model and model/browser acceptance; every approved rule needs scenario coverage. Browser acceptance scenarios must exactly match finalContract.scenarios with full steps. Do not guess blocking mechanics, omit required assertions, or use unresolved questions as substitutes for requirements.':''} Return a complete specification satisfying the original user outcome; ambiguities require clarification rather than guessed gameplay.`; };
export function frozenDevelopment(p, source) {
 const stage = p.spec.milestones[p.milestone_index];
 if (p.profile !== 'game') return {evidence: {
    approvedMilestone:{
        index:p.milestone_index,
        total:p.spec.milestones.length,
        title:stage.title,
        summary:p.spec.summary,
        instruction:stage.instruction,
        requirements:p.spec.requirements,
        allowedPaths:p.spec.allowedPaths,
        browserContractHash:digest(stage.contract),
        browserScenarioNames:stage.contract.scenarios.map(s=>s.name),
        browserContractSource:'server-owned project_runs.binding.contract',
        previousVerifiedHead:p.verified_sha??p.baseline_sha,
        unresolvedFindings:p.detail??null
    },
    approvedScopeHash:p.approved_hash
}, objective: `${source}\n\nAPPROVED DEVELOPMENT MILESTONE ${p.milestone_index+1}/${p.spec.milestones.length}. The complete approved requirements, implementation instructions, narrow paths, verified base SHA and scenario names are saved in projectEvidence.approvedMilestone. The EXACT approved phase-specific browser contract, including every expected assertion and step, is bound by the trusted controller at project_runs.binding.contract for this development job. Follow these authoritative saved records; do not invent requirements, skip scenarios, or take a previous mission as proof of this milestone.\nDo not merge, publish production, change dependencies/secrets/services, or touch files outside approved paths. Deliver a tested, independently reviewed draft PR with immutable commit and bound browser/model verification. Do not claim later stages are complete.`};
 return {evidence: {
    gameContract:p.spec.game,
    approvedMilestone:{
        index:p.milestone_index,
        total:p.spec.milestones.length,
        title:stage.title,
        instruction:stage.instruction,
        requirements:p.spec.requirements,
        allowedPaths:p.spec.allowedPaths,
        browserContractHash:digest(stage.contract),
        browserScenarioNames:stage.contract.scenarios.map(s=>s.name),
        browserContractSource:'server-owned project_runs.binding.contract',
        previousVerifiedHead:p.verified_sha??p.baseline_sha,
        unresolvedFindings:p.detail??null
    },
    approvedScopeHash:p.approved_hash
}, objective: `${source}\n\nAPPROVED DEVELOPMENT MILESTONE ${p.milestone_index+1}/${p.spec.milestones.length}. The complete approved requirements, implementation instructions, narrow paths, verified base SHA, original game rules, and scenario names are saved in projectEvidence.approvedMilestone and projectEvidence.gameContract. The EXACT approved phase-specific browser contract, including every expected assertion and step, is bound by the trusted controller at project_runs.binding.contract for this development job. Follow these authoritative saved records; do not invent rules, skip scenarios, or take a previous mission as proof of this milestone.\nDo not merge, publish production, change dependencies/secrets/services, or touch files outside approved paths. Deliver a tested, independently reviewed draft PR with immutable commit and bound browser/model verification. Do not claim later stages are complete.`};
}
export const frozenAssessment = (p, source) => `${source}\n\nFINAL WHOLE-PROJECT DELIVERY: Independently check the ENTIRE original user outcome against all approved requirements and actual integrated evidence. A partial phase report, architecture document or loading page is not sufficient. Missing material evidence must remain blocked; do not invent test outcomes. Do not add features or checks beyond this contract unless actual evidence establishes a material failure of an existing requirement. The governed release follows this assessment: what only production can show is not due yet and is no missing evidence. If the complete outcome is supported, state completion, usable preview and actual verification briefly. Name every required check that only production can show as still open. Optional improvements belong only in optionalSuggestions, never prerequisites, unsolicited next steps or offers to continue.\nAPPROVED REQUIREMENTS:${JSON.stringify(p.spec.requirements)}\nVERIFIED PREVIEW:See the full source-bound Preview receipt in projectEvidence.\nActual head-bound milestone and final browser evidence are provided in projectEvidence.`;

export function frozenDispatchMarker(binding, routed, {benchmarkContractHash, providerDeadline} = {}) {
 const {version, projectId, baseSha, baselineSha, allowedPaths, cumulativePaths, contractHash, contract, game, gameFinal} = binding;
 return JSON.stringify({version,projectId,baseSha,baselineSha,allowedPaths,...(cumulativePaths?{cumulativePaths}:{}),contractHash,contract,...(benchmarkContractHash?{benchmarkContractHash}:{}),...(providerDeadline?{providerExecution:true}:{}),...routed,...(game?{game,gameFinal}:{})});
}
export function frozenNativeMarker(binding, a) {
 const {version, projectId, baseSha, baselineSha, allowedPaths, cumulativePaths, contractHash, contract, game, gameFinal} = binding;
 return JSON.stringify({version,projectId,baseSha,baselineSha,allowedPaths,...(cumulativePaths?{cumulativePaths}:{}),contractHash,contract,codingModel:a.model,reviewModel:a.model,...(game?{game,gameFinal}:{})});
}
