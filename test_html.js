const puppeteer = require('puppeteer');
(async () => {
  const browser = await puppeteer.launch();
  const page = await browser.newPage();
  await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36');
  await page.goto('https://xxxtik.com/', { waitUntil: 'domcontentloaded' });
  await new Promise(r => setTimeout(r, 4000));
  const html = await page.evaluate(() => document.body.innerHTML);
  require('fs').writeFileSync('C:\\Users\\User\\Projects\\scrollr\\xxxtik.html', html);
  await browser.close();
})();
