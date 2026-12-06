const RETRYABLE_PRISMA_CODES = new Set(["P1001", "P1002", "P1008", "P1017", "P2024"]);

const RETRYABLE_MESSAGE_SNIPPETS = [
  "timed out fetching a new connection from the connection pool",
  "can't reach database server",
  "server has closed the connection",
  "connection terminated unexpectedly",
  "connection reset",
  "econnreset",
  "etimedout",
];

export const isRetryablePrismaReadError = (error: unknown): boolean => {
  if (!error || typeof error !== "object") return false;
  const code = "code" in error && typeof (error as { code?: unknown }).code === "string"
    ? (error as { code: string }).code
    : null;
  if (code && RETRYABLE_PRISMA_CODES.has(code)) {
    return true;
  }

  const message =
    "message" in error && typeof (error as { message?: unknown }).message === "string"
      ? (error as { message: string }).message.toLowerCase()
      : String(error).toLowerCase();

  return RETRYABLE_MESSAGE_SNIPPETS.some((snippet) => message.includes(snippet));
};

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export const withPrismaReadRetry = async <T>(
  label: string,
  operation: () => Promise<T>,
  options?: { attempts?: number; baseDelayMs?: number },
): Promise<T> => {
  const attempts = Math.max(1, Math.min(options?.attempts ?? 3, 5));
  const baseDelayMs = Math.max(100, Math.min(options?.baseDelayMs ?? 1_200, 5_000));

  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      lastError = error;
      if (attempt >= attempts || !isRetryablePrismaReadError(error)) {
        throw error;
      }
      console.warn(
        `[prisma-read-retry] ${label} failed on cold-start/transient error (attempt ${attempt}/${attempts}); retrying...`,
      );
      await sleep(baseDelayMs * attempt);
    }
  }

  throw lastError;
};
