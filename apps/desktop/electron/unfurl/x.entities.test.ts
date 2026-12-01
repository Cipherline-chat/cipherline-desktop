import { describe, it, expect } from 'vitest';
import { parseXOEmbed } from './x';

// CodeQL js/double-escaping (2026-12-01): entities were decoded by sequential replaces, so "&amp;lt;" (the TEXT "&lt;")
// was decoded twice into "<". One pass now; the result is plain text only.
const oembed = (html: string) => JSON.stringify({ author_name: 'Cipher', author_url: 'https://x.com/cipher', html });

describe('X oEmbed text decodes entities exactly once', () => {
    it('"&amp;lt;" stays the literal text "&lt;", never "<"', () => {
        expect(parseXOEmbed(oembed('<blockquote><p>a &amp;lt;b&amp;gt; c</p></blockquote>'))?.text).toBe('a &lt;b&gt; c');
    });
    it('ordinary entities still decode', () => {
        expect(parseXOEmbed(oembed('<blockquote><p>Tom &amp; Jerry &lt;3 &quot;hi&quot; it&#39;s &mdash; done</p></blockquote>'))?.text)
            .toBe('Tom & Jerry <3 "hi" it\'s — done');
    });
    it('an unknown entity is left as written', () => {
        expect(parseXOEmbed(oembed('<blockquote><p>x &nbsp; y</p></blockquote>'))?.text).toBe('x &nbsp; y');
    });
    it('nested tag fragments cannot rebuild a tag (one strip pass would leave <script>)', () => {
        const text = parseXOEmbed(oembed('<blockquote><p>hi <scr<b>ipt>alert(1)</scr</b>ipt> there</p></blockquote>'))?.text ?? '';
        expect(text).not.toContain('<');
        expect(text).toBe('hi alert(1) there');
    });
    it('a raw > in the text is kept, and an escaped < still decodes', () => {
        expect(parseXOEmbed(oembed('<blockquote><p>a > b &lt;3</p></blockquote>'))?.text).toBe('a > b <3');
    });
});
