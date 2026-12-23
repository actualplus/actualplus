export function acquireLock(staleMs?: number): boolean;
export function releaseLock(): void;
export function acquireDaemonLock(): boolean;
export function releaseDaemonLock(): void;
export function daemonLockExists(): boolean;
export const LOCK_FILE: string;
export const DAEMON_LOCK_FILE: string;
