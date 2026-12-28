import type { LlmProvider } from "../providers/types";

// Reviewed Artificial Analysis Intelligence Index v5.1.1, 2026-12-28.
// https://artificialanalysis.ai/methodology/intelligence-benchmarking
// https://artificialanalysis.ai/models/comparisons/gpt-6-3-astra-vs-claude-opus-5-6
// https://artificialanalysis.ai/models/comparisons/claude-sonnet-5-6-vs-gpt-6-2-sol
// https://artificialanalysis.ai/models/comparisons/grok-4-7-vs-gpt-6-2-sol
// https://artificialanalysis.ai/models/comparisons/claude-fable-5-2-vs-gpt-6-2-sol
// https://artificialanalysis.ai/models/comparisons/gemini-4-neon-vs-gpt-6-2-sol
// Exact provider IDs only. No aliases, redirected models or persistent jobs.
export const levels = ["low","medium","high","xhigh","max"] as const;
export type AnswerEffort = typeof levels[number];
type Row = [number,number,number,number,number,number,number,number];
const results: Record<string, Partial<Record<AnswerEffort,Row>>> = {
  "anthropic:claude-opus-5-6": {
    low: [59,64,66,79.4,64.6,54.3,1.44,4.5],
    medium: [59,66,68,82.1,66.2,52.9,1.62,4.9],
    high: [61,68,69,83.7,67.7,53.2,2.2,6.4],
    xhigh: [62,69,70,85.7,68.7,53.2,3.48,9.8],
    max: [65,70,74,91.8,73.7,50.9,11.54,27.5],
  },
  "openai:gpt-6.3-astra": {
    low: [39,48,48,61,48.5,23.3,0.41,1.2],
    medium: [54,56,58,71.3,60.6,44.8,1.2,3],
    high: [58,61,63,77.7,64.1,45,2.39,5],
    xhigh: [59,62,64,80,66.7,44.6,3.38,7.8],
    max: [61,63,65,82.4,66.2,48.4,8.71,16],
  },
  "anthropic:claude-sonnet-5-6": {
    low: [46,58,60,73.6,46,44.6,0.56,2.6],
    medium: [49,59,61,74.1,52,48.2,0.74,3.4],
    high: [54,63,65,79,57.1,52.4,1.42,6],
    xhigh: [57,65,66,80,61.6,51.1,2.84,10.5],
    max: [59,67,68,83.4,62.6,48.9,7.96,21.9],
  },
  "openai:gpt-6.2-sol": {
    low: [36,42,46,52.8,37.9,31.4,0.22,1.8],
    medium: [48,52,55,64.7,53.5,41.4,0.47,3.7],
    high: [51,56,57,67.4,58.1,40.2,0.65,5.2],
    xhigh: [52,56,58,68.6,55.1,42.8,0.73,5.9],
    max: [54,58,59,68.9,60.1,44.4,1.14,9.4],
  },
  "grok:grok-4.7": {
    low: [28,45,48,50.2,16.2,21.8,4.38,12.8],
    high: [34,51,55,65.1,25.8,27.5,13.13,27.3],
    xhigh: [34,53,58,68.7,25.3,28.9,16.07,32.4],
  },
  "anthropic:claude-fable-5-2": {
    low: [51,59,61,64.3,54.5,38.4,3.74,7.1],
    medium: [54,60,61,63.4,55.6,41.3,4.57,8.7],
    high: [58,63,64,68.6,60.1,49.1,11,18.9],
    xhigh: [59,64,65,71.1,62.1,47.6,18.22,30.9],
    max: [62,65,71,81.3,62.1,48.8,32.67,51.3],
  },
  "google:gemini-4-neon": {
    low: [39,54,54,70.4,32.8,26.9,1.02,3.6],
    medium: [51,60,61,78.4,55.1,36.9,3.58,7.9],
    high: [57,64,66,87.3,63.6,43.3,4.36,14.2],
    xhigh: [59,66,68,89.3,65.2,44.4,10.81,22.1],
  },
};

export function effortEvidence(profiles: readonly {provider:string;model:string}[], redirects:ReadonlyMap<string,unknown>) {
  const byModel: typeof results = {};
  for (const {provider,model} of profiles) {
    const key = provider+":"+model;
    if (!redirects.has(key) && Object.hasOwn(results,key)) byModel[key] = results[key];
  }
  if (!Object.keys(byModel).length) return {};
  return {artificialAnalysis: {
    source: "Artificial Analysis v5.1.1 2026-12-28",
    columns: ["index","financeAccounting","strategyOps","automationPct","terminalPct","frontierCodePct","benchmarkUSD","benchmarkMinutes"],
    byModel,
  }};
}

// A setting must have been offered to this judge AND be supported locally.
export function checkEffort(offer:ReturnType<typeof effortEvidence>["artificialAnalysis"], key:string,
    value:unknown): AnswerEffort | false | undefined {
  const options = offer?.byModel[key];
  if (!options) return value === "default" || value === undefined ? undefined : false;
  return levels.find(level => level === value && options[level] && results[key]?.[level]) ?? false;
}

// Bind to a single request. Never mutate shared providers or propagate a
// choice into a different model, control-plane call or later reroute.
export function withEffort(provider:LlmProvider, modelId:string, effort:AnswerEffort): LlmProvider {
  const apply = <T extends {modelId?:string; routingJudge?:boolean}>(p:T) =>
    p.modelId === modelId && !p.routingJudge ? {...p, answerEffort:effort} : p;
  const bound:LlmProvider = {
    name:provider.name, listModels:()=>provider.listModels(),
    generate:p=>provider.generate(apply(p)),
  };
  if (provider.generateStream) bound.generateStream=(p,h)=>provider.generateStream!(apply(p),h);
  if (provider.generateToolTurn) bound.generateToolTurn=p=>provider.generateToolTurn!(apply(p));
  return bound;
}

export function wireEffort(provider:string, model:string, params:{answerEffort?:AnswerEffort;routingJudge?:boolean}) {
  const effort=params.answerEffort;
  if (!params.routingJudge && effort && results[provider+":"+model]?.[effort]) return effort;
  return undefined;
}
