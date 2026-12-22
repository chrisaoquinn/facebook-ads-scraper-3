/** Checks whether a keyword really appears in an ad. Meta's own keyword search is loose. */

const plain = (s) => s.normalize('NFKD').replace(/\p{M}/gu, '');
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wordsOf = (s) => plain(s).match(/[\p{L}\p{N}]+/gu) ?? [];
const compact = (s) => wordsOf(s).join('').toLowerCase();

/** Everything a person can read in the ad: Page name, texts, headlines, shown domain and all cards. */
export function adText(ad) {
    const parts = [ad.pageName, ad.title, ad.body, ad.caption, ad.linkDescription, ad.ctaText, ...(ad.extraTexts ?? [])];
    for (const c of ad.cards ?? []) parts.push(c.title, c.body, c.caption, c.linkDescription);
    return plain(parts.filter(Boolean).join('\n'));
}

/** Returns a function that tells whether the keyword is in a text made by adText(). */
export function keywordMatcher(keyword) {
    const words = wordsOf(keyword);
    if (!words.length) return () => true;
    const START = '(?<![\\p{L}\\p{N}])';
    const END = '(?![\\p{L}\\p{N}])';

    // Short capitals such as "LA" must be capitals in the ad too, or every Spanish "la" would match.
    const letters = words.join('');
    if (/^\p{Lu}{2,3}$/u.test(letters)) {
        const re = new RegExp(`${START}${[...letters].join('\\.?')}\\.?${END}`, 'u');
        return (text) => re.test(text);
    }

    // "med spa" also finds "Med-Spa", "MedSpa" and "med spas".
    const re = new RegExp(`${START}${words.map(escape).join('[^\\p{L}\\p{N}]*')}(?:e?s)?${END}`, 'iu');
    const joined = compact(keyword);
    return (text) => re.test(text)
        // "#losangelesroofer" and "roofinglosangeles.com" count as well.
        || (joined.length >= 6 && (text.match(/#[\p{L}\p{N}_]+|[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu) ?? []).some((t) => compact(t).includes(joined)));
}

/** Takes the main keyword out of a search term: "coffee shop los angeles" -> "coffee shop". */
export function without(term, keyword) {
    const words = wordsOf(keyword);
    if (!words.length) return term;
    const re = new RegExp(`(?<![\\p{L}\\p{N}])${words.map(escape).join('[^\\p{L}\\p{N}]+')}(?![\\p{L}\\p{N}])`, 'giu');
    return plain(term).replace(re, ' ').replace(/\s+/g, ' ').trim();
}
