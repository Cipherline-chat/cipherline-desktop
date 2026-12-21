/* eslint-disable -- harness stubs, not shipped. Like dialogs-wave3-stubs, plus the account's age from ?age= (adult|minor|unknown). */
export { AuthProvider, useSubscription, secureLocalStore, default } from './dialogs-wave3-stubs';
const age = new URLSearchParams(location.search).get('age') ?? 'adult';
const auth = {
    token: 't', userId: 'me', deviceId: 'dev-1',
    user: { user_id: 'me', username: 'Dawson', email: 'dawson@example.com', avatar_url: null, age_status: age },
    updateTokens: () => {},
};
export const useAuth = () => auth;
export const useToast = () => ({ push: (t: { message?: string }) => {
    ((window as any).__toasts ||= []).push(t);
    const el = document.createElement('div');
    el.setAttribute('data-testid', 'harness-toast');
    el.textContent = String(t?.message ?? '');
    el.style.cssText = 'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);max-width:min(520px,90vw);padding:10px 14px;border-radius:10px;background:var(--cl-raise,#1b2236);color:var(--cl-text);font:600 13px Nunito,sans-serif;box-shadow:0 8px 30px rgb(0 0 0/.4);z-index:9999';
    document.body.appendChild(el);
} });
