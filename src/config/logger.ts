import pino from "pino";

export const createLogger = (level: string) => pino({ level });

export function errorInfo(error: unknown) {
  if (!(error instanceof Error)) return { name: "UnknownError" };
  const code =
    "code" in error &&
    typeof error.code === "string" &&
    /^[A-Z][A-Z0-9_]{0,39}$/.test(error.code)
      ? error.code
      : undefined;
  return { name: error.name, code };
}
