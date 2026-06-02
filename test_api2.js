const puppeteer = require('puppeteer');
(async () => {
  const browser = await puppeteer.launch();
  const page = await browser.newPage();
  await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36');
  
  const apiUrls = new Set();
  page.on('response', async response => {
    const url = response.url();
    if (url.includes('/api/')) {
       apiUrls.add(url);
    }
    if (url.includes('api.xxxtik') || url.includes('xxxtik-api')) {
       apiUrls.add(url);
    }
  });
  
  await page.goto('https://xxxtik.com/', { waitUntil: 'domcontentloaded' });
  await new Promise(r => setTimeout(r, 5000));
  console.log("API URLs:", Array.from(apiUrls));
  await browser.close();
})();
