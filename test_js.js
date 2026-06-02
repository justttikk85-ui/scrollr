const https = require('https');
https.get('https://xxxtik.com/main-es2015.js', res => {
  let data = '';
  res.on('data', chunk => data += chunk);
  res.on('end', () => {
    const match = data.match(/https:\/\/[^\/]+\/cdn\/production\/media[^`'"]+/g);
    console.log(match ? Array.from(new Set(match)) : 'No match');
    require('fs').writeFileSync('C:\\Users\\User\\Projects\\scrollr\\main.js', data);
  });
});
