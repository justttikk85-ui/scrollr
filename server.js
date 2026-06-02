const express = require("express");
const cors = require("cors");
const cheerio = require("cheerio");
const fetch = require("node-fetch");
const path = require("path");
const { URL } = require("url");

// ─── Configuration ───────────────────────────────────────────────────────────

const PORT = process.env.PORT || 3001;
const REQUEST_TIMEOUT_MS = 15000;
const MAX_FOLLOW_LINKS = 20;
const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

const VIDEO_EXTENSIONS = [".mp4", ".webm", ".mov", ".m3u8", ".ogg", ".avi", ".mkv"];

// ─── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Validate and normalise a URL string.  Returns a URL object or null.
 */
function parseUrl(raw, base) {
  try {
    return new URL(raw, base);
  } catch {
    return null;
  }
}

let puppeteer;
try {
  puppeteer = require('puppeteer');
} catch (e) {
  puppeteer = null;
}

// We now bypass Puppeteer entirely for xxxtik to make it ultra-fast!
async function scrapeXxxtikFast() {
  const interceptedVideos = new Set();
  
  try {
    // 1. Fetch main page to find the JS bundle
    const htmlRes = await fetch('https://xxxtik.com/', { headers: { 'User-Agent': USER_AGENT } });
    const htmlText = await htmlRes.text();
    
    let jsUrl = null;
    const jsMatch = htmlText.match(/src="(main-es2015\.[^"]+\.js)"/);
    if (jsMatch) {
      jsUrl = 'https://xxxtik.com/' + jsMatch[1];
    }
    
    // 2. Fetch the JS bundle to extract the CDN prefix
    let prefix = 'https://xcdn.tv/cdn/production/media/0312/';
    if (jsUrl) {
      try {
        const jsRes = await fetch(jsUrl, { headers: { 'User-Agent': USER_AGENT } });
        const jsText = await jsRes.text();
        const prefixMatch = jsText.match(/https:\/\/[^\/]+\/cdn\/production\/media\/[^\/]+\//);
        if (prefixMatch) prefix = prefixMatch[0];
      } catch(e) { console.error("Error fetching JS bundle:", e.message); }
    }
    
    // 3. Fetch 4 pages of the API feed
    let allPosts = [];
    let cursor = 0;
    for (let i = 0; i < 4; i++) {
      try {
        const apiRes = await fetch('https://xxxtik-apix-s2l6l.ondigitalocean.app/post/feed/by-key?cursor=' + cursor, {
          headers: { 'User-Agent': USER_AGENT, 'Accept': 'application/json' }
        });
        const feedJson = await apiRes.json();
        if (feedJson && feedJson.data && feedJson.data.posts && feedJson.data.posts.length > 0) {
          allPosts = allPosts.concat(feedJson.data.posts);
          cursor += feedJson.data.posts.length;
        } else {
          break;
        }
      } catch (e) {
        console.error("Error fetching API page", i, ":", e.message);
        break;
      }
    }
    
    // 4. Construct m3u8 URLs
    if (allPosts.length > 0) {
       for (const p of allPosts) {
          if (p.redgifs && p.redGifsVideoUrl) {
              interceptedVideos.add(p.redGifsVideoUrl);
          } else if (p.uid) {
              interceptedVideos.add(prefix + p.uid + '/master.m3u8');
          }
       }
    }
  } catch(err) {
    console.error("Fast xxxtik scrape error:", err.message);
  }
  
  let html = '<html><body>';
  for (const vidUrl of interceptedVideos) {
    html += `<video src="${vidUrl}"></video>\n`;
  }
  html += '</body></html>';
  return html;
}

/**
 * Fetch HTML for a given URL with timeout + user-agent.
 * Uses Puppeteer for sites that need it, but uses fast fetch for known sites.
 */
async function fetchHtml(url) {
  if (url.includes('xxxtik.com')) {
     return scrapeXxxtikFast();
  }

  if (!puppeteer) {
    throw new Error("Puppeteer is required but not installed. Run 'npm install puppeteer'");
  }
  
  console.log(`[scrape] Using Puppeteer to fetch: ${url}`);
  const browser = await puppeteer.launch({ headless: 'new' });
  try {
    const page = await browser.newPage();
    await page.setUserAgent(USER_AGENT);
    
    // Intercept network requests to catch real video URLs (bypassing blob: URLs)
    const interceptedVideos = new Set();
    page.on('response', async (response) => {
      const reqUrl = response.url();
      const contentType = response.headers()['content-type'] || '';
      if (
        contentType.includes('video/') ||
        contentType.includes('application/vnd.apple.mpegurl') ||
        reqUrl.includes('.mp4') ||
        reqUrl.includes('.m3u8')
      ) {
        if (!reqUrl.includes('.ts') && !reqUrl.includes('.js') && !reqUrl.includes('.css')) {
          interceptedVideos.add(reqUrl);
        }
      }
    });

    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await new Promise(r => setTimeout(r, 4000));
    
    for (let i = 0; i < 3; i++) {
      await page.evaluate(() => window.scrollBy(0, window.innerHeight));
      await new Promise(r => setTimeout(r, 1500));
    }
    
    let html = await page.content();
    
    if (interceptedVideos.size > 0) {
      let extraHtml = '<div id="puppeteer-intercepted-videos" style="display:none;">';
      for (const vidUrl of interceptedVideos) {
        extraHtml += `<video src="${vidUrl}"></video>`;
      }
      extraHtml += '</div>';
      html += extraHtml;
    }
    
    return html;
  } finally {
    await browser.close();
  }
}

/**
 * Build a canonical video-object, deduplicating by URL.
 */
function makeVideo({ url, thumbnail, title, duration, source }) {
  return {
    url: url || null,
    thumbnail: thumbnail || null,
    title: title || null,
    duration: duration || null,
    source: source || "unknown",
  };
}

// ─── Video extraction strategies ─────────────────────────────────────────────

/**
 * Extract videos from a Cheerio-parsed document.
 * @param {cheerio.CheerioAPI} $ – loaded Cheerio instance
 * @param {string} pageUrl – the page URL (used to resolve relative paths)
 * @returns {Array} array of video objects
 */
function extractVideos($, pageUrl) {
  const videos = [];
  const pageTitle = $("title").first().text().trim() || null;

  // Helper: resolve a possibly-relative URL against the page
  const abs = (raw) => {
    if (!raw) return null;
    const u = parseUrl(raw.trim(), pageUrl);
    return u ? u.href : null;
  };

  // 1. <video> and nested <source> tags ──────────────────────────────────────
  $("video").each((_, el) => {
    const $v = $(el);
    const poster = abs($v.attr("poster"));
    const title = $v.attr("title") || $v.attr("aria-label") || pageTitle;

    // src on the <video> itself
    const src = abs($v.attr("src"));
    if (src) {
      videos.push(makeVideo({ url: src, thumbnail: poster, title, source: "video-tag" }));
    }

    // nested <source> elements
    $v.find("source").each((_, s) => {
      const sSrc = abs($(s).attr("src"));
      if (sSrc) {
        videos.push(makeVideo({ url: sSrc, thumbnail: poster, title, source: "source-tag" }));
      }
    });

    // data-src / data-video on the <video>
    const dataSrc = abs($v.attr("data-src")) || abs($v.attr("data-video"));
    if (dataSrc) {
      videos.push(makeVideo({ url: dataSrc, thumbnail: poster, title, source: "data-attr" }));
    }
  });

  // 2. Standalone <source> tags (not inside a <video>) ───────────────────────
  $("source").each((_, s) => {
    const $s = $(s);
    if ($s.closest("video").length) return; // already handled
    const type = ($s.attr("type") || "").toLowerCase();
    if (type.startsWith("video/") || type.includes("mpegurl")) {
      const sSrc = abs($s.attr("src"));
      if (sSrc) {
        videos.push(makeVideo({ url: sSrc, title: pageTitle, source: "source-tag" }));
      }
    }
  });

  // 3. Open Graph video meta tags ────────────────────────────────────────────
  const ogSelectors = [
    'meta[property="og:video"]',
    'meta[property="og:video:url"]',
    'meta[property="og:video:secure_url"]',
  ];
  const ogImage = abs($('meta[property="og:image"]').attr("content"));
  const ogTitle =
    $('meta[property="og:title"]').attr("content") || pageTitle;
  for (const sel of ogSelectors) {
    $(sel).each((_, el) => {
      const u = abs($(el).attr("content"));
      if (u) {
        videos.push(
          makeVideo({ url: u, thumbnail: ogImage, title: ogTitle, source: "og-meta" })
        );
      }
    });
  }

  // 4. Twitter video meta tags ───────────────────────────────────────────────
  const twitterSelectors = [
    'meta[name="twitter:player"]',
    'meta[name="twitter:player:stream"]',
    'meta[property="twitter:player"]',
    'meta[property="twitter:player:stream"]',
  ];
  const twitterImage =
    abs($('meta[name="twitter:image"]').attr("content")) ||
    abs($('meta[property="twitter:image"]').attr("content"));
  const twitterTitle =
    $('meta[name="twitter:title"]').attr("content") ||
    $('meta[property="twitter:title"]').attr("content") ||
    pageTitle;
  for (const sel of twitterSelectors) {
    $(sel).each((_, el) => {
      const u = abs($(el).attr("content"));
      if (u) {
        videos.push(
          makeVideo({
            url: u,
            thumbnail: twitterImage || ogImage,
            title: twitterTitle,
            source: "twitter-meta",
          })
        );
      }
    });
  }

  // 5. JSON-LD VideoObject ────────────────────────────────────────────────────
  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      const raw = $(el).html();
      if (!raw) return;
      const data = JSON.parse(raw);
      const items = Array.isArray(data) ? data : [data];
      for (const item of items) {
        processJsonLd(item, videos, pageUrl);
      }
    } catch {
      /* malformed JSON-LD – skip */
    }
  });

  // 6. iframe embeds (YouTube, Vimeo, Dailymotion, etc.) ─────────────────────
  $("iframe").each((_, el) => {
    const src = abs($(el).attr("src")) || abs($(el).attr("data-src"));
    if (!src) return;
    if (isEmbedUrl(src)) {
      const canonical = canonicalEmbedUrl(src);
      videos.push(
        makeVideo({
          url: canonical || src,
          thumbnail: embedThumbnail(src),
          title: $(el).attr("title") || pageTitle,
          source: "iframe-embed",
        })
      );
    }
  });

  // 7. data-src / data-video attributes on any element ───────────────────────
  $("[data-video-src], [data-video-url], [data-video], [data-src]").each(
    (_, el) => {
      const $el = $(el);
      if ($el.is("video")) return; // already handled
      const candidates = [
        $el.attr("data-video-src"),
        $el.attr("data-video-url"),
        $el.attr("data-video"),
        $el.attr("data-src"),
      ];
      for (const raw of candidates) {
        const u = abs(raw);
        if (u && looksLikeVideoUrl(u)) {
          videos.push(makeVideo({ url: u, title: pageTitle, source: "data-attr" }));
        }
      }
    }
  );

  // 8. Background video URLs in inline styles ────────────────────────────────
  $("[style]").each((_, el) => {
    const style = $(el).attr("style") || "";
    const urlMatch = style.match(/url\(\s*['"]?([^'")\s]+)['"]?\s*\)/gi);
    if (urlMatch) {
      for (const m of urlMatch) {
        const inner = m.replace(/url\(\s*['"]?/i, "").replace(/['"]?\s*\)$/i, "");
        const u = abs(inner);
        if (u && looksLikeVideoUrl(u)) {
          videos.push(makeVideo({ url: u, title: pageTitle, source: "inline-style" }));
        }
      }
    }
  });

  // 9. Direct video-file links in <a> tags ───────────────────────────────────
  $("a[href]").each((_, el) => {
    const href = abs($(el).attr("href"));
    if (href && looksLikeVideoUrl(href)) {
      videos.push(
        makeVideo({
          url: href,
          title: $(el).text().trim() || pageTitle,
          source: "direct-link",
        })
      );
    }
  });

  return videos;
}

// ─── JSON-LD recursive processor ────────────────────────────────────────────

function processJsonLd(item, videos, pageUrl) {
  if (!item || typeof item !== "object") return;

  const type = (item["@type"] || "").toString().toLowerCase();
  if (type === "videoobject" || type.includes("videoobject")) {
    const url =
      item.contentUrl || item.embedUrl || item.url || null;
    if (url) {
      videos.push(
        makeVideo({
          url: resolveAbs(url, pageUrl),
          thumbnail:
            typeof item.thumbnailUrl === "string"
              ? resolveAbs(item.thumbnailUrl, pageUrl)
              : null,
          title: item.name || item.headline || null,
          duration: item.duration || null,
          source: "json-ld",
        })
      );
    }
  }

  // Recurse into @graph or nested arrays
  if (Array.isArray(item["@graph"])) {
    for (const child of item["@graph"]) processJsonLd(child, videos, pageUrl);
  }
  if (Array.isArray(item.video)) {
    for (const child of item.video) processJsonLd(child, videos, pageUrl);
  }
  if (item.video && !Array.isArray(item.video)) {
    processJsonLd(item.video, videos, pageUrl);
  }
}

function resolveAbs(raw, base) {
  const u = parseUrl(raw, base);
  return u ? u.href : raw;
}

// ─── Embed helpers ──────────────────────────────────────────────────────────

const EMBED_HOSTS = [
  "youtube.com",
  "youtube-nocookie.com",
  "youtu.be",
  "vimeo.com",
  "player.vimeo.com",
  "dailymotion.com",
  "dai.ly",
  "facebook.com",
  "twitch.tv",
  "streamable.com",
  "wistia.com",
  "fast.wistia.net",
  "vidyard.com",
  "brightcove.com",
];

function isEmbedUrl(urlStr) {
  try {
    const host = new URL(urlStr).hostname.replace(/^www\./, "");
    return EMBED_HOSTS.some((h) => host === h || host.endsWith("." + h));
  } catch {
    return false;
  }
}

function canonicalEmbedUrl(urlStr) {
  try {
    const u = new URL(urlStr);
    const host = u.hostname.replace(/^www\./, "");

    // YouTube embed → watch URL
    if (
      (host.includes("youtube.com") || host.includes("youtube-nocookie.com")) &&
      u.pathname.startsWith("/embed/")
    ) {
      const id = u.pathname.split("/embed/")[1]?.split(/[?/]/)[0];
      if (id) return `https://www.youtube.com/watch?v=${id}`;
    }

    // Vimeo embed → canonical
    if (host.includes("vimeo.com") && u.pathname.startsWith("/video/")) {
      const id = u.pathname.split("/video/")[1]?.split(/[?/]/)[0];
      if (id) return `https://vimeo.com/${id}`;
    }
  } catch {
    /* ignore */
  }
  return null;
}

function embedThumbnail(urlStr) {
  try {
    const u = new URL(urlStr);
    const host = u.hostname.replace(/^www\./, "");
    if (
      host.includes("youtube.com") ||
      host.includes("youtube-nocookie.com")
    ) {
      const id =
        u.pathname.split("/embed/")[1]?.split(/[?/]/)[0] ||
        u.searchParams.get("v");
      if (id) return `https://img.youtube.com/vi/${id}/hqdefault.jpg`;
    }
  } catch {
    /* ignore */
  }
  return null;
}

// ─── URL classification ─────────────────────────────────────────────────────

function looksLikeVideoUrl(urlStr) {
  try {
    const pathname = new URL(urlStr).pathname.toLowerCase();
    return VIDEO_EXTENSIONS.some((ext) => pathname.endsWith(ext));
  } catch {
    return false;
  }
}

// ─── Link follower (1-level deep) ───────────────────────────────────────────

/**
 * Collect same-origin anchor links that are likely to lead to video pages.
 * Returns at most MAX_FOLLOW_LINKS URLs.
 */
function collectFollowLinks($, pageUrl) {
  const base = parseUrl(pageUrl);
  if (!base) return [];

  const VIDEO_PATH_HINTS = [
    "video", "watch", "play", "clip", "embed", "media", "stream",
    "episode", "movie", "film", "show",
  ];

  const seen = new Set();
  const links = [];

  $("a[href]").each((_, el) => {
    if (links.length >= MAX_FOLLOW_LINKS) return false;
    const href = $(el).attr("href");
    const u = parseUrl(href, pageUrl);
    if (!u) return;

    // Same origin only
    if (u.origin !== base.origin) return;
    // Skip anchors / javascript / mailto
    if (u.protocol !== "http:" && u.protocol !== "https:") return;

    const canonical = u.origin + u.pathname; // strip hash & query for dedup
    if (seen.has(canonical) || canonical === base.origin + base.pathname) return;
    seen.add(canonical);

    // Only follow links whose path or text hints at video content
    const pathLower = u.pathname.toLowerCase();
    const textLower = ($(el).text() || "").toLowerCase();
    const isVideoish =
      VIDEO_PATH_HINTS.some((h) => pathLower.includes(h)) ||
      VIDEO_PATH_HINTS.some((h) => textLower.includes(h));
    if (isVideoish) {
      links.push(u.href);
    }
  });

  return links;
}

// ─── Deduplication ──────────────────────────────────────────────────────────

function deduplicateVideos(videos) {
  const seen = new Set();
  return videos.filter((v) => {
    if (!v.url) return false;
    if (v.url.startsWith("blob:")) return false; // blobs are tied to the server's browser session
    const key = v.url.split("?")[0].split("#")[0]; // normalise
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// ─── Express app ────────────────────────────────────────────────────────────

const app = express();

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

// ── POST /api/scrape ────────────────────────────────────────────────────────

app.post("/api/scrape", async (req, res) => {
  const { url } = req.body || {};

  if (!url || typeof url !== "string") {
    return res.status(400).json({ error: "Missing or invalid 'url' field." });
  }

  const parsed = parseUrl(url);
  if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) {
    return res.status(400).json({ error: "Invalid URL. Only http/https allowed." });
  }

  try {
    // 1. Fetch & parse the target page
    const html = await fetchHtml(parsed.href);
    const $ = cheerio.load(html);
    let allVideos = extractVideos($, parsed.href);

    // 2. Follow links (1-level deep) to discover more video pages
    // DISABLED: Crawling with Puppeteer is too heavy
    /*
    const followLinks = collectFollowLinks($, parsed.href);
    const followResults = await Promise.allSettled(
      followLinks.map(async (link) => {
        try {
          const childHtml = await fetchHtml(link);
          const $child = cheerio.load(childHtml);
          return extractVideos($child, link);
        } catch {
          return [];
        }
      })
    );

    for (const result of followResults) {
      if (result.status === "fulfilled" && Array.isArray(result.value)) {
        allVideos = allVideos.concat(result.value);
      }
    }
    */

    // 3. Deduplicate & respond
    const unique = deduplicateVideos(allVideos);
    return res.json({ count: unique.length, videos: unique });
  } catch (err) {
    console.error("[scrape] Error:", err.message);
    if (err.name === "AbortError") {
      return res.status(504).json({ error: "Upstream request timed out." });
    }
    return res.status(502).json({ error: `Failed to fetch URL: ${err.message}` });
  }
});

// ── GET /api/proxy ──────────────────────────────────────────────────────────

app.get("/api/proxy", async (req, res) => {
  const targetUrl = req.query.url;

  if (!targetUrl) {
    return res.status(400).json({ error: "Missing 'url' query parameter." });
  }

  const parsed = parseUrl(targetUrl);
  if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) {
    return res.status(400).json({ error: "Invalid URL." });
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);

  try {
    const rangeHeader = req.headers.range;
    const headers = {
      "User-Agent": USER_AGENT,
      Accept: "*/*",
    };
    if (rangeHeader) {
      headers.Range = rangeHeader;
    }

    const upstream = await fetch(parsed.href, {
      headers,
      signal: controller.signal,
      redirect: "follow",
      follow: 5,
    });

    // Forward status code (200, 206 for partial content, etc.)
    res.status(upstream.status);
    // Ensure CORS on proxied response
    res.setHeader("Access-Control-Allow-Origin", "*");

    if (parsed.pathname.toLowerCase().endsWith('.m3u8')) {
      const text = await upstream.text();
      const lines = text.split('\n');
      
      const protocol = req.secure || req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http';
      const host = req.headers.host;
      const proxyBase = `${protocol}://${host}/api/proxy?url=`;

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        if (line && !line.startsWith('#')) {
          try {
            const absUrl = new URL(line, parsed.href).href;
            lines[i] = proxyBase + encodeURIComponent(absUrl);
          } catch(e) {}
        }
      }
      res.setHeader("Content-Type", "application/vnd.apple.mpegurl");
      res.send(lines.join('\n'));
      return;
    }

    // Forward relevant headers for normal files
    const forwardHeaders = [
      "content-type",
      "content-length",
      "content-range",
      "accept-ranges",
      "cache-control",
    ];
    for (const h of forwardHeaders) {
      const val = upstream.headers.get(h);
      if (val) res.setHeader(h, val);
    }

    // Pipe the body
    upstream.body.pipe(res);

    // Clean up if client disconnects
    req.on("close", () => {
      controller.abort();
    });
  } catch (err) {
    console.error("[proxy] Error:", err.message);
    if (!res.headersSent) {
      if (err.name === "AbortError") {
        return res.status(504).json({ error: "Upstream request timed out." });
      }
      return res.status(502).json({ error: `Proxy error: ${err.message}` });
    }
  } finally {
    clearTimeout(timer);
  }
});

// ── Health-check ────────────────────────────────────────────────────────────

app.get("/api/health", (_req, res) => {
  res.json({ status: "ok", uptime: process.uptime() });
});

// ── Start server ────────────────────────────────────────────────────────────

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`[scrollr] Server running on http://localhost:${PORT}`);
  });
}

module.exports = app;
