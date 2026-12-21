const m = new Map<string, string>();
export default { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, removeItem: (k: string) => { m.delete(k); } };
export const registerOutputAudioContext = () => {}; export const unregisterOutputAudioContext = () => {};
export const applyOutputDevice = () => {}; export const unregisterOutputDeviceTarget = () => {};
export const t = (s: string) => s;
