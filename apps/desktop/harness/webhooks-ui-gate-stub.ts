/* eslint-disable -- harness only: the explicit-picture gate always allows (the real one loads a model). */
export function useIdentityImageGate() { return async () => true; }
export async function assertIdentityImageAllowed() { return true; }
