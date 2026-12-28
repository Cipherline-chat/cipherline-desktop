/* eslint-disable -- harness, not shipped */
import React from 'react';
import { useMiniapps } from '../src/miniapps/store';
import '../src/miniapps/ui/miniapps.css';

/** An app in full screen: the app's own layer, bar and a sandboxed frame, with a game-like page in it. */
const GAME = `<body style="margin:0;height:100vh;background:linear-gradient(#17324d,#0c1a2b);color:#cfe3ff;font:16px sans-serif;display:grid;place-items:center"><div>An app in full screen</div><div style="position:fixed;left:0;right:0;bottom:0;height:64px;background:#0008;display:flex;gap:12px;align-items:center;justify-content:center"><button>Draw</button><button>Undo</button><button>Pass</button></div></body>`;
export function FullApp({ player }: { player: boolean }) {
    const { fullscreen, companion } = useMiniapps(); const [end, setEnd] = React.useState(0);
    // As FrameLayer does it: with the app's chat open the app ends where the panel begins.
    React.useEffect(() => { const id = setInterval(() => { const p = companion ? document.querySelector('.mapp-panelchat')?.getBoundingClientRect() : null; setEnd(p?.width ? innerWidth - p.left : 0); }, 100); return () => clearInterval(id); }, [companion]);
    if (!fullscreen) return null;
    return (
        <div className="mapp-layer">
            <div className="mapp-positioned mapp-positioned--full" style={{ left: 0, top: 34, right: end, bottom: 0 }}>
                {player && <div className="cl-media-slot--video" style={{ position: 'absolute', left: 0, top: 0, width: 'calc(100% - 340px)', height: '100%', background: '#a00', display: 'grid', placeItems: 'center' }}>YouTube player</div>}
                <iframe className="mapp-frame" sandbox="allow-scripts" srcDoc={GAME} title="app" />
            </div>
            <div className="mapp-full-badge" style={{ left: 0, top: 0, right: end, height: 34 }}><span className="mapp-full-name">Solitaire</span></div>
        </div>
    );
}
