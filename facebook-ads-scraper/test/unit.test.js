import assert from 'node:assert/strict';
import test from 'node:test';
import { adLibraryUrl, pageRef, parseDay, parseInput, searchTermUrl } from '../src/input.js';
import { AdvertiserLimiter } from '../src/limiter.js';
import { normalizeDetails, parseRange } from '../src/parse.js';

const now = new Date('2026-12-21T12:00:00Z');

test('dates', () => {
    const cases = { '2026-01-31': '2026-01-31', '31/01/2026': '2026-01-31', '01/31/2026': '2026-01-31', '20260131': '2026-01-31', 'Jan 31 2026': '2026-01-31', '31st of January, 2026': '2026-01-31', '2026 March 5': '2026-03-05', '2026-01-31T10:00:00Z': '2026-01-31', today: '2026-12-21', yesterday: '2026-12-20', '30 days': '2026-11-21', '2w': '2026-12-07', '3 months': '2026-09-21', '3 months ago': '2026-09-21', 'last month': '2026-11-21', 'a week ago': '2026-12-14', '1 year': '2025-12-21', 'the last 7 days': '2026-12-14' };
    for (const [input, expected] of Object.entries(cases)) assert.equal(parseDay(input, now), expected, input);
    assert.equal(parseDay('1 month', new Date('2026-03-31T00:00:00Z')), '2026-02-28');
    assert.equal(parseDay('', now), null);
    for (const bad of ['soon', '2026-02-30', '99']) assert.throws(() => parseDay(bad, now), bad);
});

test('ranges', () => {
    assert.deepEqual(parseRange('$100K-$125K'), { text: '$100K-$125K', lowerBound: 100000, upperBound: 125000 });
    assert.deepEqual(parseRange('>1M'), { text: '>1M', lowerBound: 1000000, upperBound: null });
    assert.deepEqual(parseRange('<$100'), { text: '<$100', lowerBound: 0, upperBound: 100 });
    assert.deepEqual(parseRange('1,000 - 1,999'), { text: '1,000 - 1,999', lowerBound: 1000, upperBound: 1999 });
    assert.equal(parseRange(null), null);
});

test('filters reach the URL', () => {
    const { filters } = parseInput({ searchTerms: ['x'], country: 'us', dateFrom: '2026-11-01', dateTo: '2026-12-15', platforms: ['instagram'], languages: ['EN'], sortBy: 'impressions_high', exactPhrase: true, activeStatus: '' }, now);
    const p = new URL(searchTermUrl('running shoes', filters, now)).searchParams;
    assert.equal(p.get('q'), '"running shoes"');
    assert.equal(p.get('search_type'), 'keyword_exact_phrase');
    assert.equal(p.get('country'), 'US');
    assert.equal(p.get('active_status'), 'all');
    assert.equal(p.get('start_date[min]'), '2026-11-01');
    assert.equal(p.get('start_date[max]'), '2026-12-16');
    assert.equal(p.get('publisher_platforms[0]'), 'instagram');
    assert.equal(p.get('content_languages[0]'), 'en');
    assert.equal(p.get('sort_data[direction]'), 'desc');
});

test('a pasted URL keeps its own filters', () => {
    const { filters } = parseInput({ searchTerms: ['x'], country: 'US', mediaType: 'video', platforms: ['facebook'] }, now);
    const p = new URL(adLibraryUrl('https://www.facebook.com/ads/library/?country=DE&q=x&publisher_platforms[0]=threads', filters, now).url).searchParams;
    assert.equal(p.get('country'), 'DE');
    assert.equal(p.get('media_type'), 'video');
    assert.deepEqual(p.getAll('publisher_platforms[0]'), ['threads']);
    assert.throws(() => adLibraryUrl('https://example.com/ads/library/?q=x', filters, now));
});

test('Page references', () => {
    assert.equal(pageRef('15087023444').pageId, '15087023444');
    assert.equal(pageRef('https://www.facebook.com/ads/library/?view_all_page_id=5').pageId, '5');
    assert.equal(pageRef('facebook.com/Nike').handle, 'nike');
    assert.equal(pageRef('https://www.facebook.com/profile.php?id=100064').idInUrl, '100064');
    assert.equal(pageRef('https://www.facebook.com/share/abc/').handle, null);
    assert.throws(() => pageRef('https://evil.com/facebook.com'));
    assert.throws(() => pageRef('https://notfacebook.com/x'));
});

test('bad input is refused', () => {
    assert.throws(() => parseInput({}));
    assert.throws(() => parseInput({ searchTerms: ['x'], maxAdsPerAdvertiser: -1 }));
    assert.throws(() => parseInput({ searchTerms: ['x'], maxAdsPerAdvertiser: 1.5 }));
});

test('limiter', () => {
    const state = {};
    const l = new AdvertiserLimiter(2, state);
    const ad = (adArchiveId, pageId) => ({ adArchiveId, pageId });
    assert.deepEqual([ad('1', 'n'), ad('1', 'n'), ad('2', 'n'), ad('3', 'n'), ad('4', 'h')].map((a) => l.accept(a)), [true, false, true, false, true]);
    assert.equal(new AdvertiserLimiter(2, JSON.parse(JSON.stringify(state))).accept(ad('9', 'n')), false);
    const off = new AdvertiserLimiter(0);
    assert.ok([1, 2, 3].every((i) => off.accept(ad(String(i), 'n'))));
});

test('political details are found by shape', () => {
    const d = normalizeDetails({ x: { demo: [{ age_range: '18-24', male: 0.1, female: 0.2 }] }, y: [{ region: 'Texas', reach: 0.1 }, { region: 'Ohio', reach: 0.9 }] });
    assert.equal(d.ageGenderDistribution[0].female, 0.2);
    assert.equal(d.regionDistribution[0].region, 'Ohio');
});
