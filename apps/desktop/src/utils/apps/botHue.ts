/** A stable hue from a bot's id, so each bot keeps its colour (letter avatar, empty directory banner). */
export function hueOf(id: string): number {
    let h = 0;
    for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
    return h % 360;
}
