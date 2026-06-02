const puppeteer = require('puppeteer');
(async () => {
  const browser = await puppeteer.launch();
  const page = await browser.newPage();
  await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36');
  
  let feedJson = null;
  page.on('response', async response => {
    const url = response.url();
    if (url.includes('/post/feed/by-key')) {
      try {
        const text = await response.text();
        feedJson = JSON.parse(text);
      } catch(e) {}
    }
  });
  
  await page.goto('https://xxxtik.com/', { waitUntil: 'networkidle2' });
  
  // Find main-es2015.js
  const jsUrl = await page.evaluate(() => {
    const s = Array.from(document.scripts).find(s => s.src.includes('main-es2015'));
    return s ? s.src : null;
  });
  
  let prefix = 'https://xcdn.tv/cdn/production/media/0312/';
  if(jsUrl) {
    const jsText = await page.evaluate(async (url) => {
      const res = await fetch(url);
      return res.text();
    }, jsUrl);
    const match = jsText.match(/https:\/\/[^\/]+\/cdn\/production\/media\/[^\/]+\//);
    if(match) prefix = match[0];
  }
  
  console.log("Prefix found:", prefix);
  
  if (feedJson && feedJson.data && feedJson.data.posts) {
     const videos = [];
     for(const p of feedJson.data.posts) {
        if(p.redgifs && p.redGifsVideoUrl) {
            videos.push(p.redGifsVideoUrl);
        } else if(p.uid) {
            videos.push(prefix + p.uid + '/master.m3u8');
        }
     }
     console.log("Found", videos.length, "videos!");
     console.log("Sample:", videos.slice(0, 5));
  } else {
     console.log("No feed JSON intercepted.");
  }
  
  await browser.close();
})();
