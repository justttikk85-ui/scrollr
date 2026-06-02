const puppeteer = require('puppeteer');
(async () => {
  const browser = await puppeteer.launch();
  const page = await browser.newPage();
  await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36');
  
  const videos = new Set();
  page.on('response', response => {
    const url = response.url();
    if (url.includes('.m3u8') || url.includes('.mp4')) {
      videos.add(url);
    }
  });
  
  await page.goto('https://xxxtik.com/', { waitUntil: 'domcontentloaded' });
  await new Promise(r => setTimeout(r, 3000));
  
  // Press ArrowDown multiple times to trigger scroll
  for(let i = 0; i < 10; i++) {
    await page.keyboard.press('ArrowDown');
    await new Promise(r => setTimeout(r, 1000));
  }
  
  // Try scrolling main div just in case
  await page.evaluate(() => {
    const el = document.querySelector('main, #app, .swiper-wrapper') || document.body;
    if(el) {
       el.scrollBy(0, 1000);
    }
  });
  await new Promise(r => setTimeout(r, 2000));
  
  console.log('Videos found:', Array.from(videos));
  await browser.close();
})();
