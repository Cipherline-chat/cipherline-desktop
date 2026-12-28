/** Any surface can ask the channel list to open "Boost server" for the server being shown. */
export const OPEN_SERVER_BOOST_EVENT = 'cipherline:open-server-boost';
export const openServerBoost = () => window.dispatchEvent(new CustomEvent(OPEN_SERVER_BOOST_EVENT));
