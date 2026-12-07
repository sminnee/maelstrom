import { errorCode, type ErrorCode } from './types';

/**
 * One failed request, whatever failed it. `status` is 0 when no reply came:
 * the code is then `transport` (fetch threw) or `timeout`.
 */
export class ApiError extends Error {
  readonly status: number;
  readonly code: ErrorCode;
  /**
   * What the refusal said beyond its code and message. A create whose launch
   * failed names the task it wrote here, so the caller can tell that from
   * "nothing was written" and not retry the write.
   */
  readonly detail: Record<string, unknown>;
  constructor(
    status: number,
    code: ErrorCode,
    message: string,
    detail: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
}

/**
 * How long a call that opens a worktree may take. The host provisions one
 * before it starts an agent, and inference calls the task metadata generator, so the
 * three calls that can do either wait far longer than a read.
 */
export const SLOW_CALL_TIMEOUT_MS = 120_000;

export interface RequestOptions {
  /** Overrides the client's default for one call. */
  timeoutMs?: number;
  /**
   * The caller's abort, such as TanStack's when a query is cancelled. It
   * aborts the fetch, so a request nobody waits for frees its connection.
   */
  signal?: AbortSignal;
}

export interface ApiClient {
  get<T>(path: string, opts?: RequestOptions): Promise<T>;
  /** A GET whose success is bytes, not JSON: a file. A refusal is JSON as ever. */
  getBlob(path: string, opts?: RequestOptions): Promise<Blob>;
  post<T>(path: string, body?: unknown, opts?: RequestOptions): Promise<T>;
  /** A POST whose success is bytes, not JSON: synthesized speech. A refusal is JSON as ever. */
  postBlob(path: string, body?: unknown, opts?: RequestOptions): Promise<Blob>;
  patch<T>(path: string, body?: unknown, opts?: RequestOptions): Promise<T>;
  put<T>(path: string, body?: unknown, opts?: RequestOptions): Promise<T>;
  delete<T>(path: string, opts?: RequestOptions): Promise<T>;
}

export interface ApiClientOptions {
  /** Prefixed to every path. Empty means same-origin, which the dev proxy serves. */
  baseUrl?: string;
  fetch?: typeof fetch;
  defaultTimeoutMs?: number;
}

/**
 * The orchestrator server's JSON API over `fetch`. Every failure is an
 * `ApiError`: the server's `{error: {code, message}}` when it answered,
 * `invalid` when it answered something that is not JSON, `transport` when
 * fetch threw, `timeout` when the deadline passed first.
 */
export function createApiClient(opts: ApiClientOptions = {}): ApiClient {
  const baseUrl = opts.baseUrl ?? '';
  const fetchImpl = opts.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const defaultTimeoutMs = opts.defaultTimeoutMs ?? 15_000;

  async function request<T>(
    method: string,
    path: string,
    body: unknown,
    options: RequestOptions,
    asBlob = false,
  ): Promise<T> {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort(new Error('Timed out'));
    }, options.timeoutMs ?? defaultTimeoutMs);
    const callerSignal = options.signal;
    const onCallerAbort = () => controller.abort(callerSignal?.reason);
    if (callerSignal?.aborted) onCallerAbort();
    else callerSignal?.addEventListener('abort', onCallerAbort);
    const init: RequestInit = { method, signal: controller.signal };
    if (body instanceof FormData) {
      // Multipart, for the one route that carries bytes. No Content-Type: the
      // browser sets it, boundary and all, and a header set here would name a
      // boundary the body does not use.
      init.body = body;
    } else if (body !== undefined) {
      init.body = JSON.stringify(body);
      init.headers = { 'Content-Type': 'application/json' };
    }
    let response: Response;
    let text: string;
    try {
      response = await fetchImpl(baseUrl + path, init);
      // The deadline covers the body too: a server that sends headers and
      // then stalls must not hold the query open forever.
      if (asBlob && response.ok) return (await response.blob()) as T;
      text = await response.text();
    } catch (err) {
      // TanStack ignores the rejection of a fetch it cancelled, so the
      // caller's own reason goes back unwrapped.
      if (callerSignal?.aborted) throw callerSignal.reason;
      if (timedOut) throw new ApiError(0, 'timeout', `${method} ${path} timed out`);
      throw new ApiError(0, 'transport', err instanceof Error ? err.message : String(err));
    } finally {
      clearTimeout(timer);
      callerSignal?.removeEventListener('abort', onCallerAbort);
    }
    let parsed: unknown = undefined;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new ApiError(response.status, 'invalid', `${method} ${path}: not JSON`);
      }
    }
    if (!response.ok) {
      const error = (parsed as { error?: Record<string, unknown> } | undefined)?.error;
      const { code, message, ...detail } = error ?? {};
      throw new ApiError(
        response.status,
        errorCode(code),
        typeof message === 'string' ? message : `${method} ${path}: ${response.status}`,
        detail,
      );
    }
    return parsed as T;
  }

  return {
    get: (path, opts = {}) => request('GET', path, undefined, opts),
    getBlob: (path, opts = {}) => request<Blob>('GET', path, undefined, opts, true),
    post: (path, body = {}, opts = {}) => request('POST', path, body, opts),
    postBlob: (path, body = {}, opts = {}) => request<Blob>('POST', path, body, opts, true),
    patch: (path, body = {}, opts = {}) => request('PATCH', path, body, opts),
    put: (path, body = {}, opts = {}) => request('PUT', path, body, opts),
    delete: (path, opts = {}) => request('DELETE', path, undefined, opts),
  };
}

/**
 * What a button says after a failed request. A route this server does not
 * serve says so; anything else says it failed, and the message is the title.
 */
export function describeError(err: unknown): string {
  return err instanceof ApiError && err.code === 'not_implemented'
    ? 'Not implemented yet'
    : 'Failed';
}
