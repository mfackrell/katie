export type OrganizationApproval = {
  projectId: string;
  objectiveHash: string;
  objective: string;
  clarifications: string;
  repositoryId: string | null;
  repository: string | null;
  deadline: string;
  limits: { codingJobs: number; missions: number; modelTokens: number };
  /**
   * Present when the project already holds an organization authority of this owner that a clarification left bound
   * to an earlier objective. Confirming binds the same authority to the terms above; the database keeps its ceilings.
   */
  reauthorization?: { priorObjectiveHash: string };
};

/** The displayed terms the server compares, field by field, with the saved project. */
export function organizationApprovalTerms(offer: OrganizationApproval) {
  return {objective: offer.objective, clarifications: offer.clarifications, repositoryId: offer.repositoryId,
    repository: offer.repository, deadline: offer.deadline, limits: offer.limits};
}

// Decimal USD input becomes integer microUSD without floating-point rounding.
export function projectBudgetMicrousd(value: string): number | null {
  if (!/^(?:0|[1-9]\d{0,3})(?:\.\d{1,6})?$/.test(value)) return null;
  const [whole, fraction = ''] = value.split('.');
  const amount = Number(whole) * 1_000_000 + Number(fraction.padEnd(6, '0'));
  return amount > 0 && amount <= 1_000_000_000 ? amount : null;
}
