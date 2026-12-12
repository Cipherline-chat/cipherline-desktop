// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { htmlToWire } from './htmlPaste';
import { parseMessage } from './markdown';
import { parseTableBlock } from './table';
import { composerPastePrompt } from './composerPaste';

const wire = (html: string) => htmlToWire(html)?.wire ?? null;

/** What Excel (Windows) puts on the clipboard for a 3x3 selection, trimmed of its <style> noise. */
const EXCEL = `<html xmlns:o="urn:schemas-microsoft-com:office:office"><head><meta name=ProgId content=Excel.Sheet><style><!--td {mso-number-format:General;} .xl65{font-weight:700}--></style></head>
<body link="#0563C1"><table border=0 cellpadding=0 cellspacing=0 width=192 style='border-collapse:collapse;width:144pt'>
<!--StartFragment-->
 <col width=64 span=3 style='width:48pt'>
 <tr height=20 style='height:15.0pt'>
  <td height=20 class=xl65 width=64 style='height:15.0pt;width:48pt'>Item</td>
  <td class=xl65 width=64 style='width:48pt'>Qty</td>
  <td class=xl65 width=64 style='width:48pt'>Price</td>
 </tr>
 <tr height=20 style='height:15.0pt'>
  <td height=20 style='height:15.0pt'>Apples</td>
  <td align=right>3</td>
  <td align=right>1.20</td>
 </tr>
 <tr height=20 style='height:15.0pt'>
  <td height=20 style='height:15.0pt'>Pears | green</td>
  <td align=right>12</td>
  <td align=right>0.85</td>
 </tr>
<!--EndFragment-->
</table></body></html>`;

/** Google Docs: everything inside a <b style="font-weight:normal"> wrapper, styles on spans. */
const GDOCS = `<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1234"><h2 dir="ltr"><span style="font-size:16pt;font-weight:400;">Weekly plan</span></h2><p dir="ltr"><span style="font-weight:400;">Normal and </span><span style="font-weight:700;">bold</span><span style="font-weight:400;"> and </span><span style="font-style:italic;font-weight:400;">italic</span><span style="font-weight:400;">.</span></p><ul><li dir="ltr" aria-level="1"><p dir="ltr" role="presentation"><span style="font-weight:400;">First</span></p></li><li dir="ltr" aria-level="1"><p dir="ltr" role="presentation"><span style="font-weight:400;">Second</span></p></li></ul><br></b>`;

/** Word (desktop): lists are paragraphs with mso-list styles and a hidden marker. */
const WORD = `<html xmlns:w="urn:schemas-microsoft-com:office:word"><body lang=EN-US>
<!--StartFragment--><h1>Report<o:p></o:p></h1>
<p class=MsoNormal>Some <b>bold</b> and <u>underlined</u> text.<o:p></o:p></p>
<p class=MsoNormal><o:p>&nbsp;</o:p></p>
<p class=MsoListParagraphCxSpFirst style='text-indent:-.25in;mso-list:l0 level1 lfo1'><![if !supportLists]><span style='font-family:Symbol'><span style='mso-list:Ignore'>·<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp; </span></span></span><![endif]>Bullet one<o:p></o:p></p>
<p class=MsoListParagraphCxSpLast style='margin-left:1.0in;mso-list:l0 level2 lfo1'><![if !supportLists]><span style='font-family:"Courier New"'><span style='mso-list:Ignore'>o<span>&nbsp;&nbsp; </span></span></span><![endif]>Nested<o:p></o:p></p>
<p class=MsoListParagraphCxSpFirst style='mso-list:l1 level1 lfo2'><![if !supportLists]><span><span style='mso-list:Ignore'>1.<span>&nbsp;&nbsp; </span></span></span><![endif]>Step one<o:p></o:p></p>
<p class=MsoListParagraphCxSpLast style='mso-list:l1 level1 lfo2'><![if !supportLists]><span><span style='mso-list:Ignore'>2.<span>&nbsp;&nbsp; </span></span></span><![endif]>Step two<o:p></o:p></p>
<!--EndFragment--></body></html>`;

describe('htmlToWire: web pages', () => {
    it('headings, emphasis, lists, quotes, code', () => {
        const out = wire('<h1>Title</h1><p>Hello <strong>bold</strong>, <em>it</em>, <s>gone</s>, <u>u</u> and <code>x()</code>.</p><ul><li>a</li><li>b<ol><li>c</li></ol></li></ul><blockquote>quoted</blockquote><pre class="language-js">const a = 1;\n  b();</pre><h5>Small</h5>');
        expect(out).toBe('# Title\nHello **bold**, *it*, ~~gone~~, __u__ and `x()`.\n- a\n- b\n  1. c\n> quoted\n```js\nconst a = 1;\n  b();\n```\n### Small');
    });

    it('https links become masked links; http keeps the URL visible; other schemes keep the label only', () => {
        expect(wire('<p>See <a href="https://example.com/a_(b)">the docs</a></p>')).toBe('See [the docs](https://example.com/a_%28b%29)');
        expect(wire('<p>See <a href="https://example.com/">https://example.com/</a> now</p>')).toBe('See https://example.com/ now');
        expect(wire('<p><b>x</b> <a href="http://old.example/">old site</a></p>')).toBe('**x** old site (http://old.example/)');
        expect(wire('<p><b>x</b> <a href="javascript:alert(1)">click</a> <a href="data:text/html,hi">d</a></p>')).toBe('**x** click d');
    });

    it('drops scripts, styles, images, hidden text and form controls', () => {
        const out = wire('<style>p{color:red}</style><script>alert(1)</script><p><b>Shown</b><img src="https://tracker.example/p.gif" alt="pixel"><span style="display:none">secret</span><span aria-hidden="true">icon</span><button>Buy</button><input value="x"></p><noscript>nos</noscript><svg><text>svg</text></svg>');
        expect(out).toBe('**Shown**');
    });

    it('never fetches anything: an image in the HTML is not requested', () => {
        // jsdom (like browsers) never loads resources for a DOMParser document.
        const before = performance.getEntriesByType('resource').length;
        htmlToWire('<p><b>a</b><img src="https://example.invalid/x.png"></p>');
        expect(performance.getEntriesByType('resource').length).toBe(before);
    });

    it('escapes literal formatting characters so they stay literal', () => {
        const out = wire('<p><b>Note</b>: 2 * 3 * 4 and snake_case_name</p><p># not a heading</p>');
        const blocks = parseMessage(out!);
        expect(JSON.stringify(blocks)).not.toContain('"em"');
        expect(blocks.map(b => b.t)).toEqual(['para']);
        expect(out).toContain('\\#');
    });

    it('plain HTML with no formatting is not offered', () => {
        expect(htmlToWire('<span style="color:#333;font-family:Arial">just some words</span>')).toBeNull();
        expect(htmlToWire('<p>one</p><p>two</p>')).toBeNull();
    });

    it('lines of monospace (an editor or terminal copy) become one code block', () => {
        const vs = '<div style="font-family: Consolas, monospace;"><div><span>function a() {</span></div><div><span>&nbsp; return 1;</span></div><div><span>}</span></div></div>';
        expect(wire(vs)).toBe('```\nfunction a() {\n  return 1;\n}\n```');
    });

    it('gives up on huge or very deep input instead of hanging', () => {
        expect(htmlToWire('<b>x</b>'.padEnd(1_000_001, ' '))).toBeNull();
        // (jsdom's own parser is slow on deep trees; Chromium caps nesting at 512.)
        const deep = '<div>'.repeat(300) + '<b>deep</b> <i>text</i>' + '</div>'.repeat(300);
        // Past the depth cap the text is read plain, so there is nothing to offer.
        expect(htmlToWire(deep)).toBeNull();
        const ok = '<div>'.repeat(40) + '<b>deep</b> text' + '</div>'.repeat(40);
        expect(wire(ok)).toBe('**deep** text');
        const many = '<p><b>x</b></p>'.repeat(40_000);
        expect(htmlToWire(many)).toBeNull();
    });
});

describe('htmlToWire: Google Docs and Word', () => {
    it('Google Docs: the normal-weight wrapper is not bold; spans carry styles', () => {
        expect(wire(GDOCS)).toBe('## Weekly plan\nNormal and **bold** and *italic*.\n- First\n- Second');
    });

    it('Word: headings, marks, an empty paragraph, and its fake lists as real ones', () => {
        expect(wire(WORD)).toBe('# Report\nSome **bold** and __underlined__ text.\n\n- Bullet one\n  - Nested\n1. Step one\n2. Step two');
    });
});

describe('htmlToWire: tables', () => {
    it('Excel: one table, numbers right-aligned, pipes escaped, offered as a table', () => {
        const r = htmlToWire(EXCEL)!;
        expect(r.kind).toBe('table');
        expect(r.rows).toBe(2);
        expect(r.cols).toBe(3);
        expect(r.wire).toBe([
            '```table',
            '| Item           | Qty | Price |',
            '| -------------- | --: | ----: |',
            '| Apples         |   3 |  1.20 |',
            '| Pears \\| green |  12 |  0.85 |',
            '```',
        ].join('\n'));
        const blocks = parseMessage(r.wire);
        const code = (blocks[0] as { c: { t: string; lang: string; v: string }[] }).c[0];
        const tb = parseTableBlock(code.v)!;
        expect(tb.head).toEqual(['Item', 'Qty', 'Price']);
        expect(tb.rows[1][0]).toBe('Pears \\| green');
    });

    it('cell formatting and links are kept; colspan / rowspan fill the grid', () => {
        const r = htmlToWire('<table><thead><tr><th colspan="2">Who</th><th>Note</th></tr></thead><tbody><tr><td rowspan="2"><b>Ann</b></td><td>x</td><td><a href="https://e.com/">site</a></td></tr><tr><td>y</td><td><i>z</i></td></tr></tbody></table>')!;
        const tb = parseTableBlock(r.wire.split('\n').slice(1, -1).join('\n'))!;
        expect(tb.head).toEqual(['Who', '', 'Note']);
        expect(tb.rows).toEqual([['**Ann**', 'x', '[site](https://e.com/)'], ['', 'y', '*z*']]);
    });

    it('a table with text around it is offered as formatting, not as a table', () => {
        const r = htmlToWire('<p>Totals:</p><table><tr><td>a</td><td>1</td></tr><tr><td>b</td><td>2</td></tr></table>')!;
        expect(r.kind).toBe('rich');
        expect(r.wire.startsWith('Totals:\n```table\n')).toBe(true);
    });

    it('empty rows and columns are trimmed; a single cell is just text', () => {
        const r = htmlToWire('<table><tr><td></td><td>a</td><td>b</td></tr><tr><td></td><td></td><td></td></tr><tr><td></td><td>1</td><td>2</td></tr></table>')!;
        expect(r.wire).toContain('|   a |   b |');
        expect(r.cols).toBe(2);
        expect(htmlToWire('<table><tr><td>only</td></tr></table>')).toBeNull();
    });

    it('over the column limit, rows become plain lines', () => {
        const cells = Array.from({ length: 25 }, (_, i) => `<td>c${i}</td>`).join('');
        const r = htmlToWire(`<p><b>wide</b></p><table><tr>${cells}</tr><tr>${cells}</tr></table>`)!;
        expect(r.wire).not.toContain('```table');
        expect(r.wire).toContain('c0  ·  c1');
    });
});

describe('composerPastePrompt with HTML', () => {
    it('Excel HTML -> the one "Keep the formatting?" offer, holding the table', () => {
        const p = composerPastePrompt('Item\tQty\tPrice\nApples\t3\t1.20\nPears | green\t12\t0.85\n', EXCEL);
        expect(p?.kind).toBe('rich');
        expect(p && 'wire' in p ? p.wire.startsWith('```table\n') : false).toBe(true);
    });
    it('Google Docs HTML -> keep the formatting', () => {
        const p = composerPastePrompt('Weekly plan\nNormal and bold and italic.\nFirst\nSecond', GDOCS);
        expect(p?.kind).toBe('rich');
    });
    it('code wins over a code editor\'s HTML when the text is clearly code', () => {
        const code = 'function a(x) {\n  if (x > 1) {\n    return x * 2;\n  }\n  return 0;\n}';
        const p = composerPastePrompt(code, '<div style="font-family:Consolas"><b>function</b> a(x) {</div>');
        expect(p?.kind).toBe('code');
    });
    it('unformatted HTML falls through to the plain-text rules (no offer for chat)', () => {
        expect(composerPastePrompt('hello there friend', '<span>hello there friend</span>')).toBeNull();
    });
});
