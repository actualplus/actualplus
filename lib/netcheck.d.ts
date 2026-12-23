export interface ProbeTarget {
  name: string;
  host: string;
  port: number;
  tls?: boolean;
  ca?: Buffer;
}

export interface ProbeResult {
  name: string;
  ok: boolean;
  ms: number;
  error?: string;
}

export interface ConnectivityVerdict {
  internet: boolean;
  actualServer: boolean;
  probes: ProbeResult[];
}

export function probeConnectivity(opts?: {
  timeoutMs?: number;
  internetTargets?: ProbeTarget[];
  actualTarget?: ProbeTarget | null;
}): Promise<ConnectivityVerdict>;
export function formatProbes(probes: ProbeResult[]): string;
export const PROBE_TIMEOUT_MS: number;
export const INTERNET_TARGETS: readonly ProbeTarget[];
export function _probe(target: ProbeTarget, timeoutMs: number): Promise<ProbeResult>;
export function _actualTargetFromConfig(): ProbeTarget | null;
