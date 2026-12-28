/**
 * One drag of a sidebar divider.
 *
 * An app, a video player or a website is a frame or a view of its own: a pointer that crosses it stops reaching this
 * window, so the divider froze half way and missed the button being let go. A clear sheet over the whole window keeps
 * every move here (and a website shown by an app steps back to its still picture under it, miniapps/web/placement).
 *
 * Moves are handed on once per drawn frame, and the last one before the drag ends.
 */
export function startDividerDrag(move: (clientX: number) => void, done: () => void, doc: Document = document): () => void {
    const win = doc.defaultView!;
    const sheet = doc.createElement('div');
    sheet.setAttribute('data-divider-drag', '');
    sheet.style.cssText = 'position:fixed;inset:0;z-index:2147483647;cursor:col-resize;-webkit-app-region:no-drag';
    doc.body.appendChild(sheet);
    const userSelect = doc.body.style.userSelect;
    doc.body.style.userSelect = 'none';

    let x: number | null = null;
    let frame = 0;
    let over = false;
    const flush = () => {
        frame = 0;
        if (x === null) return;
        const at = x;
        x = null;
        move(at);
    };
    const end = () => {
        if (over) return;
        over = true;
        if (frame) win.cancelAnimationFrame(frame);
        doc.removeEventListener('mousemove', onMove);
        doc.removeEventListener('mouseup', end);
        win.removeEventListener('blur', end);
        flush();
        sheet.remove();
        doc.body.style.userSelect = userSelect;
        done();
    };
    const onMove = (e: MouseEvent) => {
        // Let go outside the window: no mouseup ever comes.
        if (e.buttons === 0) { end(); return; }
        x = e.clientX;
        if (!frame) frame = win.requestAnimationFrame(flush);
    };
    doc.addEventListener('mousemove', onMove);
    doc.addEventListener('mouseup', end);
    win.addEventListener('blur', end);
    return end;
}
