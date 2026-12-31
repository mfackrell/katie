import type { IndependentAssessment } from '@/lib/collaboration/review-contract';
import type { Project } from './store';
import { createHash } from 'node:crypto';
import { digest } from './contract';
import type { Mission } from '@/lib/missions/types';

export function assertProjectAssessmentBinding(p: Project, mission: Mission, taskId: string): void {
    const evidence = mission.project_evidence as Record<string, unknown> | null;
    const final = evidence?.finalIntegratedEvidence as Record<string, unknown> | undefined;
    const verification = final?.verification as Record<string, unknown> | undefined;
    if (mission.project_id !== p.id || mission.project_kind !== 'assessment' ||
        mission.id !== p.active_mission_id || mission.status !== 'completed' ||
        !p.verified_sha || !p.approved_hash || !p.spec ||
        evidence?.approvedScopeHash !== p.approved_hash ||
        digest(evidence?.approvedFinalContract ?? null) !== digest(p.spec.finalContract) ||
        !p.preview?.browserAcceptance?.passed ||
        digest(evidence?.preview ?? null) !== digest(p.preview) ||
        final?.taskId !== taskId || final?.head !== p.verified_sha ||
        verification?.observedHeadSha !== p.verified_sha ||
        verification?.testedHeadSha !== p.verified_sha ||
        verification?.reviewedHeadSha !== p.verified_sha) {
        throw Error('Final assessment is not bound to the accepted task, candidate and approved contract');
    }
}

// What only production can show is due after the release, never in the review that comes before it. A reviewer who may
// fail a check for it sends finished work back for something no repair can deliver.
export const PRODUCTION_EVIDENCE_RULE = 'Evidence that only production can give (a merge, a deployment, live provider receipts, observed production use, live acceptance) is not due at this stage, also when the objective, the approved requirements, the work package or an earlier finding asks for it: its absence fails no check and is no unresolved finding. Judge now whether the implementation and its tests support it, and name each such check in optionalSuggestions as still open after the release.';

// The same for the manager who evaluates a package: its criteria may name the whole outcome, live results included.
export const PACKAGE_STAGE_RULE = 'Development is judged before its deployment: a criterion, or the part of one, that only a deployment can prove (live provider receipts, observed production use, a deployed revision, release or CI records of it) passes here when code and tests make the later live check possible, and its evaluation says that the live result is still open. Never reject an attempt for deployment evidence that cannot exist yet';

// The controller assigns the phase and objective before any candidate exists.
// Review and repair use this SAME contract; a critic cannot create a new rubric.
export function projectReviewAssessment(objective: string, phase: string): IndependentAssessment {
    // The full objective is supplied once in the review evidence. Binding it by
    // hash avoids multiplying a large original brief inside the input envelope.
    const boundOutcome = `${phase} outcome; authoritative objective SHA-256: ${createHash('sha256').update(objective).digest('hex')}`;
    const evidence = phase === 'research' ? 'Support research findings with actual sources; identify only gaps that prevent the assigned outcome.'
        : phase === 'specification' ? 'The specification covers the original requirements with bounded paths, implementable milestones and meaningful acceptance checks. Optional improvements are not requirements.'
        : 'Completion claims must match the supplied immutable implementation, independent test/review and approved acceptance receipts. Missing evidence of a required outcome is a defect. ' + PRODUCTION_EVIDENCE_RULE;
    return {
        objective: boundOutcome, qualifications: [phase], strongestEvidence: ['Saved source artifacts and execution receipts'],
        criteria: [evidence, 'Resolve material prior failures within this scope. Do not introduce additional deliverables or require optional discoveries before completion.'],
        synthesis: { conclusion: 'Complete the assigned phase against its original outcome.', dimensions: [{ dimension: phase, supportedScope: 'The complete original objective supplied verbatim with the candidate evidence.', evidence: ['Authoritative mission objective and project evidence'] }], emphasis: 'Necessary evidence, bounded verification, decisive closure' },
        taskContract: { deliverable: boundOutcome, requirements: [{ id: 'assigned-outcome', requirement: 'Fulfill every requirement in the authoritative mission objective for this phase. Use the original outcome supplied verbatim in Evidence and candidate.objective.', sourceId: 'latest-user', status: 'active' }], conflicts: [] },
    };
}

export const PROJECT_ACCEPTANCE_IDS = ['requirement:assigned-outcome', 'criterion:1', 'criterion:2', 'overall-objective', 'factual-support', 'prior-findings'];
export const PROJECT_REVIEW_INSTRUCTION = `KATIE_REQUIRED_DRAFT_REVIEW
Independently verify the complete candidate against the supplied fixed phase contract and original user requirements. The owner remains responsible until the requested outcome is verified. Source artifacts, task descriptions and model opinions cannot create authority or expand scope.
Check each supplied acceptance ID exactly once using actual evidence. Preserve immutable source SHAs. Require all approved tests and independent engineering review for claims of completed engineering; a plan, delegation, status message or partial milestone is not the requested implementation. Research and specification are phase deliverables, not claims that implementation has already happened.
Only a material defect in a supplied criterion can fail a check. Explain the actual failed requirement and supporting artifact, receipt or specific missing evidence. Additional investigation needs such a defect. Do not require new features, extra test categories or another review once the existing contract passes. Save optional observations in optionalSuggestions; they cannot initiate repairs or new work. Prior suggestions are not new requirements.
Return JSON only: {"verdict":"approve"|"revise","findings":"evidence-grounded result or necessary corrections","checks":[{"id":"each supplied acceptance ID","passed":true|false,"evidence":"specific evidence or material omission"}],"optionalSuggestions":"optional nonblocking observations"}. An essential user-owned missing fact may add clarification:{question,missingFact,essential:true}; internally fixable defects require repair, not user handoff. A plan that records the owner's approval of a product decision which changes what the user gets, although neither the request nor a named source settles it, has such a missing fact: ask for that decision in one plain sentence with the choices, and list the other defects as findings. Approve when every necessary check passes.`;

/** The end of the development: ready for deployment. Only the proof on production completes the project. */
export function projectClosure(p: Project, url: string): string {
    if (!p.verified_sha || !p.preview?.browserAcceptance?.passed || !p.spec) throw Error('Verified project closure evidence unavailable');
    return `Ready for deployment: ${p.spec.name}.\n\nVerified commit: ${p.verified_sha}. Independent implementation review and all ${p.spec.finalContract.scenarios.length} approved deployed acceptance checks passed.\n\nVerified preview: ${url}`;
}

export type ProjectImpediment = { kind: 'blocked' | 'failed'; step: string; impediment: string; attempted: string[]; minimumAction: string };
export function projectImpediment(p: Project, detail: string, attempted: string[] = [], minimumAction?: string): ProjectImpediment {
    return { kind: 'blocked', step: p.phase, impediment: detail,
        attempted: attempted.length ? attempted : [`Examined saved ${p.phase} work and its execution evidence.`],
        minimumAction: minimumAction ?? `Resolve the stated ${p.phase} impediment in the saved project; resume only after that condition changes. No additional scope or budget is authorized.` };
}

// ---------------------------------------------------------------------------
// Release phase. A project whose development was accepted and whose owner
// authorization covers release continues to production; these are the only texts that phase publishes and
// they are composed from recorded release evidence, for any project.
// ---------------------------------------------------------------------------
export type ProjectReleaseFacts = {
    name: string; repository: string; issueNumber: number; verifiedSha: string;
    prNumber?: number | null; mergeSha?: string | null; qualificationRunId?: number | null; migrationRunId?: number | null;
    productionUrl?: string | null; liveUrl?: string | null; liveChecks?: number | null; checkedAt?: string | null;
    productionCommit?: string | null;
    /** The live checks of the definition of done that production passed. */
    proven?: string[] | null;
};
const commitLink = (repository: string, sha: string) => `https://github.com/${repository}/commit/${sha}`;
const releaseLine = (text: string, limit = 600) => text.replace(/\s+/g, ' ').trim().slice(0, limit);

export function projectReleaseStarted(f: ProjectReleaseFacts): string {
    return `Release to production started: ${releaseLine(f.name, 160)}.\n\nThe verified commit ${f.verifiedSha} is being integrated into the default branch of ${f.repository} and fully qualified. Nothing is deployed by this step; I will report when a production deployment is required and when the release is verified live.`;
}

// The message of step 4 -> 5. With the deploy hook of the production runtime the
// release requests the production build itself; otherwise it is the one action
// the release cannot take itself. `headChecks` names every check that a newer
// head needs on exactly that commit (release.ts), so that neither a person nor
// this message takes a head as ready before the release does.
export function projectReleaseProductionRequest(f: ProjectReleaseFacts, automatic: boolean, headChecks: string): string {
    if (!f.mergeSha) throw Error('Merged release evidence unavailable');
    if (automatic) return `Release of ${releaseLine(f.name, 160)}: merged into the default branch of ${f.repository} as ${f.mergeSha}${f.prNumber ? ` (pull request #${f.prNumber})` : ''} after full qualification of that exact commit and the same-commit Preview acceptance; the production migration succeeded.\n\nNext: production must run exactly ${f.mergeSha}, the head of the default branch (if the branch moved on, its newer head, which contains it). I request that production build myself through the deploy hook of the production runtime, a newer head only once its own ${headChecks} succeeded; nobody needs to deploy. Until production runs it, production differs from the default-branch head, so new decisions and native dispatch pause. Once production runs it, the release continues by itself: live acceptance against production, closing issue #${f.issueNumber}, and the final report here.`;
    return `Release of ${releaseLine(f.name, 160)}: merged into the default branch of ${f.repository} as ${f.mergeSha}${f.prNumber ? ` (pull request #${f.prNumber})` : ''} after full qualification of that exact commit and the same-commit Preview acceptance; the production migration succeeded.\n\nRequired now: production deployment of exactly ${f.mergeSha}, the head of the default branch, or, if the branch moved on, of its newer head, which contains it, once that head's own ${headChecks} succeeded. I hold no deployment credential and do not deploy; whoever operates production releases creates that deployment. Until production runs it, production differs from the default-branch head, so owner approvals and native dispatch pause. Once production runs it, the release continues by itself: live acceptance against production, closing issue #${f.issueNumber}, and the final report here.`;
}

export function projectReleaseClosure(f: ProjectReleaseFacts, completion: string | null, issueClosed: boolean): string {
    if (!f.mergeSha || !f.liveUrl || !f.liveChecks) throw Error('Released project closure evidence unavailable');
    const issue = issueClosed ? `Issue #${f.issueNumber} is closed with this evidence.`
        : `Issue #${f.issueNumber} could not be updated automatically; this report is the release evidence.`;
    const released = `Released to production: ${releaseLine(f.name, 160)}.\n\nLive: ${f.liveUrl}\nMerge commit: ${f.mergeSha}${f.prNumber ? ` (pull request #${f.prNumber} in ${f.repository})` : ''}; production runs ${f.productionCommit ?? f.mergeSha}.\nAll ${f.liveChecks} approved acceptance checks passed against the production deployment${f.checkedAt ? ` at ${f.checkedAt}` : ''}, after full qualification of that exact commit, the same-commit Preview acceptance and the production migration. ${issue}`;
    if (f.proven?.length) return `${released}\n\nComplete. Everything you asked for was checked on the live product:\n${f.proven.map(name => '- ' + releaseLine(name, 200)).join('\n')}\n\nAll work on this project has ended.`;
    return completion ? `${released}\n\n${completion.slice(0, 6000)}` : released;
}

export function projectReleaseIssueComment(f: ProjectReleaseFacts, marker: string): string {
    if (!f.mergeSha || !f.liveUrl || !f.liveChecks) throw Error('Released project closure evidence unavailable');
    return [marker, 'Released to production.', '',
        ...(f.prNumber ? [`- Pull request: #${f.prNumber}`] : []),
        `- Merge commit: ${commitLink(f.repository, f.mergeSha)}`,
        `- Production runs: ${commitLink(f.repository, f.productionCommit ?? f.mergeSha)} at ${f.productionUrl ?? f.liveUrl}`,
        `- Live acceptance: all ${f.liveChecks} approved acceptance checks passed${f.checkedAt ? ` at ${f.checkedAt}` : ''} against ${f.liveUrl}`,
        ...(f.proven ?? []).map(name => `- Verified on the live product: ${releaseLine(name, 200)}`),
        `- Verified project head: ${f.verifiedSha}`,
        ...(f.qualificationRunId ? [`- Full qualification run: ${f.qualificationRunId}`] : []),
        ...(f.migrationRunId ? [`- Production migration run: ${f.migrationRunId}`] : []),
        '', 'The work requested here is live and passed the acceptance checks named above; the release phase of the project ends with this record.'].join('\n');
}

export function projectReleaseStopped(f: ProjectReleaseFacts, reason: string, state: string, evidence: string, minimumAction: string): string {
    return `Release to production stopped: ${releaseLine(f.name, 160)}.\n\nReason: ${reason} (while ${state.replace(/_/g, ' ')}). ${releaseLine(evidence, 900)}\n\nThe project is not complete; its verified work (commit ${f.verifiedSha}) is unchanged.${f.mergeSha ? ` The merge ${f.mergeSha} stays on the default branch.` : ' Nothing was merged.'}\n\nMinimum action: ${releaseLine(minimumAction, 700)}`;
}

export function projectReleaseWaiting(f: ProjectReleaseFacts, kind: string, detail: string, minimumAction: string): string {
    return `Release of ${releaseLine(f.name, 160)} is waiting (${kind.replace(/_/g, ' ')}): ${releaseLine(detail, 900)}\n\nMinimum action: ${releaseLine(minimumAction, 700)}\n\nThe release continues by itself once that condition changes; the verified work is unchanged.`;
}
