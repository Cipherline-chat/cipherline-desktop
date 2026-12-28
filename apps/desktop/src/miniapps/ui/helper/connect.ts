/** What the Helpers window says to type. */
const HOSTED = 'https://api.cipherline.chat';
/** The helper is not on npm: it comes in the developer kit (Node.js 22.2 or newer). Old kit files stay served. */
export const HELPER_INSTALL = 'npm install -g https://developers.cipherline.chat/kit/cipherline-devkit-0.3.4.tgz';
/** What the admin pastes on the computer that runs the helper. */
export const connectCommand = (code: string, api: string): string => `cipherline-helper connect ${code}${api && api !== HOSTED ? ` --api ${api}` : ''}`;
/** A helper made with a plug-in of one's own is its own program, started from its project folder. */
export const pluginConnectCommand = (code: string, api: string): string => connectCommand(code, api).replace(/^cipherline-helper/, 'node dist/main.js');
