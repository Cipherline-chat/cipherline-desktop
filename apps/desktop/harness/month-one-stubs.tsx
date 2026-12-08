/* eslint-disable -- harness stub, not shipped */
// Stands in for src/components/EncryptedAvatar AND src/components/Banner in the Month One
// harness only (month-one.vite.config.ts): a drawn face and a drawn banner, no downloads.
import React from 'react';
const svg = (s: string) => `data:image/svg+xml;utf8,${encodeURIComponent(s)}`;
export const FACE = svg(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><defs><linearGradient id="b" x2="0" y2="1"><stop offset="0" stop-color="#5B7FA8"/><stop offset="1" stop-color="#2E4566"/></linearGradient></defs><rect width="100" height="100" fill="url(#b)"/><ellipse cx="50" cy="98" rx="38" ry="26" fill="#3B3F4C"/><rect x="43" y="58" width="14" height="16" fill="#C98F6B"/><ellipse cx="50" cy="44" rx="18" ry="21" fill="#D9A27E"/><path d="M31 42 Q32 18 50 19 Q70 18 69 42 Q66 30 50 29 Q36 30 31 42Z" fill="#3A2A22"/></svg>`);
const BANNER = svg(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 220"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0E2A4A"/><stop offset=".6" stop-color="#14506B"/><stop offset="1" stop-color="#1B7C83"/></linearGradient></defs><rect width="600" height="220" fill="url(#g)"/><circle cx="480" cy="64" r="30" fill="#BFF7EE" opacity=".5"/></svg>`);
export const EncryptedAvatar: React.FC<any> = ({ className }) => <img src={FACE} alt="" className={className} style={{ borderRadius: '50%', objectFit: 'cover' }} />;
export const Banner: React.FC<any> = ({ height = 120, src }) => <div style={{ height, backgroundImage: `url("${src || BANNER}")`, backgroundSize: 'cover', backgroundPosition: 'center' }} />;
export default EncryptedAvatar;
