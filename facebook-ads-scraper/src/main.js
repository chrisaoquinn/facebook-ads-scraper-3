import { Actor, log } from 'apify';
import { chromium } from 'playwright';
import { AdLibraryTab } from './adLibrary.js';
import { InputError, parseInput } from './input.js';
import { AdvertiserLimiter } from './limiter.js';
import { runSearch } from './scraper.js';

await Actor.init();

let settings;
try {
    settings = parseInput(await Actor.getInput());
} catch (error) {
    if (!(error instanceof InputError)) throw error;
    await Actor.fail(error.message);
}

const state = await Actor.useState('PROGRESS', { limiter: {}, searches: {} });
const limiter = new AdvertiserLimiter(settings.maxAdsPerAdvertiser, state.limiter);

const proxyInput = { ...settings.proxyConfiguration };
if (proxyInput.useApifyProxy && !proxyInput.apifyProxyGroups?.includes('RESIDENTIAL')) {
    log.info('Using the RESIDENTIAL proxy group: Facebook refuses most data-center addresses.');
    proxyInput.apifyProxyGroups = ['RESIDENTIAL'];
}
const proxyConfiguration = proxyInput.useApifyProxy || proxyInput.proxyUrls?.length
    ? await Actor.createProxyConfiguration(proxyInput)
    : undefined;

async function nextProxy() {
    const proxyUrl = await proxyConfiguration?.newUrl(`s${Math.random().toString(36).slice(2, 12)}`);
    if (!proxyUrl) return undefined;
    const { protocol, host, username, password } = new URL(proxyUrl);
    return { server: `${protocol}//${host}`, username: decodeURIComponent(username), password: decodeURIComponent(password) };
}

let browser;
async function newTab() {
    if (!browser?.isConnected()) browser = await chromium.launch({ headless: !process.env.DISPLAY });
    return AdLibraryTab.open(browser, { proxy: await nextProxy(), log });
}

if (settings.maxAdsPerAdvertiser) log.info(`Keeping at most ${settings.maxAdsPerAdvertiser} ad(s) per advertiser.`);

const failed = [];
for (const search of settings.searches) {
    const progress = (state.searches[`${search.type}:${search.value}`] ??= {});
    try {
        await runSearch(search, { settings, limiter, progress, newTab, log, save: (ads) => Actor.pushData(ads) });
    } catch (error) {
        log.error(`"${search.value}" failed: ${error.message}`);
        failed.push(search.value);
    }
}
await browser?.close();

const all = Object.values(state.searches);
const saved = all.reduce((sum, p) => sum + (p.saved ?? 0), 0);
const skipped = all.reduce((sum, p) => sum + (p.skipped ?? 0), 0);
const unmatched = all.reduce((sum, p) => sum + (p.unmatched ?? 0), 0);
const message = [
    `${saved} ads saved`,
    skipped && `${skipped} skipped by the advertiser limit`,
    unmatched && `${unmatched} left out without the keywords`,
    failed.length && `${failed.length} of ${settings.searches.length} searches failed: ${failed.join(', ')}`,
].filter(Boolean).join('; ');

if (failed.length === settings.searches.length) await Actor.fail(message);
else await Actor.exit(message);
