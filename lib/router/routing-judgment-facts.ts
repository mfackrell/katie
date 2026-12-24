import type { RoutingCapabilityMatrix } from './capability-matrix';
import type { RoutingEvidence, RoutingQualityEvidence } from './observed-evidence';
import type { LedgerAttempt } from '@/lib/standalone-accounting/types';
import { freezePreparedRequest } from '@/lib/standalone-accounting/estimate';

type RecordValue = Record<string, unknown>;
const object = (value: unknown): RecordValue => value && typeof value === 'object' && !Array.isArray(value)
  ? value as RecordValue : {};
const string = (value: unknown) => typeof value === 'string' ? value : '';
const normalize = (value: string) => value.toLowerCase().replace(/[_–—-]/g, ' ');
const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const modelPattern = (modelId: string, flags: string) => new RegExp(
  `(?<![a-z0-9_./-])${escape(modelId)}(?![a-z0-9_/-]|\\.[a-z0-9])`, flags);

/** A family/prefix is not an exact model/version reference. Sentence punctuation
 * is allowed; a longer model ID or dotted version is a different identity. */
export function mentionsExactRoutingModel(text: string, modelId: string): boolean {
  return modelPattern(modelId, 'i').test(text);
}

/** A durable response belongs to the actual frozen input that produced it.
 * Reuse the already-loaded attempt, never today's maintained ratings/feedback.
 * This is source binding only; current eligibility is checked by the caller. */
export function originalRoutingJudgeEvidence(attempt: LedgerAttempt, expected: {
  userId: string; actorId: string; chatId: string; requestId: string;
  sourceLabel: string; prompt: string; routingMode: string;
}): {matrix: RoutingCapabilityMatrix; candidates: RoutingEvidence['candidates']; candidateKeys: Set<string>} | null {
  try {
    if (attempt.owner_id !== expected.userId || attempt.actor_id !== expected.actorId ||
        attempt.chat_id !== expected.chatId || attempt.request_id !== expected.requestId ||
        `${attempt.provider}:${attempt.model}` !== expected.sourceLabel) return null;
    const saved = object(attempt.prepared_payload);
    if (saved.schemaVersion !== 'standalone-request-v1' || saved.provider !== attempt.provider || saved.model !== attempt.model ||
        typeof saved.endpoint !== 'string') return null;
    const frozen = freezePreparedRequest(saved.provider as Parameters<typeof freezePreparedRequest>[0], attempt.model, saved.endpoint, saved.payload);
    if (frozen.hash !== attempt.prepared_hash || saved.hash !== frozen.hash || saved.serializedBody !== frozen.serializedBody) return null;
    const payload = frozen.payload;
    const messages = payload.messages ?? payload.input ?? payload.contents;
    const message = Array.isArray(messages) ? messages.filter(value => object(value).role === 'user').at(-1) : undefined;
    const value = typeof messages === 'string' ? messages : object(message).content ?? object(message).parts;
    const text = typeof value === 'string' ? value : Array.isArray(value) && value.length === 1 &&
      typeof object(value[0]).text === 'string' ? String(object(value[0]).text) : '';
    const separator = text.lastIndexOf('\n\n');
    if (separator < 0) return null;
    const input = object(JSON.parse(text.slice(separator + 2)));
    if (input.prompt !== expected.prompt || input.routing_mode !== expected.routingMode) return null;
    const raw = object(input.candidate_matrix);
    if (raw.version !== 'routing-capability-matrix-v2' || !Array.isArray(raw.columns) ||
        !raw.columns.every(value => typeof value === 'string') || new Set(raw.columns).size !== raw.columns.length ||
        !Array.isArray(raw.providers) || !raw.providers.every(value => typeof value === 'string') ||
        !Array.isArray(raw.rows) || !Array.isArray(raw.facts) ||
        raw.observed !== undefined && !Array.isArray(raw.observed) ||
        raw.ratingColumns !== undefined && !Array.isArray(raw.ratingColumns)) return null;
    const matrix = raw as RoutingCapabilityMatrix;
    const providerColumn = matrix.columns.indexOf('provider_index'), modelColumn = matrix.columns.indexOf('model');
    const factsColumn = matrix.columns.indexOf('facts_index'), observedColumn = matrix.columns.indexOf('observed_index');
    if ([providerColumn, modelColumn, factsColumn, matrix.columns.indexOf('prices')].some(index => index < 0)) return null;
    const candidates: RoutingEvidence['candidates'] = {}, candidateKeys = new Set<string>();
    const count = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
    const note = (value: unknown) => typeof value === 'number' ? matrix.notes?.[value] ?? '' : '';
    const events = (value: unknown) => (Array.isArray(value) ? value : []).filter(value =>
      typeof object(value).source_id === 'string' && ['positive', 'negative', 'ambiguous'].includes(String(object(value).outcome))) as
      NonNullable<RoutingQualityEvidence['feedback']>['evidence'];
    for (const row of matrix.rows) {
      if (!Array.isArray(row) || !Number.isInteger(row[providerColumn]) || !Number.isInteger(row[factsColumn]) ||
          !Array.isArray(matrix.facts[Number(row[factsColumn])])) return null;
      const provider = matrix.providers[Number(row[providerColumn])], model = string(row[modelColumn]);
      if (!provider || !model) return null;
      const key = `${provider}:${model}`;
      if (candidateKeys.has(key)) return null;
      candidateKeys.add(key);
      const reference = row[observedColumn];
      if (typeof reference === 'number' && (!Number.isInteger(reference) || !matrix.observed?.[reference])) return null;
      const observed = object(typeof reference === 'number' ? matrix.observed?.[reference] : undefined);
      const feedback = object(observed.feedback);
      const observations: RoutingQualityEvidence['observations'] = (Array.isArray(observed.delivery) ? observed.delivery : []).map(value => {
        const row = object(value);
        return {source: string(row.source), provenance: Array.isArray(row.ids) ? row.ids.filter((id): id is string => typeof id === 'string') : [],
          sample_count: count(row.n), latest_observation: string(row.at), passes: count(row.pass), failures: count(row.fail), uncertainty: note(row.note),
          ...(typeof row.source_intent === 'string' ? {source_intent: row.source_intent} : {}),
          ...(row.comparability === 'unassessed' ? {comparability: 'unassessed' as const} : {})};
      });
      const quality: RoutingQualityEvidence = {status: 'source-bound original matrix evidence', observations,
        ...(Object.keys(feedback).length ? {feedback: {positive: count(feedback.positive), negative: count(feedback.negative),
          ambiguous: count(feedback.ambiguous), evidence: events(feedback.events),
          potentially_comparable: events(feedback.potentially_comparable).filter((event): event is typeof event & {source_intent: string} =>
            typeof event.source_intent === 'string'), uncertainty: note(feedback.note)}} : {})};
      candidates[key] = {quality, economics: undefined};
    }
    return {matrix, candidates, candidateKeys};
  } catch { return null; }
}

export type RoutingFactIssue = {
  code: 'missing_rating' | 'contradicted_rating' | 'missing_tariff' | 'unknown_tariff_comparison' | 'contradicted_tariff_comparison';
  model: string;
  dimension?: string;
};
type ModelFacts = {
  key: string; model: string;
  tariffs: Array<readonly [bigint, bigint]>;
  ratings: Map<string, number[]>;
};
const amount = (value: unknown): bigint | null =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? BigInt(value)
    : typeof value === 'string' && /^(0|[1-9]\d*)$/.test(value) ? BigInt(value) : null;

// Names of the established dimensions, including the ordinary-language labels
// used in captured judgments. These identify asserted facts, never rank models.
const dimensions = [
  ['conversational_intelligence', 'conversational intelligence|conversational tone|conversational|conversation'],
  ['emotional_intelligence', 'emotional intelligence|emotional nuance|emotional handling|emotional dimensions|emotional tone|social emotional|empathy'],
  ['contextual_continuity', 'contextual continuity|context continuity|contextual understanding|context understanding'],
  ['reasoning_depth', 'reasoning depth|reasoning'],
  ['factual_accuracy', 'factual accuracy|factual'],
  ['creativity_humor', 'creativity humor|creativity and humor|creativity|humor'],
  ['coding_debugging', 'coding debugging|coding and debugging|coding|debugging'],
  ['mathematical_analysis', 'mathematical analysis|mathematical and analytical ability|mathematical|mathematics|math|analytical ability'],
  ['instruction_following', 'instruction following'],
  ['reliability', 'reliability'],
  ['response_speed', 'response speed|speed'],
  ['cost_efficiency', 'cost efficiency'],
] as const;
const dimensionWords = dimensions.map(([, words]) => words).join('|');
const metric = '(?:ratings?|scores?|proxies|proxy)';
const beforeMetric = new RegExp(`${metric}\\s+(?:(?:for|on|in|of)\\s+)?(?:(?:${dimensionWords})\\s*(?:,|and|or)\\s*)*$`, 'i');
const afterMetric = new RegExp(`^\\s*(?:,?\\s*(?:and|or)\\s+(?:${dimensionWords})\\s*)*\\s*(?:${metric}|scor(?:es|ed))\\b`, 'i');
const clauses = (text: string) => text.split(/[;\n]|\.(?=\s|$)|\b(?:but|however|yet)\b|,\s*and\s+/i);

function deniedRating(clause: string, start: number, end: number): boolean {
  const before = clause.slice(0, start), after = clause.slice(end);
  return /\b(?:no|without|neither|unmeasured|unknown|missing|not measured|not supplied)\s+(?:\w+\s+){0,3}$/i.test(before)
    || new RegExp(`^\\s*(?:${metric}\\s*)?(?:(?:is|are|remain|remains)\\s+)?(?:unknown|unmeasured|missing|unavailable|not (?:supplied|measured|established))\\b`, 'i').test(after);
}

// Scope explicit absence to a contiguous list of named dimensions. A separate
// numeric or affirmative assertion is still independently checked.
const coordinatedAbsentRatingPrefix = new RegExp(
  String.raw`\b(?:no|without|lacks?|lacking|missing)\s+(?:(?:specific|relevant|comparable|measured|verified|documented|supplied|available|scoped)\s+){0,4}(?:(?:${dimensionWords})\s*(?:,\s*(?:(?:and|or)\s+)?|\s+(?:and|or)\s+))*$`, 'i');
const coordinatedAbsentRatingSuffix = new RegExp(
  String.raw`^\s*(?:(?:,\s*(?:(?:and|or)\s+)?|\s+(?:and|or)\s+)(?:${dimensionWords})\s*)*(?:${metric}|evidence)\b`, 'i');

// "Lacks measured ratings on X" places the metric before the dimension.
// Only the adjacent, explicitly denied metric is in scope. A separate score,
// number, model name or affirmative predicate must still be checked.
const absentMetricBeforeDimension = new RegExp(
  String.raw`\b(?:no|without|lacks?|lacking|missing)\s+(?:(?:measured|supplied|reviewed|documented|verified|comparable)\s+){0,3}${metric}\s+(?:for|on|in|of)\s+(?:(?:${dimensionWords})\s*(?:,\s*(?:(?:and|or)\s+)?|\s+(?:and|or)\s+))*$`, 'i');

// In an unqualified comparison, a denial of reviewed evidence is
// distinct from a ranking. Limit scope to the adjacent list, and require
// an exact selected-model citation before admitting a comparative clause.
const reviewSeparator = String.raw`(?:\s*,\s*(?:(?:and|or)\s+)?|\s+(?:and|or)\s+)`;
const reviewedList = String.raw`(?:(?:${dimensionWords})${reviewSeparator}){0,4}`;
const deniedReview = String.raw`\blacks?\s+(?:(?:the|any|explicit|independently|independent|reviewed|documented|verified|specific|direct)\s+){1,4}`;
const reviewFirst = new RegExp(deniedReview + String.raw`(?:high\s+)?(?:review\s+)?${metric}\s+(?:for|on|in|of)\s+` + reviewedList + '$', 'i');
const reviewLast = new RegExp(deniedReview + reviewedList + '$', 'i');
const listEnd = String.raw`(?:${reviewSeparator}(?:${dimensionWords})){0,4}`;
const selectedContrast = new RegExp('^' + listEnd + String.raw`\s+(?:that|which) the selected model (?:demonstrates|has|shows)\s*$`, 'i');
const absentTail = new RegExp('^' + listEnd + String.raw`\s+${metric}(?:\s+for\s+[a-z ,]{1,120})?\s*$`, 'i');

// v12: recognize a missing rating by the shape of the noun phrase, without
// enumerating domain adjectives. At most four modifiers and five dimensions.
const descriptiveLead = new RegExp(String.raw`\black(?:s|ing)?\s+(?:[a-z]{2,24}\s+){1,4}` + reviewedList + '$', 'i');
const purposeTail = new RegExp('^' + listEnd +
  String.raw`\s+ratings?(?:\s+(?:for|(?:needed|required) for|to (?:verify|assess|evaluate|support))\s+[a-z ]{1,120})?\s*$`, 'i');
const outcomeAssertion = /\b(?:verified|proven|successful|confirmed)\b.{0,40}\b(?:outcomes?|success(?:es)?|results?|responses?|performance|delivery)\b|\b(?:positive|negative)\s+(?:user\s+)?feedback\b/i;
function descriptiveAbsence(raw: string, subject: ModelFacts): boolean {
  if (raw.length > 400) return false;
  // An exact model ID may contain digits. Nothing else in this exception may.
  const text = normalize(raw.replace(modelPattern(subject.model, 'gi'), 'candidate'));
  const denial = /\black(?:s|ing)?\b/i.exec(text);
  if (!denial || /[\d=<>%]|n['’]t\b|\b(?:no|not|never|hardly|neither|rarely|scarcely|without|false|untrue|better|worse|lower|higher|weaker|stronger|superior\w*|inferior\w*|rank\w*|outperform\w*|underperform\w*)\b/i.test(text)) return false;
  // Only a task description may follow the metric, never a second predicate.
  return !/\b(?:is|are|was|were|has|have|shows?|proves?|proving|therefore|thus|so|than|despite|although|high|low|poor|strong|weak|score\w*|rated)\b/i.test(text.slice(denial.index));
}

// Preserve the original model/price attribution boundary except at an Oxford
// comma inside a single, explicitly negated list of rating dimensions.
function absenceAwareClauses(text: string) {
  const normalized = normalize(text);
  return clauses(text.replace(/,\s*and\s+/gi, (separator, index: number) =>
    coordinatedAbsentRatingPrefix.test(normalized.slice(0, index + separator.length)) &&
    coordinatedAbsentRatingSuffix.test(normalized.slice(index))
      ? ' and ' : separator));
}
/** A bounded check of explicit matrix facts, not a quality evaluator. It cannot
 * establish task fit from prose and never chooses or scores an answering model.
 * Build once from the exact matrix serialized for these four original judges. */
export function routingJudgmentFactValidator(matrix: RoutingCapabilityMatrix, explicitAbsenceLists = false,
  directRatingAbsence = false, scopedComparisons = false, availableEvidenceOnly = false) {
  const models = new Map<string, ModelFacts>();
  const providerColumn = matrix.columns.indexOf('provider_index');
  const modelColumn = matrix.columns.indexOf('model');
  const priceColumn = matrix.columns.indexOf('prices');
  const ratingColumn = matrix.columns.indexOf('ratings');
  for (const row of matrix.rows) {
    const provider = matrix.providers[Number(row[providerColumn])], model = string(row[modelColumn]);
    if (!provider || !model) continue;
    const price = Array.isArray(row[priceColumn]) ? row[priceColumn] as unknown[] : [];
    const tariffs: Array<readonly [bigint, bigint]> = [];
    const addTariff = (input: unknown, output: unknown) => {
      const i = amount(input), o = amount(output);
      if (i !== null && o !== null) tariffs.push([i, o]);
    };
    addTariff(price[0], price[1]);
    // Only reject a general direction when the opposite holds across every
    // supplied tier combination. Mixed tariffs/tiers do not prove a direction.
    if (Array.isArray(price[8])) for (const tier of price[8])
      if (Array.isArray(tier)) addTariff(tier[1], tier[2]);
    const ratings = new Map<string, number[]>();
    const rating = Array.isArray(row[ratingColumn]) ? row[ratingColumn] as unknown[] : [];
    const vector = Array.isArray(rating[0]) ? rating[0] as unknown[] : [];
    for (const [index, column] of (matrix.ratingColumns ?? []).entries()) {
      const cell = Array.isArray(vector[index]) ? (vector[index] as unknown[])[0] : vector[index];
      if (typeof column[0] !== 'string' || !Number.isInteger(cell) || Number(cell) < 1 || Number(cell) > 10) continue;
      ratings.set(column[0], [...(ratings.get(column[0]) ?? []), Number(cell)]);
    }
    const key = `${provider}:${model}`;
    models.set(key, { key, model, tariffs, ratings });
  }
  const referencePatterns = [...models.values()].map(model => ({model,
    pattern: modelPattern(model.model, 'gi')}));
  const references = (clause: string) => referencePatterns.flatMap(({ model, pattern }) => {
    return [...clause.matchAll(pattern)].map(match => ({ model, index: match.index!, end: match.index! + match[0].length }));
  }).sort((a, b) => a.index - b.index || b.end - a.end);

  const validate = (judgment: unknown): RoutingFactIssue[] => {
    const parsed = object(judgment), selected = object(parsed.selected);
    const selectedFacts = models.get(`${string(selected.provider)}:${string(selected.model)}`);
    if (!selectedFacts) return []; // Eligibility remains enforced by the existing parser.
    const issues: RoutingFactIssue[] = [];
    const alternatives = Array.isArray(parsed.alternatives) ? parsed.alternatives.map(object) : [];
    const otherFacts = alternatives.map(row => models.get(`${string(row.provider)}:${string(row.model)}`)).filter((row): row is ModelFacts => !!row);
    const qualification = object(parsed.quality_qualification);
    const fields: Array<{ text: string; subject: ModelFacts; comparison?: ModelFacts; unmeasured?: boolean }> = [
      ...[parsed.selection_justification, qualification.selected_fit, qualification.evidence_basis,
        qualification.comparative_uncertainty, qualification.cost_after_qualification]
        .filter((value): value is string => typeof value === 'string')
        .map(text => ({ text, subject: selectedFacts })),
      ...alternatives.flatMap(row => {
        const subject = models.get(`${string(row.provider)}:${string(row.model)}`);
        return subject ? [row.why_not_selected, row.qualification_reason]
          .filter((value): value is string => typeof value === 'string')
          .map(text => ({ text, subject, comparison: selectedFacts,
            unmeasured: scopedComparisons && row.quality_qualified === false &&
              /^no measured evidence is supplied for the material conversational dimensions\b/i.test(string(row.qualification_reason)) })) : [];
      }),
    ];

    for (const field of fields) for (const raw of (explicitAbsenceLists ? absenceAwareClauses : clauses)(field.text)) {
      const clause = normalize(raw);
      const refs = references(raw);
      const descriptive = availableEvidenceOnly && field.unmeasured && field.text.length <= 500 &&
        !outcomeAssertion.test(field.text) && descriptiveAbsence(raw, field.subject);
      for (const [dimension, words] of dimensions) {
        for (const found of clause.matchAll(new RegExp(`\\b(?:${words})\\b`, 'gi'))) {
          const start = found.index!, end = start + found[0].length;
          const before = clause.slice(0, start), after = clause.slice(end);
          const numeric = after.match(/^\s*(?:(?:rating|score|proxy)\s*)?(?:(?:is|of|equals|:)\s*)?\(?\s*(\d+(?:\.\d+)?)(?:\s*\/\s*10)?(?=[\s,;)\.]|$)/i);
          const precedingNumeric = before.match(/\b(\d+(?:\.\d+)?)\s*\/\s*10\s+(?:(?:for|in|on)\s+)?$/i);
          if (!beforeMetric.test(before) && !afterMetric.test(after) && !numeric && !precedingNumeric) continue;
          if (field.unmeasured && explicitAbsenceLists && !numeric && !precedingNumeric &&
              conversationDimensions.has(dimension) && !field.subject.ratings.has(dimension) &&
              !/(?:\b(?:not|never|hardly|neither|rarely|scarcely)|n['’]t)\b(?:\s+\w+){0,4}\s+lacks?\b/i.test(before) &&
              !refs.some(ref => ref.model !== field.subject)) {
            if (descriptive && descriptiveLead.test(before) && purposeTail.test(after)) continue;
            if (reviewLast.test(before) && absentTail.test(after) &&
                !/\b(?:is|are|was|has|shows?|and is|therefore|thus|so|proves?|proving|ranks?|ranking|lower|higher|better|worse|weaker|stronger|inferior(?:ity)?|superior(?:ity)?|outperform\w*|underperform\w*)\b/i.test(after)) continue;
            if (reviewFirst.test(before) && selectedContrast.test(after)) {
              const citations = qualification.rating_evidence;
              // For this exception only, a "high" claim must cite the upper
              // third of the 1–10 scale. This never scores or ranks a candidate.
              const claimsHigh = /\bhigh\s+(?:review\s+)?(?:ratings?|scores?|proxies|proxy)\b/i.test(before);
              if (Array.isArray(citations) && conversationRatingRows(matrix).some(row =>
                row.provider === selected.provider && row.model === selected.model &&
                row.ratings.some(cell => cell.dimension === dimension && (!claimsHigh || cell.value >= 8) &&
                  citations.includes(ratingCitation(row.provider,row.model,cell.column,cell.value))))) continue;
            }
          }
          // v10: "lacks direct X ratings evidence" denies a measurement for
          // just this dimension. Never exempt a score or the rest of the clause.
          if (directRatingAbsence && explicitAbsenceLists && !numeric && !precedingNumeric &&
              /\blacks\s+direct\s+$/i.test(before) && !/\b(?:not|never|hardly)\s+lacks\s+direct\s+$/i.test(before) &&
              /^\s+ratings?\s+evidence(?:\s+for\s+(?!\d)|\s*[,)](?!\s*\d)|\s*$)/i.test(after)) continue;
          if (explicitAbsenceLists && absentMetricBeforeDimension.test(before)) {
            if (!numeric && !precedingNumeric && !afterMetric.test(after) &&
                !/^\s*(?:=|:|is\b|was\b|has\b|are\b|scored\b|\d)/i.test(after)) continue;
          } else if ((!explicitAbsenceLists || (!numeric && !precedingNumeric)) &&
              (deniedRating(clause, start, end) || (explicitAbsenceLists &&
               coordinatedAbsentRatingPrefix.test(before) && coordinatedAbsentRatingSuffix.test(after)))) continue;
          const subject = refs.filter(ref => ref.end <= start).at(-1)?.model ?? field.subject;
          const values = subject.ratings.get(dimension) ?? [];
          if (!values.length) issues.push({ code: 'missing_rating', model: subject.key, dimension });
          // In a '10 vs 9 for another model' expression, attribution of each
          // numeral is ambiguous; validate presence without inventing attribution.
          else if (numeric && !/^\s*(?:vs\.?|versus)\b/i.test(after.slice(numeric[0].length)) && !values.includes(Number(numeric[1])))
            issues.push({ code: 'contradicted_rating', model: subject.key, dimension });
          else if (precedingNumeric && !values.includes(Number(precedingNumeric[1])))
            issues.push({ code: 'contradicted_rating', model: subject.key, dimension });
        }
      }

      const costRaw = raw.replace(/\bno\s+(?:cheaper|costlier)(?:\s+(?:or|and)\s+(?:cheaper|costlier))*\s+claims?\s+(?:is|are)\s+made\b/gi, '');
      const costClause = normalize(costRaw);
      const costRefs = references(costRaw);
      const known = costClause.match(/\b(?:(?:tariffs?|prices?|pricing)\s+(?:(?:are|is)\s+)?(?:known|listed|supplied|provided|verified|reviewed)|(?:known|listed|supplied|provided|verified|reviewed)\s+tariffs?|(?:both|all) models are priced)\b/i);
      if (known && !/\b(?:not|no|without|if|might|could|may)\s*(?:(?:inline|actual|verified|reviewed|listed|supplied|documented|current)\s+){0,3}$/i.test(costClause.slice(0, known.index))) {
          const subject = costRefs.filter(ref => ref.end <= known.index!).at(-1)?.model ?? field.subject;
          const asserted = /\bboth models are priced\b/.test(known[0]) && otherFacts.length === 1 ? [selectedFacts, ...otherFacts]
            : /\ball models are priced\b/.test(known[0]) ? [...models.values()] : [subject];
          for (const model of asserted) if (!model.tariffs.length) issues.push({ code: 'missing_tariff', model: model.key });
      }
      const directions = /\b(?:(higher|greater|lower|less)\s+(?:listed\s+|reviewed\s+|unit\s+|per token\s+)?(?:cost|price|pricing|tariff)s?(?:\s+tier)?|(more expensive|less expensive|cheaper|costlier|higher priced|lower priced)|(?:cost|price|pricing|tariff)s?\s+(?:is\s+|are\s+)?(higher|greater|lower|less))\b/gi;
      for (const claim of costClause.matchAll(directions)) {
        const prefix = costClause.slice(0, claim.index);
        if (/\b(?:not|cannot|can't|unable to|no basis to|not known to|not established as)\b[^.;]{0,45}$/i.test(prefix)) continue;
        // Explicit usage-dependent/hypothetical totals are not unit-tariff facts.
        if (/\b(?:if|might|could|may|expected|estimated)\b[^.;]{0,60}$/i.test(prefix) || /\btotal\s*$/i.test(prefix)
          || /\b(?:token volume|output volume|different token counts|cache|cached|caching|write|writes|image|images|audio|video|tools?|batch)\b/i.test(costClause)) continue;
        const before = costRefs.filter(ref => ref.end <= claim.index!);
        const subject = before.at(-1)?.model ?? (/\bselected(?: model| candidate)?\b/i.test(prefix) ? selectedFacts : field.subject);
        const target = costRefs.find(ref => ref.index >= claim.index! + claim[0].length && ref.model.key !== subject.key)?.model
          ?? (subject.key !== selectedFacts.key ? selectedFacts : field.comparison?.key !== subject.key ? field.comparison : undefined)
          ?? (otherFacts.length === 1 && otherFacts[0].key !== subject.key ? otherFacts[0] : undefined);
        // A selected-model paragraph may say 'cheaper options exist'; it does
        // not assert that the selected model itself has the lower unit price.
        if (!field.comparison && !before.length && !/\b(?:selected|its)\b/i.test(prefix)) continue;
        if (!target) continue;
        if (!subject.tariffs.length || !target.tariffs.length) {
          issues.push({ code: 'unknown_tariff_comparison', model: subject.key }); continue;
        }
        const lower = /lower|less|cheaper/.test(claim[0]);
        const contradicted = subject.tariffs.every(own => target.tariffs.every(other =>
          lower ? own[0] >= other[0] && own[1] >= other[1] : own[0] <= other[0] && own[1] <= other[1]));
        if (contradicted) issues.push({ code: 'contradicted_tariff_comparison', model: subject.key });
      }
    }
    return [...new Map(issues.map(issue => [`${issue.code}:${issue.model}:${issue.dimension ?? ''}`, issue])).values()];
  };
  return Object.assign(validate, {
    hasPrice: (provider: string, model: string) => Boolean(models.get(`${provider}:${model}`)?.tariffs.length),
    // This gate tests the evidence for a stated cost tradeoff; it neither
    // selects a model nor treats one numerical grade as global competence.
    // Unknown conversation quality cannot justify a cheaper-model tie-break.
    conversationTradeoffSupported: (judgment: unknown) => {
      const parsed=object(judgment),selected=object(parsed.selected),qualification=object(parsed.quality_qualification);
      const selectedFacts=models.get(`${string(selected.provider)}:${string(selected.model)}`);
      if(!selectedFacts)return false;
      const rationale=[parsed.selection_justification,qualification.selected_fit,qualification.cost_after_qualification].map(string).join("\n");
      const priceAdvantage= /\b(?:cheaper|cheapest|lowest[- ]cost|lower[- ]cost|low[- ]cost|lower (?:price|pricing|tariff)|cost[- ]effective|minimal cost|least expensive|more economical|cost savings|cost efficiency)\b/i;
      const assertsCost=clauses(rationale).some(clause=>priceAdvantage.test(clause)&&
        !/\b(?:not used|not considered|not established|unknown|unverified|cannot|no basis|not a reason|irrespective of cost|does not establish|not evidence|alone|not sufficient)\b/i.test(clause));
      if(!assertsCost)return true;
      const material=["conversational_intelligence","emotional_intelligence","contextual_continuity","instruction_following","creativity_humor"];
      // The judge must identify the shared, actually measured conversational
      // dimension used in its comparison. A high reasoning score or a text
      // capability flag is not a quality measurement for this task.
      const basis=string(qualification.evidence_basis)+" "+string(qualification.selected_fit);
      const named=dimensions.filter(([dimension,words])=>material.includes(dimension)&&new RegExp(`\\b(?:${words})\\b`,"i").test(normalize(basis))).map(([dimension])=>dimension);
      if(!named.length||!named.every(d=>selectedFacts.ratings.has(d)))return false;
      const alternatives=Array.isArray(parsed.alternatives)?parsed.alternatives.map(object):[];
      const qualified=alternatives.filter(row=>row.quality_qualified===true);
      return qualified.length>0&&qualified.every(row=>{
        const other=models.get(`${string(row.provider)}:${string(row.model)}`);
        return Boolean(other&&named.every(d=>other.ratings.has(d)));
      });
    },
  });
}


// Explicit, source-bound conversational evidence for the new durable routing
// contract. This is a projection of the original matrix, not another lookup.
const conversationDimensions = new Set(["conversational_intelligence","emotional_intelligence","contextual_continuity","instruction_following","creativity_humor"]);
export type ConversationRatingReference = {provider:string;model:string;column:number;value:number};
// A citation encodes exactly one cell, including its model, column and value.
// Resolve it by exact match in the bound matrix. Never fill in missing evidence.
export function ratingCitation(provider:string,model:string,column:number,value:number) {
  return `${provider}:${model}@${column}=${value}`;
}
export function conversationRatingRows(matrix:RoutingCapabilityMatrix) {
  const pi=matrix.columns.indexOf("provider_index"),mi=matrix.columns.indexOf("model"),ri=matrix.columns.indexOf("ratings");
  return matrix.rows.flatMap(row=>{
    const provider=matrix.providers[Number(row[pi])],model=string(row[mi]);
    const vector=Array.isArray(row[ri])&&Array.isArray((row[ri] as unknown[])[0])?(row[ri] as unknown[][])[0]:[];
    const ratings=(matrix.ratingColumns??[]).flatMap((column,index)=>{
      const cell=vector[index],value=Array.isArray(cell)?cell[0]:cell;
      return typeof column[0]==="string"&&conversationDimensions.has(column[0])&&Number.isInteger(value)&&Number(value)>=1&&Number(value)<=10
        ? [{column:index,dimension:column[0],value:Number(value),metric:column[1],scope:column[2],confidence:Array.isArray(cell)?cell[1]:column[3]}]:[];
    });
    return provider&&model&&ratings.length?[{provider,model,ratings}]:[];
  });
}
// v17: reject copied schema instructions and exact false blanket absences using the supplied matrix.
// Historical contracts do not call this guard. It makes no quality or price estimate.
export function routingJudgeRationaleDefect(matrix: RoutingCapabilityMatrix, judgment: unknown): string | null {
  const vote=object(judgment), understanding=object(vote.understanding), quality=object(vote.quality_qualification);
  const canonical=(value: unknown)=>string(value).trim().toLowerCase().replace(/\s+/g," ").replace(/[.!?]+$/,"");
  const fields=[
    {field:"primary_objective",value:understanding.primary_objective,examples:["requested outcome"]},
    {field:"context_influence",value:understanding.context_influence,examples:["relevant continuity or none"]},
    {field:"quality_requirements",value:understanding.quality_requirements,examples:["material requirements"]},
    {field:"response_constraints",value:understanding.response_constraints,examples:["binding limits or none"]},
    {field:"required_quality",value:quality.required_quality,examples:["specific task quality requirement"]},
    {field:"selected_fit",value:quality.selected_fit,examples:["why selected meets it","explain task fit only. use only the exact cited measurements. no tariff language","explain the skill needed for this specific task. no dialogue scores exist for any candidate. do not claim ratings, price or savings"]},
    {field:"evidence_basis",value:quality.evidence_basis,examples:["own supplied provenance or uncertain inference"]},
    {field:"selection_justification",value:vote.selection_justification,examples:["explain task fit only. use only the exact cited measurements. no tariff language","explain the skill needed for this specific task. no dialogue scores exist for any candidate. do not claim ratings, price or savings","<how the winner fits this specific task, without tariff or ranking language>"]},
  ];
  for (const field of fields) {
    if (field.examples.includes(canonical(field.value))) return "copied_judge_placeholder:"+field.field;
  }
  const material=Array.isArray(quality.material_dimensions)?quality.material_dimensions.filter(value=>typeof value==="string"):[];
  const comparisons=Array.isArray(vote.alternatives)?vote.alternatives.map(object):[object(vote.comparison)];
  for (const row of comparisons) {
    const absence="no measured evidence is supplied for the material conversational dimensions";
    if (![row.qualification_reason,row.why_not_selected].some(value=>canonical(value)===absence)) continue;
    const supplied=conversationRatingRows(matrix).find(value=>value.provider===row.provider&&value.model===row.model);
    if (supplied?.ratings.some(cell=>!material.length||material.includes(cell.dimension)))
      return "contradicted_missing_conversation_ratings:"+string(row.provider)+":"+string(row.model);
  }
  return null;
}

// Accept a typed basis only when it exactly repeats the references checked
// below. Never stringify arbitrary objects into provenance or infer an event.
export function isRepeatedRatingBasis(q: RecordValue): boolean {
  const basis = q.evidence_basis, refs = q.rating_evidence;
  if (q.evidence_basis_kind !== 'reviewed_rating' || !Array.isArray(basis) || !Array.isArray(refs) ||
      !refs.length || refs.length > 30 || refs.length !== basis.length) return false;
  const keys = ['provider', 'model', 'column', 'value'];
  return basis.every((item, i) => {
    const cell = object(item), ref = object(refs[i]);
    return Object.keys(cell).length === keys.length && Object.keys(ref).length === keys.length &&
      keys.every(key => Object.hasOwn(cell, key) && cell[key] === ref[key]);
  });
}
export function validateConversationQualification(matrix:RoutingCapabilityMatrix,judgment:unknown,eligible:ReadonlySet<string>,routingMode:string,typedEvidence=false):{
  ok:boolean;reason:string;references:ConversationRatingReference[];
} {
  const fail=(reason:string)=>({ok:false,reason,references:[]});
  const parsed=object(judgment),selected=object(parsed.selected),q=object(parsed.quality_qualification);
  const key=(v:RecordValue)=>string(v.provider)+":"+string(v.model);
  const selectedKey=key(selected);
  if(!eligible.has(selectedKey))return fail("selected_ineligible");
  const material=Array.isArray(q.material_dimensions)?q.material_dimensions:[];
  if(!material.length||material.some(d=>typeof d!=="string"||!conversationDimensions.has(d))||new Set(material).size!==material.length)
    return fail("missing_material_conversation_dimensions");
  const alternatives=(Array.isArray(parsed.alternatives)?parsed.alternatives:[]).map(object).filter(a=>eligible.has(key(a))&&key(a)!==selectedKey);
  const allowed=new Set([selectedKey,...alternatives.map(key)]);
  const rows = conversationRatingRows(matrix).filter(r => eligible.has(key(r)) && r.ratings.some(c => material.includes(c.dimension)));
  const refs:ConversationRatingReference[]=[];
  const raw=Array.isArray(q.rating_evidence)?q.rating_evidence:null;
  if(!raw||raw.length>30)return fail("missing_structured_rating_evidence");
  const seen=new Set<string>();
  const cells=new Map<string,RecordValue>();
  if(typedEvidence) for(const {provider,model,ratings} of rows) for(const {column,value} of ratings){
    const ref=ratingCitation(provider,model,column,value);
    if(cells.has(ref))return fail("ambiguous_rating_reference");
    cells.set(ref,{provider,model,column,value});
  }
  for(const entry of raw){
    const e=typeof entry==="string" ? object(cells.get(entry)) : object(entry);
    const k=key(e),row=rows.find(r=>key(r)===k);
    // Resolve an exact dimension name only if it denotes a single column.
    // Match the value afterwards so a score cannot disambiguate a name.
    const matches = row?.ratings.filter(c => c.column === e.column || (typedEvidence && c.dimension === e.column));
    const cell = matches?.length === 1 ? matches[0] : undefined;
    if (!allowed.has(k) || !row || !cell || cell.value !== e.value) return fail("unsupported_or_duplicate_rating_reference");
    if (typedEvidence && Object.hasOwn(e, "dimension") && e.dimension !== cell.dimension)
      return fail("unsupported_or_duplicate_rating_reference");
    const id = k + ":" + cell.column;
    if (seen.has(id)) return fail("unsupported_or_duplicate_rating_reference");
    seen.add(id);
    // Additional genuine context cannot qualify a model or a cost tradeoff.
    // Verify each extra cell, then keep only the task's material references.
    if (!material.includes(cell.dimension)) {
      if (!typedEvidence || typeof entry === "string" || q.cost_after_qualification !== "not_used") return fail("unsupported_or_duplicate_rating_reference");
      continue;
    }
    refs.push({provider:row.provider,model:row.model,column:cell.column,value:cell.value});
  }
  const selectedHasRatings=rows.some(r=>key(r)===selectedKey);
  if(selectedHasRatings&&!refs.some(r=>key(r)===selectedKey))return fail("selected_measured_evidence_omitted");
  if(!selectedHasRatings&&rows.length&&!refs.some(r=>key(r)!==selectedKey))return fail("measured_comparator_omitted");
  if(!selectedHasRatings&&!/unknown|uncertain|unverified|unmeasured|limited evidence/i.test(string(q.comparative_uncertainty)))
    return fail("unmeasured_selected_quality_not_disclosed");

  // Cost decisions are structured, not inferred from persuasive prose.
  const priceWords=/\b(?:costs?|pricing|prices?|tariffs?|cheaper|cheapest|cheapness|costlier|costliest|expensive|economical|cost[- ]effective|resource usage|overhead|affordable)\b/i;
  const prose=[parsed.selection_justification,q.selected_fit,q.evidence_basis,...alternatives.flatMap(a=>[a.why_not_selected,a.qualification_reason])].map(string);
  if(prose.some(v=>priceWords.test(v)))return fail("price_claim_outside_qualified_cost_field");
  if(q.cost_after_qualification==="not_used")return {ok:true,reason:"quality_first_without_cost",references:refs};
  if(q.cost_after_qualification!=="compared"||routingMode!=="best_value")return fail("invalid_cost_qualification_state");
  const qualified=alternatives.filter(a=>a.quality_qualified===true);
  if(!qualified.length)return fail("no_quality_qualified_cost_comparator");
  const complete=(k:string)=>material.every(d=>{
    const row=rows.find(r=>key(r)===k);
    return row?.ratings.some(c=>c.dimension===d&&seen.has(k+":"+c.column));
  });
  if(!complete(selectedKey)||qualified.some(a=>!complete(key(a))))return fail("unmeasured_material_cost_tradeoff");
  const pci=matrix.columns.indexOf("prices"),pi=matrix.columns.indexOf("provider_index"),mi=matrix.columns.indexOf("model");
  const tariffs=(k:string)=>{
    const row=matrix.rows.find(r=>matrix.providers[Number(r[pi])]+":"+String(r[mi])===k);
    const p=row?.[pci];if(!Array.isArray(p))return [];
    const pair=(i:unknown,o:unknown)=>{const a=amount(i),b=amount(o);return a!==null&&b!==null?[[a,b] as const]:[];};
    return [...pair(p[0],p[1]),...(Array.isArray(p[8])?p[8].flatMap(t=>Array.isArray(t)?pair(t[1],t[2]):[]):[])];
  };
  const own=tariffs(selectedKey);
  if(!own.length||qualified.some(a=>{const other=tariffs(key(a));return !other.length||!own.every(x=>other.every(y=>x[0]<=y[0]&&x[1]<=y[1]));}))
    return fail("unsupported_tariff_comparison");
  return {ok:true,reason:"measured_quality_before_cost",references:refs};
}
