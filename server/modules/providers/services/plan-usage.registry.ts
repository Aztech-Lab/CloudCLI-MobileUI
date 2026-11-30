import { claudePlanUsage } from '@/modules/providers/list/claude/claude-runtime.provider.js';
import { codexPlanUsage } from '@/modules/providers/list/codex/codex-app-server.runtime.js';
import type { PlanUsageService, PlanUsageSubscriber } from '@/modules/providers/services/plan-usage.service.js';
import type { PlanUsageProvider } from '@/shared/types.js';

/**
 * [local] The plan-usage service of each provider that has one, for the chat
 * gateway's `plan-usage.subscribe` (docs/fork/PLAN_USAGE.md). Cursor and
 * OpenCode report no plan usage, so they have no entry.
 */
const services: Record<PlanUsageProvider, PlanUsageService> = {
  claude: claudePlanUsage,
  codex: codexPlanUsage,
};

export const planUsageRegistry = {
  /** The service for the provider a client named (external input), or undefined when it has none. */
  serviceFor(provider: unknown): PlanUsageService | undefined {
    return typeof provider === 'string' && Object.hasOwn(services, provider) ? services[provider as PlanUsageProvider] : undefined;
  },

  /** A closed socket stops watching every provider. */
  unsubscribeAll(subscriber: PlanUsageSubscriber): void {
    Object.values(services).forEach((service) => service.unsubscribe(subscriber));
  },
};
