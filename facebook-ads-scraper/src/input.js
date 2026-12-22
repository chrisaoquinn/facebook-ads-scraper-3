import { without } from './match.js';

export const ORIGIN = process.env.AD_LIBRARY_ORIGIN || 'https://www.facebook.com';

const AD_TYPES = ['all', 'political_and_issue_ads', 'housing_ads', 'employment_ads', 'credit_ads'];
const MEDIA_TYPES = ['all', 'image', 'video', 'meme', 'image_and_meme', 'none'];
const PLATFORMS = ['facebook', 'instagram', 'audience_network', 'messenger', 'threads', 'whatsapp'];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DAY_MS = 86_400_000;

export class InputError extends Error {}

const isoDay = (date) => date.toISOString().slice(0, 10);

function dayFromParts(year, month, day, text) {
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) throw new InputError(`"${text}" is not a real date.`);
    return isoDay(date);
}

/** "2026-01-31", "31/01/2026", "Jan 31 2026", "30 days", "2w", "last month"... -> "YYYY-MM-DD" (UTC). */
export function parseDay(value, now = new Date()) {
    const text = String(value ?? '').trim();
    if (!text) return null;
    const s = text.toLowerCase();
    if (s === 'today' || s === 'now') return isoDay(now);
    if (s === 'yesterday') return isoDay(new Date(now.getTime() - DAY_MS));

    let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:$|[t\s,])/) || s.match(/^(\d{4})(\d{2})(\d{2})$/);
    if (m) return dayFromParts(+m[1], +m[2], +m[3], text);

    m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
    // Day first when the first number cannot be a month, otherwise US order.
    if (m) return +m[1] > 12 ? dayFromParts(+m[3], +m[2], +m[1], text) : dayFromParts(+m[3], +m[1], +m[2], text);

    m = s.match(/^(\d{4})(?:[-/.](\d{1,2}))?$/);
    if (m) return dayFromParts(+m[1], +(m[2] ?? 1), 1, text);

    m = s.match(/^(?:the\s+)?(?:(?:last|past|previous)\s+)?[-+]?\s*(\d{1,5}|an?|)\s*(minutes?|mins?|hours?|hrs?|h|days?|d|weeks?|wks?|w|months?|mos?|mths?|mons?|years?|yrs?|y)(?:\s+ago)?$/);
    if (m) {
        const n = /^\d+$/.test(m[1]) ? +m[1] : 1;
        const unit = m[2];
        if (/^mi/.test(unit)) return isoDay(new Date(now.getTime() - n * 60_000));
        if (/^h/.test(unit)) return isoDay(new Date(now.getTime() - n * 3_600_000));
        if (/^d/.test(unit)) return isoDay(new Date(now.getTime() - n * DAY_MS));
        if (/^w/.test(unit)) return isoDay(new Date(now.getTime() - n * 7 * DAY_MS));
        const months = /^y/.test(unit) ? n * 12 : n;
        const first = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - months, 1));
        const lastDay = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
        first.setUTCDate(Math.min(now.getUTCDate(), lastDay)); // 31 March - 1 month = 28 February
        return isoDay(first);
    }

    const name = s.match(/[a-z]{3,}/g)?.map((w) => MONTHS.indexOf(w.slice(0, 3))).find((i) => i >= 0);
    const year = s.match(/\b((?:19|20)\d{2})\b/)?.[1];
    if (name !== undefined && year) {
        const day = s.replace(year, ' ').match(/\d{1,2}/)?.[0] ?? 1;
        return dayFromParts(+year, name + 1, +day, text);
    }
    throw new InputError(`Could not read "${text}" as a date. Use a date such as 2026-01-31 or an age such as 30 days.`);
}

const strings = (value) => (Array.isArray(value) ? value : value ? [value] : [])
    .map((v) => String(typeof v === 'object' && v?.url ? v.url : v).trim())
    .filter(Boolean);

function count(value, fallback, field) {
    if (value === undefined || value === null || value === '') return fallback;
    const n = Number(value);
    if (!Number.isInteger(n) || n < 0) throw new InputError(`"${field}" must be 0 or a positive whole number.`);
    return n;
}

/** Main keywords alone are searched as they are, unless there is something else to go through. */
function termsFor(input) {
    const terms = strings(input.searchTerms);
    if (terms.length || strings(input.pageUrls).length || strings(input.adLibraryUrls).length) return terms;
    return [''];
}

const languageNames = new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' });
const LANGUAGES = new Map();
for (const a of 'abcdefghijklmnopqrstuvwxyz') {
    for (const b of 'abcdefghijklmnopqrstuvwxyz') {
        const name = languageNames.of(a + b);
        // Old codes such as "iw" share a name with the current one, so the code must be its own standard form.
        if (name && Intl.getCanonicalLocales(a + b)[0] === a + b) LANGUAGES.set(name.toLowerCase(), a + b);
    }
}

/** "en", "EN", "en-US" or "English" -> "en". Meta silently returns no ads for anything but a code. */
function languageCode(value) {
    const s = value.trim().toLowerCase();
    if (LANGUAGES.has(s)) return LANGUAGES.get(s);
    const code = s.split(/[-_]/)[0];
    if ([...LANGUAGES.values()].includes(code)) return code;
    throw new InputError(`"${value}" is not a language I know. Use a code such as en or es, or an English name such as Spanish.`);
}

function oneOf(value, allowed, field) {
    if (!allowed.includes(value)) throw new InputError(`"${field}" must be one of: ${allowed.join(', ')}.`);
    return value;
}

export function parseInput(raw, now = new Date()) {
    const input = raw ?? {};
    const country = String(input.country || 'ALL').trim().toUpperCase();
    if (!/^([A-Z]{2}|ALL)$/.test(country)) throw new InputError('"country" must be a two-letter code such as US, or ALL.');
    const filters = {
        country,
        adType: oneOf(input.adType || 'all', AD_TYPES, 'adType'),
        activeStatus: oneOf(input.activeStatus === undefined || input.activeStatus === null ? 'active' : input.activeStatus || 'all', ['active', 'inactive', 'all'], 'activeStatus'),
        mediaType: oneOf(input.mediaType || 'all', MEDIA_TYPES, 'mediaType'),
        exactPhrase: Boolean(input.exactPhrase),
        dateFrom: parseDay(input.dateFrom, now),
        dateTo: parseDay(input.dateTo, now),
        platforms: strings(input.platforms).map((p) => oneOf(p.toLowerCase(), PLATFORMS, 'platforms')),
        languages: [...new Set(strings(input.languages).map(languageCode))],
        sortBy: oneOf(input.sortBy || 'default', ['default', 'impressions_high', 'impressions_low'], 'sortBy'),
    };
    if (filters.dateFrom && filters.dateTo && filters.dateFrom > filters.dateTo) throw new InputError('"Shown from" is later than "Shown until".');

    const unique = (values, type) => [...new Set(strings(values))].map((value) => ({ type, value }));
    const mainKeywords = [...new Set(strings(input.mainKeywords))];
    const searches = [
        ...(mainKeywords.length ? combine(mainKeywords, termsFor(input), filters.exactPhrase) : unique(input.searchTerms, 'searchTerm')),
        ...unique(input.pageUrls, 'pageUrl'),
        ...unique(input.adLibraryUrls, 'adLibraryUrl'),
    ];
    if (!searches.length) throw new InputError('Add at least one main keyword, search term, advertiser Page or Ad Library URL.');
    for (const s of searches) {
        if (s.type === 'adLibraryUrl') adLibraryUrl(s.value, filters, now);
        if (s.type === 'pageUrl') pageRef(s.value);
    }
    return {
        searches,
        filters,
        mainKeywords,
        maxAds: count(input.maxAds, 100, 'maxAds'),
        maxAdsPerAdvertiser: count(input.maxAdsPerAdvertiser, 0, 'maxAdsPerAdvertiser'),
        includeAdDetails: Boolean(input.includeAdDetails),
        proxyConfiguration: input.proxyConfiguration ?? { useApifyProxy: true, apifyProxyGroups: ['RESIDENTIAL'] },
    };
}

/**
 * Every main keyword with every search term, each as one search.
 * Meta gets all the words in any order; the exact checks are done on the ads that come back.
 */
function combine(mainKeywords, terms, exactPhrase) {
    const searches = new Map();
    for (const main of mainKeywords) {
        // With Pages or URLs only, the main keywords are just a filter, so there may be no terms.
        for (const term of new Set(terms.map((t) => without(t, main)))) {
            const value = term ? `${main} + ${term}` : main;
            searches.set(value.toLowerCase(), {
                type: 'searchTerm',
                value,
                query: term ? `${term} ${main}` : main,
                mustContain: [main],
                phrase: term && exactPhrase ? term : null,
            });
        }
    }
    return [...searches.values()];
}

function applyFilters(params, f, now) {
    const has = (base) => [...params.keys()].some((k) => k === base || k.startsWith(`${base}[`));
    const set = (key, value) => { if (!has(key)) params.set(key, value); };
    set('active_status', f.activeStatus);
    set('ad_type', f.adType);
    set('country', f.country);
    set('media_type', f.mediaType);
    set('is_targeted_country', 'false');
    if (!has('start_date')) {
        if (f.dateFrom) params.set('start_date[min]', f.dateFrom);
        // The Ad Library leaves the last day out of the range, so ask for one more.
        // Nothing can be shown after today, so a later limit is the same as none.
        if (f.dateTo && f.dateTo < isoDay(now)) {
            params.set('start_date[max]', isoDay(new Date(Date.parse(f.dateTo) + DAY_MS)));
        }
    }
    if (!has('publisher_platforms')) f.platforms.forEach((p, i) => params.set(`publisher_platforms[${i}]`, p));
    if (!has('content_languages')) f.languages.forEach((l, i) => params.set(`content_languages[${i}]`, l));
    if (!has('sort_data') && f.sortBy !== 'default') {
        params.set('sort_data[mode]', 'total_impressions');
        params.set('sort_data[direction]', f.sortBy === 'impressions_low' ? 'asc' : 'desc');
    }
    params.set('locale', 'en_US'); // The details button is found by its English label.
}

const libraryUrl = (params) => `${ORIGIN}/ads/library/?${params}`;

export function searchTermUrl(term, filters, now = new Date()) {
    const params = new URLSearchParams();
    const plain = term.replace(/^"(.*)"$/, '$1');
    params.set('q', filters.exactPhrase ? `"${plain}"` : term);
    params.set('search_type', filters.exactPhrase ? 'keyword_exact_phrase' : 'keyword_unordered');
    applyFilters(params, filters, now);
    return libraryUrl(params);
}

export function pageAdsUrl(pageId, filters, now = new Date()) {
    const params = new URLSearchParams({ search_type: 'page', view_all_page_id: pageId });
    applyFilters(params, filters, now);
    return libraryUrl(params);
}

/** Validates a pasted Ad Library URL. Returns { url, adId, pageId }. */
export function adLibraryUrl(value, filters, now = new Date()) {
    let url;
    try {
        url = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`);
    } catch {
        throw new InputError(`"${value}" is not a URL.`);
    }
    if (!/(^|\.)facebook\.com$/i.test(url.hostname) || !/^\/ads\/library\/?$/i.test(url.pathname)) {
        throw new InputError(`"${value}" is not an Ad Library URL (https://www.facebook.com/ads/library/...).`);
    }
    const params = new URLSearchParams(url.search);
    const adId = params.get('id')?.match(/^\d+$/)?.[0] ?? null;
    if (adId) return { url: libraryUrl(new URLSearchParams({ id: adId, locale: 'en_US' })), adId, pageId: null };
    const pageId = params.get('view_all_page_id')?.match(/^\d+$/)?.[0] ?? null;
    if (!pageId && !params.get('q')) throw new InputError(`"${value}" has no search in it (no keyword, Page or ad id).`);
    if (!params.has('search_type')) {
        params.set('search_type', pageId ? 'page' : filters.exactPhrase ? 'keyword_exact_phrase' : 'keyword_unordered');
    }
    applyFilters(params, filters, now);
    return { url: libraryUrl(params), adId: null, pageId };
}

/** Reads a Page reference: a bare id, or a Facebook URL that still has to be opened. */
export function pageRef(value) {
    if (/^\d+$/.test(value)) return { pageId: value };
    let url;
    try {
        url = new URL(/^https?:\/\//i.test(value) ? value : value.includes('/') ? `https://${value}` : `https://www.facebook.com/${value.replace(/^@/, '')}`);
    } catch {
        throw new InputError(`"${value}" is not a Facebook Page URL or id.`);
    }
    if (!/(^|\.)(facebook\.com|fb\.me|fb\.com)$/i.test(url.hostname)) throw new InputError(`"${value}" is not a Facebook Page URL or id.`);
    const viewAll = url.searchParams.get('view_all_page_id');
    if (/^\d+$/.test(viewAll ?? '')) return { pageId: viewAll };

    const parts = url.pathname.split('/').filter(Boolean);
    const idInUrl = (/^profile\.php$/i.test(parts[0] ?? '') && url.searchParams.get('id'))
        || (/^(pages|people|p)$/i.test(parts[0] ?? '') && url.pathname.match(/(\d{6,})\/?$/)?.[1])
        || parts[0]?.match(/^\d{6,}$/)?.[0]
        || null;
    const reserved = /^(share|profile\.php|pages|people|p|permalink\.php|story\.php|watch|reel|photo|photo\.php|groups|events|ads)$/i;
    const handle = parts[0] && !reserved.test(parts[0]) && !/^\d+$/.test(parts[0]) ? parts[0].toLowerCase() : null;
    // Facebook hosts only: the browser is never sent anywhere else.
    const host = /facebook\.com$/i.test(url.hostname) ? ORIGIN : url.origin;
    return { pageId: null, open: `${host}${url.pathname}${url.search}`, idInUrl, handle };
}
