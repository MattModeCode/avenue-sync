/**
 * Course HTML, rebuilt from what is known to be safe. The result is opened from the student's own disk, where
 * nothing else stands between it and the browser, and it was written by instructors and classmates.
 *
 * It is an allow-list: a tag or attribute not named here is dropped and its text kept, and a "<" that opens nothing
 * known is shown as text. So a broken or nested tag cannot put something live back together.
 */
const TAGS = new Set((
  'a abbr b blockquote br caption cite code col colgroup dd del div dl dt em figcaption figure h1 h2 h3 h4 h5 h6 hr i img ins kbd li mark ol p pre q s samp small span strike strong sub sup table tbody td tfoot th thead tr u ul var ' +
  'math mfrac mi mn mo mover mroot mrow msqrt mstyle msub msubsup msup mtable mtd mtext mtr munder munderover'
).split(' '));
/** Other blocks become plain ones, so their texts do not run together. */
const BLOCKS = new Set(['address', 'article', 'aside', 'center', 'details', 'fieldset', 'footer', 'form', 'header', 'main', 'nav', 'section', 'summary']);
const EMBEDS = new Set(['iframe', 'frame', 'embed', 'object', 'video', 'audio', 'source']);
const ATTRIBUTES = new Set(['alt', 'title', 'colspan', 'rowspan', 'start', 'scope', 'lang']);

/**
 * Every part is bounded or has one way to match, so a hostile text cannot make this slow. As in a browser, a quote
 * counts only after "=". Unlike one, a tag holding a bare "<" is shown as text.
 *
 * Comments, elements whose content is not text, declarations, a whole tag, or a "<" that is none of these.
 */
const TOKEN = /<!--[\s\S]*?(?:-->|$)|<(script|style|title|textarea|template)\b[\s\S]*?(?:<\/\1\s*>|$)|<[!?][^<>]*>|<(\/?)([a-z][a-z0-9:-]{0,40})(?![a-z0-9:-])((?:=\s*(?:"[^"<]*"|'[^'<]*')|=(?!\s*["'])|[^<>=])*)>|</gi;
const ATTRIBUTE = /(?<![a-z-])([a-z][a-z-]{0,40})\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+))/gi;
const LINK = /^(?:https?:|mailto:|\/|#)/i;
const PICTURE = /^(?:https?:|\/|data:image\/)/i;

/** The value is HTML already, so its entities stay as they are. */
const quoted = (value: string): string => value.replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function safeHtml(html: string): string {
  return html.replace(TOKEN, (token: string, raw: string | undefined, slash: string | undefined, tag: string | undefined, rest: string | undefined) => {
    if (token === '<') return '&lt;';
    if (raw !== undefined || tag === undefined) return '';
    const name = BLOCKS.has(tag.toLowerCase()) ? 'div' : tag.toLowerCase();
    const isEmbed = EMBEDS.has(name);
    if (!isEmbed && !TAGS.has(name)) return '';
    if (slash === '/') return isEmbed ? '' : `</${name}>`;
    const given = new Map([...(rest ?? '').matchAll(ATTRIBUTE)].map((match) => [(match[1] ?? '').toLowerCase(), (match[2] ?? match[3] ?? match[4] ?? '').trim()]));
    if (isEmbed) {
      // Shown as a link: an outside page must not load by itself when the file is opened.
      const address = given.get('src') ?? given.get('data') ?? '';
      return LINK.test(address) ? ` <a href="${quoted(address)}">${quoted(given.get('title') || 'Embedded content')}</a> ` : '';
    }
    const kept = [...given].filter(([key, value]) => ATTRIBUTES.has(key) || (key === 'href' && name === 'a' && LINK.test(value)) || (key === 'src' && name === 'img' && PICTURE.test(value)));
    return `<${name}${kept.map(([key, value]) => ` ${key}="${quoted(value)}"`).join('')}>`;
  }).trim();
}
