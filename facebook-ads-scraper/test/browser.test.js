import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';
import { startMock } from './mock.js';

// Every field the original Actor returns, in its order.
const FIELDS = 'adArchiveId adId url pageId pageName pageUrl pageProfilePictureUrl pageLikeCount pageCategories pageIsDeleted isActive startDate endDate publisherPlatforms displayFormat body title caption linkUrl linkDescription ctaText ctaType images videos cards extraTexts extraLinks extraImages brandedContent collationId collationCount categories byline disclaimerLabel spend currency impressions reachEstimate targetedOrReachedCountries containsSensitiveContent containsDigitallyCreatedMedia stateMediaLabel gatedType hideDataStatus isAaaEligible advertiserContact details input inputType scrapedAt'.split(' ');
const quiet = { info() {}, debug() {}, warning() {}, error() {} };
let browser;
before(async () => { browser = await chromium.launch(); });
after(() => browser.close());

async function scrape(input, mockOptions, progress = {}) {
    const mock = await startMock(mockOptions);
    process.env.AD_LIBRARY_ORIGIN = mock.origin;
    const { parseInput } = await import('../src/input.js');
    const { runSearch, AdLibraryTab } = await import('../src/scraper.js');
    const { AdvertiserLimiter } = await import('../src/limiter.js');
    const settings = { ...parseInput(input), retryPause: 5 };
    const limiter = new AdvertiserLimiter(settings.maxAdsPerAdvertiser);
    const saved = [];
    const rewrite = async () => {
        const tab = await AdLibraryTab.open(browser, { log: quiet, timeouts: { load: 4000, scroll: 4000, details: 3000, pause: 2 } });
        const goto = tab.goto.bind(tab);
        tab.goto = (url) => goto(url.replace(/^https?:\/\/[^/]+/, mock.origin));
        return tab;
    };
    let error;
    try {
        for (const s of settings.searches) await runSearch(s, { settings, limiter, progress: (progress[s.value] ??= {}), newTab: rewrite, save: async (a) => { saved.push(...a); }, log: quiet });
    } catch (e) { error = e; }
    mock.close();
    return { saved, error, stats: mock.stats, progress };
}
const perPage = (ads) => ads.reduce((c, a) => ({ ...c, [a.pageName]: (c[a.pageName] ?? 0) + 1 }), {});

test('1 per advertiser: one Nike ad, the first one', async () => {
    const { saved, error } = await scrape({ searchTerms: ['shoes'], maxAdsPerAdvertiser: 1, maxAds: 0 });
    assert.ifError(error);
    assert.deepEqual(perPage(saved), { Nike: 1, HOKA: 1, Altra: 1, On: 1 });
    assert.equal(saved[0].adArchiveId, '1000');
});

test('the limit does not use up maxAds: the search goes on until maxAds is met', async () => {
    const { saved } = await scrape({ searchTerms: ['shoes'], maxAdsPerAdvertiser: 3, maxAds: 12 });
    assert.deepEqual(perPage(saved), { Nike: 3, HOKA: 3, Altra: 3, On: 3 });
});

test('the limit holds across searches in one run', async () => {
    const { saved } = await scrape({ searchTerms: ['a', 'b'], pageUrls: ['1'], maxAdsPerAdvertiser: 1, maxAds: 0 });
    assert.equal(saved.length, 4);
});

test('no limit: every ad once, in order, over all batches', async () => {
    const { saved } = await scrape({ searchTerms: ['shoes'], maxAds: 0 });
    assert.deepEqual(saved.map((a) => a.adArchiveId), Array.from({ length: 95 }, (_, i) => String(1000 + i)));
});

test('maxAds', async () => {
    const { saved } = await scrape({ searchTerms: ['shoes'], maxAds: 13 });
    assert.equal(saved.length, 13);
});

test('same fields as the original, with values', async () => {
    const { saved: [ad] } = await scrape({ searchTerms: ['shoes'], maxAds: 1 });
    assert.deepEqual(Object.keys(ad), FIELDS);
    assert.equal(ad.body, 'Ad 0 </script> text');
    assert.equal(ad.startDate, '2025-06-26T07:00:00.000Z');
    assert.deepEqual(ad.publisherPlatforms, ['facebook', 'instagram']);
    assert.equal(ad.spend.upperBound, 125000);
    assert.deepEqual(ad.images, [{ originalUrl: 'o', resizedUrl: 'r' }]);
    assert.equal(ad.details, null);
});

test('details are read only for the ads that are kept', async () => {
    const { saved, stats } = await scrape({ searchTerms: ['shoes'], maxAdsPerAdvertiser: 1, maxAds: 3, includeAdDetails: true });
    assert.equal(saved.length, 3);
    assert.equal(saved[0].details.euTransparency.totalReach, 16);
    assert.equal(saved[0].details.advertiser.instagramUsername, 'nike');
    assert.deepEqual(stats.details.slice(1).map((d) => d.adArchiveID), saved.map((a) => a.adArchiveId));
});

test('Pages by URL, by the @name fallback, and one ad by link', async () => {
    const byUrl = await scrape({ pageUrls: ['https://www.facebook.com/nike'], maxAdsPerAdvertiser: 2 });
    assert.deepEqual(perPage(byUrl.saved), { Nike: 2 });
    const byHandle = await scrape({ pageUrls: ['https://www.facebook.com/hoka'], maxAdsPerAdvertiser: 2 });
    assert.deepEqual(perPage(byHandle.saved), { HOKA: 2 });
    const byLink = await scrape({ adLibraryUrls: ['https://www.facebook.com/ads/library/?id=1003'] });
    assert.deepEqual(byLink.saved.map((a) => a.adArchiveId), ['1003']);
});

test('a refused session is replaced', async () => {
    const { saved, error } = await scrape({ searchTerms: ['shoes'], maxAds: 15 }, { failFirst: 2 });
    assert.ifError(error);
    assert.equal(saved.length, 15);
});

test('a search that keeps failing ends with an error and keeps what it saved, without duplicates', async () => {
    const { saved, error } = await scrape({ searchTerms: ['shoes'], maxAds: 0 }, { breakReplayAt: 40 });
    assert.match(error.message, /gave up/);
    assert.equal(saved.length, 40);
    assert.equal(new Set(saved.map((a) => a.adArchiveId)).size, 40);
});

test('an empty search ends cleanly', async () => {
    const { saved, error } = await scrape({ searchTerms: ['zzz'] }, { empty: true });
    assert.ifError(error);
    assert.equal(saved.length, 0);
});

test('a restarted run does not repeat ads or go over the maximum', async () => {
    const progress = { shoes: { saved: 5, seen: Object.fromEntries([0, 1, 2, 3, 4].map((i) => [1000 + i, 1])) } };
    const { saved } = await scrape({ searchTerms: ['shoes'], maxAds: 8 }, {}, progress);
    assert.deepEqual(saved.map((a) => a.adArchiveId), ['1005', '1006', '1007']);
});
