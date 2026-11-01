// Tokens used per model since the process started (for cost checks and the model comparison).
export const usage: Record<string, { calls: number; input: number; output: number }> = {};

export function recordUsage(model: string, u: { input_tokens?: number | null; output_tokens?: number | null; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null }) {
  const r = (usage[model] ??= { calls: 0, input: 0, output: 0 });
  r.calls++;
  r.input += (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
  r.output += u.output_tokens ?? 0;
}

// USD per million tokens (platform.claude.com/docs/en/about-claude/pricing, checked 1 Nov 2026).
const PRICE: Record<string, { input: number; output: number }> = {
  "claude-sonnet-5-5": { input: 2, output: 10 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5 },
};

export function costUsd(model: string, u = usage[model]): number | null {
  const p = PRICE[model.split(" ")[0]];
  if (!p || !u) return null;
  return (u.input * p.input + u.output * p.output) / 1e6;
}
