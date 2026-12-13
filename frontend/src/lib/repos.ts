export const TRADESOCIO_REPOS = [
  "AppMonitor", "BrunoAPI", "BrunoAdminAPI", "BrunoEngineShared",
  "CommonLibraryLinux", "CommonLibraryWindows", "E2ETesting",
  "EH-API", "EH-AdminPanel", "ExecutionHub", "FeedHealthMonitor",
  "MT4API", "MT5Feeder", "MT5Gateway", "ORMSV2", "ORMSV2-Admin",
  "OZFeeder", "OZGateway", "PXMFeeder", "GDSFeeder", "RedisFeeder", "VirtualDealer",
  "GlobalRHMService", "ObservabilityTicketBot", "StressRunner", "VirtualAssistant",
];

export function repoFromLabels(labels: string[]): string | null {
  const tag = labels.find((l) => l.startsWith("repo:"));
  return tag ? tag.slice(5) : labels.includes("all-repos") ? "all repos" : null;
}

export function repoToLabel(repo: string): string {
  return repo === "all" ? "all-repos" : `repo:${repo}`;
}
