import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {en,zh} from '../../apps/website/content.mjs';
import {buildDemo} from './demo.mjs';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const source=path.join(root,'apps/website'),out=path.join(root,'dist/website');
const origin='https://aieyes.2h3ngy4n.space',repo='https://github.com/JesmonX/Aieyes',zhPage='/zh-CN/index.html';
const track=path=>`${origin}/go/${path}`;
const contracts=JSON.parse(fs.readFileSync(path.join(root,'docs/core-contracts.json'),'utf8'));
// Adapters of one Agent share a mark; regional editions such as Qoder CN and Trae CN are separate products.
const websiteAdapters=new Set(['chatgpt-work','deepseek-harness']);
const websiteProviders=rows=>rows.filter(p=>p.icon&&p.id!=='custom'&&!websiteAdapters.has(p.id));
const previewHash=createHash('sha256');
for(const language of ['en','zh-CN'])for(const platform of ['macos','windows'])for(const feature of ['overview','analytics','servers','panel'])previewHash.update(fs.readFileSync(path.join(source,'public/screenshots',language,`${platform}-${feature}.webp`)));
const previewVersion=previewHash.digest('hex').slice(0,12);
const screenshot=(c,feature,platform='windows')=>`/screenshots/${c.lang}/${platform}-${feature}.webp?v=${previewVersion}`;
const version=file=>createHash('sha256').update(fs.readFileSync(path.join(source,'public',file))).digest('hex').slice(0,12);
const petVersion=version('pet-spritesheet.webp');
// og.cjs renders one 1200 × 630 sharing image per language.
const sharing=c=>{const file=c.lang==='en'?'og.jpg':'og-zh-CN.jpg';return `${origin}/${file}?v=${version(file)}`;};
// fonts.py records each subset face; English pages only need the small LXGW face for the language names.
const fontFaces=JSON.parse(fs.readFileSync(path.join(source,'public/fonts/sources.json'),'utf8'));
const fontUrl=file=>`/fonts/${file}?v=${version('fonts/'+file)}`;
const fontCSS=fontFaces.map(face=>`@font-face{font-family:"${face.family}";src:url('${fontUrl(face.file)}') format('woff2');font-style:normal;font-weight:${face.weight};font-display:swap${face.unicodeRange?';unicode-range:'+face.unicodeRange:''}}`).join('\n')+'\n';
const preloadFonts=c=>fontFaces.filter(face=>face.family==='Comic Neue'||face.file==='lxgw-wenkai-lite.woff2'||c.lang==='zh-CN').map(face=>`<link rel="preload" href="${fontUrl(face.file)}" as="font" type="font/woff2" crossorigin>`).join('');
// Website sheet rows (encode.cjs --pet) map to Koromon (1-koromon/stage.json) rows in digimon-agumon.zip.
const DIGIMON_STAGE='1-koromon',PET_COLS=6,PET_ROWS=[['idle',0],['working',7],['complete',4],['thinking',8]];
const koromonMeta=JSON.parse(execFileSync('python3',['-c','from zipfile import ZipFile; import sys; sys.stdout.buffer.write(ZipFile(sys.argv[1]).read(sys.argv[2]))',path.join(root,'crates/core/assets/digimon-agumon.zip'),`${DIGIMON_STAGE}/stage.json`],{encoding:'utf8'}));
const SHOT_SIZE={overview:[1360,1000],analytics:[1360,1000],servers:[1360,1000],panel:[450,720]};
const escape=value=>String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const lines=value=>escape(value).replaceAll('\n','<br>');
const icon=(name)=>({arrow:'<path d="M7 17 17 7M7 7h10v10"/>',download:'<path d="M12 3v12m-5-5 5 5 5-5M4 17v4h16v-4"/>',eye:'<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',previous:'<path d="m14 6-6 6 6 6"/>',next:'<path d="m10 6 6 6-6 6"/>',plus:'<path d="M12 5v14M5 12h14"/>',check:'<path d="m5 12 4 4L19 6"/>',close:'<path d="m6 6 12 12M6 18 18 6"/>',github:'<path d="M9 19c-4 1-4-2-6-2m12 5v-4c0-1-.4-2-1-2 4 0 7-2 7-6 0-2-1-3-2-4 0-1 0-3-1-3-2 0-3 1-3 1-2-1-4-1-6 0 0 0-1-1-3-1-1 0-1 2-1 3-1 1-2 2-2 4 0 4 3 6 7 6-1 0-1 1-1 2v4"/>'}[name]||'');
const svg=name=>`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icon(name)}</svg>`;
function pet(c,state='idle',extra='') { return `<span class="animated-pet pet-${state} ${extra}" role="img" aria-label="${c.lang==='en'?'Koromon Digimon desktop pet':'滚球兽数码兽桌宠'}"></span>`; }
function previewImage(c,id,label,{mobile=null}={}){
  const [width,height]=SHOT_SIZE[id];
  const img=`<img data-preview="${id}" src="${screenshot(c,id)}" alt="${label} — Windows" width="${width}" height="${height}" loading="lazy" decoding="async">`;
  if(!mobile)return img;
  const [mobileWidth,mobileHeight]=SHOT_SIZE[mobile];
  return `<picture class="shot-${id} mobile-${mobile}"><source media="(max-width:700px)" data-preview="${mobile}" srcset="${screenshot(c,mobile)}" width="${mobileWidth}" height="${mobileHeight}">${img}</picture>`;
}
function art(c,f) {
  const en=c.lang==='en';
  if(f.id==='accounts') return `<div class="type-art account-type"><span class="art-caption">CODEX / ANTIGRAVITY / CLAUDE</span><div class="type-stack"><span>${en?'Many accounts.':'多个账户。'}</span><em>${en?'One place.':'一个入口。'}</em></div><div class="type-rail"><span>API</span><i>↔</i><span>${en?'Subscription':'订阅'}</span></div><p>${en?'Switch the connection.<br>Keep the conversation.':'切换连接，<br>接着对话。'}</p></div>`;
  if(f.id==='wakeups') return `<div class="type-art time-type"><span class="art-caption">${en?'A RHYTHM YOU SET':'由你设定的节奏'}</span><div class="time-track" aria-hidden="true"><span>08:30</span><strong>13:30<span class="time-dot">●</span></strong><span>18:30</span></div><div class="time-baseline"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></div><p>${en?'Choose a model.<br>Set a time. Let it run.':'选好模型，设好时间。<br>按你的节奏运行。'}</p><span class="art-foot">${en?'Local or SSH · Target time zone':'本机或 SSH · 跟随目标时区'}</span><div class="time-pet">${pet(c,'working')}</div></div>`;
  return `<div class="type-art pet-type"><span class="art-caption">${en?'KOROMON · EVOLVE AS YOU CODE':'滚球兽 · 随代码一同进化'}</span><div class="pet-line"><em>${en?'Thinking':'思考中'}</em>${pet(c,'thinking')}</div><div class="pet-line"><em>${en?'Ready':'已就绪'}</em>${pet(c,'complete')}</div><div class="pet-line"><em>${en?'By your side.':'陪着你。'}</em>${pet(c)}</div><span class="art-foot">${en?'7-stage Agumon line · Click to evolve':'7 阶段亚古兽进化系 · 达标点击进化'}</span></div>`;
}
// Feature 01 shows the panel on wide screens and the overview on phones.
function shot(c,feature,{image=feature.id,mobile=null}={}){const title=escape(feature.title).replaceAll('\n',' ');return `<button class="shot shot-${image}" type="button" data-zoom aria-label="${escape(c.enlarge)}: ${title}">${previewImage(c,image,title,{mobile})}<span class="zoom-hint">${svg('plus')}</span></button>`;}
// What site.js needs to run the stage in one language: native states, tour copy, messages, and the
// Windows screenshot of each window's first view.
function stageData(c){
  const data=demo.forLanguage(c.lang);
  for(const surface of Object.values(data.surfaces))for(const stop of surface.stops){
    if(!c.tour[stop.id])throw new Error(`${c.lang}: missing tour copy for ${stop.id}`);
    [stop.title,stop.text]=c.tour[stop.id];
  }
  return {...data,poster:{main:[screenshot(c,'overview'),...SHOT_SIZE.overview],panel:[screenshot(c,'panel'),...SHOT_SIZE.panel]},text:{native:c.stage.native,live:c.stage.live,loading:c.stage.loading,failed:c.stage.failed,frame:c.stage.frame}};
}
// The hero is the product itself: the Windows screenshot of the first view, which site.js turns into
// the live stage. Without scripts it stays a picture; phones get the portrait panel.
function stage(c){
  const data=stages[c.lang],{main}=data.surfaces,[wide,tall]=[data.poster.main,data.poster.panel],first=main.states[main.initial],stop=main.stops.find(s=>s.id===first.stop),count=n=>String(n).padStart(2,'0');
  return `<div class="showcase" id="showcase" data-stage="/demo/stage.${c.lang}.json?v=${stageVersion[c.lang]}"><div class="preview-toolbar"><div class="surface-switch" role="group" aria-label="${c.stage.surface}"><button type="button" data-surface-tab="main" aria-pressed="true">${c.stage.main}</button><button type="button" data-surface-tab="panel" aria-pressed="false">${c.stage.panel}</button></div><div class="platform-switch" role="group" aria-label="${c.switchPlatform}"><button type="button" data-platform="windows" aria-pressed="true">Windows</button><button type="button" data-platform="macos" aria-pressed="false">macOS</button></div></div><div class="hero-stage" data-surface="main" data-mode="live"><div class="stage-window"><div class="stage-bar" aria-hidden="true"><i></i><i></i><i></i><span class="stage-title">${escape(first.title)} — Aieyes</span></div><div class="stage-screen"><picture><source media="(max-width:700px)" srcset="${tall[0]}" width="${tall[1]}" height="${tall[2]}"><img class="stage-image" src="${wide[0]}" alt="${escape(c.scene)} — Windows" width="${wide[1]}" height="${wide[2]}" fetchpriority="high" decoding="async"></picture><p class="stage-status" role="status" hidden></p></div></div></div><div class="tour"><button type="button" class="tour-step" data-tour-step="-1" aria-label="${c.stage.prev}">${svg('previous')}</button><p class="tour-title" aria-live="polite"><span class="tour-count">${count(main.stops.indexOf(stop)+1)} / ${count(main.stops.length)}</span><strong>${escape(stop.title)}</strong></p><button type="button" class="tour-step" data-tour-step="1" aria-label="${c.stage.next}">${svg('next')}</button><p class="tour-text">${escape(stop.text)}</p></div><div class="showcase-footer"><div class="stage-tag"><span class="status-dot"></span><span class="stage-note">${c.stage.live}</span></div><div class="hero-pet">${pet(c,'working')}<span>${c.lang==='en'?'Koromon, growing while you work.':'滚球兽，在工作时陪你成长。'}</span></div></div></div>`;
}
function page(c){
  const canonical=origin+(c.lang==='en'?'/':zhPage);
  const providers=websiteProviders(contracts.providers);
  const providerHTML=providers.map(p=>{const name='provider-'+(p.icon.darkAsset||p.icon.asset)+'.webp';if(!fs.existsSync(path.join(source,'public/providers',name)))throw new Error('Missing website provider icon: '+name);return `<span class="provider"><img class="${p.icon.monochrome?'monochrome':''}" src="/providers/${name}" width="32" height="32" alt="" loading="lazy"><span>${escape(p.name)}</span></span>`;}).join('');
  return `<!doctype html>
<html lang="${c.lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="dark"><title>${escape(c.title)}</title><meta name="description" content="${escape(c.description)}"><link rel="canonical" href="${canonical}"><link rel="alternate" hreflang="en" href="${origin}/"><link rel="alternate" hreflang="zh-CN" href="${origin}${zhPage}"><link rel="alternate" hreflang="x-default" href="${origin}/"><meta property="og:type" content="website"><meta property="og:title" content="${escape(c.title)}"><meta property="og:description" content="${escape(c.description)}"><meta property="og:url" content="${canonical}"><meta property="og:locale" content="${c.lang==='en'?'en_US':'zh_CN'}"><meta property="og:image" content="${sharing(c)}"><meta property="og:image:type" content="image/jpeg"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta property="og:image:alt" content="${escape(c.shareAlt)}"><meta name="twitter:card" content="summary_large_image"><meta name="twitter:image" content="${sharing(c)}"><meta name="twitter:image:alt" content="${escape(c.shareAlt)}"><link rel="icon" type="image/png" href="/favicon.png">${preloadFonts(c)}<link rel="stylesheet" href="/style.css"><script type="module" src="/site.js"></script></head>
<body><a class="skip-link" href="#main">${c.lang==='en'?'Skip to content':'跳转到正文'}</a>
<header class="header"><a class="brand" href="${c.lang==='en'?'/':zhPage}" aria-label="Aieyes"><img src="/brand.png" alt="" width="34" height="34"><span>Aieyes</span></a><button class="menu-toggle" aria-label="${c.menu}" aria-expanded="false" aria-controls="navigation"><span></span><span></span></button><nav id="navigation" aria-label="${c.lang==='en'?'Main navigation':'主导航'}"><a href="https://2h3ngy4n.space/">${c.lang==='en'?'Home':'主站'}</a><a href="#overview">${c.nav[0]}</a><a href="#workflow">${c.nav[1]}</a><a href="${track('github')}" data-track="github" target="_blank" rel="noopener noreferrer">GitHub ${svg('arrow')}</a><a class="language" href="${c.alternatePath}" lang="${c.lang==='en'?'zh-CN':'en'}" data-language>${c.alternate}</a><a class="nav-download" href="#download">${c.nav[2]} ${svg('download')}</a></nav></header>
<main id="main">
<section class="hero wrap"><div class="hero-glow" aria-hidden="true"></div><p class="eyebrow"><span class="status-dot"></span>${c.eyebrow}</p><h1>${lines(c.hero[0])}<br><span>${lines(c.hero[1])}</span></h1><p class="hero-intro">${c.intro}</p><div class="hero-actions"><a class="button primary" href="#download">${svg('download')}${c.download}</a><a class="button secondary" href="${track('github')}" data-track="github" target="_blank" rel="noopener noreferrer">${svg('github')}${c.github}</a></div><p class="platform-note">${c.platforms}</p>
${stage(c)}</section>
<section class="ecosystem wrap" aria-label="${c.ecosystem}"><p>${c.ecosystem}</p><div class="provider-list">${providerHTML}</div></section>
<div class="section-divider wrap"><span></span>${svg('eye')}<span></span></div>
<section class="workspace wrap" id="features"><aside class="workspace-sidebar" aria-label="${c.lang==='en'?'Feature navigation':'功能导航'}"><p class="eyebrow">${c.lang==='en'?'AIEYES / WORKSPACE':'AIEYES / 工作台'}</p><div class="workspace-tabs" role="tablist" aria-orientation="vertical">${c.features.map((f,i)=>`<button type="button" role="tab" id="feature-tab-${f.id}" data-feature-tab="${f.id}" tabindex="${i===0?0:-1}" aria-controls="${f.id}" aria-selected="${i===0?'true':'false'}"><span class="tab-number">${f.number}</span><span><strong>${f.kicker}</strong><small>${escape(f.tabHint)}</small></span><span class="tab-arrow">${svg('arrow')}</span></button>`).join('')}</div></aside><div class="workspace-panels">${c.features.map((f,i)=>`<section class="feature ${f.color} ${i===0?'is-active':''} ${f.id==='analytics'?'wide-feature':''} feature-${f.id}" id="${f.id}" data-feature-panel="${f.id}" role="tabpanel" aria-labelledby="feature-tab-${f.id}" ${i===0?'':'inert'}><div class="feature-copy"><p class="eyebrow"><span class="section-number">${f.number}</span>${f.kicker}</p><h2>${lines(f.title)}</h2><p class="feature-body">${f.body}</p><ul class="feature-points">${f.points.map(p=>`<li>${svg('check')}${p}</li>`).join('')}</ul></div><div class="feature-visual">${f.id==='overview'?shot(c,f,{image:'panel',mobile:'overview'}):['analytics','servers'].includes(f.id)?shot(c,f):art(c,f)}</div></section>`).join('')}</div></section>
<section class="language-story wrap"><p class="eyebrow">${c.lang==='en'?'MAKE YOURSELF AT HOME':'让界面更合心意'}</p><h2><span lang="en">English.</span><em lang="zh-CN">简体中文。</em></h2><p>${c.lang==='en'?'One click to change the language. Light or dark, quiet or colorful. Your workspace keeps its shape.':'一键切换语言。明暗、强调色与图表配色随你选择，熟悉的工作台依然熟悉。'}</p><div class="color-notes" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></div></section><section class="workflow wrap" id="workflow"><p class="eyebrow">${c.workflowKicker}</p><h2>${c.workflowTitle}</h2><div class="steps">${c.steps.map(([title,body],i)=>`<article><span class="step-number">0${i+1}</span><h3>${title}</h3><p>${body}</p></article>`).join('')}</div><div class="local-card">${svg('eye')}<div><h3>${c.localTitle}</h3><p>${c.localBody}</p></div><div class="local-tags">${c.localTags.map(t=>`<span>${t}</span>`).join('')}</div></div></section>
<section class="download wrap" id="download"><div class="download-glow" aria-hidden="true"></div><p class="eyebrow">AIEYES / DESKTOP</p><h2>${lines(c.downloadTitle)}</h2><p>${c.downloadBody}</p><div class="downloads">${c.packages.map((group,i)=>`<article class="download-card" id="download-${group.platform}"><div class="package-heading"><span class="os-mark" aria-hidden="true">${['⌘','⊞','◈'][i]}</span><div><h3>${group.title}</h3><p>${group.subtitle}</p></div></div><div class="package-buttons">${group.downloads.map(([id,label])=>`<a class="package-button" href="${track('download/'+id)}" data-track="download-${id.replaceAll('/','-')}">${svg('download')}<span>${label}</span></a>`).join('')}</div></article>`).join('')}</div>${c.packages.filter(group=>group.note).map(group=>`<div class="package-note" id="download-${group.platform}-note"><p><strong>${group.title}</strong> · ${escape(group.note)}</p><a class="button secondary" href="${repo}/issues" target="_blank" rel="noopener noreferrer">${escape(group.feedback)} ${svg('arrow')}</a></div>`).join('')}<a class="release-link" href="${track('download/latest')}" data-track="download-latest" target="_blank" rel="noopener noreferrer">${c.release} ${svg('arrow')}</a></section>
<section class="faq wrap"><div><p class="eyebrow">FAQ</p><h2>${c.faqTitle}</h2></div><div class="faq-list">${c.faq.map(([q,a])=>`<details><summary>${q}<span aria-hidden="true">${svg('plus')}</span></summary><p>${a}</p></details>`).join('')}</div></section>
</main><footer class="wrap"><div class="footer-top"><div><a class="brand" href="${c.lang==='en'?'/':zhPage}"><img src="/brand.png" alt="" width="28" height="28"><span>Aieyes</span></a><p>${c.footer}</p></div><div class="footer-links"><a href="https://2h3ngy4n.space/">2h3ngy4n</a><a href="https://ezq.2h3ngy4n.space/">EzQ</a><a href="${repo}/tree/main/docs">${c.docs}</a><a href="${repo}/issues">${c.issues}</a><a href="${track('github')}" data-track="github">GitHub ${svg('arrow')}</a></div></div><div class="footer-bottom"><span>Aieyes · macOS / Windows / Linux</span><a href="${repo}/blob/main/docs/desktop-pets.md" target="_blank" rel="noopener noreferrer">${c.attribution}</a></div></footer>
<dialog id="image-dialog" aria-label="${c.enlarge}"><button type="button" class="dialog-close" aria-label="${c.close}">${svg('close')}</button><img src="" alt=""></dialog></body></html>`;
}
fs.mkdirSync(out,{recursive:true});
fs.cpSync(path.join(source,'public'),out,{recursive:true});
// The interactive stage: the desktop frontend under /demo/app, and one stage description per language.
const demo=buildDemo({root,source,out}),stages={},stageVersion={};
for(const c of [en,zh]){
  const text=JSON.stringify(stages[c.lang]=stageData(c));
  stageVersion[c.lang]=createHash('sha256').update(text).digest('hex').slice(0,12);
  fs.writeFileSync(path.join(out,'demo',`stage.${c.lang}.json`),text);
}
fs.writeFileSync(path.join(out,'style.css'),fontCSS+fs.readFileSync(path.join(source,'style.css'),'utf8').replaceAll("'/pet-spritesheet.webp'",`'/pet-spritesheet.webp?v=${petVersion}'`));
fs.copyFileSync(path.join(source,'site.js'),path.join(out,'site.js'));
// Koromon's per-row durations drive the website frames directly from 1-koromon/stage.json.
let animation='\n/* Generated from Digimon Koromon (1-koromon/stage.json) frame durations. */\n';
for(const [sheetRow,[state,row]] of PET_ROWS.entries()){
  const durations=koromonMeta.rowDurationsMs[row],total=durations.reduce((sum,n)=>sum+n,0);let elapsed=0;
  // Hovering the hero pet plays the complete row.
  animation+=`.pet-${state}${state==='complete'?',.hero-pet:hover .animated-pet':''}{--row:${sheetRow};animation:pet-${state} ${total}ms steps(1,end) infinite}@keyframes pet-${state}{`;
  for(const [frame,duration] of durations.entries()){animation+=`${(elapsed/total*100).toFixed(6)}%{background-position-x:calc(var(--pet-size)*-${frame})}`;elapsed+=duration;}
  animation+='100%{background-position-x:0}}\n';
}
fs.appendFileSync(path.join(out,'style.css'),animation);
fs.writeFileSync(path.join(out,'pet-timing.json'),JSON.stringify({stage:DIGIMON_STAGE,cols:PET_COLS,rows:Object.fromEntries(PET_ROWS.map(([state,row],sheetRow)=>[state,{row,sheetRow,durations:koromonMeta.rowDurationsMs[row]}]))}));
fs.writeFileSync(path.join(out,'download-error.html'),`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Download — Aieyes</title><link rel="stylesheet" href="/style.css"><main class="not-found wrap"><h1>Aieyes</h1><p>The latest download is temporarily unavailable.</p><p lang="zh-CN">暂时无法获取最新安装包，请重试或打开发布页。</p><a class="button primary" href="">Retry / 重试</a><a class="button secondary" href="${repo}/releases/latest">Releases / 发布页</a></main></html>`);
fs.writeFileSync(path.join(out,'index.html'),page(en));
fs.mkdirSync(path.join(out,'zh-CN'),{recursive:true});fs.writeFileSync(path.join(out,'zh-CN/index.html'),page(zh));
fs.writeFileSync(path.join(out,'404.html'),`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>404 — Aieyes</title><link rel="stylesheet" href="/style.css"><main class="not-found wrap"><img src="/brand.png" width="64" height="64" alt="Aieyes"><h1>404</h1><p>${en.notFound}</p><a class="button primary" href="/">${en.back}</a><a href="${zhPage}">简体中文</a></main></html>`);
fs.writeFileSync(path.join(out,'robots.txt'),`User-agent: *\nAllow: /\nSitemap: ${origin}/sitemap.xml\n`);
fs.writeFileSync(path.join(out,'sitemap.xml'),`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${origin}/</loc></url><url><loc>${origin}${zhPage}</loc></url></urlset>`);
console.log('Built bilingual static site:',out);
