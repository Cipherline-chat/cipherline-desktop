/** Whether the server has said apps are not open to this account, for code that must not load the apps API (usable.ts writes it). */
let closed = false;
export const setAppsClosedFlag = (v: boolean): void => { closed = v; };
export const appsClosedNow = (): boolean => closed;
