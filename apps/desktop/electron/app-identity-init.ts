// Imported FIRST by main.ts. It names the app before any other module can resolve a path, and so
// before Electron fixes the userData folder. Why it must come first: electron/app-identity.ts.
import { app } from 'electron';
import { applyAppIdentity } from './app-identity';

applyAppIdentity(app, process.platform);
