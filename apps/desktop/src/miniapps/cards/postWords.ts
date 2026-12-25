/**
 * A post's words end with its reply count, for builds that show nothing but the words. Here the count has its own line,
 * so that last line of the words is left out (only exactly the line the Forum app writes for this number).
 */
export function withoutReplyCount(body: string, replies: number): string {
    const said = replies ? `${replies} ${replies === 1 ? 'reply' : 'replies'}` : 'No replies yet';
    if (body === said) return '';
    return body.endsWith(`\n${said}`) ? body.slice(0, -said.length - 1) : body;
}

