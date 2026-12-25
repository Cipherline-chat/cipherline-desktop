/** What a file is, from its first bytes. It lives with the contract, so that the developer's preview reads files the same way. */
import { Miniapps } from '@cipherline/shared';

export const { sniff, SNIFF_BYTES } = Miniapps;
export type AudioFormat = Miniapps.AudioFormat;
export type ImageFormat = Miniapps.ImageFormat;
export type Sniffed = Miniapps.Sniffed;
