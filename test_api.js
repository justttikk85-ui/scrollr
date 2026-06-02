const puppeteer = require('puppeteer');
(async () => {
  const browser = await puppeteer.launch();
  const page = await browser.newPage();
  await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36');
  
  page.on('response', async response => {
    const url = response.url();
    if (url.includes('/api/') || response.headers()['content-type']?.includes('application/json')) {
      try {
        const text = await response.text();
        if(text.includes('.m3u8') || text.includes('.mp4')) {
           console.log("FOUND API URL:", url);
           require('fs').writeFileSync('C:\\Users\\User\\Projects\\scrollr\\api_response.json', text);
        }
      } catch(e) {}
    }
  });
  
  await page.goto('https://xxxtik.com/', { waitUntil: 'domcontentloaded' });
  await new Promise(r => setTimeout(r, 5000));
  await browser.close();
})();
