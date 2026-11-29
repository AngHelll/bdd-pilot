/** Shared TRX logger arguments for `dotnet test` (run and debug). */
export function appendTrxLoggerArgs(
  args: string[],
  trxFileName: string,
  resultsDir = "TestResults",
): void {
  args.push("--nologo", "--logger", `trx;LogFileName=${trxFileName}`, "--results-directory", resultsDir);
}

export function createRunTrxFileName(executionId: string): string {
  return `bdd-pilot-${executionId}.trx`;
}

export function createDebugTrxFileName(executionId: string): string {
  return `bdd-pilot-debug-${executionId}.trx`;
}

export function resolveTrxPath(projectDir: string, resultsDir: string, trxFileName: string): string {
  const dir = resultsDir.startsWith("/") || /^[A-Za-z]:/.test(resultsDir)
    ? resultsDir
    : `${projectDir.replace(/\\/g, "/")}/${resultsDir}`.replace(/\/+/g, "/");
  return `${dir}/${trxFileName}`;
}
