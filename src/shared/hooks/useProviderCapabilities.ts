import { useEffect, useMemo, useState } from 'react';

import { api } from '@/shared/api';
import type { LLMProvider } from '@/shared/types';

/**
 * The backend-owned answer to "what can this provider actually do", one row
 * per provider. The matrix itself lives in `provider-capabilities.service.ts`.
 */
export type ProviderCapabilities = {
  provider: LLMProvider;
  permissionModes: string[];
  defaultPermissionMode: string;
  supportsImages: boolean;
  supportsFiles: boolean;
  supportsAbort: boolean;
  supportsPermissionRequests: boolean;
  supportsTokenUsage: boolean;
  supportsEffort?: boolean;
  supportsMessageEditing?: boolean;
  supportsSessionForking?: boolean;
  supportsSideQuestions?: boolean;
  supportsSteering?: boolean;
  // [local] Whether a steered message can be withdrawn before the agent reads it.
  supportsSteerWithdrawal?: boolean;
  // [local] Whether "Send now" stops the current step and starts a new turn (Codex).
  sendNowInterruptsTurn?: boolean;
  // [local] Whether a running tool call can be moved to the background.
  supportsMoveToBackground?: boolean;
  // [local] Whether a send can join the session's held process, keeping its background work running.
  supportsBackgroundAdoption?: boolean;
  supportsContextClearing?: boolean;
  // [local] Whether the chat shows that the thread is open in another program (Codex app-server).
  showsThreadHeldElsewhere?: boolean;
};

export type ProviderCapabilityMatrix = Partial<Record<LLMProvider, ProviderCapabilities>>;

type ProviderCapabilitiesApiResponse = {
  success?: boolean;
  data?: {
    providers?: ProviderCapabilities[];
  };
};

/**
 * This module is the one owner of the matrix: it is static for the life of the
 * server process, and the chat composer and every sidebar row ask for it, so
 * it is read once per page and every caller shares that one request.
 */
let cachedMatrix: ProviderCapabilityMatrix | null = null;
let inFlightRequest: Promise<ProviderCapabilityMatrix | null> | null = null;

async function requestMatrix(): Promise<ProviderCapabilityMatrix | null> {
  try {
    const response = await api.providers.capabilities();
    const body = (await response.json()) as ProviderCapabilitiesApiResponse;
    if (!body.success || !Array.isArray(body.data?.providers)) {
      throw new Error('Invalid provider capabilities response');
    }
    cachedMatrix = Object.fromEntries(body.data.providers.map((row) => [row.provider, row]));
    return cachedMatrix;
  } catch (error) {
    console.error('Error loading provider capabilities:', error);
    // Not cached: a transient failure must not disable affordances for the
    // rest of the session. Callers keep their fallbacks until the next mount.
    return null;
  } finally {
    inFlightRequest = null;
  }
}

function loadProviderCapabilities(): Promise<ProviderCapabilityMatrix | null> {
  inFlightRequest ??= requestMatrix();
  return inFlightRequest;
}

/**
 * The capability matrix keyed by provider. Null until it has loaded (or when
 * the request failed), so callers render their static fallbacks meanwhile and
 * never offer an affordance that is then withdrawn.
 */
export function useProviderCapabilities(): ProviderCapabilityMatrix | null {
  const [matrix, setMatrix] = useState<ProviderCapabilityMatrix | null>(() => cachedMatrix);

  useEffect(() => {
    if (matrix) return undefined;
    let cancelled = false;
    void loadProviderCapabilities().then((loaded) => {
      if (!cancelled && loaded) setMatrix(loaded);
    });
    return () => {
      cancelled = true;
    };
  }, [matrix]);

  return matrix;
}

const NO_PROVIDERS: ReadonlySet<LLMProvider> = new Set();

/** Reports which providers can branch a session's transcript; empty until the matrix loads. */
export function useSessionForkingProviders(): ReadonlySet<LLMProvider> {
  const matrix = useProviderCapabilities();
  return useMemo(() => (
    matrix
      ? new Set(Object.values(matrix).flatMap((row) => (row?.supportsSessionForking ? [row.provider] : [])))
      : NO_PROVIDERS
  ), [matrix]);
}
