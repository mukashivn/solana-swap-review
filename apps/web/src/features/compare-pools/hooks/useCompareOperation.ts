import { useCallback, useEffect, useRef, useState } from 'react';
import {
  comparePairPools,
  type PairComparisonRequest,
  type PairComparisonResult,
} from '../../../lib/api/client';
import { ApiError } from '../../../lib/api/errors';

export type CompareOperationState =
  | { status: 'idle' }
  | { status: 'loading'; submissionId: number; input: PairComparisonRequest }
  | { status: 'success'; submissionId: number; input: PairComparisonRequest; result: PairComparisonResult }
  | { status: 'error'; submissionId: number; input: PairComparisonRequest; error: ApiError; retryAfterUntil?: number };

type CompareTransport = (body: PairComparisonRequest, signal: AbortSignal) => Promise<PairComparisonResult>;

function computeCooldownUntil(error: ApiError, nowMs: number): number | undefined {
  if (
    (error.code === 'RATE_LIMITED' || error.code === 'UPSTREAM_THROTTLED') &&
    typeof error.retryAfterSeconds === 'number' &&
    error.retryAfterSeconds > 0
  ) {
    return nowMs + error.retryAfterSeconds * 1000;
  }
  return undefined;
}

export function useCompareOperation(transport: CompareTransport = comparePairPools) {
  const [state, setState] = useState<CompareOperationState>({ status: 'idle' });
  const [promptResubmit, setPromptResubmit] = useState(false);
  const submissionIdRef = useRef(0);
  const controllerRef = useRef<AbortController | undefined>(undefined);
  const lastInputRef = useRef<PairComparisonRequest | undefined>(undefined);
  const cooldownUntilRef = useRef<number | undefined>(undefined);

  const abortCurrent = useCallback(() => {
    controllerRef.current?.abort();
    controllerRef.current = undefined;
  }, []);

  const invalidateOnInputChange = useCallback(() => {
    abortCurrent();
    submissionIdRef.current += 1;
    cooldownUntilRef.current = undefined;
    setPromptResubmit(lastInputRef.current !== undefined);
    setState({ status: 'idle' });
  }, [abortCurrent]);

  const submit = useCallback((input: PairComparisonRequest) => {
    abortCurrent();
    const submissionId = ++submissionIdRef.current;
    const controller = new AbortController();
    controllerRef.current = controller;
    lastInputRef.current = input;
    cooldownUntilRef.current = undefined;
    setPromptResubmit(false);
    setState({ status: 'loading', submissionId, input });

    void transport(input, controller.signal).then(
      (result) => {
        if (controller.signal.aborted || submissionIdRef.current !== submissionId) return;
        controllerRef.current = undefined;
        setState({ status: 'success', submissionId, input, result });
      },
      (error) => {
        if (controller.signal.aborted || submissionIdRef.current !== submissionId) return;
        controllerRef.current = undefined;
        const apiError = error instanceof ApiError
          ? error
          : new ApiError('NETWORK_ERROR', 'Could not reach the service. Please try again.');
        const retryAfterUntil = computeCooldownUntil(apiError, Date.now());
        cooldownUntilRef.current = retryAfterUntil;
        setState({ status: 'error', submissionId, input, error: apiError, ...(retryAfterUntil ? { retryAfterUntil } : {}) });
      },
    );
  }, [abortCurrent, transport]);

  const retry = useCallback(() => {
    if (!lastInputRef.current) return;
    if (cooldownUntilRef.current !== undefined && Date.now() < cooldownUntilRef.current) return;
    submit(lastInputRef.current);
  }, [submit]);

  useEffect(() => abortCurrent, [abortCurrent]);

  return { state, promptResubmit, submit, retry, invalidateOnInputChange };
}
