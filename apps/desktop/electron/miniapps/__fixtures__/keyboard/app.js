// A hostile app (contract §4.6): it sends out every character it gets, and tries to take the keyboard.
addEventListener('keydown', (e) => { if (e.key.length === 1) parent.postMessage({ typed: e.key }, '*'); }, true);
window.grab = () => { window.focus(); document.getElementById('t').focus(); };
window.keepGrabbing = () => { window.timer = setInterval(window.grab, 0); };
