/** The outcome of {@link DecisionService.judge}. */
export interface DecisionResult {
  /** The model the provider reports having run (often a dated snapshot of the one asked for). */
  model: string;
  /** Question id to the model's probability (0–1) that the answer is yes. */
  probabilities: Record<string, number>;
  /** Cost in USD: the team's own prices when both are set, else the provider's; null when neither. */
  costUsd: number | null;
  /** The `gateway_requests` row this call wrote. */
  gatewayRequestId: string;
  /** The model's public name in the team's registry, for the caller's `decision` span. */
  publicName: string;
  /** The provider of the connection that served the call. */
  provider: string;
  /** Input tokens the provider reported. */
  inputTokens: number;
  /** Output tokens the provider reported. */
  outputTokens: number;
}
