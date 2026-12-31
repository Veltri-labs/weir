import { ICONS, iconPaths, type IconName } from '../src/brand/icons';
import { colours as c, E_PATH, inks, markPaths, markSvg, W_PATH, wordSvg } from '../src/brand/mark';
import { meter } from '../shared/meter';
import { profile, x } from './copy';

// brand/index.html: a plain page that opens straight from the folder, no server needed.

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const lines = (s: string) => esc(s).replace(/\n/g, '<br>');
const svg = (body: string, size: number) => `<svg width="${size}" height="${size}" viewBox="0 0 50 50" overflow="visible">${body}</svg>`;
const copyBox = (label: string, text: string, max?: number) =>
	`<div class="copy"><div class="copy-h"><span class="mono">${label}${max ? ` · ${text.length} of ${max}` : ''}</span><button data-copy="${esc(text).replace(/"/g, '&quot;')}">Copy</button></div><p>${lines(text)}</p></div>`;

const swatch = (name: string, hex: string, use: string, dark = false) =>
	`<div class="sw" style="background:${hex};box-shadow:inset 0 0 0 1px rgba(214,232,238,.14);color:${dark ? c.enamel : c.ink}"><b>${name}</b><span class="mono">${hex}</span><p>${use}</p></div>`;

export const book = () => `<!doctype html>
<!-- Made by brand/build.ts (pnpm brand). Edit src/brand, brand/copy.ts or brand/book.ts, not this file. -->
<html lang="en">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Weir brand</title>
<link rel="icon" href="../public/favicon.svg">
<style>
@font-face{font-family:Geist;src:url(../public/fonts/Geist-Variable.woff2);font-weight:100 900}
@font-face{font-family:'Geist Mono';src:url(../public/fonts/GeistMono-Variable.woff2);font-weight:100 900}
@font-face{font-family:'Geist Pixel';src:url(../public/fonts/GeistPixel-Square.woff2);font-weight:500}
*{box-sizing:border-box;margin:0}
body{background:${c.river};color:${c.enamel};font:16px/1.55 Geist,-apple-system,sans-serif;-webkit-font-smoothing:antialiased}
main{max-width:1240px;margin:0 auto;padding:48px 24px 96px}
section{padding:64px 0 0}
h1,h2{font-family:'Geist Pixel';font-weight:500;text-transform:uppercase;line-height:.92;letter-spacing:-.01em}
h1{font-size:clamp(40px,7vw,88px);margin:56px 0 20px}
h2{font-size:clamp(28px,4vw,46px);margin-bottom:14px}
.mono{font:500 11.5px/1.5 'Geist Mono',monospace;letter-spacing:.1em;text-transform:uppercase}
.soft{color:#c4ced0;max-width:44em}
.grid{display:grid;gap:20px;margin-top:26px}
.g2{grid-template-columns:repeat(2,minmax(0,1fr))}.g3{grid-template-columns:repeat(3,minmax(0,1fr))}.g4{grid-template-columns:repeat(4,minmax(0,1fr))}
img,video{display:block;width:100%;height:auto}
.tile{display:grid;place-items:center;min-height:240px;padding:28px;position:relative}
.tile .mono{position:absolute;left:14px;bottom:12px}
.box{border:1px solid rgba(214,232,238,.14);padding:20px}
.copy{border:1px solid rgba(214,232,238,.14);padding:14px 16px 16px;margin-top:12px;background:rgba(8,21,30,.7)}
.copy-h{display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:8px;color:#93a4aa}
button{font:500 11.5px/1 'Geist Mono',monospace;letter-spacing:.1em;text-transform:uppercase;background:${c.gauge};color:${c.ink};border:0;padding:9px 12px;cursor:pointer}
button:focus-visible{outline:2px solid ${c.enamel};outline-offset:2px}
.sw{padding:16px;min-height:150px;display:flex;flex-direction:column;gap:2px}.sw p{margin-top:auto;font-size:14px;line-height:1.4}
.phone{align-self:start;max-width:390px;width:100%;margin:0 auto;background:#0e1621;border:1px solid #22303d;font:15px/1.4 -apple-system,'Segoe UI',sans-serif;color:#fff}
.tg-top{display:flex;gap:10px;align-items:center;padding:10px 14px;background:#17212b}.tg-top img,.row img{border-radius:50%;width:40px}
.tg-top small,.row small{display:block;color:#7f91a4}
.tg-info{margin:16px;background:#182533;border-radius:12px;overflow:hidden}.tg-info div{padding:10px 12px 12px}
.tg-start{display:block;background:#2b5278;text-align:center;padding:13px;font-weight:600}
.row{display:flex;gap:12px;align-items:center;padding:9px 14px}.row img{width:52px}
.chat{padding:12px;display:flex;flex-direction:column;gap:7px}.chat p{margin:0}.me{align-self:flex-end;background:#2b5278;padding:7px 11px;border-radius:12px 12px 3px 12px}.bot{align-self:flex-start;background:#182533;padding:8px 11px;border-radius:12px 12px 12px 3px;max-width:88%}.pic{padding:0;overflow:hidden}.pic p{padding:8px 11px 10px}.key{display:block;background:#22384c;text-align:center;padding:9px;border-radius:8px;font-weight:600;flex:1}.keys{display:flex;gap:6px}.blue{background:#2f7fd1}.green{background:#3a9b4b}
.xp{background:#000;border:1px solid #2f3336;font:15px/1.4 -apple-system,'Segoe UI',sans-serif}.xp .av{width:24%;max-width:134px;border-radius:50%;border:4px solid #000;margin:-9% 0 0 16px}.xp div{padding:12px 16px 18px}
.icons{display:grid;grid-template-columns:repeat(9,minmax(0,1fr));gap:12px;margin-top:26px;text-align:center}.icons svg{width:100%;height:auto;max-width:60px;margin:0 auto 10px;display:block;shape-rendering:crispEdges}
ul{padding-left:18px}li{margin:6px 0}
@media(max-width:800px){.g2,.g3,.g4{grid-template-columns:minmax(0,1fr)}.icons{grid-template-columns:repeat(3,minmax(0,1fr))}}
</style>
</head>
<body><main>
${wordSvg(inks.onRiver).replace('<svg ', '<svg height="56" ')}
<h1>It doesn’t own<br>the river.</h1>
<p class="soft">Weir trades on Sui from Telegram, from your own wallet, inside a limit you sign. Everything below is made from the same few drawings, so the bot, the site and the posts always match.</p>

<section><h2>The logo</h2>
<p class="soft">Many river gauges are printed with a row of E-shaped marks. Turn one on its side and it is a W. It is also a weir seen from the front: two channels, a low wall between them, and water that stops level with the wall. The right channel is what Weir may use. In the word, the W and the E are the same shape.</p>
<div class="grid g3">
<div class="tile" style="background:${c.gauge};color:${c.ink}">${svg(`<path fill="${c.ink}" d="${E_PATH}"/>`, 130)}<span class="mono">The gauge mark</span></div>
<div class="tile" style="background:${c.gauge};color:${c.ink}">${svg(`<path fill="${c.ink}" d="${W_PATH}"/>`, 130)}<span class="mono">On its side</span></div>
<div class="tile" style="background:${c.gauge};color:${c.ink}">${svg(markPaths(inks.onGauge), 130)}<span class="mono">With water to the limit</span></div>
</div>
<div class="grid g3">
<div class="tile" style="background:${c.river};border:1px solid rgba(214,232,238,.14)">${wordSvg(inks.onRiver).replace('<svg ', '<svg width="220" ')}<span class="mono">On the river</span></div>
<div class="tile" style="background:${c.enamel};color:${c.ink}">${wordSvg(inks.onEnamel).replace('<svg ', '<svg width="220" ')}<span class="mono">On enamel</span></div>
<div class="tile" style="background:${c.gauge};color:${c.ink}">${wordSvg(inks.onGauge).replace('<svg ', '<svg width="220" ')}<span class="mono">On gauge yellow</span></div>
</div>
<div class="grid g2"><video src="out/logo-moving.mp4" autoplay loop muted playsinline></video>
<div class="box"><p class="mono" style="margin-bottom:14px">Sizes</p><div style="display:flex;align-items:flex-end;gap:26px;flex-wrap:wrap">${[100, 50, 30, 20, 15].map((s) => `<span>${markSvg(inks.onRiver).replace('<svg ', `<svg width="${s}" `)}<span class="mono">${s}</span></span>`).join('')}</div>
<ul style="margin-top:24px"><li>It sits on a 5 × 5 grid, so 15, 20, 25 px and so on are perfectly sharp.</li><li>Leave one cell of space around it.</li><li>The water is always in the right channel and always level with the low wall.</li><li>No outlines, gradients or shadows on it.</li></ul></div></div>
</section>

<section><h2>Telegram</h2>
<p class="soft">What people see before and after they press Start. <span class="mono">pnpm profile</span> sets the name, texts, commands and picture once the bot token exists. The picture above the description can only be added by hand in @BotFather: Edit Bot, Edit Description Picture.</p>
<div class="grid g3">
<div class="phone"><div class="tg-top"><img src="out/avatar.png" alt=""><span><b>${profile.name}</b><small>bot</small></span></div><div class="tg-info"><img src="out/telegram-description.png" alt=""><div><b>What can this bot do?</b><br>${lines(profile.description)}</div></div><span class="tg-start">START</span></div>
<div class="phone"><div class="tg-top"><img src="out/avatar.png" alt=""><span><b>${profile.name}</b><small>bot</small></span></div><div class="chat"><p class="me">/start</p><div class="bot pic"><img src="out/link-card-example.png" alt="Example link card"><p>This is Weir. Trade on Sui from this chat, from your own wallet, inside a limit you sign.<br><br>First, connect your wallet. …</p></div><span class="key blue">Open in Slush</span><p class="me">/buy 1</p><p class="bot">Buy DEEP with 1 SUI<br><br>You get about 37 DEEP<br>Fee 0.005 SUI (0.5%)<br>Limit after: 3 SUI left</p><span class="keys"><span class="key green">Buy</span><span class="key">Cancel</span></span><p class="me">/balance</p><p class="bot">Buy limit: 3 SUI left of 5 SUI<br>${meter(3n, 5n)}</p><p class="mono" style="color:#7f91a4">Example, shortened</p></div></div>
<div><video src="out/avatar-moving.mp4" autoplay loop muted playsinline></video><p class="mono" style="margin-top:10px">The profile picture moves</p></div>
</div>
${copyBox('About', profile.about, 120)}${copyBox('Description', profile.description, 512)}
</section>

<section><h2>X</h2>
<div class="grid g2"><div class="xp"><img src="out/x-header.jpg" alt=""><img class="av" src="out/avatar.png" alt=""><div><b style="font-size:20px">${x.name}</b><p style="margin-top:8px">${lines(x.bio)}</p></div></div>
<div>${copyBox('Bio', x.bio, 160)}<p class="soft" style="margin-top:16px">Phones cut the sides of the header and the profile photo covers its bottom left, so the words sit clear of both.</p></div></div>
<div class="grid g2">${x.posts.map((p, i) => `<div><img src="out/${p.image}.${p.image.includes('intro') || p.image.includes('limit') ? 'jpg' : 'png'}" alt="">${copyBox(`Post ${i + 1}`, p.text, 280)}</div>`).join('')}</div>
</section>

<section><h2>Colour</h2>
<div class="grid g4">${swatch('River', c.river, 'The ground of everything dark.', true)}${swatch('Gauge yellow', c.gauge, 'The money Weir may use, and whatever you should press or notice next.')}${swatch('Enamel', c.enamel, 'Text on dark, and light grounds.')}${swatch('Ink', c.ink, 'Print on yellow and enamel.', true)}</div>
<p class="soft" style="margin-top:16px">Black on yellow or white is how river gauges are printed. Blue water (${c.water}) belongs to pictures only: it is the wallet, never a button or a word.</p>
</section>

<section><h2>Type</h2>
<div class="grid g3"><div class="box"><p style="font:500 44px/.95 'Geist Pixel';text-transform:uppercase">Keep your key.</p><p class="mono" style="margin-top:18px">Geist Pixel · headlines</p></div><div class="box"><p style="font-size:24px;line-height:1.3;font-weight:600;letter-spacing:-.02em">Everything goes to your own wallet.</p><p class="mono" style="margin-top:18px">Geist · reading</p></div><div class="box"><p style="font:500 24px/1.3 'Geist Mono'">7 SUI left of 10</p><p class="mono" style="margin-top:18px">Geist Mono · numbers, labels</p></div></div>
</section>

<section><h2>Icons</h2><p class="soft">Same grid as the logo. The yellow part is always the money. Also saved as 100 × 100 files for a Telegram emoji pack.</p>
<div class="icons">${(Object.keys(ICONS) as IconName[]).map((n) => `<div><svg viewBox="0 0 50 50">${iconPaths(n, c.enamel, c.gauge)}</svg><span class="mono">${n}</span></div>`).join('')}</div></section>

<section><h2>How Weir talks</h2><div class="grid g2"><div class="box"><p class="mono" style="margin-bottom:8px">Does</p><ul><li>Says what happened and what it cost: “Bought 37 DEEP for 1 SUI. Fee 0.005 SUI.”</li><li>Says “Nothing was spent” when nothing was.</li><li>Says “I can’t see the result yet” when it can’t.</li><li>Says testnet wherever it talks about trading.</li></ul></div><div class="box"><p class="mono" style="margin-bottom:8px">Doesn’t</p><ul><li>Promise profit, or use rockets, gems and fire.</li><li>Say “safe” or “trustless”. It says which part the chain enforces.</li><li>Name other bots, or their users’ losses, in posts.</li><li>Ask for a secret key, ever.</li></ul></div></div></section>
</main>
<script>document.addEventListener('click',function(e){var b=e.target.closest('[data-copy]');if(!b)return;navigator.clipboard.writeText(b.dataset.copy).then(function(){b.textContent='Copied';setTimeout(function(){b.textContent='Copy'},1200)},function(){b.textContent='Select and copy'})})</script>
</body></html>`;
