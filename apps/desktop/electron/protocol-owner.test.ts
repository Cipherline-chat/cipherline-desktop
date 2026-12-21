import { describe, it, expect } from 'vitest';
import { findInstalledNext, exeFromCommand, commandPointsAt, commandFor } from './protocol-owner';

describe('protocol-owner', () => {
    it('finds Next in the Tauri per-user dir, or the Programs dir, else null', () => {
        const la = 'C:\\Users\\a\\AppData\\Local';
        expect(findInstalledNext(la, (p) => p === `${la}\\Cipherline Next\\cipherline-next.exe`)).toBe(`${la}\\Cipherline Next\\cipherline-next.exe`);
        expect(findInstalledNext(la, (p) => p === `${la}\\Programs\\Cipherline Next\\cipherline-next.exe`)).toBe(`${la}\\Programs\\Cipherline Next\\cipherline-next.exe`);
        expect(findInstalledNext(la, () => false)).toBeNull();
        expect(findInstalledNext(undefined, () => true)).toBeNull();
    });
    it('reads the exe from a registered command and compares case-insensitively', () => {
        const exe = 'C:\\Users\\a\\AppData\\Local\\Cipherline Next\\cipherline-next.exe';
        expect(exeFromCommand(commandFor(exe))).toBe(exe);
        expect(commandPointsAt(commandFor(exe.toUpperCase()), exe)).toBe(true);
        expect(commandPointsAt('"C:\\x\\Cipherline.exe" "%1"', exe)).toBe(false);
        expect(commandPointsAt(null, exe)).toBe(false);
    });
});
