import Anthropic from "@anthropic-ai/sdk";

// Problems with the AI service itself (no credit, bad key, rate limit, overload, outage, network,
// retired model) are not the email's fault: they must not use up the email's retries, and reading
// stops until the service is back. Anything else (a broken document, an odd answer) is the email's.
export class AiServiceError extends Error {}

export function isAiServiceError(e: unknown): boolean {
  if (e instanceof AiServiceError) return true;
  if (e instanceof Anthropic.APIConnectionError) return true; // includes timeouts
  if (e instanceof Anthropic.APIError) {
    const s = e.status ?? 0;
    if ([401, 403, 404, 408, 409, 429].includes(s) || s >= 500) return true;
    return s === 400 && /credit balance|billing|purchase credits/i.test(e.message);
  }
  const msg = e instanceof Error ? e.message : String(e);
  return /credit balance is too low|invalid x-api-key|authentication_error|permission_error|overloaded_error|rate_limit_error|"api_error"|not_found_error|Connection error|Request timed out/i.test(msg);
}
