/**
 * Rule-based PolicyEngine evaluating allow / deny / require_approval before
 * sensitive tool calls or agent spawns.
 */

export type PolicyAction = "allow" | "deny" | "require_approval";

export interface PolicyEvaluationInput {
  profileId: string;
  toolName: string;
  adapterKind?: string;
  args: Record<string, unknown>;
}

export interface PolicyRule {
  id: string;
  profileId?: string;
  toolName?: string | RegExp;
  adapterKind?: string;
  predicate?: (args: Record<string, unknown>) => boolean;
  action: PolicyAction;
  reason: string;
}

export interface PolicyDecision {
  action: PolicyAction;
  ruleId?: string;
  reason: string;
}

export class PolicyEngine {
  private readonly rules: PolicyRule[] = [];

  constructor(initialRules: PolicyRule[] = []) {
    this.rules.push(...initialRules);
  }

  addRule(rule: PolicyRule): void {
    this.rules.push(rule);
  }

  evaluate(input: PolicyEvaluationInput): PolicyDecision {
    for (const rule of this.rules) {
      if (rule.profileId && rule.profileId !== "*" && rule.profileId !== input.profileId) {
        continue;
      }
      if (rule.adapterKind && rule.adapterKind !== input.adapterKind) {
        continue;
      }
      if (rule.toolName !== undefined) {
        if (typeof rule.toolName === "string") {
          if (rule.toolName !== "*" && rule.toolName !== input.toolName) continue;
        } else if (!rule.toolName.test(input.toolName)) {
          continue;
        }
      }
      if (rule.predicate && !rule.predicate(input.args)) {
        continue;
      }
      return { action: rule.action, ruleId: rule.id, reason: rule.reason };
    }
    return { action: "allow", reason: "no matching restrictive policy rule" };
  }
}
