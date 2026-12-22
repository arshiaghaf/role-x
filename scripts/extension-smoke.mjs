/** Loads the unpacked build only in an ephemeral automated test browser.
 * All X content is fulfilled by synthetic local fixtures. */
import { chromiumOptions, evidenceDirectory } from './browser-fixture.mjs';
import {chromium} from 'playwright';
import {createHash} from 'node:crypto';
import {observedCompanies,companyUsers,avatarPng} from '../tests/company-avatar-fixture.mjs';
import {readFile,mkdtemp,rm,writeFile,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
const root=resolve(fileURLToPath(new URL('..',import.meta.url)));
const evidence = await evidenceDirectory('extension');
// Chromium derives the unpacked ID from the canonical filesystem path.
const extension=await realpath(resolve(root,process.env.X_ROLE_BUILD_DIR||'dist'));
const {version} = JSON.parse(await readFile(resolve(extension, 'manifest.json'), 'utf8'));
const extensionId=createHash('sha256').update(extension).digest('hex').slice(0,32).replace(/[0-9a-f]/g,c=>String.fromCharCode(97+parseInt(c,16)));
const publicProfileUrl='https://api.x.com/graphql/synthetic/UserByScreenName';
const avatarUrls=new Set(observedCompanies.map(c=>c.avatarUrl));
const profile = await mkdtemp(resolve(tmpdir(), 'x-role-extension-'));
let context;
try {
  context=await chromium.launchPersistentContext(profile,{
    headless:true,viewport:{width:1200,height:950},
    ...chromiumOptions,
    args:[`--disable-extensions-except=${extension}`,`--load-extension=${extension}`,'--disable-background-networking']
  });
  const errors=[],unexpected=[];
  let nativeVerifiedType;
  let nativeBio='Engineer at @OpenAI';
  let nativeCompanies=companyUsers;
  let nativeEgg;
  let html=await readFile(resolve(root,'tests/fixture.html'),'utf8');
  html=html.replace('<link rel="stylesheet" href="/dist/content.css">','').replace('<script src="/dist/content.js"></script>','');
  await context.route('https://**/*',route=>{
    const url=route.request().url();
    if(avatarUrls.has(url))return route.fulfill({contentType:'image/png',body:avatarPng,headers:{'access-control-allow-origin':'*'}});
    if(url==='https://x.com/fixture')return route.fulfill({contentType:'text/html',body:html});
    if(url==='https://x.com/dist/icons/icon64.png')return route.fulfill({contentType:'image/png',path:resolve(root,'public/icons/icon64.png')});
    if(url===publicProfileUrl)return route.fulfill({contentType:'application/json',headers:{'access-control-allow-origin':'https://x.com'},body:JSON.stringify({data:{user:{__typename:'User',core:{screen_name:'ada_local'},profile_bio:{description:nativeBio}}}})});
    if(url==='https://x.com/i/api/graphql/fixture/HomeTimeline')return route.fulfill({contentType:'application/json',body:JSON.stringify({data:{user:{__typename:'User',core:{screen_name:'ada_local'},profile_bio:{description:nativeBio},...(nativeVerifiedType?{verification:{verified_type:nativeVerifiedType}}:{})},companies:nativeCompanies,...(nativeEgg?{egg:nativeEgg}:{})}})});
    if(url==='https://x.com/i/api/graphql/fixture/HomeTimeline?cursor=next')return route.fulfill({contentType:'application/json',body:JSON.stringify({data:{user:{__typename:'User',core:{screen_name:'feed_mv3'},profile_bio:{description:'Developer Experience, SDKs @OpenAI'}}}})});
    if(url==='https://x.com/favicon.ico')return route.fulfill({status:204});
    unexpected.push(url);return route.abort();
  });
  // A chrome.storage write already queued by a tab may finish after a clear
  // even when that tab has closed. Only options pages are open in this test,
  // so an X content tab cannot repair the simulated replay behind our backs.
  const clearOptions=await context.newPage();clearOptions.on('pageerror',e=>errors.push(e.message));
  const countOptions=await context.newPage();countOptions.on('pageerror',e=>errors.push(e.message));
  const optionsUrl=`chrome-extension://${extensionId}/options.html`;
  for (const legacy of [false, true]) {
    const onboarding=await context.newPage();
    const x=await context.newPage();
    try {
      await onboarding.goto(`chrome-extension://${extensionId}/popup.html`);
      const expected = legacy ? {
        xRoleSettings:{enabled:true,showRole:false},
        xRoleCache:[{handle:'legacy',bio:'Engineer at @OpenAI',observedAt:Date.now()-20}],
        xRoleCompanyAvatars:[{handle:'openai',avatarUrl:observedCompanies[0].avatarUrl,observedAt:Date.now()-20}],
        xRoleEasterEggIdentity:[{handle:'elonmusk',accountId:'44196397',observedAt:Date.now()-20}]
      } : {};
      await onboarding.evaluate(async data=>{
        await chrome.storage.local.clear();
        if(Object.keys(data).length) await chrome.storage.local.set(data);
      },expected);
      await onboarding.reload();
      const enable=onboarding.getByRole('button',{name:'Enable Role-X',exact:true});
      await enable.waitFor();
      await x.goto('https://x.com/fixture');
      await x.waitForFunction(()=>document.documentElement.dataset.xRoleState==='paused');
      await x.evaluate(async url=>{
        window.__preConsentRelays=0;
        window.addEventListener('x-role:profiles',()=>window.__preConsentRelays++);
        await (await fetch(url)).json();
        await (await fetch('/i/api/graphql/fixture/HomeTimeline')).json();
      },publicProfileUrl);
      await x.waitForTimeout(550);
      assert.equal(await x.evaluate(()=>window.__preConsentRelays),0);
      assert.equal(await x.locator('.x-role-badge').count(),0);
      assert.deepEqual(await onboarding.evaluate(()=>chrome.storage.local.get(null)),expected);
      assert.equal(await onboarding.locator('#cache-total').isVisible(),false);
      await enable.click();
      await onboarding.getByRole('status').filter({hasText:'Role-X enabled'}).waitFor();
      await x.waitForFunction(()=>document.documentElement.dataset.xRoleState==='active');
      await x.evaluate(async url=>{await (await fetch(url)).json();},publicProfileUrl);
      await x.locator('.x-role-badge[data-handle="ada_local"]').waitFor();
      await onboarding.waitForFunction(async()=>{
        const {xRoleSettings,xRoleCache}=await chrome.storage.local.get(['xRoleSettings','xRoleCache']);
        return xRoleSettings?.consentGranted===true && xRoleCache?.some(record=>record.handle==='ada_local');
      });
      assert.equal((await onboarding.evaluate(()=>chrome.storage.local.get('xRoleSettings'))).xRoleSettings.showRole,!legacy);
      await onboarding.getByRole('checkbox',{name:'Enable Role-X'}).uncheck();
      await x.waitForFunction(()=>document.documentElement.dataset.xRoleState==='paused');
      await onboarding.reload();
      await onboarding.getByRole('heading',{name:'Role-X is paused'}).waitFor();
      assert.deepEqual((await onboarding.evaluate(()=>chrome.storage.local.get('xRoleSettings'))).xRoleSettings,{consentGranted:true,enabled:false,showRole:!legacy});
    } finally {
      await x.close();
      await onboarding.close();
    }
  }
  try {
    await clearOptions.goto(optionsUrl);
    await clearOptions.evaluate(async()=>{
      await chrome.storage.local.clear();
      await chrome.storage.local.set({xRoleSettings:{consentGranted:true,enabled:true,showRole:true}});
    });
    await clearOptions.getByRole('button',{name:'Clear bios'}).click();
    await clearOptions.getByRole('status').filter({hasText:'Saved bios cleared'}).waitFor();
    const {xRoleCacheClearedAt:clearAt}=await clearOptions.evaluate(()=>chrome.storage.local.get('xRoleCacheClearedAt'));
    assert.ok(Number.isFinite(clearAt));
    await clearOptions.waitForFunction(clearAt=>Date.now()>clearAt,clearAt);
    const freshAt=await clearOptions.evaluate(async clearAt=>{
      const freshAt=Date.now();
      await chrome.storage.local.set({xRoleCache:[
        {handle:'stale_count',bio:'Engineer at @OpenAI',observedAt:clearAt},
        {handle:'fresh_count',bio:'Designer at @Figma',observedAt:freshAt},
      ]});
      return freshAt;
    },clearAt);
    await countOptions.goto(optionsUrl);
    for(const options of [clearOptions,countOptions]){
      await options.waitForFunction(()=>document.getElementById('cache-count').textContent==='1',null,{timeout:2000});
    }
    // React even when only the marker changes (Chrome reports changed keys).
    await clearOptions.evaluate(freshAt=>chrome.storage.local.set({xRoleCacheClearedAt:freshAt}),freshAt);
    for(const options of [clearOptions,countOptions]){
      await options.waitForFunction(()=>document.getElementById('cache-count').textContent==='0',null,{timeout:2000});
    }
    await clearOptions.getByRole('button',{name:'Clear bios'}).click();
    await clearOptions.getByRole('status').filter({hasText:'Saved bios cleared'}).waitFor();
  } finally {
    await countOptions.close();await clearOptions.close();
  }
  const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
  await page.goto('https://x.com/fixture');
  const cora=page.locator('.x-role-badge[data-handle="cora_local"]');await cora.first().waitFor();assert.equal(await cora.count(),2);
  assert.equal(await page.locator('.x-role-badge[data-handle="ada_local"]').count(),0);
  // Make exactly one synthetic cross-origin request from page code. The
  // packaged extension sees its already-read JSON without api.x.com access.
  await page.evaluate(async url=>{const response=await fetch(url);await response.json();}, publicProfileUrl);
  const ada=page.locator('.x-role-badge[data-handle="ada_local"]');await ada.waitFor();
  assert.equal(await ada.getAttribute('data-x-role-version'),version);
  assert.equal(await ada.getAttribute('data-size'),'small');
  assert.equal(await ada.locator('.x-hover-hint,.x-sep').count(),0);
  // X can report the checkmark without including the bio again.
  nativeBio=undefined;nativeVerifiedType='Business';
  await page.evaluate(async()=>{await (await fetch('/i/api/graphql/fixture/HomeTimeline')).json();});
  await page.waitForFunction(()=>!document.querySelector('.x-role-badge[data-handle="ada_local"]'));
  nativeVerifiedType=undefined;
  await page.evaluate(async()=>{await (await fetch('/i/api/graphql/fixture/HomeTimeline')).json();});
  assert.equal(await ada.count(),0);
  nativeVerifiedType='Blue';
  await page.evaluate(async()=>{await (await fetch('/i/api/graphql/fixture/HomeTimeline')).json();});
  await ada.waitFor();assert.match(await ada.getByRole('button').getAttribute('aria-label'),/Engineer at OpenAI/);
  nativeBio='founder mode @OpenAI | ex @huggingface';
  await page.evaluate(async()=>{await (await fetch('/i/api/graphql/fixture/HomeTimeline')).json();});
  await page.waitForFunction(()=>document.querySelector('.x-role-badge[data-handle="ada_local"]')&&!document.querySelector('.x-role-badge[data-handle="ada_local"] .x-role-role'));
  assert.match(await ada.getByRole('button').getAttribute('aria-label'),/OpenAI/);assert.doesNotMatch(await ada.getByRole('button').getAttribute('aria-label'),/founder|mode|huggingface/i);
  for(const [bio,role,assets] of [
    ['Plugins, MCP, Skills at @OpenAI. Previously @Google','Plugins, MCP, Skills',['openai.png']],
    ['product @chatgpt, people-first','Product',['openai.png']],
    ['head of design @x & @spacexsi','Head of Design',['x.png','xsi.png']],
    ['Head of dev ex @OpenAI','Head of Developer Experience',['openai.png']],
    ['Customer Support @OpenAI','Customer Support',['openai.png']],
    ['Laid-off Engineer at Figma | Designer at OpenAI','Designer',['openai.png']],
    ['Engineer at OpenAI | Proud of my daughter, a Research Scientist at Figma','Engineer',['openai.png']],
    ['Engineer @OpenAI | I write satire','Engineer',['openai.png']],
  ]){
    nativeBio=bio;await page.evaluate(async()=>{await (await fetch('/i/api/graphql/fixture/HomeTimeline')).json();});
    await page.waitForFunction(role=>document.querySelector('.x-role-badge[data-handle="ada_local"] .x-role-role')?.textContent===role,role);
    assert.deepEqual(await ada.locator('.x-role-role').allTextContents(),[role]);
    const sources=await ada.locator('img').evaluateAll(images=>images.map(image=>image.getAttribute('src').split('/').at(-1)));assert.deepEqual(sources,assets);
    for(const image of await ada.locator('img').all())await image.evaluate(img=>img.decode());
  }
  for(const bio of ['Engineer @OpenAI, I write satire','Engineer @OpenAI, fighting fake reviews','Engineer @OpenAI, satire writer']){
    nativeBio='Designer at @Figma';await page.evaluate(async()=>{await (await fetch('/i/api/graphql/fixture/HomeTimeline')).json();});
    await page.waitForFunction(()=>document.querySelector('.x-role-badge[data-handle="ada_local"] .x-role-role')?.textContent==='Designer');
    nativeBio=bio;await page.evaluate(async()=>{await (await fetch('/i/api/graphql/fixture/HomeTimeline')).json();});
    await page.waitForFunction(()=>document.querySelector('.x-role-badge[data-handle="ada_local"] .x-role-role')?.textContent==='Engineer');
    assert.match(await ada.getByRole('button').getAttribute('aria-label'),/Engineer at OpenAI/);
  }
  for(const bio of ['Weekend warrior @OpenAI','Hobbyist at @ChatGPT','Reading about Engineer at @ChatGPT','Engineer @OpenAI, fake role','Engineer @OpenAI, parody account','Engineer @OpenAI, I am not affiliated','Community Ambassador @OpenAI','@SpaceXSI Ambassador','Future Codex DX\n@OpenAI','Incoming Post-training\n@OpenAI','fan of browsers & browser use for Codex & ChatGPT\n@openai','Future director | product design | tesla']){
    nativeBio='Engineer at @OpenAI';await page.evaluate(async()=>{await (await fetch('/i/api/graphql/fixture/HomeTimeline')).json();});
    await page.waitForFunction(()=>document.querySelector('.x-role-badge[data-handle="ada_local"] .x-role-role')?.textContent==='Engineer');
    nativeBio=bio;await page.evaluate(async()=>{await (await fetch('/i/api/graphql/fixture/HomeTimeline')).json();});
    await page.waitForFunction(()=>!document.querySelector('.x-role-badge[data-handle="ada_local"]'));
  }
  nativeBio='AI Architect at @QuartzFields, @SpaceXSI Ambassador, Claude Community Ambassador, Founder of Indigo Harbor. Often found hiking or drawing maps.';
  await page.evaluate(async()=>{await (await fetch('/i/api/graphql/fixture/HomeTimeline')).json();});
  await page.waitForFunction(()=>document.querySelector('.x-role-badge[data-handle="ada_local"] .x-role-role')?.textContent==='AI Architect');
  assert.deepEqual(await ada.locator('.x-role-role').allTextContents(),['AI Architect','Founder']);assert.equal(await ada.locator('img').count(),0);
  assert.match(await ada.innerText(),/QuartzFields/);assert.match(await ada.innerText(),/Indigo Harbor/);
  assert.doesNotMatch(await ada.getByRole('button').getAttribute('aria-label'),/SpaceX|Anthropic|Ambassador/);
  nativeBio='Engineer at @OpenAI';await page.evaluate(async()=>{await (await fetch('/i/api/graphql/fixture/HomeTimeline')).json();});
  await page.waitForFunction(()=>document.querySelector('.x-role-badge[data-handle="ada_local"] .x-role-role')?.textContent==='Engineer');
  const logo=ada.locator('img');const url=await logo.getAttribute('src');assert.match(url,/^https:\/\/pbs\.twimg\.com\/profile_images\/123\/openai\.png$/);await logo.evaluate(img=>img.decode());
  await ada.getByRole('button').click();await page.locator('#x-role-details:visible').waitFor();assert.match(await page.locator('#x-role-details').innerText(),/OpenAI/);
  await page.keyboard.press('Escape');
  nativeBio='creator product @X';await page.evaluate(async()=>{await(await fetch('/i/api/graphql/fixture/HomeTimeline')).json();});
  await page.waitForFunction(()=>document.querySelector('.x-role-badge[data-handle="ada_local"] .x-role-role')?.textContent==='Creator Product');
  assert.match(await ada.locator('img').getAttribute('src'),/\/x\.png$/);
  nativeBio='Editor at @MacRumors';await page.evaluate(async()=>{await(await fetch('/i/api/graphql/fixture/HomeTimeline')).json();});
  await page.waitForFunction(()=>document.querySelector('.x-role-badge[data-handle="ada_local"] .x-role-role')?.textContent==='Editor');
  assert.match(await ada.locator('img').getAttribute('src'),/\/macrumors\.png$/);
  nativeBio='Engineer @OpenAI';await page.evaluate(async()=>{await(await fetch('/i/api/graphql/fixture/HomeTimeline')).json();});
  await page.waitForFunction(()=>document.querySelector('.x-role-badge[data-handle="ada_local"] .x-role-role')?.textContent==='Engineer');
  nativeCompanies=[{__typename:'User',rest_id:'1000',core:{screen_name:'OpenAI'},avatar:{image_url:observedCompanies.find(c=>c.handle==='Apple').avatarUrl}}];
  await page.evaluate(async()=>{await(await fetch('/i/api/graphql/fixture/HomeTimeline')).json();});
  await page.waitForFunction(()=>document.querySelector('.x-role-badge[data-handle="ada_local"] img')?.getAttribute('src')?.endsWith('/apple.png'));
  nativeCompanies=[{__typename:'User',rest_id:'1000',core:{screen_name:'OpenAI'},avatar:{image_url:null}}];
  await page.evaluate(async()=>{await(await fetch('/i/api/graphql/fixture/HomeTimeline')).json();});
  await page.waitForFunction(()=>!document.querySelector('.x-role-badge[data-handle="ada_local"] img'));assert.match(await ada.innerText(),/OpenAI/);
  nativeCompanies=companyUsers;await page.evaluate(async()=>{await(await fetch('/i/api/graphql/fixture/HomeTimeline')).json();});
  await page.waitForFunction(()=>!!document.querySelector('.x-role-badge[data-handle="ada_local"] img'));

  // An uncatalogued Business handle can be reused by a different account.
  // Only the previously observed company's logo may be shown.
  const helioAvatar=observedCompanies.find(c=>c.handle==='Apple').avatarUrl;
  const helio=(rest_id,verified_type)=>({__typename:'User',rest_id,core:{screen_name:'HelioStudio'},avatar:{image_url:helioAvatar},
    ...(verified_type?{verification:{verified_type}}:{})});
  nativeBio='Engineer at @HelioStudio';nativeCompanies=[helio('3300','Business')];
  await page.evaluate(async()=>{await(await fetch('/i/api/graphql/fixture/HomeTimeline')).json();});
  await page.waitForFunction(url=>document.querySelector('.x-role-badge[data-handle="ada_local"] img')?.getAttribute('src')===url,helioAvatar);
  nativeCompanies=[helio('3300')];
  await page.evaluate(async()=>{await(await fetch('/i/api/graphql/fixture/HomeTimeline')).json();});
  assert.equal(await ada.locator('img').getAttribute('src'),helioAvatar);
  nativeCompanies=[helio('3301')];
  await page.evaluate(async()=>{await(await fetch('/i/api/graphql/fixture/HomeTimeline')).json();});
  await page.waitForFunction(()=>!document.querySelector('.x-role-badge[data-handle="ada_local"] img'));
  assert.match(await ada.getByRole('button').getAttribute('aria-label'),/HelioStudio/i);
  nativeCompanies=companyUsers;

  // Explicit user-reported structured bios traverse native capture, cache and renderer.
  for (const [bio,company,role] of [
    ['VP @ Meta','Meta','VP'], ['Semi @ Tesla','Tesla','Semi'], ['Dots\n@OpenAI','OpenAI','Dots'], ['mts @ Meta','Meta','MTS'], ['VP@Meta','Meta','VP'],
    ['Codex + ChatGPT Work\n@openai','OpenAI','Codex + ChatGPT Work'],
    ['Codex DX\n@Openai','OpenAI','Codex Developer Experience'],
    ['shipping at openai','OpenAI',undefined],
    ['browsers & browser use for Codex & ChatGPT\n@openai','OpenAI','Browser & Browser Use'],
    ['director | product design | tesla','Tesla','Director, Product Design'],
    ['Post-training\n@OpenAI','OpenAI','Post-training'],
    ['Leading Self-Driving @Tesla','Tesla','Leading Self-Driving'],
    ['Leading AI @Tesla','Tesla','Leading AI'],
    ['Manufacturing at Tesla','Tesla','Manufacturing'],
    ['Ops @ Tesla, DJ @ night','Tesla','Operations'],
    ['Vehicle Service @Tesla','Tesla','Vehicle Service'],
    ['Software @ Tesla Optimus.','Tesla','Software'],
  ]) {
    nativeBio=bio;await page.evaluate(async()=>{await(await fetch('/i/api/graphql/fixture/HomeTimeline')).json();});
    await page.waitForFunction(({company,role})=>{const badge=document.querySelector('.x-role-badge[data-handle="ada_local"]');return badge?.querySelector('button')?.getAttribute('aria-label')?.includes(company)&&badge.querySelector('.x-role-role')?.textContent===role;},{company,role});
    assert.deepEqual(await ada.locator('.x-role-role').allTextContents(),role?[role]:[],bio);
    assert.equal(await ada.locator('img').count(),1,bio);
    assert.match(await ada.getByRole('button').getAttribute('aria-label'),new RegExp(company));
  }
  // This author has no visible profile bio or prior cache. The host's own body
  // shim bypasses prototype reader taps, so only completion capture can label it.
  await page.evaluate(()=>new Promise((resolve,reject)=>{
    const body={data:{user:{__typename:'User',core:{screen_name:'feed_mv3'},profile_bio:{description:'Developer Experience, SDKs @OpenAI'}}}};
    const xhr=new XMLHttpRequest();xhr.open('GET','/i/api/graphql/fixture/HomeTimeline?cursor=next');xhr.responseType='json';
    Object.defineProperty(xhr,'responseText',{get:()=>JSON.stringify(body)});
    xhr.onload=()=>{
      const user=JSON.parse(xhr.responseText).data.user;
      const article=document.createElement('article');article.dataset.testid='tweet';
      article.innerHTML='<div data-testid="User-Name"><a href="/feed_mv3">Feed MV3</a><span><a href="/feed_mv3"><span>@feed_mv3</span></a></span></div><div data-testid="tweetText">Cold synthetic cursor author</div>';
      document.getElementById('timeline').append(article);resolve(user.core.screen_name);
    };xhr.onerror=reject;xhr.send();
  }));
  const feed=page.locator('.x-role-badge[data-handle="feed_mv3"]');await feed.waitFor();
  assert.match(await feed.getByRole('button').getAttribute('aria-label'),/Developer Experience at OpenAI/);
  assert.equal(await page.locator('[data-testid="UserDescription"]').filter({hasText:'SDKs'}).count(),0);
  // A fresh organization and work area, absent from the bundled logo catalog,
  // must pass through the real isolated content/cache pipeline without lookup.
  await page.evaluate(()=>{
    const profile=document.createElement('section');profile.id='unknown-mv3-profile';
    profile.innerHTML='<div data-testid="UserName"><div dir="ltr">Unknown MV3</div><div><span>@unknown_mv3</span></div></div><div data-testid="UserDescription">Avionics at Cascade Flight Systems</div>';
    document.querySelector('main').prepend(profile);
  });
  const unknown=page.locator('.x-role-badge[data-handle="unknown_mv3"]');await unknown.waitFor();
  assert.match(await unknown.innerText(),/Cascade Flight Systems/);
  assert.equal(await unknown.locator('img').count(),0);
  await unknown.getByRole('button').click();await page.locator('#x-role-details:visible').waitFor();
  assert.equal(await page.locator('#x-role-details .x-role-company-name').innerText(),'Cascade Flight Systems');
  assert.equal(await page.locator('#x-role-details .x-role-company-role').innerText(),'Avionics');
  await page.keyboard.press('Escape');
  // An identity-only native User result is separate from bio-derived claims.
  await page.evaluate(()=>{
    const section=document.createElement('section');section.id='egg-profile';
    section.innerHTML='<div data-testid="UserName"><div dir="ltr">Elon Musk</div><div><span>@elonmusk</span></div></div>';
    document.querySelector('main').prepend(section);
  });
  const egg=page.locator('.x-role-badge[data-handle="elonmusk"]');assert.equal(await egg.count(),0);
  nativeEgg={__typename:'User',rest_id:'999999',core:{screen_name:'elonmusk'}};
  await page.evaluate(async()=>{await(await fetch('/i/api/graphql/fixture/HomeTimeline')).json();});
  await page.waitForTimeout(250);assert.equal(await egg.count(),0);
  nativeEgg={__typename:'User',rest_id:'44196397',core:{screen_name:'elonmusk'}};
  await page.evaluate(async()=>{await(await fetch('/i/api/graphql/fixture/HomeTimeline')).json();});
  await egg.waitFor();assert.match(await egg.innerText(),/Technoking/);assert.equal(await egg.locator('.x-role-role').innerText(),'Technoking');assert.equal(await egg.locator('.x-role-company-overflow,.x-role-easter-title,.x-role-easter-label').count(),0);
  assert.doesNotMatch(await egg.getByRole('button').getAttribute('aria-label'),/xSI|SpaceXSI/);
  assert.match(await egg.getByRole('button').getAttribute('aria-label'),/Tesla.*SpaceX.*Neuralink.*Starlink.*X.*The Boring Company/);
  await egg.getByRole('button').click();await page.locator('#x-role-details:visible').waitFor();
  assert.match(await page.locator('#x-role-details').innerText(),/Unverified/);
  assert.equal(await page.locator('#x-role-details .x-role-association-description,#x-role-details .x-role-association-service').count(),0);
  assert.doesNotMatch(await page.locator('#x-role-details').innerText(),/operated by SpaceX|Electric vehicles|Brain-computer|Satellite internet|Social media|Artificial intelligence|Tunnels/);
  assert.doesNotMatch(await page.locator('#x-role-details').innerText(),/Easter egg|Curated|Special.case|Not bio-derived|Self-described|Observed public bio|employment verification/);
  await page.keyboard.press('Escape');
  nativeEgg={__typename:'User',rest_id:'999999',core:{screen_name:'elonmusk'}};
  await page.evaluate(async()=>{await(await fetch('/i/api/graphql/fixture/HomeTimeline')).json();});
  await page.waitForFunction(()=>!document.querySelector('.x-role-badge[data-handle="elonmusk"]'));
  nativeEgg={__typename:'User',rest_id:'44196397',core:{screen_name:'elonmusk'}};
  await page.evaluate(async()=>{await(await fetch('/i/api/graphql/fixture/HomeTimeline')).json();});
  await egg.waitFor();
  for (const reverse of [false,true]) {
    const exact={__typename:'User',rest_id:'44196397',core:{screen_name:'elonmusk'}};
    const mismatch={__typename:'User',rest_id:'999999',core:{screen_name:'elonmusk'}};
    nativeEgg=reverse?[exact,mismatch]:[mismatch,exact];
    await page.evaluate(async()=>{await(await fetch('/i/api/graphql/fixture/HomeTimeline')).json();});
    await page.waitForFunction(()=>!document.querySelector('.x-role-badge[data-handle="elonmusk"]'));
    nativeEgg=exact;await page.evaluate(async()=>{await(await fetch('/i/api/graphql/fixture/HomeTimeline')).json();});
    await egg.waitFor();
  }
  const settings=await context.newPage();settings.on('pageerror',e=>errors.push(e.message));
  await settings.goto(`chrome-extension://${extensionId}/options.html`);
  const about=settings.locator('details').filter({hasText:'About Role-X'});
  await about.locator('summary').click();
  const policyOpened=context.waitForEvent('page');
  await about.getByRole('link',{name:'Privacy policy'}).click();
  const privacyPage=await policyOpened;
  await privacyPage.waitForLoadState();
  assert.match(await privacyPage.locator('body').innerText(),/Role-X privacy/);
  await privacyPage.close();
  await about.locator('summary').click();
  await settings.getByRole('heading',{name:'Role-X',exact:true,level:1}).waitFor();
  const settingsDesignChecks=[];
  await settings.evaluate(()=>chrome.storage.local.set({xRoleSettings:{consentGranted:true,enabled:true,showRole:true,size:'large',background:false,showInfoIcon:true,hovercardTrigger:'click',theme:'light'},unrelatedSetting:'preserved'}));
  await settings.reload();await settings.locator('[name=enabled]:not(:disabled)').waitFor();
  assert.equal(await settings.locator('select,[name=background],[name=showInfoIcon],#preview-info').count(),0);
  assert.equal(await settings.getByRole('img',{name:'Fictional company logo'}).count(),1);
  assert.equal(await settings.locator('#preview-role').innerText(),'Designer');
  assert.equal(await settings.locator('#preview-badge img').count(),0);
  assert.equal(await settings.locator('.preview-company svg').count(),1);
  assert.equal(await settings.locator('#preview-badge').getAttribute('data-size'),'small');assert.equal(await settings.locator('#preview-badge').getAttribute('data-background'),'true');
  const baseline=await settings.evaluate(()=>Object.fromEntries([...document.querySelectorAll('input,select')].map(el=>[el.name,el instanceof HTMLInputElement?el.checked:el.value])));
  // All controls retain their native keyboard sequence and a visible focus ring.
  for(const name of ['enabled','showRole']){
    await settings.keyboard.press('Tab');
    assert.equal(await settings.evaluate(()=>document.activeElement?.getAttribute('name')),name);
    const focus=await settings.evaluate(()=>{const el=document.activeElement;const ring=el instanceof HTMLInputElement?el.nextElementSibling:el;return {visible:el.matches(':focus-visible'),style:getComputedStyle(ring).outlineStyle,width:parseFloat(getComputedStyle(ring).outlineWidth)};});
    assert.equal(focus.visible,true,name);assert.equal(focus.style,'solid',name);assert.ok(focus.width>=2,name);
  }
  await settings.getByRole('checkbox',{name:'Enable Role-X'}).focus();await settings.keyboard.press('Space');
  await settings.getByRole('heading',{name:'Role-X is paused',exact:true}).waitFor();
  await settings.getByRole('status').filter({hasText:'Saved on this device'}).waitFor();
  assert.equal((await settings.evaluate(()=>chrome.storage.local.get('xRoleSettings'))).xRoleSettings.enabled,false);
  await settings.keyboard.press('Space');await settings.getByRole('heading',{name:'Role-X is on',exact:true}).waitFor();
  settingsDesignChecks.push('Settings keyboard order and focus rings work for every control; Space pauses and resumes through real local persistence');
  const contrastByTheme={};
  for(const theme of ['dark','light']){
    await settings.emulateMedia({colorScheme:theme});
    await settings.waitForFunction(theme=>document.documentElement.dataset.xRoleTheme===theme,theme);
    await settings.screenshot({path:resolve(evidence,`settings-redesign-${theme}.png`),fullPage:true,animations:'disabled'});
    const ratios=await settings.evaluate(()=>{
      const rgb=v=>(v.match(/[\d.]+/g)||[]).slice(0,3).map(Number);
      const l=c=>c.map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4}).reduce((a,v,i)=>a+v*[.2126,.7152,.0722][i],0);
      return [...document.querySelectorAll('h1,h2,legend,.control-row,.hint,.cache-caption,.local-tag,select,.version')].map(el=>{
        let node=el,bg;
        while(node){const color=getComputedStyle(node).backgroundColor;const parts=color.match(/[\d.]+/g)||[];if(parts.length===3||(parts.length===4&&Number(parts[3])===1)){bg=rgb(color);break;}node=node.parentElement;}
        const a=l(rgb(getComputedStyle(el).color)),b=l(bg||[255,255,255]);return {text:el.textContent.trim().slice(0,40),ratio:(Math.max(a,b)+.05)/(Math.min(a,b)+.05)};
      });
    });
    for(const item of ratios)assert.ok(item.ratio>=4.5,`${theme} ${item.text}: ${item.ratio}`);
    contrastByTheme[theme]=Math.min(...ratios.map(item=>item.ratio));
  }
  await settings.emulateMedia({colorScheme:'dark'});await settings.waitForFunction(()=>document.documentElement.dataset.xRoleTheme==='dark');
  await settings.emulateMedia({colorScheme:'light'});await settings.waitForFunction(()=>document.documentElement.dataset.xRoleTheme==='light');
  await settings.emulateMedia({reducedMotion:'reduce'});
  assert.equal(await settings.locator('.toggle-track').first().evaluate(el=>getComputedStyle(el,'::before').transitionDuration),'0s');
  await settings.emulateMedia({reducedMotion:'no-preference'});
  for(const duration of await settings.locator('.toggle-track').first().evaluate(el=>getComputedStyle(el,'::before').transitionDuration.split(',').map(v=>parseFloat(v))))assert.ok(duration<.3);
  for(const width of [320,380,1100]){await settings.setViewportSize({width,height:800});assert.equal(await settings.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,`settings overflow ${width}`);}
  settingsDesignChecks.push(`Settings light/dark text contrast meets 4.5:1 (minimum ${contrastByTheme.dark.toFixed(2)} dark, ${contrastByTheme.light.toFixed(2)} light), System theme changes respond automatically, reduced motion removes transitions, and 320/380/1100px layouts do not overflow`);
  await settings.getByLabel('Show role beside company').uncheck();
  await settings.getByRole('status').filter({hasText:'Saved on this device'}).waitFor();
  await settings.reload();await settings.locator('[name=enabled]:not(:disabled)').waitFor();
  assert.deepEqual(await settings.evaluate(()=>Object.fromEntries([...document.querySelectorAll('input')].map(el=>[el.name,el.checked]))),{enabled:true,showRole:false});
  const storedSettings=await settings.evaluate(()=>chrome.storage.local.get(['xRoleSettings','unrelatedSetting']));
  assert.deepEqual(storedSettings,{xRoleSettings:{consentGranted:true,enabled:true,showRole:false},unrelatedSetting:'preserved'});
  assert.equal(await settings.locator('#preview-role').textContent(),'');assert.equal(await settings.locator('#preview-badge').getAttribute('data-background'),'true');assert.equal(await settings.locator('#preview-badge').getAttribute('data-size'),'small');
  await settings.getByText('About Role-X',{exact:true}).press('Enter');assert.equal(await settings.locator('details').getAttribute('open'),'');
  assert.doesNotMatch(await settings.locator('body').innerText(),/X[- ]Posed|xaitax|Alexander Hagenah/);
  for(const name of ['enabled','showRole'])await settings.locator(`[name=${name}]`).setChecked(baseline[name]);
  await settings.getByRole('status').filter({hasText:'Saved on this device'}).waitFor();
  settingsDesignChecks.push('Only Pause and role visibility remain customizable and persist; old appearance choices are ignored, saved settings contain no removed fields, and unrelated local keys survive');
  let storedUnknown;
  for(let attempt=0;attempt<60;attempt++){
    const stored=await settings.evaluate(()=>chrome.storage.local.get('xRoleCache'));
    storedUnknown=stored.xRoleCache?.find(record=>record.handle==='unknown_mv3');
    if(storedUnknown)break;
    await new Promise(resolve=>setTimeout(resolve,50));
  }
  assert.equal(storedUnknown?.affiliations[0]?.company?.name,'Cascade Flight Systems');
  const helioStorage=await settings.evaluate(()=>chrome.storage.local.get('xRoleCompanyAvatars'));
  const erased=helioStorage.xRoleCompanyAvatars.find(entry=>entry.handle==='heliostudio');
  assert.deepEqual(Object.keys(erased).sort(),['avatarUrl','handle','identityInvalidated','observedAt']);
  assert.equal(erased.avatarUrl,null);
  assert.equal(erased.identityInvalidated,true);
  const eggStorage=await settings.evaluate(()=>chrome.storage.local.get(['xRoleCache','xRoleEasterEggIdentity']));
  assert.equal(eggStorage.xRoleCache.some(record=>record.handle==='elonmusk'),false);
  assert.equal(eggStorage.xRoleEasterEggIdentity[0].accountId,'44196397');
  await page.reload();
  await page.evaluate(()=>{const section=document.createElement('section');section.innerHTML='<div data-testid="UserName"><div dir="ltr">Elon Musk</div><div><span>@elonmusk</span></div></div>';document.querySelector('main').prepend(section);});
  await egg.waitFor();
  await settings.getByLabel('Show role beside company').uncheck();
  await settings.getByRole('status').filter({hasText:'Saved on this device'}).waitFor();
  await page.waitForFunction(()=>document.querySelectorAll('.x-role-role').length===0);
  await settings.getByRole('button',{name:'Clear bios'}).click();await settings.getByRole('status').filter({hasText:'Saved bios cleared'}).waitFor();
  await page.waitForFunction(()=>document.querySelectorAll('.x-role-badge').length===0);
  assert.deepEqual((await settings.evaluate(()=>chrome.storage.local.get('xRoleEasterEggIdentity'))).xRoleEasterEggIdentity,[]);
  await settings.getByRole('checkbox',{name:'Enable Role-X'}).uncheck();await settings.getByRole('status').filter({hasText:'Saved on this device'}).waitFor();
  await page.getByRole('button',{name:'Observe bios'}).click();await page.waitForTimeout(250);assert.equal(await page.locator('.x-role-badge').count(),0);
  // A secondary options tab must never undo Pause with its stale role toggle.
  const otherSettings=await context.newPage();
  try {
    await otherSettings.goto(settings.url());
    await settings.evaluate(()=>chrome.storage.local.set({xRoleSettings:{consentGranted:true,enabled:true,showRole:true}}));
    for(const tab of [settings,otherSettings]){
      await tab.waitForFunction(()=>['enabled','showRole'].every(key=>{
        const input=document.querySelector('[name="'+key+'"]');return input && !input.disabled && input.checked;
      }));
    }
    await Promise.all([
      settings.evaluate(()=>document.querySelector('[name="enabled"]').click()),
      otherSettings.evaluate(()=>document.querySelector('[name="showRole"]').click())
    ]);
    for(const tab of [settings,otherSettings]){
      await tab.waitForFunction(async()=>{
        const prefs=(await chrome.storage.local.get('xRoleSettings')).xRoleSettings;
        return prefs?.enabled===false && prefs.showRole===false &&
          ['enabled','showRole'].every(key=>!document.querySelector('[name="'+key+'"]').checked);
      });
    }
  } finally { await otherSettings.close(); }
  await settings.screenshot({path:resolve(evidence,'extension-settings.png'),fullPage:true});
  // Reload the actual extension in this disposable profile, rather than only
  // simulating rejected APIs. An existing tab retains its old isolated world;
  // The command-line-loaded test extension is unloaded by runtime.reload();
  // this checks the real stale-context boundary, not automatic reinjection.
  await settings.getByRole('checkbox',{name:'Enable Role-X'}).check();
  await settings.getByRole('status').filter({hasText:'Saved on this device'}).waitFor();
  await page.reload();await cora.first().waitFor();
  let cacheBeforeReload;
  for(let attempt=0;attempt<60;attempt++){
    cacheBeforeReload=await settings.evaluate(()=>chrome.storage.local.get(['xRoleCache','xRoleSettings']));
    if(cacheBeforeReload.xRoleCache?.length)break;
    await new Promise(resolve=>setTimeout(resolve,50));
  }
  assert.ok(cacheBeforeReload.xRoleCache.length>0);
  await settings.evaluate(()=>{setTimeout(()=>chrome.runtime.reload(),0);});
  await page.getByRole('button',{name:'Light / dark',exact:true}).click();
  await page.waitForFunction(()=>document.documentElement.dataset.xRoleState==='invalidated');
  assert.equal(await page.locator('.x-role-badge,#x-role-details:visible').count(),0);
  await page.getByRole('button',{name:'Observe bios',exact:true}).click();
  assert.equal(await page.locator('.x-role-badge').count(),0);
  assert.equal(await page.locator('body').evaluate(e=>e.classList.contains('light')),true);
  assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[]);
  const result={browser:context.browser()?.version(),extensionId,checks:['Real MV3 manifest loaded in disposable profile','Isolated content reads visible public bios','MAIN passive response relay reaches isolated content','Cold native XHR completion with an instance body shim labels a cursor author without visiting a profile','Observed public company avatar decodes','Real storage settings update open X fixture','Clear removes open badges and persisted cache','Paused extension ignores relay','No page errors or unexpected external requests'],errors,unexpected};
  result.checks.push('Open and fresh options pages honor the clear marker against late-replayed bios while counting genuinely newer observations');
  result.checks.push('Privacy policy opens from the installed extension settings');
  result.checks.push('Actual runtime.reload in disposable command-line installation shuts down the stale isolated world without uncaught errors and preserves native controls');
  result.checks.push('Unseen organization and work area render text fallback and persist evidence through real isolated-world storage without a logo request');
  result.checks.push('Same-bio Business then Blue public metadata traverses MAIN projection, dedup, isolated cache and badge removal/restoration');
  result.checks.push('Rejected mode role preserves company affiliation through native passive data, cache and renderer, then upgrades normally to a real role');
  result.checks.push('Native passive completions normalize bounded work-area lists, product affiliations, compound Developer Experience labels and separate X/xSI avatars with one shared role');
  result.checks.push('Native completions reject personal/hobby role guesses and product-owner leakage while preserving professional customer functions and incidental satire interests');
  result.checks.push('Comma-separated incidental satire/fake-review prose preserves a current role through the native relay, while actual own-role and account disclaimers remove it');
  result.checks.push('Native captured bios exclude ambassador affiliations, recover independent current work and never lend a previous company role to an ambassador');
  result.checks.push('Exact company X avatars replace all bundled marks; MacRumors and Creator Product traverse native projection/cache/render; same-bio avatar changes and null removal update without lookup');
  result.checks.push('Structured at-sign/newline/product/title claims and activity-only employer evidence retain exact roles through real native passive capture without borrowing other clauses');
  result.checks.push('Identity-only exact numeric ID and handle produce an ordinary six-company badge with an identity-based Technoking data override; mismatched ID and conflicting User arrays in either order remove it, reload hydrates it, and Clear removes its separate one-record cache without fabricated bios');
  result.checks.push('Simultaneous options-page edits preserve Pause and role visibility in storage and both UIs');
  result.checks.push(...settingsDesignChecks);
  result.reloadLimit='runtime.reload unloads this command-line-loaded test extension; automatic re-registration and live Dia operation of this build are not asserted by this test.';
  await writeFile(resolve(evidence,'extension-result.json'),JSON.stringify(result,null,2));
  console.log(`PASS real MV3 isolated-world/XHR/storage/avatar/settings/normalization/unload smoke (${result.checks.length} checks), no real X requests/account. Evidence: ${evidence}`);
} finally {
  try {
    await context?.close();
  } finally {
    await rm(profile, {recursive:true, force:true});
  }
}
