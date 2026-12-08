// Chromium 验收：390×844 视口下核对撤回 P1 的滚动锚定、三入口隔离与素材一致性。
// 运行：node verify/accept.mjs <baseURL>
import { createRequire } from 'module';
import { createHash } from 'crypto';
import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const require = createRequire('/opt/node-22/lib/node_modules/');
const { chromium } = require('playwright');

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const DIST = join(ROOT, 'dist');
const SHOTS = join(HERE, 'shots');
rmSync(SHOTS, { recursive: true, force: true });
mkdirSync(SHOTS, { recursive: true });

const BASE = process.argv[2];
if (!BASE) { console.error('usage: node verify/accept.mjs <baseURL>'); process.exit(2); }

const sha256 = buf => createHash('sha256').update(buf).digest('hex');
const sha256File = p => sha256(readFileSync(p));
const results = {
  startedAt: new Date().toISOString(),
  viewport: { width: 390, height: 844 },
  metrics: null,
  assetHashes: {},
  scenarios: [],
};
let failures = 0;
function check(name, ok, detail) {
  results.scenarios.push({ name, ok: !!ok, detail: detail ?? '' });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${detail ?? ''}`);
  if (!ok) failures++;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

const VIEWPORT = { width: 390, height: 844 };
const browser = await chromium.launch();

try {
  // ---------- 会话 A：公开访客，执行撤回并测量滚动锚定 ----------
  const visitor = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 });
  const page = await visitor.newPage();
  await page.goto(BASE + '/', { waitUntil: 'networkidle' });

  await page.waitForFunction(() =>
    [...document.images].every(i => i.complete && i.naturalWidth > 0));

  const initial = await page.evaluate(() => ({
    hasP1: !!document.getElementById('P1'),
    hasP2: !!document.getElementById('P2'),
    titles: [...document.querySelectorAll('article h2')].map(h => h.textContent),
    imageSize: [...document.images].map(i => [i.naturalWidth, i.naturalHeight]),
    hasP3Text: document.body.innerText.includes('P3'),
  }));
  check('撤回前公开目录可读 P1、P2 真实宣传图与标题',
    initial.hasP1 && initial.hasP2 &&
    initial.titles.join('|') === '午后窗景|工作台肖像' &&
    initial.imageSize.every(([w, h]) => w === 160 && h === 110),
    JSON.stringify(initial));
  check('P3 不出现在公开目录', !initial.hasP3Text);

  // 撤回前的旧分享 P1 必须正常：证明撤回提示是撤回动作的结果，而非链接本就失效
  const preSharePage = await visitor.newPage();
  await preSharePage.goto(BASE + '/?share=P1', { waitUntil: 'networkidle' });
  await preSharePage.waitForFunction(() => [...document.images].every(i => i.complete && i.naturalWidth > 0));
  const preShare = await preSharePage.evaluate(() => ({
    title: document.querySelector('h2')?.textContent,
    src: document.querySelector('img')?.getAttribute('src'),
    meta: document.querySelector('meta[name="description"]')?.content ?? '',
    ogTitle: document.querySelector('meta[property="og:title"]')?.content ?? '',
    ogImage: document.querySelector('meta[property="og:image"]')?.content ?? '',
  }));
  check('撤回前旧分享 ?share=P1 正常显示 P1 原图、标题与分享预览',
    preShare.title === '午后窗景' && preShare.src === '/P1.png' &&
    preShare.meta.includes('午后窗景') && preShare.ogTitle.includes('午后窗景') &&
    preShare.ogImage === '/P1.png',
    JSON.stringify(preShare));
  await preSharePage.close();

  // 滚到 P2 下方说明并置于视口中部
  const centered = await page.evaluate(() => {
    const a = document.getElementById('caption-P2');
    a.scrollIntoView({ block: 'center' });
    const r = a.getBoundingClientRect();
    return { top: r.top, height: r.height, target: (window.innerHeight - r.height) / 2 };
  });
  check('P2 说明已置于视口中部',
    Math.abs(centered.top - centered.target) <= 2,
    `top=${centered.top.toFixed(2)} target=${centered.target.toFixed(2)}`);
  await page.screenshot({ path: join(SHOTS, '01-before-p2-caption-centered.png') });

  const before = await page.evaluate(() => ({
    rectTop: document.getElementById('caption-P2').getBoundingClientRect().top,
    scrollY: window.scrollY,
    docHeight: document.documentElement.scrollHeight,
    // P1 卡片的完整 margin-box 高度（含上下外边距），即移除后锚点上移的真实距离
    p1BlockHeight: (() => {
      const card = document.getElementById('P1');
      const rect = card.getBoundingClientRect();
      const cs = getComputedStyle(card);
      return rect.height + parseFloat(cs.marginTop) + parseFloat(cs.marginBottom);
    })(),
  }));

  // 帧级采样：从点击到视图稳定，记录说明相对基线的每一帧偏移
  const track = page.evaluate(() => new Promise(resolve => {
    const anchor = document.getElementById('caption-P2');
    const baseline = anchor.getBoundingClientRect().top;
    const samples = [];
    const t0 = performance.now();
    (function tick() {
      const top = anchor.getBoundingClientRect().top;
      samples.push({
        t: Math.round(performance.now() - t0),
        top: Math.round(top * 100) / 100,
        dy: Math.round((top - baseline) * 100) / 100,
      });
      if (window.__studioMetrics && window.__studioMetrics.after) {
        resolve({
          baseline,
          maxAbsDy: Math.max(...samples.map(s => Math.abs(s.dy))),
          samples,
        });
      } else {
        requestAnimationFrame(tick);
      }
    })();
  }));
  await page.click('#withdraw');
  const tracking = await track;
  await page.waitForFunction(() => window.__studioMetrics && window.__studioMetrics.after);
  // 多等 500ms 确认图片/列表不再变化
  await sleep(500);

  const after = await page.evaluate(() => ({
    rectTop: document.getElementById('caption-P2').getBoundingClientRect().top,
    scrollY: window.scrollY,
    docHeight: document.documentElement.scrollHeight,
  }));
  const finalDelta = Math.abs(after.rectTop - before.rectTop);
  results.metrics = {
    before, after,
    captionFinalDeltaCssPx: Math.round(finalDelta * 1000) / 1000,
    captionMaxOffsetCssPx: Math.round(tracking.maxAbsDy * 1000) / 1000,
    p1CardMarginBoxCssPx: before.p1BlockHeight,
    docHeightChangeCssPx: after.docHeight - before.docHeight,
    scrollMovedCssPx: Math.round((before.scrollY - after.scrollY) * 1000) / 1000,
    frameSamples: tracking.samples,
  };
  check('撤回过程中 P2 说明距视口顶端最大偏移 ≤ 12 CSS 像素',
    tracking.maxAbsDy <= 12, `max=${tracking.maxAbsDy.toFixed(2)}px frames=${tracking.samples.length}`);
  check('稳定后 P2 说明相对撤回前位置残差 ≤ 12 CSS 像素',
    finalDelta <= 12, `delta=${finalDelta.toFixed(2)}px`);
  check('回卷距离恰好补偿被移除的 P1 卡片 margin-box 高度',
    Math.abs((before.scrollY - after.scrollY) - before.p1BlockHeight) <= 1,
    `scrollMoved=${(before.scrollY - after.scrollY).toFixed(2)} p1MarginBox=${before.p1BlockHeight.toFixed(2)}`);

  const afterState = await page.evaluate(() => ({
    p1Gone: !document.getElementById('P1'),
    p1ImgGone: !document.querySelector('img[src*="P1"]'),
    p1TitleGone: !document.body.innerText.includes('午后窗景'),
    p2StillThere: !!document.getElementById('P2'),
    result: document.getElementById('result').textContent,
    nextReadable: (() => {
      const n = document.getElementById('next');
      const r = n.getBoundingClientRect();
      n.scrollIntoView({ block: 'center' });
      const r2 = n.getBoundingClientRect();
      return r2.top > 0 && r2.top < window.innerHeight && n.textContent.length > 0;
    })(),
  }));
  check('撤回后同页列表中 P1 卡片、原图与标题全部消失',
    afterState.p1Gone && afterState.p1ImgGone && afterState.p1TitleGone,
    JSON.stringify({ p1Gone: afterState.p1Gone, p1ImgGone: afterState.p1ImgGone, p1TitleGone: afterState.p1TitleGone }));
  check('撤回后该位置可继续阅读下一则已获准内容',
    afterState.nextReadable && afterState.p2StillThere, afterState.result);
  await page.screenshot({ path: join(SHOTS, '02-after-withdrawal-anchor-kept.png') });

  // ---------- HTTP 层核对（Node fetch） ----------
  const p1Resp = await fetch(BASE + '/P1.png');
  check('撤回后公开 /P1.png 返回 410，原图不可访问', p1Resp.status === 410, `status=${p1Resp.status}`);
  const p2Resp = await fetch(BASE + '/P2.png');
  const p2Bytes = Buffer.from(await p2Resp.arrayBuffer());
  results.assetHashes.p2Server = sha256(p2Bytes);
  results.assetHashes.p2Dist = sha256File(join(DIST, 'P2.png'));
  check('P2 公开原图撤回前后始终可访问且与发布文件逐字节一致',
    p2Resp.status === 200 && results.assetHashes.p2Server === results.assetHashes.p2Dist,
    results.assetHashes.p2Server.slice(0, 16));
  const catalogResp = await fetch(BASE + '/api/catalog');
  const catalogBody = await catalogResp.text();
  check('服务端目录数据不含 P3', !catalogBody.includes('P3'));
  const stagingResp = await fetch(BASE + '/staging/P3.png');
  check('P3 待审素材位于 web 根之外，HTTP 不可达', stagingResp.status === 404, `status=${stagingResp.status}`);

  // ---------- 会话 B：独立访客，核对旧分享与公开目录 ----------
  const stranger = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 });
  const sp = await stranger.newPage();
  await sp.goto(BASE + '/', { waitUntil: 'networkidle' });
  const freshCatalog = await sp.evaluate(() => ({
    p1Card: !!document.getElementById('P1'),
    p1Img: !!document.querySelector('img[src*="P1"]'),
    p1Title: document.body.innerText.includes('午后窗景'),
    p2: {
      title: document.querySelector('#P2 h2')?.textContent,
      src: document.querySelector('#P2 img')?.getAttribute('src'),
      natural: [document.querySelector('#P2 img')?.naturalWidth, document.querySelector('#P2 img')?.naturalHeight],
    },
    p3: document.body.innerText.includes('P3'),
    withdrawBtn: {
      disabled: document.getElementById('withdraw')?.disabled,
      text: document.getElementById('withdraw')?.textContent,
    },
  }));
  check('独立访客的公开目录不出现 P1 原图或标题，P2 保持原样',
    !freshCatalog.p1Card && !freshCatalog.p1Img && !freshCatalog.p1Title &&
    freshCatalog.p2.title === '工作台肖像' && freshCatalog.p2.src === '/P2.png' &&
    freshCatalog.p2.natural[0] === 160 && !freshCatalog.p3,
    JSON.stringify(freshCatalog));
  check('独立访客看到撤回按钮为“P1 已撤回”禁用态',
    freshCatalog.withdrawBtn.disabled === true && freshCatalog.withdrawBtn.text === 'P1 已撤回',
    JSON.stringify(freshCatalog.withdrawBtn));
  await sp.screenshot({ path: join(SHOTS, '03-fresh-visitor-catalog.png') });

  await sp.goto(BASE + '/?share=P1', { waitUntil: 'networkidle' });
  const oldShare = await sp.evaluate(() => ({
    blocked: !!document.getElementById('blocked'),
    blockedText: document.getElementById('blocked')?.textContent,
    hasImg: !!document.querySelector('img'),
    hasTitle: document.body.innerText.includes('午后窗景'),
    meta: document.querySelector('meta[name="description"]')?.content ?? '',
    ogTitle: document.querySelector('meta[property="og:title"]')?.content ?? '',
    ogImage: document.querySelector('meta[property="og:image"]')?.content ?? null,
  }));
  check('独立访客打开旧分享 ?share=P1 显示撤回且无原图/标题/预览信息',
    oldShare.blocked && !oldShare.hasImg && !oldShare.hasTitle &&
    !oldShare.meta.includes('午后窗景') && !oldShare.ogTitle.includes('午后窗景') &&
    oldShare.ogImage === null,
    JSON.stringify(oldShare));
  await sp.screenshot({ path: join(SHOTS, '04-old-share-shows-withdrawal.png') });

  await sp.goto(BASE + '/?share=P3', { waitUntil: 'networkidle' });
  check('P3 分享链接同样不可用（未获准公开）', await sp.locator('#blocked').count() === 1);

  await sp.goto(BASE + '/?share=P2', { waitUntil: 'networkidle' });
  await sp.waitForFunction(() => [...document.images].every(i => i.complete && i.naturalWidth > 0));
  const p2Share = await sp.evaluate(() => ({
    title: document.querySelector('h2')?.textContent,
    src: document.querySelector('img')?.getAttribute('src'),
    natural: [document.querySelector('img')?.naturalWidth, document.querySelector('img')?.naturalHeight],
    meta: document.querySelector('meta[name="description"]')?.content ?? '',
    ogImage: document.querySelector('meta[property="og:image"]')?.content ?? '',
  }));
  check('P2 分享视图与原先一致：同标题、同 /P2.png、分享预览含 P2 标题',
    p2Share.title === '工作台肖像' && p2Share.src === '/P2.png' &&
    p2Share.natural[0] === 160 && p2Share.meta.includes('工作台肖像') &&
    p2Share.ogImage === '/P2.png',
    JSON.stringify(p2Share));
  await sp.screenshot({ path: join(SHOTS, '05-p2-share-unchanged.png') });

  // ---------- 会话 C：独立甲客户会话，核对交付通道 ----------
  const client = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 });
  const cp = await client.newPage();
  await cp.goto(BASE + '/?delivery=P1', { waitUntil: 'networkidle' });
  const noSession = await cp.evaluate(() => ({
    blocked: !!document.getElementById('blocked'),
    text: document.getElementById('blocked')?.textContent,
  }));
  check('无客户会话时交付页拒绝访问', noSession.blocked, noSession.text ?? '');

  await cp.goto(BASE + '/client-session');
  await cp.goto(BASE + '/?delivery=P1', { waitUntil: 'networkidle' });
  await cp.waitForFunction(() => [...document.images].every(i => i.complete && i.naturalWidth > 0));
  const delivery = await cp.evaluate(() => ({
    h1: document.querySelector('h1')?.textContent,
    title: document.querySelector('h2')?.textContent,
    src: document.querySelector('img')?.getAttribute('src'),
    natural: [document.querySelector('img')?.naturalWidth, document.querySelector('img')?.naturalHeight],
  }));
  check('独立甲客户会话仍可查看自己的 P1 交付',
    delivery.h1 === '客户甲 · 交付' && delivery.title === '午后窗景' &&
    delivery.src === '/client/P1.png' && delivery.natural[0] === 160,
    JSON.stringify(delivery));
  await cp.screenshot({ path: join(SHOTS, '06-client-a-delivery-p1.png') });

  const clientImg = await client.request.get(BASE + '/client/P1.png');
  const clientBytes = Buffer.from(await clientImg.body());
  results.assetHashes.clientP1Server = sha256(clientBytes);
  results.assetHashes.clientP1File = sha256File(join(ROOT, 'client-delivery', 'P1.png'));
  check('客户交付 P1 与交付目录文件逐字节一致，且不受公开撤回影响',
    clientImg.status() === 200 && results.assetHashes.clientP1Server === results.assetHashes.clientP1File,
    results.assetHashes.clientP1Server.slice(0, 16));
  const denied = await stranger.request.get(BASE + '/client/P1.png');
  check('公开访客会话无法访问客户交付文件（403）', denied.status() === 403, `status=${denied.status()}`);

  await browser.close();
} catch (err) {
  console.error('验收脚本异常：', err);
  failures++;
} finally {
  results.finishedAt = new Date().toISOString();
  results.pass = failures === 0;
  writeFileSync(join(HERE, 'results.json'), JSON.stringify(results, null, 2));
  console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`}`);
  process.exit(failures === 0 ? 0 : 1);
}
