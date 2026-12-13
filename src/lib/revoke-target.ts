const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

export function isRevokeTargetMismatch(target: string, connected: string | null | undefined): boolean {
  if (!connected || !ADDRESS.test(target) || !ADDRESS.test(connected)) return false;
  return target.toLowerCase() !== connected.toLowerCase();
}