/**
 * One stage an agent reached, and what that stage cost.
 *
 * Snake case because the route serves `mael_domain.agent_cost.Stage` whole —
 * the same report `mael agent cost` prints. Renaming the fields on the way
 * through would give the page and the terminal two vocabularies for one
 * reading.
 */
export interface Stage {
  name: string;
  at: string;
  /** Whether the name is one the flow declares; a typo shows rather than hides. */
  recognised: boolean;
  total_tokens: number;
  /** Own + subagent tokens this stage alone consumed. */
  delta_tokens: number;
  own_delta: number;
  subagent_delta: number;
  cost_delta: number;
}

/** One agent's spend, and the stages it passed through. */
export interface AgentCost {
  agent_id: string;
  own_tokens: number;
  subagent_tokens: number;
  total_tokens: number;
  cost_usd: number;
  cost_is_parent_only: boolean;
  /** In the order the stages were reached. Empty for most agents. */
  stages: Stage[];
}
