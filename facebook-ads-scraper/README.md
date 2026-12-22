# Facebook Ads Library Scraper (per-advertiser limit)

Scrapes ads from Meta's public Ad Library by keyword, advertiser Page or Ad Library URL. No Facebook login.

It takes the same input and returns the same fields as `socialscrapers/facebook-ads-library-scraper`, plus two new settings: **Max ads per advertiser** and **Main keywords**.

## Max ads per advertiser

```json
{
  "searchTerms": ["running shoes"],
  "country": "US",
  "maxAdsPerAdvertiser": 1,
  "maxAds": 50
}
```

This returns up to 50 ads from 50 different advertisers. If Nike runs 5 ads, you get 1.

- `0` (the default) means no limit.
- The limit covers the whole run, not each search. Nike found through two keywords still gives 1 ad.
- The first ads in the sort order are kept. For each advertiser's most-seen ad, set `sortBy` to `impressions_high`.
- Skipped ads do not count towards `maxAds`. The search goes on until it has enough.
- An advertiser is one Facebook Page. "Nike" and "Nike Football" are two Pages, so each has its own limit.
- A search stops after 3,000 ads in a row from advertisers already at the limit. The log says so when it happens.

## Main and secondary keywords

```json
{
  "mainKeywords": ["Los Angeles"],
  "searchTerms": ["coffee shop", "auto repair"],
  "country": "US",
  "maxAdsPerAdvertiser": 1
}
```

This runs one search per pair and keeps only ads whose text contains "Los Angeles". With `exactPhrase` on, the search term must be in the ad too. Several main keywords mean "at least one of them".

This is about the ad's words, not where it was shown: Meta does not offer a city filter for ordinary ads. A search stops after 1,000 ads in a row that could not be used.

## Put it on Apify

In this folder:

```bash
npm install -g apify-cli
apify login
apify push
```

Then open the Actor in Apify Console and start it with a small `maxAds`, such as 20.

## Costs

Your own Actor is billed for compute time and residential proxy traffic, not per ad. Images and videos are not downloaded, which keeps the traffic down. Residential proxies must be available on your Apify plan.

## Good to know

- Political ads: the age, gender and region breakdowns in `details` are found by their shape, because Meta does not document the field names. Check them on a real political ad before relying on them.
- Meta changes this site from time to time. Reading results is in `src/parse.js`, and browsing is in `src/adLibrary.js`.
- Page URLs are turned into Page ids automatically. If one fails, use the number after `view_all_page_id=` in the advertiser's Ad Library link.

## Tests

`npm install && npx playwright install chromium && npm test` runs everything against a local stand-in for the Ad Library.
