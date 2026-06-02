const puppeteer = require('puppeteer');
(async () => {
  const browser = await puppeteer.launch({ headless: 'new' });
  const page = await browser.newPage();
  await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36');
  const response = await page.goto('https://www.pexels.com/videos/', { waitUntil: 'networkidle2' });
  console.log('Status:', response.status());
  await browser.close();
})();
