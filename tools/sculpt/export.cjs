// 自動生成の車体を JSON に書き出す（Blender での作り込みの入力）。
//   node tools/sculpt/export.cjs <出力フォルダ> [車ID...]
// 先に別の端末で `npm start` を実行しておく。Playwright が必要。
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const IDS = ['suzume', 'kazami', 'hayate', 'mikado', 'shirasagi', 'homura', 'ibuki', 'shinonome', 'otori', 'kurogane', 'brawler', 'stahl'];
(async () => {
  const [, , out = 'build/sculpt', ...ids] = process.argv;
  fs.mkdirSync(out, { recursive: true });
  const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl'] });
  const page = await browser.newPage();
  page.on('pageerror', e => console.log('[pageerror]', e.message));
  for (const id of ids.length ? ids : IDS) {
    await page.goto(`http://localhost:${process.env.PORT || 8400}/dev/export.html?car=${id}`);
    await page.waitForFunction('!!window.__export', null, { timeout: 120000 });
    const json = await page.evaluate('JSON.stringify(window.__export)');
    fs.writeFileSync(path.join(out, id + '.json'), json);
    const d = JSON.parse(json);
    console.log(id, d.meshes.length, 'meshes', (json.length / 1e6).toFixed(2), 'MB');
  }
  await browser.close();
})();
