// Policy values of the general project release phase. They are configuration,
// not logic: every wait, retry bound and timeout of lib/projects/release.ts is
// named here once. None of them belongs to one particular project.
import deliveryPolicy from '@/config/delivery-policy.json';

export type ReleasePolicy = {
  /** Lease of one release row for one scheduler tick (seconds). */
  leaseSeconds: number;
  /** Validity of one signed workflow handoff (seconds). The workflow refuses anything longer than 30 minutes. */
  handoffValiditySeconds: number;
  /** A dispatched workflow run that is still invisible after this long is dispatched again (seconds). */
  dispatchGraceSeconds: number;
  /** Dispatches of one phase of one attempt before the release fails typed (the database refuses more than 5). */
  maxDispatches: number;
  /** Integration attempts (a moved default branch starts a new one) before the release fails typed (the database refuses more than 10, of a covered project more than 99). */
  maxAttempts: number;
  /** Deployed acceptance runs per deployment before a failing acceptance is final. */
  maxAcceptanceAttempts: number;
  /** A deployed acceptance step (up to DEPLOYED_ACCEPTANCE_POLICY.browserBudgetMs of browser time after the handshake) starts only within this many milliseconds of the start of the scheduler invocation, whose route ends at 240 s (maxDuration); later ticks take it up. */
  acceptanceStartBudgetMs: number;
  /** Seconds until the next look at a release, by what it waits for. */
  pollSeconds: { dispatch: number; qualification: number; preview: number; migration: number; production: number; productionSlow: number;
    acceptanceRetry: number; busy: number; error: number };
  /** A step that keeps failing for this long is stated as a typed impediment (seconds); a required check run of a
   * default-branch head that has not started this long after its latest attempt started is blocked. */
  impedimentAfterSeconds: number;
  /** Longest stay in a state before the release fails typed (seconds). */
  timeoutSeconds: { requested: number; integrating: number; qualifying: number; preview_verified: number; merging: number; merged: number;
    live_verifying: number };
  /** Waiting for the production deployment of the merge commit. Where the production runtime has its deploy hook, the
   * release requests the production build of the default-branch head itself: again for the same head after
   * requestRetrySeconds, doubling up to requestRetryMaxSeconds; at once for a new head that passed its own checks; at most
   * requestLimit times per release (the database refuses more than 1000). A wait that needs nobody is stated after
   * noticeSeconds of waiting, and a deploy hook that accepted no request for noticeSeconds as needing a person. */
  production: { noticeSeconds: number; slowAfterSeconds: number; timeoutSeconds: number; requestRetrySeconds: number; requestRetryMaxSeconds: number;
    requestLimit: number;
    /** A required check run (qualification, production migration) of a default-branch head that is still missing this
     * long after the release first saw that head is stated as missing; until then it may still appear by itself. */
    checkGraceSeconds: number };
  /** Closing the issue of a released project: after this long the release closes with the typed impediment instead (seconds). */
  closureTimeoutSeconds: number;
  /** A failed release of a covered project is tried again after this long, twice as long after every further failure up to the longest pause (seconds). */
  wayBack: { firstSeconds: number; mostSeconds: number };
};

export const RELEASE_POLICY: ReleasePolicy = Object.freeze({
  leaseSeconds: 240,
  handoffValiditySeconds: 15 * 60,
  dispatchGraceSeconds: 10 * 60,
  maxDispatches: 3,
  maxAttempts: 6,
  maxAcceptanceAttempts: 3,
  acceptanceStartBudgetMs: 110_000,
  pollSeconds: Object.freeze({ dispatch: 45, qualification: 120, preview: 60, migration: 60, production: 120, productionSlow: 600,
    acceptanceRetry: 180, busy: 20, error: 120 }),
  impedimentAfterSeconds: 30 * 60,
  timeoutSeconds: Object.freeze({ requested: 6 * 3600, integrating: 2 * 3600, qualifying: 8 * 3600, preview_verified: 2 * 3600, merging: 4 * 3600,
    merged: 2 * 3600, live_verifying: 6 * 3600 }),
  production: Object.freeze({ noticeSeconds: 6 * 3600, slowAfterSeconds: 24 * 3600, timeoutSeconds: 14 * 24 * 3600,
    requestRetrySeconds: 15 * 60, requestRetryMaxSeconds: 2 * 3600, requestLimit: 500, checkGraceSeconds: 15 * 60 }),
  closureTimeoutSeconds: 6 * 3600,
  wayBack: Object.freeze({ firstSeconds: deliveryPolicy.upkeep.proposalRetrySeconds, mostSeconds: deliveryPolicy.upkeep.proposalRetryMaxSeconds }),
});
