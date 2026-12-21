/* eslint-disable -- harness only: AuthContext stand-in (a signed-in member). */
const auth = { token: 'jwt', userId: '00000000-0000-4000-8000-000000000007', deviceId: '00000000-0000-4000-8000-000000000008', user: { username: 'Dawn' } };
export const useAuth = () => auth as any;
export const AuthProvider = ({ children }: { children: any }) => children;
export default { useAuth };
