/** Synthetic, isolated browser QA. Never opens a user profile or contacts X. */
import { chromiumOptions, evidenceDirectory } from './browser-fixture.mjs';
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { observedCompanies, companyUsers, avatarPng } from '../tests/company-avatar-fixture.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const runtimeDir = resolve(root, process.env.X_ROLE_BUILD_DIR || 'dist');
const {version} = JSON.parse(await readFile(resolve(runtimeDir, 'manifest.json'), 'utf8'));
const avatarUrls = new Set(observedCompanies.map(company => company.avatarUrl));
const companyAvatar = handle => observedCompanies.find(company => company.handle.toLowerCase() === handle.toLowerCase()).avatarUrl;
const bundledRequests = [];
const evidence = await evidenceDirectory('browser');
const mime = {'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.txt':'text/plain','.md':'text/plain'};
const server = createServer(async (req,res) => {
  try {
    const pathname = new URL(req.url,'http://localhost').pathname;
    if (!/^\/(dist|tests)\//.test(pathname)) {res.writeHead(404).end();return;}
    const base = pathname.startsWith('/dist/') ? runtimeDir : root;
    const relative = pathname.startsWith('/dist/') ? pathname.slice('/dist/'.length) : '.' + pathname;
    const file = resolve(base, decodeURIComponent(relative));
    if (!file.startsWith(base + sep)) {res.writeHead(404).end();return;}
    if (pathname.startsWith('/dist/companies/')) bundledRequests.push(pathname);
    res.writeHead(200, {'content-type':mime[extname(file)] || 'application/octet-stream'});
    res.end(await readFile(file));
  } catch {res.writeHead(404).end();}
});
await new Promise(resolve => server.listen(0,'127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({headless:true,...chromiumOptions,args:['--disable-background-networking']});
const checks = [], errors = [], unexpected = [];
const context = await browser.newContext({viewport:{width:1200,height:1000},colorScheme:'dark'});
await context.route('**/*', async route => {
  const url = route.request().url();
  if (url.startsWith(origin+'/')) return route.continue();
  if (avatarUrls.has(url)) return route.fulfill({status:200,contentType:'image/png',headers:{'access-control-allow-origin':'*'},body:avatarPng});
  if (url === 'https://x.com/i/api/graphql/fixture/HomeTimeline') return route.fulfill({status:200,contentType:'application/json',headers:{'access-control-allow-origin':'*'},body:JSON.stringify({data:{user:{__typename:'User',core:{screen_name:'ada_local'},profile_bio:{description:'Engineer at @OpenAI'}},companies:companyUsers}})});
  unexpected.push(url);return route.abort();
});
await context.addInitScript(({origin,observedCompanies}) => {
  window.fixtureCompanies = observedCompanies;
  const data = {xRoleSettings:{consentGranted:true,enabled:true,showRole:true}};
  const listeners = new Set();
  const clone = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
  window.__fixtureStore = data;
  window.chrome = {
    runtime:{getURL:path=>`${origin}/dist/${path}`},
    storage:{local:{
      async get(keys){if(keys==null)return clone(data);if(typeof keys==='string')return {[keys]:clone(data[keys])};return Object.fromEntries(keys.map(key=>[key,clone(data[key])]))},
      async set(next){const changes={};for(const [key,value] of Object.entries(next)){changes[key]={oldValue:clone(data[key]),newValue:clone(value)};data[key]=clone(value);}for(const listener of listeners)listener(changes,'local');}
    },onChanged:{addListener:fn=>listeners.add(fn),removeListener:fn=>listeners.delete(fn)}}
  };
}, {origin,observedCompanies});
const page = await context.newPage();
page.on('pageerror',error=>errors.push(error.message));
page.on('console',message=>{if(['error','warning'].includes(message.type()))errors.push(message.text());});
const badge = handle => page.locator(`.x-role-badge[data-handle="${handle}"]`);
const relay = profiles => page.evaluate(profiles=>window.emitProfiles(profiles),profiles);
async function check(name, fn) { await fn();checks.push(name);console.log(`PASS ${name}`); }
async function eventually(fn) { let failure;for(let i=0;i<50;i++){try{await fn();return;}catch(error){failure=error;await new Promise(r=>setTimeout(r,50));}}throw failure; }

try {
  await page.goto(origin+'/tests/fixture.html');
  await check('a cross-tab avatar update does not discard a pending biography save', async()=>{
    const tab=await context.newPage();
    try {
      await tab.goto(origin+'/tests/fixture.html');
      await eventually(async()=>assert.ok(await tab.evaluate(()=>window.__fixtureStore.xRoleCache?.length)));
      const company=observedCompanies.find(item=>item.handle==='OpenAI');
      await tab.evaluate(async company=>{
        window.fixtureCompanies=[];
        window.emitProfiles([{handle:'pending_local',bio:'Engineer at @OpenAI'}]);
        // Another tab stores an observed avatar before this tab's debounced write.
        await chrome.storage.local.set({xRoleCompanyAvatars:[{handle:company.handle.toLowerCase(),avatarUrl:company.avatarUrl,observedAt:Date.now(),accountId:company.accountId}]});
      },company);
      await eventually(async()=>assert.ok(await tab.evaluate(()=>window.__fixtureStore.xRoleCache?.some(record=>record.handle==='pending_local')), 'new biography reaches persistent storage'));
      assert.equal(await tab.evaluate(()=>window.__fixtureStore.xRoleCompanyAvatars[0]?.handle),'openai');
    } finally { await tab.close(); }
  });
  await check('rebuilt X profiles, posts, quotes and people resolve only their corroborated owners', async()=>{
    const modern=await context.newPage();
    modern.on('pageerror',error=>errors.push(error.message));
    modern.on('console',message=>{if(['error','warning'].includes(message.type()))errors.push(message.text());});
    try {
      await modern.goto(origin+'/tests/modern-fixture.html');
      const forHandle=handle=>modern.locator(`.x-role-badge[data-handle="${handle}"]`);
      await eventually(async()=>assert.equal(await forHandle('people_local').count(),1));
      assert.equal(await modern.locator('#profile .x-role-badge, #timeline-row .x-role-badge').count(),0,'post text and ambiguous profile prose are not bios');
      await modern.evaluate(()=>window.emitModernProfiles([
        {handle:'profile_local',bio:'Engineer at @OpenAI'},
        {handle:'author_local',bio:'Designer at @Figma'},
        {handle:'quote_local',bio:'Researcher at @AnthropicAI'},
        {handle:'focal_local',bio:'Engineer at @Vercel'},
        {handle:'other_local',bio:'Engineer at @Vercel'},
      ]));
      await eventually(async()=>{
        assert.equal(await modern.locator('#profile-handle > .x-role-badge[data-handle="profile_local"]').count(),1);
        assert.equal(await modern.locator('#author > .x-role-badge[data-handle="author_local"]').count(),1);
        assert.equal(await modern.locator('#quote-author > .x-role-badge[data-handle="quote_local"]').count(),1);
      });
      assert.equal(await modern.locator('a .x-role-badge,[data-anchor-to-hovered-child] .x-role-badge').count(),0,'badge sits outside native navigation and hover targets');
      await modern.evaluate(()=>document.getElementById('author').querySelector('[data-anchor-to-hovered-child]')
        .insertAdjacentHTML('beforeend','<span id="ambiguous-handle" dir="ltr">@other_local</span>'));
      await eventually(async()=>assert.equal(await forHandle('author_local').count(),0));
      await modern.evaluate(()=>document.getElementById('ambiguous-handle').remove());
      await eventually(async()=>assert.equal(await forHandle('author_local').count(),1));
      await forHandle('author_local').getByRole('button').press('Enter');
      await modern.locator('#x-role-details:visible').waitFor();
      assert.match(await modern.locator('#x-role-details').innerText(),/Post Author/);
      await modern.keyboard.press('Escape');

      await modern.evaluate(()=>document.getElementById('timeline-row').setAttribute('data-href','/other_local/status/100'));
      await eventually(async()=>{
        assert.equal(await modern.locator('#author .x-role-badge').count(),0);
        assert.equal(await modern.locator('#quote-author .x-role-badge[data-handle="quote_local"]').count(),1);
      });
      await modern.evaluate(()=>{
        document.querySelector('#timeline-article > [data-post-avatar] a').href='/other_local';
        document.querySelector('#timeline-article > [data-post-avatar] img').alt='@other_local';
        document.getElementById('author-link').href='/other_local';
        document.querySelector('#author [dir="ltr"]').textContent='@other_local';
      });
      await eventually(async()=>assert.equal(await modern.locator('#author .x-role-badge[data-handle="other_local"]').count(),1));

      await modern.evaluate(()=>{history.replaceState({},'', '/focal_local/status/103');document.getElementById('focal').hidden=false;});
      await eventually(async()=>{
        assert.equal(await modern.locator('#profile .x-role-badge').count(),0);
        assert.equal(await modern.locator('#focal-author > .x-role-badge[data-handle="focal_local"]').count(),1);
      });
      await modern.evaluate(()=>document.querySelector('#focal > a').setAttribute('href','/other_local/status/103'));
      await eventually(async()=>assert.equal(await modern.locator('#focal .x-role-badge').count(),0));
      await modern.evaluate(()=>{
        history.replaceState({},'', '/focal_local/status/104');
        document.getElementById('focal').hidden=true;
        document.getElementById('signed-focal').hidden=false;
      });
      const signedFocal=modern.locator('#signed-focal-author > .x-role-badge[data-handle="focal_local"]');
      await eventually(async()=>assert.equal(await signedFocal.count(),1));
      await signedFocal.getByRole('button').press('Enter');
      const signedDetails=modern.locator('#x-role-details:visible');
      await signedDetails.waitFor();
      assert.match(await signedDetails.innerText(),/Signed-in Focal Author/);
      assert.equal(await signedDetails.locator('img[src$="/dist/icons/icon64.png"]').count(),1);
      await modern.keyboard.press('Escape');
      await modern.evaluate(()=>document.querySelector('#signed-focal article > span > a').setAttribute('href','/other_local/status/104'));
      await eventually(async()=>assert.equal(await signedFocal.count(),0));
      await eventually(async()=>assert.deepEqual(await modern.evaluate(()=>window.__fixtureStore.xRoleCache
        .map(record=>[record.handle,record.bio]).sort()),[
          ['author_local','Designer at @Figma'],['focal_local','Engineer at @Vercel'],['other_local','Engineer at @Vercel'],
          ['people_local','Designer at @Figma'],['profile_local','Engineer at @OpenAI'],['quote_local','Researcher at @AnthropicAI'],
      ]));
    } finally {await modern.close();}
  });
  await check('page identity and meaningful fixture', async()=>{assert.match(await page.title(),/synthetic fixture/);await page.getByRole('heading',{name:'Role-X · synthetic public profiles'}).waitFor();});
  await check('DOM bios label owners only; post text and former affiliations abstain',async()=>{
    await eventually(async()=>{assert.equal(await badge('cora_local').count(),2);assert.equal(await badge('hover_local').count(),1);assert.equal(await badge('nia_local').count(),1);});
    assert.equal(await badge('ada_local').count(),0);assert.equal(await badge('none_local').count(),0);
  });
  await check('Role-X styling leaves independent X-Posed rows, cards and theme alone', async () => {
    // Compare a foreign extension's actual computed styles with/without our injected stylesheet.
    const sentinel = await context.newPage();
    try {
      await sentinel.setContent(`<style>
        :root { --xp-text: rgb(7, 8, 9); }
        .x-user-cell-handle-row { display: grid; }
        .x-flag-shimmer { margin: 3px; }
        .x-posed-hovercard, .x-share-overlay { color: var(--xp-text); }
      </style><div data-testid="UserCell"><div class="x-user-cell-handle-row"><span class="x-flag-shimmer"></span></div></div>
      <div class="x-posed-hovercard"></div><div class="x-share-overlay"></div>`);
      const read = () => sentinel.evaluate(() => [
        getComputedStyle(document.querySelector('.x-user-cell-handle-row')).display,
        getComputedStyle(document.querySelector('.x-flag-shimmer')).marginInlineStart,
        getComputedStyle(document.querySelector('.x-posed-hovercard')).color,
        getComputedStyle(document.querySelector('.x-share-overlay')).color
      ]);
      const before = await read();
      await sentinel.addStyleTag({content: await readFile(resolve(runtimeDir, 'content.css'), 'utf8')});
      assert.deepEqual(await read(), before);
    } finally { await sentinel.close(); }
    // X and any other extension own their own theme state, even if they disagree with ours.
    assert.equal(await page.locator('html').getAttribute('data-x-theme'), null);
  });
  await check('X-Posed badge ownership, hide and reset operations preserve Role-X',async()=>{
    // These selectors/operations are the reference observer's ownership policy
    // (updateAuthorBlockState/resetProcessedElements), without its API behavior.
    await page.evaluate(()=>{
      const owner=document.querySelector('.profile [data-testid="UserName"]');
      let legacy=owner.querySelector('.x-info-badge');
      if(!legacy){legacy=document.createElement('span');legacy.className='x-info-badge';legacy.textContent='Legacy country/device';owner.append(legacy);}
      legacy.style.display='none';
    });
    assert.equal(await page.locator('.profile .x-role-badge').isVisible(),true);
    await page.evaluate(()=>document.querySelectorAll('.x-info-badge').forEach(node=>node.remove()));
    assert.equal(await page.locator('.profile .x-role-badge').isVisible(),true);
    await page.locator('.profile .x-role-badge button').click();
    assert.equal(await page.locator('#x-role-details').isVisible(),true);
    await page.keyboard.press('Escape');
  });
  // Install actual passive bundle before host consumes a mocked normal response.
  await page.addScriptTag({url:origin+'/dist/passive.js'});
  await check('native response passive path creates timeline badge with no lookup',async()=>{
    await page.evaluate(async()=>{await (await fetch('https://x.com/i/api/graphql/fixture/HomeTimeline')).json();});
    await eventually(async()=>assert.equal(await badge('ada_local').count(),1));
    assert.match(await badge('ada_local').innerText(),/Engineer/);
    assert.equal(await badge('ada_local').locator('img').getAttribute('src'),companyAvatar('OpenAI'));
    await badge('ada_local').locator('img').evaluate(img=>img.decode());
  });
  await check('cold company avatars require exact observed identities, retain color, update open cards and fall back safely',async()=>{
    const cold=await context.newPage();cold.on('pageerror',error=>errors.push(error.message));
    cold.on('console',message=>{if(['error','warning'].includes(message.type()))errors.push(message.text());});
    try {
      await cold.goto(origin+'/tests/fixture.html');
      const own=cold.locator('.x-role-badge[data-handle="ada_local"]');
      const bio='Engineer at @OpenAI & @northstarcold';
      await cold.evaluate(bio=>{window.fixtureCompanies=[];window.emitProfiles([{handle:'ada_local',bio}]);},bio);
      await eventually(async()=>assert.deepEqual(await own.locator('.x-role-company-text').allTextContents(),['OpenAI','northstarcold']));
      assert.equal(await own.locator('img').count(),0);assert.equal(await own.locator('.x-role-role').innerText(),'Engineer');
      const wrongAvatar=companyAvatar('Apple');
      await cold.evaluate(avatarUrl=>{window.fixtureCompanies=[
        {handle:'ada_local',avatarUrl,accountId:'8001',verifiedType:'blue'},
        {handle:'OpenAI_news',avatarUrl,accountId:'8002',verifiedType:'business'},
        {handle:'northstarcold',avatarUrl,accountId:'8003',verifiedType:'blue'},
      ];window.emitProfiles([]);},wrongAvatar);
      await cold.waitForTimeout(180);
      assert.equal(await own.locator('img').count(),0,'employee, similar handles and blue unknown users cannot supply an employer avatar');
      const exact=observedCompanies.find(company=>company.handle==='OpenAI');
      await cold.evaluate(company=>{window.fixtureCompanies=[company];window.emitProfiles([]);},exact);
      await eventually(async()=>assert.equal(await own.locator('img').getAttribute('src'),exact.avatarUrl));
      assert.equal(await own.locator('.x-role-company-text').innerText(),'northstarcold');
      await own.getByRole('button').press('Enter');await cold.locator('#x-role-details:visible').waitFor();
      assert.deepEqual(await cold.locator('#x-role-details .x-role-company-name').allTextContents(),['OpenAI','northstarcold']);
      assert.equal(await cold.locator('#x-role-details .x-role-company-role').innerText(),'Engineer');
      for(const theme of ['dark','light']){
        await cold.evaluate(theme=>document.body.classList.toggle('light',theme==='light'),theme);
        await eventually(async()=>assert.equal(await cold.locator('html').getAttribute('data-x-role-theme'),theme));
        for(const scope of [own,cold.locator('#x-role-details')]){
          const image=scope.locator('.x-role-company-avatar');await image.evaluate(img=>img.decode());
          const metrics=await image.evaluate(img=>{
            const style=getComputedStyle(img),rect=img.getBoundingClientRect(),parent=img.parentElement.getBoundingClientRect();
            const canvas=document.createElement('canvas');canvas.width=32;canvas.height=32;const ctx=canvas.getContext('2d');ctx.drawImage(img,0,0,32,32);
            const pixel=[...ctx.getImageData(0,0,1,1).data];
            return {filter:style.filter,fit:style.objectFit,radius:style.borderRadius,width:rect.width,height:rect.height,parentWidth:parent.width,parentHeight:parent.height,pixel,cors:img.crossOrigin,referrer:img.referrerPolicy};
          });
          assert.equal(metrics.filter,'none');assert.equal(metrics.fit,'cover');assert.equal(metrics.radius,'3px');
          assert.ok(metrics.width>0&&metrics.width<=24&&metrics.height>0&&metrics.height<=24);
          assert.equal(metrics.width,metrics.parentWidth);assert.equal(metrics.height,metrics.parentHeight);
          assert.ok(metrics.pixel[3]>0&&(metrics.pixel[0]!==metrics.pixel[1]||metrics.pixel[1]!==metrics.pixel[2]),'colored source pixels survive in either theme');
          assert.equal(metrics.cors,'anonymous');assert.equal(metrics.referrer,'no-referrer');
        }
      }
      await cold.screenshot({path:evidence+'/company-avatar-color-light.png',fullPage:false});
      await cold.evaluate(()=>{window.staleInline=document.querySelector('.x-role-badge[data-handle="ada_local"] img');window.staleCompany=document.querySelector('#x-role-details .x-role-company-avatar');});
      const originalBio=await cold.evaluate(()=>window.__fixtureStore.xRoleCache.find(record=>record.handle==='ada_local').bio);
      await cold.evaluate(company=>{window.fixtureCompanies=[company];window.emitProfiles([]);},{...exact,avatarUrl:wrongAvatar});
      await eventually(async()=>{
        assert.equal(await own.locator('.x-role-company-avatar').getAttribute('src'),wrongAvatar);
        assert.equal(await cold.locator('#x-role-details .x-role-company-avatar').getAttribute('src'),wrongAvatar);
      });
      await cold.evaluate(()=>{window.staleInline.dispatchEvent(new Event('error'));window.staleCompany.dispatchEvent(new Event('error'));});
      assert.equal(await cold.locator('#x-role-details:visible').count(),1);
      assert.equal(await cold.locator('#x-role-details .x-role-company-avatar').getAttribute('src'),wrongAvatar);
      assert.equal(await cold.evaluate(()=>window.__fixtureStore.xRoleCache.find(record=>record.handle==='ada_local').bio),originalBio);
      await own.locator('img').evaluate(img=>img.dispatchEvent(new Event('error')));
      await cold.locator('#x-role-details .x-role-company-avatar').evaluate(img=>img.dispatchEvent(new Event('error')));
      assert.deepEqual(await own.locator('.x-role-company-text').allTextContents(),['OpenAI','northstarcold']);
      assert.equal(await own.locator('.x-role-role').innerText(),'Engineer');
      assert.equal(await cold.locator('#x-role-details .x-role-company-avatar').count(),0);
      assert.equal(await cold.locator('#x-role-details .x-role-company-mark').first().innerText(),'OA');
      assert.equal(await cold.locator('#x-role-details .x-role-company-role').innerText(),'Engineer');
      await cold.keyboard.press('Escape');
      await cold.evaluate(()=>chrome.storage.local.set({xRoleCache:[],xRoleCompanyAvatars:[],xRoleCacheClearedAt:Date.now()}));
      await eventually(async()=>assert.equal(await own.count(),0));
      await cold.evaluate(bio=>{window.fixtureCompanies=[];window.emitProfiles([{handle:'ada_local',bio}]);},bio);
      await eventually(async()=>assert.deepEqual(await own.locator('.x-role-company-text').allTextContents(),['OpenAI','northstarcold']));
      assert.equal(await own.locator('img').count(),0,'Clear must remove the selected company avatar');
      await cold.evaluate(()=>chrome.storage.local.set({xRoleSettings:{consentGranted:true,enabled:false}}));
      await eventually(async()=>assert.equal(await own.count(),0));
      await cold.evaluate(company=>{window.fixtureCompanies=[company];window.emitProfiles([]);},exact);
      await cold.evaluate(()=>chrome.storage.local.set({xRoleSettings:{consentGranted:true,enabled:true}}));
      await cold.evaluate(bio=>{window.fixtureCompanies=[];window.emitProfiles([{handle:'ada_local',bio}]);},bio);
      await eventually(async()=>assert.equal(await own.count(),1));
      assert.equal(await own.locator('img').count(),0,'paused company observations must not repopulate avatars');
    } finally {await cold.close();}
  });
  await check('exact public identity enables the ordinary Technoking badge and details without requiring a bio',async()=>{
    const eggPage=await context.newPage();eggPage.on('pageerror',error=>errors.push(error.message));
    eggPage.on('console',message=>{if(['error','warning'].includes(message.type()))errors.push(message.text());});
    const names=['Tesla','SpaceX','Neuralink','Starlink','X','The Boring Company'];
    const project=identity=>eggPage.evaluate(identity=>window.dispatchEvent(new CustomEvent('x-role:profiles',{detail:JSON.stringify({profiles:[],identities:[identity]})})),identity);
    try {
      await eggPage.goto(origin+'/tests/fixture.html');
      await eggPage.evaluate(()=>{
        window.fixtureCompanies=[];
        const group=document.createElement('section');group.id='easter-egg-fixture';
        group.innerHTML='<article data-testid="tweet"><div data-testid="UserAvatar-Container-elonmusk"><a href="/elonmusk" aria-hidden="true"><img src="/dist/icons/icon64.png" width="40" height="40" alt=""></a></div><div style="flex:1;min-width:0"><div data-testid="User-Name"><a href="/elonmusk">Synthetic Exact Person</a><div><a href="/elonmusk"><span>@elonmusk</span></a></div></div><div data-testid="tweetText">Technoking in post text supplies no biography evidence.</div></div></article><div data-testid="UserCell"><div data-testid="UserAvatar-Container-synthetic_fan"><a href="/synthetic_fan" aria-hidden="true">SF</a></div><div><a href="/synthetic_fan">Elon Musk</a><div><a href="/synthetic_fan"><span>@synthetic_fan</span></a></div></div></div>';
        document.querySelector('main').prepend(group);
      });
      const own=eggPage.locator('.x-role-badge[data-handle="elonmusk"]');
      await eggPage.waitForTimeout(180);
      assert.equal(await own.count(),0,'handle, display name and post text alone cannot activate the Easter egg');
      assert.equal(await eggPage.locator('.x-role-badge[data-handle="synthetic_fan"]').count(),0);
      await project({handle:'elonmusk',accountId:'44196397'});
      await eventually(async()=>assert.equal(await own.count(),1));
      assert.equal(await own.getAttribute('data-easter-egg'),null);
      assert.deepEqual(await own.locator('.x-role-company-text').allTextContents(),names);
      assert.equal(await own.locator('.x-role-company-overflow').count(),0);
      assert.equal(await own.locator('.x-role-role').innerText(),'Technoking');
      assert.equal(await own.locator('.x-role-affiliation').count(),1);
      assert.equal(await own.locator('.x-role-easter-title').count(),0);
      assert.equal(await own.locator('.x-role-easter-label').count(),0);
      assert.doesNotMatch(await own.innerText(),/easter egg|curated|special.case/i);
      assert.equal(await own.locator('img').count(),0);
      const aria=await own.getByRole('button').getAttribute('aria-label');
      assert.match(aria,/Affiliation details.*Technoking; Companies: Tesla.*SpaceX.*Neuralink.*Starlink.*X.*The Boring Company.*Unverified/);
      assert.doesNotMatch(aria,/Technoking at|Self-described|Optimus/);
      await eggPage.locator('#easter-egg-fixture [data-testid="UserAvatar-Container-elonmusk"] img').evaluate(img=>img.decode());
      await own.getByRole('button').press('Enter');await eggPage.locator('#x-role-details:visible').waitFor();
      assert.deepEqual(await eggPage.locator('#x-role-details .x-role-company-name').allTextContents(),names);
      assert.deepEqual(await eggPage.locator('#x-role-details .x-posed-row-label').allTextContents(),['Companies','Role']);
      assert.equal(await eggPage.locator('#x-role-details .x-role-company-role').innerText(),'Technoking');
      assert.equal(await eggPage.locator('#x-role-details .x-role-easter-title,#x-role-details .x-role-associations-row').count(),0);
      assert.equal(await eggPage.locator('#x-role-details .x-role-association-description,#x-role-details .x-role-association-service').count(),0);
      assert.doesNotMatch(await eggPage.locator('#x-role-details').innerText(),/Electric vehicles|Rockets|Brain-computer|Satellite internet|Social media|Artificial intelligence|Tunnels|operated by SpaceX/i);
      assert.doesNotMatch(aria,/Electric vehicles|Rockets|Brain-computer|Satellite internet|Social media|Artificial intelligence|Tunnels|operated by SpaceX/i);
      assert.equal(await eggPage.locator('#x-role-details .x-role-company-avatar').count(),0);
      assert.equal(await eggPage.locator('#x-role-details .x-role-status').innerText(),'Unverified');
      assert.doesNotMatch(await eggPage.locator('#x-role-details').innerText(),/easter egg|curated|special.case|self-described|not bio-derived|public context/i);
      assert.doesNotMatch(aria,/easter egg|curated|special.case|self-described|not bio-derived|public context/i);
      assert.equal(await eggPage.locator('#x-role-details .x-role-details-title').innerText(),'Synthetic Exact Person');
      assert.equal(await eggPage.locator('#x-role-details .x-posed-card-avatar').getAttribute('src'),origin+'/dist/icons/icon64.png');
      assert.ok(await eggPage.locator('#x-role-details time').getAttribute('datetime'));
      assert.equal(await eggPage.evaluate(()=>window.__fixtureStore.xRoleCache?.some(record=>record.handle==='elonmusk')||false),false,'curated associations must not enter the normal bio cache');
      await eggPage.screenshot({path:evidence+'/technoking-easter-egg-wide.png',fullPage:false});
      await project({handle:'elonmusk',accountId:'999999'});
      await eventually(async()=>{assert.equal(await own.count(),0);assert.equal(await eggPage.locator('#x-role-details:visible').count(),0);});
      await project({handle:'elonmusk',accountId:'44196397'});
      await eventually(async()=>assert.equal(await own.count(),1));
      await eggPage.setViewportSize({width:360,height:300});await own.scrollIntoViewIfNeeded();
      const badgeBox=await own.boundingBox();assert.ok(badgeBox&&badgeBox.x>=0&&badgeBox.x+badgeBox.width<=360);
      await own.getByRole('button').press('Enter');await eggPage.locator('#x-role-details:visible').waitFor();
      const cardBox=await eggPage.locator('#x-role-details').boundingBox();assert.ok(cardBox&&cardBox.x>=0&&cardBox.x+cardBox.width<=360&&cardBox.y>=0&&cardBox.y+cardBox.height<=300);
      assert.equal(await eggPage.locator('#x-role-details').evaluate(node=>node.scrollWidth<=node.clientWidth),true);
      await eggPage.screenshot({path:evidence+'/technoking-easter-egg-narrow.png',fullPage:false});
      const body=eggPage.locator('#x-role-details .x-posed-card-body');
      assert.equal(await body.evaluate(node=>node.scrollHeight>node.clientHeight),true,'short screens must scroll the association list within the bounded card');
      for(let index=0;index<names.length;index++){
        const item=eggPage.locator('#x-role-details .x-role-company-name').nth(index);await item.scrollIntoViewIfNeeded();
        const itemBox=await item.boundingBox(),bodyBox=await body.boundingBox();
        assert.ok(itemBox&&bodyBox&&itemBox.y>=bodyBox.y-1&&itemBox.y+itemBox.height<=bodyBox.y+bodyBox.height+1,'every association must be reachable in the scrollable card');
      }
      await eggPage.screenshot({path:evidence+'/technoking-easter-egg-narrow-bottom.png',fullPage:false});
      await eggPage.keyboard.press('Escape');
      await eggPage.evaluate(()=>chrome.storage.local.set({xRoleSettings:{consentGranted:true,enabled:true,showRole:false}}));
      await eventually(async()=>assert.equal(await own.locator('.x-role-role').count(),0));
      assert.equal(await own.locator('.x-role-company-overflow').count(),0);
      assert.equal(await own.locator('.x-role-easter-label').count(),0);
      assert.doesNotMatch(await own.innerText(),/easter egg|curated|special.case/i);
      assert.match(await own.getByRole('button').getAttribute('aria-label'),/Technoking.*Unverified/);
    } finally {await eggPage.close();}
  });
  await check('fixed small background badges omit the removed info affordance without writing appearance preferences',async()=>{
    assert.equal(await badge('ada_local').getAttribute('data-size'),'small');
    assert.equal(await badge('ada_local').getAttribute('data-background'),'true');
    assert.equal(await badge('ada_local').getAttribute('data-x-role-version'),version);
    assert.equal(await badge('ada_local').locator('.x-hover-hint,.x-sep').count(),0);
    assert.deepEqual(await page.evaluate(()=>window.__fixtureStore.xRoleSettings),{consentGranted:true,enabled:true,showRole:true});
    assert.equal(await page.evaluate(()=>window.__fixtureStore.xRoleAppearanceDefaultsVersion),undefined);
  });
  await check('profile, timeline, comment, people and native hover surfaces share compact details globally',async()=>{
    await page.evaluate(()=>{
      const thread=document.createElement('section');thread.id='reply-thread';
      thread.innerHTML='<h2>Comments</h2><article data-testid="tweet"><div data-testid="User-Name"><a href="/reply_local">Reply Local</a><div><a href="/reply_local"><span>@reply_local</span></a></div></div><div data-testid="tweetText">Engineer at @Figma is post text only.</div></article>';
      document.querySelector('main').append(thread);
    });
    await relay([{handle:'reply_local',bio:'Engineer at @Apple. Private-to-cache evidence sentinel.'}]);
    await eventually(async()=>assert.equal(await badge('reply_local').count(),1));
    const surfaces=[
      page.locator('.profile .x-role-badge'),badge('ada_local'),badge('reply_local'),
      page.locator('[data-testid="UserCell"] .x-role-badge').first(),
      page.locator('[data-testid="HoverCard"] .x-role-badge'),
    ];
    for(const surface of surfaces){
      await surface.getByRole('button').press('Enter');await page.locator('#x-role-details:visible').waitFor();
      const text=await page.locator('#x-role-details').innerText();
      assert.match(text,/Company/);assert.match(text,/Observed /);
      assert.doesNotMatch(text,/Observed public bio|Private-to-cache evidence sentinel|From a public bio|employment verification/);
      assert.equal(await page.locator('#x-role-details .x-role-bio-label,#x-role-details .x-role-bio,#x-role-details .x-role-footnote,#x-role-details [title]').count(),0);
      assert.ok(await page.locator('#x-role-details time').getAttribute('datetime'));
      assert.equal(await page.locator('#x-role-details .x-role-observation-meta .x-role-status').innerText(),'Self-described · Unverified');
      assert.equal(await page.locator('#x-role-details .x-posed-card-header .x-role-status,#x-role-details .x-posed-card-header .x-posed-tags').count(),0);
      assert.equal(await page.locator('#x-role-details').count(),1);
      await page.keyboard.press('Escape');
    }
    await eventually(async()=>assert.match(await page.evaluate(()=>window.__fixtureStore.xRoleCache.find(item=>item.handle==='reply_local').bio),/Private-to-cache evidence sentinel/));
    await page.evaluate(()=>document.getElementById('reply-thread').remove());
  });
  await check('native people cards bind the owner separately from unmarked bio mentions and controls',async()=>{
    await page.evaluate(()=>{
      const cell=document.createElement('button');cell.type='button';cell.dataset.testid='UserCell';cell.id='native-user-card';
      const avatar=document.createElement('div');avatar.dataset.testid='UserAvatar-Container-card_local';
      const avatarLink=document.createElement('a');avatarLink.href='/card_local';avatarLink.setAttribute('aria-hidden','true');avatarLink.textContent='CL';avatar.append(avatarLink);
      const content=document.createElement('div'),header=document.createElement('div');
      header.innerHTML='<a href="/card_local">Card Local</a><div><a href="/card_local" tabindex="-1"><span>@card_local</span></a></div>';
      const follow=document.createElement('button');follow.type='button';follow.textContent='Follow';header.append(follow);
      const help=document.createElement('div');help.dir='auto';help.id='native-follow-help';help.style.display='none';help.textContent='Engineer at @Google';header.append(help);
      const bio=document.createElement('div');bio.dir='auto';bio.className='native-public-bio';
      bio.innerHTML='<span>Developer Experience, SDKs </span><div><a href="/OpenAI">@OpenAI</a></div><span> - prev. Engineer </span><div><a href="/Google">@Google</a></div>';
      content.append(header,bio);cell.append(avatar,content);document.querySelector('main').append(cell);
      window.nativeCardActivations=0;cell.addEventListener('click',()=>window.nativeCardActivations++);
    });
    const card=page.locator('#native-user-card');
    await eventually(async()=>{
      assert.equal(await card.locator('.x-role-badge').count(),1);
      assert.equal(await card.locator('.x-role-badge').getAttribute('data-handle'),'card_local');
      assert.equal(await card.locator('.x-role-role').innerText(),'Developer Experience');
    });
    assert.equal(await card.locator('[data-testid="UserDescription"]').count(),0);
    assert.equal(await card.locator('a .x-role-badge').count(),0);
    assert.doesNotMatch(await card.locator('.x-role-badge button').getAttribute('aria-label'),/Google/);
    await card.locator('.x-role-badge button').press('Enter');await page.locator('#x-role-details:visible').waitFor();
    assert.equal(await page.evaluate(()=>window.nativeCardActivations),0);
    assert.match(await page.locator('#x-role-details').innerText(),/Developer Experience/);
    assert.doesNotMatch(await page.locator('#x-role-details').innerText(),/SDKs|prev|Observed public bio|employment verification/);
    assert.ok(await page.locator('#x-role-details time').getAttribute('datetime'));
    await page.screenshot({path:evidence+'/native-user-card-details.png',fullPage:false});
    await page.keyboard.press('Escape');
    await card.locator('.native-public-bio').evaluate(e=>{e.textContent='Previously Engineer at @OpenAI';});
    await eventually(async()=>assert.equal(await card.locator('.x-role-badge').count(),0));
    await card.evaluate(e=>e.remove());
  });
  await check('native verified people and employer affiliate badges preserve human ownership and first-clause work labels on cold list rows',async()=>{
    // Synthetic first-clause coverage only: synthetic biographies, not captured profile text.
    const cases=[
      ['drive_lead','Drive Lead','Leading Self-Driving @Tesla','Leading Self-Driving',false],
      ['ai_lead','AI Lead','Leading AI @Tesla','Leading AI',true],
      ['mfg_local','Manufacturing Person','Manufacturing at Tesla','Manufacturing',false],
      ['ops_local','Operations Person','Ops @ Tesla, DJ @ night','Operations',false],
      ['service_local','Service Person','Vehicle Service @Tesla','Vehicle Service',true],
      ['optimus_local','Software Person','Software @ Tesla Optimus.','Software',false],
    ];
    const listPage=await context.newPage();listPage.on('pageerror',error=>errors.push(error.message));
    listPage.on('console',message=>{if(['error','warning'].includes(message.type()))errors.push(message.text());});
    try {
      await listPage.goto(origin+'/tests/fixture.html');
      await listPage.evaluate(({teslaAvatar,cases})=>{
        window.fixtureCompanies=[];window.leadingFollowClicks=0;window.leadingNativeClicks=0;
        const list=document.createElement('section');list.id='leading-native-list';list.style.cssText='padding:12px;max-width:100%';
        for(const [handle,name,bioText,,affiliate] of cases){
          const cell=document.createElement('button');cell.type='button';cell.dataset.testid='UserCell';cell.id='native-'+handle;
          cell.style.cssText='display:flex;width:620px;max-width:100%;gap:12px;padding:12px;text-align:left;background:transparent;color:inherit;border:0;border-bottom:1px solid #536471';
          const personAvatar=document.createElement('div');personAvatar.dataset.testid='UserAvatar-Container-'+handle;
          personAvatar.innerHTML='<a href="/'+handle+'" aria-hidden="true"><img src="/dist/icons/icon64.png" width="40" height="40" alt=""></a>';
          const content=document.createElement('div');content.style.cssText='flex:1;min-width:0';
          const header=document.createElement('div');header.style.cssText='display:flex;justify-content:space-between;gap:8px;min-width:0';
          const identity=document.createElement('div');identity.style.cssText='flex:1;min-width:0';
          const nameRow=document.createElement('div');nameRow.style.cssText='display:flex;align-items:center;gap:4px;min-width:0';
          nameRow.innerHTML='<a href="/'+handle+'">'+name+'</a><svg data-testid="icon-verified" aria-label="Verified account" width="18" height="18" viewBox="0 0 24 24" style="fill:#1d9bf0;flex:none"><path d="M12 1l3 3 4 1 1 4 3 3-3 3-1 4-4 1-3 3-3-3-4-1-1-4-3-3 3-3 1-4 4-1z"/></svg>';
          if(affiliate){
            const official=document.createElement('a');official.href='/Tesla';official.dataset.testid='UserAffiliateBadge';official.className='native-employer-affiliate';official.setAttribute('aria-label','Affiliated with @Tesla');
            const image=document.createElement('img');image.src=teslaAvatar;image.width=18;image.height=18;image.alt='Tesla';image.style.cssText='display:block;border-radius:3px;border:1px solid #c89a42';official.append(image);nameRow.append(official);
          }
          const handleRow=document.createElement('div');handleRow.innerHTML='<a href="/'+handle+'" tabindex="-1"><span>@'+handle+'</span></a>';
          identity.append(nameRow,handleRow);
          const follow=document.createElement('button');follow.type='button';follow.className='leading-follow';follow.textContent='Follow';follow.style.cssText='flex:none;align-self:flex-start';follow.addEventListener('click',event=>{event.stopPropagation();window.leadingFollowClicks++;});
          header.append(identity,follow);
          const bio=document.createElement('div');bio.dir='auto';bio.className='leading-public-bio';bio.style.paddingTop='8px';
          if(bioText.includes('@Tesla')){
            const [before,after]=bioText.split('@Tesla');const prefix=document.createElement('span');prefix.textContent=before;
            const mention=document.createElement('div');const link=document.createElement('a');link.href='/Tesla';link.textContent='@Tesla';mention.append(link);
            const suffix=document.createElement('span');suffix.textContent=after;bio.append(prefix,mention,suffix);
          } else bio.textContent=bioText;
          content.append(header,bio);cell.append(personAvatar,content);cell.addEventListener('click',()=>window.leadingNativeClicks++);list.append(cell);
        }
        document.querySelector('main').prepend(list);
      },{teslaAvatar:companyAvatar('Tesla'),cases});
      const beforeNative=await listPage.locator('#native-ai_lead .native-employer-affiliate').evaluate(node=>node.outerHTML);
      for(const [handle,displayName,bioText,role] of cases){
        const cell=listPage.locator('#native-'+handle),own=cell.locator('.x-role-badge');
        await eventually(async()=>{
          assert.equal(await own.count(),1);assert.equal(await own.getAttribute('data-handle'),handle);
          assert.equal(await own.locator('.x-role-role').innerText(),role);
        });
        assert.equal(await cell.locator('[data-testid="UserDescription"]').count(),0,'exercise native unmarked UserCell bio recognition');
        assert.equal(await own.locator('.x-role-company-text').innerText(),'Tesla','native affiliate images alone do not seed company metadata');
        assert.equal(await own.locator('img').count(),0);
        assert.equal(await cell.locator('a .x-role-badge').count(),0);
        assert.equal(await cell.locator('.x-role-badge[data-handle="tesla"]').count(),0);
        await cell.locator('[data-testid^="UserAvatar-Container-"] img').evaluate(img=>img.decode());
        await own.getByRole('button').press('Enter');await listPage.locator('#x-role-details:visible').waitFor();
        assert.equal(await listPage.locator('#x-role-details .x-role-details-title').innerText(),displayName);
        assert.equal(await listPage.locator('#x-role-details .x-posed-handle').innerText(),'@'+handle);
        assert.equal(await listPage.locator('#x-role-details .x-role-company-name').innerText(),'Tesla');
        assert.equal(await listPage.locator('#x-role-details .x-role-company-role').innerText(),role);
        assert.equal(await listPage.locator('#x-role-details .x-posed-card-avatar').getAttribute('src'),origin+'/dist/icons/icon64.png');
        assert.equal(await listPage.locator('#x-role-details .x-role-status').innerText(),'Self-described · Unverified');
        assert.equal(await listPage.evaluate(()=>window.leadingNativeClicks),0,'Role-X activation must not activate the native people row');
        await listPage.keyboard.press('Escape');
        await cell.locator('.leading-follow').click();
        await eventually(async()=>assert.equal(await listPage.evaluate(handle=>window.__fixtureStore.xRoleCache.find(record=>record.handle===handle)?.bio,handle),bioText));
        assert.notEqual(await listPage.evaluate(handle=>window.__fixtureStore.xRoleCache.find(record=>record.handle===handle)?.verifiedType,handle),'business');
      }
      assert.equal(await listPage.evaluate(()=>window.leadingFollowClicks),cases.length);
      assert.equal(await listPage.evaluate(()=>window.__fixtureStore.xRoleCache.some(record=>record.handle==='tesla')),false);
      assert.equal(await listPage.locator('#native-ai_lead .native-employer-affiliate').evaluate(node=>node.outerHTML),beforeNative);
      assert.equal(await listPage.locator('#leading-native-list [data-testid="icon-verified"]').count(),cases.length);
      await listPage.locator('#leading-native-list').scrollIntoViewIfNeeded();
      await listPage.locator('#leading-native-list').screenshot({path:evidence+'/leading-native-people-wide.png'});
      await listPage.setViewportSize({width:360,height:800});
      for(const [handle] of cases){
        const own=listPage.locator('#native-'+handle+' .x-role-badge');await own.scrollIntoViewIfNeeded();
        const box=await own.boundingBox();assert.ok(box&&box.x>=0&&box.x+box.width<=360);
      }
      assert.equal(await listPage.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
      await listPage.locator('#leading-native-list').screenshot({path:evidence+'/leading-native-people-narrow.png'});
    } finally {await listPage.close();}
  });
  await check('suggestions share readable badge rows with late X-Posed widgets and reuse decorative owner avatars',async()=>{
    await page.addStyleTag({content:'.synthetic-suggestion-handle { display:flex; flex-direction:column; }'});
    await page.evaluate(()=>{
      const cell=document.createElement('li');cell.dataset.testid='UserCell';cell.id='suggestion-edge';
      cell.style.cssText='display:flex;width:600px;max-width:100%;gap:12px;padding:12px;box-sizing:border-box';
      cell.innerHTML='<div data-testid="UserAvatar-Container-suggest_owner"><a href="/suggest_owner" aria-hidden="true"><img src="/dist/icons/icon64.png" width="40" height="40" referrerpolicy="no-referrer" alt=""></a></div><div style="display:flex;flex:1;min-width:0;justify-content:space-between;gap:8px"><div style="display:flex;flex-direction:column;flex:1;min-width:0"><a href="/suggest_owner">Suggestion Person</a><div><div class="suggestion-handle synthetic-suggestion-handle"><a href="/suggest_owner" tabindex="-1"><span>@suggest_owner</span></a></div></div></div><button type="button" class="suggestion-follow" style="flex:none;align-self:flex-start">Follow</button></div>';
      document.querySelector('main').prepend(cell);window.suggestionFollowClicks=0;
      cell.querySelector('.suggestion-follow').addEventListener('click',()=>window.suggestionFollowClicks++);
    });
    await relay([{handle:'suggest_owner',bio:'co-founder @NotionHQ'}]);
    const cell=page.locator('#suggestion-edge'),own=badge('suggest_owner');await own.waitFor();
    await cell.locator('[data-testid="UserAvatar-Container-suggest_owner"] img').evaluate(img=>img.decode());
    await page.evaluate(()=>{
      const legacy=document.createElement('span');legacy.className='x-info-badge';legacy.id='suggestion-legacy';legacy.textContent='🇺🇸 ';legacy.style.cssText='display:inline-flex;align-items:center;flex:none;height:23px;margin:0 4px;border:1px solid #aaa;border-radius:7px;padding:2px 5px';
      document.querySelector('#suggestion-edge .suggestion-handle').append(legacy);
    });
    await eventually(async()=>assert.equal(await own.evaluate(node=>node.previousElementSibling?.id),'suggestion-legacy'));
    const wideOwn=await own.boundingBox(),wideLegacy=await page.locator('#suggestion-legacy').boundingBox();assert.ok(wideOwn&&wideLegacy&&Math.abs(wideOwn.y-wideLegacy.y)<4);
    const handle=cell.locator('a').filter({hasText:'@suggest_owner'});
    assert.equal(await handle.evaluate(node=>node.scrollWidth<=node.clientWidth),true);
    await own.getByRole('button').press('Enter');await page.locator('#x-role-details:visible').waitFor();
    await page.locator('#x-role-details .x-posed-card-avatar').evaluate(img=>img.decode());
    assert.equal(await page.locator('#x-role-details .x-posed-card-avatar').getAttribute('referrerpolicy'),'no-referrer');
    assert.equal(await page.locator('#x-role-details .x-role-status').innerText(),'Self-described · Unverified');
    // Exercise the longer two-digit-hour timestamp without changing cache data.
    await page.locator('#x-role-details time').evaluate(node=>{node.textContent='Oct 30, 2026, 12:58 PM';});
    const details=page.locator('#x-role-details');
    const observed=details.locator('.x-role-observed'), status=details.locator('.x-role-status');
    const metadataFits=()=>details.evaluate(node=>{
      const bounds=node.getBoundingClientRect();
      return ['.x-role-observed','.x-role-status'].every(selector=>{
        const item=node.querySelector(selector);
        const rect=item.getBoundingClientRect();
        return rect.width>0&&rect.left>=bounds.left&&rect.right<=bounds.right&&item.scrollWidth<=item.clientWidth+1;
      });
    });
    // Different platform fonts may wrap the default-width footer. Readability,
    // not which row happens to fit at 340px, is the supported behavior.
    assert.equal(await metadataFits(),true);
    assert.doesNotMatch(await details.innerText(),/Observed public bio|From a public bio|employment verification/);
    await page.screenshot({path:evidence+'/suggestion-shared-wide.png',fullPage:false});
    await details.evaluate(node=>{node.style.width='420px';});
    const wideObserved=await observed.boundingBox(),wideStatus=await status.boundingBox();
    assert.ok(wideObserved&&wideStatus&&Math.abs(wideObserved.y-wideStatus.y)<4);
    assert.equal(await metadataFits(),true);
    await details.evaluate(node=>{node.style.width='240px';});
    const narrowObserved=await observed.boundingBox(),narrowStatus=await status.boundingBox();
    assert.ok(narrowObserved&&narrowStatus&&narrowStatus.y>narrowObserved.y);
    assert.equal(await metadataFits(),true);
    await details.evaluate(node=>node.style.removeProperty('width'));await page.keyboard.press('Escape');
    await cell.evaluate(node=>{node.style.width='240px';});
    await own.scrollIntoViewIfNeeded();assert.equal(await handle.evaluate(node=>node.scrollWidth<=node.clientWidth),true);
    const box=await own.boundingBox(),cellBox=await cell.boundingBox();assert.ok(box&&cellBox&&box.x>=cellBox.x&&box.x+box.width<=cellBox.x+cellBox.width);
    await cell.locator('.suggestion-follow').click();assert.equal(await page.evaluate(()=>window.suggestionFollowClicks),1);
    await page.screenshot({path:evidence+'/suggestion-shared-narrow.png',fullPage:false});
    await cell.evaluate(node=>node.remove());
  });
  await check('feed metadata keeps Role-X after late X-Posed and before time, with the loaded author picture',async()=>{
    await page.evaluate(()=>{
      const article=document.createElement('article');article.dataset.testid='tweet';article.id='feed-layout-edge';
      article.innerHTML='<div data-testid="UserAvatar-Container-feed_owner"><a href="/feed_owner" aria-hidden="true"><img src="/dist/icons/icon64.png" width="40" height="40" alt=""></a></div><div style="flex:1;min-width:0"><div data-testid="User-Name" style="display:flex;flex-direction:column;align-items:stretch"><div><a href="/feed_owner">Feed Person</a></div><div class="feed-metadata" style="display:flex;min-width:0"><div><a href="/feed_owner"><span>@feed_owner</span></a></div><span class="feed-separator">·</span><div><a href="/feed_owner/status/1"><time>1h</time></a></div></div></div><div data-testid="tweetText">Synthetic public post.</div></div>';
      document.getElementById('timeline').prepend(article);
    });
    await relay([{handle:'feed_owner',bio:'Human Interface @TeslaEnergy @TeslaCharging'}]);const own=badge('feed_owner');await own.waitFor();
    await page.locator('#feed-layout-edge [data-testid="UserAvatar-Container-feed_owner"] img').evaluate(img=>img.decode());
    await page.evaluate(()=>{const legacy=document.createElement('span');legacy.id='feed-legacy';legacy.className='x-info-badge';legacy.textContent='🇺🇸 ';legacy.style.cssText='display:inline-flex;height:23px;flex:none;padding:2px 5px';const meta=document.querySelector('#feed-layout-edge .feed-metadata');meta.insertBefore(legacy,meta.querySelector('.feed-separator'));});
    await eventually(async()=>assert.equal(await own.evaluate(node=>node.previousElementSibling?.id),'feed-legacy'));
    assert.equal(await own.evaluate(node=>node.nextElementSibling?.className),'feed-separator');
    assert.equal(await own.locator('.x-role-affiliation').count(),1);assert.equal(await own.locator('.x-role-role').innerText(),'Human Interface');
    const x=await own.boundingBox(),legacy=await page.locator('#feed-legacy').boundingBox();assert.ok(x&&legacy&&Math.abs(x.y-legacy.y)<4);
    await own.getByRole('button').press('Enter');await page.locator('#x-role-details:visible').waitFor();
    await page.locator('#x-role-details .x-posed-card-avatar').evaluate(img=>img.decode());assert.equal(await page.locator('#x-role-details .x-role-company-name').innerText(),'Tesla');
    assert.equal(await page.locator('#x-role-details .x-role-observation-meta .x-role-status').innerText(),'Self-described · Unverified');
    await page.screenshot({path:evidence+'/feed-shared-avatar.png',fullPage:false});await page.keyboard.press('Escape');
    await page.evaluate(()=>document.getElementById('feed-layout-edge').remove());
  });
  await check('slogan exclusion, Unicode work clauses and parent-company consolidation update profile and feed together',async()=>{
    const description=page.locator('.profile [data-testid="UserDescription"]');
    for(const [bio,company,role] of [
      ['founder mode @OpenAI | ex @huggingface | F1 fan','OpenAI',null],
      ['Get better at X. Get better at business.',null,null],
      ['Building joyfully⋅ Codex App @OpenAI 🇵🇷','OpenAI','Codex App'],
      ['Human Interface @TeslaEnergy @TeslaCharging','Tesla','Human Interface'],
      ['co-founder @NotionHQ','Notion','Co-Founder'],
      ['OpenAI','OpenAI',null],
    ]){
      await description.evaluate((node,bio)=>{node.textContent=bio;},bio);await relay([{handle:'ada_local',bio}]);
      for(const handle of ['nia_local','ada_local'])await eventually(async()=>{
        assert.equal(await badge(handle).count(),company?1:0);
        if(company){assert.equal(await badge(handle).locator('.x-role-affiliation').count(),1);assert.equal(await badge(handle).locator('.x-role-role').count(),role?1:0);if(role)assert.equal(await badge(handle).locator('.x-role-role').innerText(),role);}
      });
      if(company){await badge('nia_local').getByRole('button').press('Enter');await page.locator('#x-role-details:visible').waitFor();assert.equal(await page.locator('#x-role-details .x-role-company-name').innerText(),company);await page.keyboard.press('Escape');}
    }
    await description.evaluate(node=>{node.textContent='Researcher at @AnthropicAI. Previously at @Google.';});await relay([{handle:'ada_local',bio:'Engineer at @OpenAI'}]);
    await eventually(async()=>assert.equal(await badge('ada_local').locator('.x-role-role').innerText(),'Engineer'));
  });
  await check('company-only mode affiliation survives fresh profile and feed observations after Clear without restoring a slogan role',async()=>{
    const clearPage=await context.newPage();clearPage.on('pageerror',error=>errors.push(error.message));
    clearPage.on('console',message=>{if(['error','warning'].includes(message.type()))errors.push(message.text());});
    try {
      await clearPage.goto(origin+'/tests/fixture.html');
      const bio='founder mode @OpenAI | ex @huggingface | F1 fan | *opinions my own';
      const description=clearPage.locator('.profile [data-testid="UserDescription"]');
      await description.evaluate((node,bio)=>{node.textContent=bio;},bio);
      await clearPage.evaluate(bio=>window.emitProfiles([{handle:'ada_local',bio}]),bio);
      const assertCompanyOnly=async()=>{
        for(const owner of ['nia_local','ada_local']){
          const current=clearPage.locator(`.x-role-badge[data-handle="${owner}"]`);
          await eventually(async()=>{
            assert.equal(await current.count(),1);assert.equal(await current.locator('.x-role-affiliation').count(),1);assert.equal(await current.locator('.x-role-role').count(),0);
            assert.match(await current.getByRole('button').getAttribute('aria-label'),/OpenAI/);assert.doesNotMatch(await current.getByRole('button').getAttribute('aria-label'),/Founder|mode|huggingface/i);
            assert.equal(await current.locator('img').getAttribute('src'),companyAvatar('OpenAI'));
          });
        }
      };
      await assertCompanyOnly();
      await clearPage.evaluate(()=>chrome.storage.local.set({xRoleCache:[],xRoleCacheClearedAt:Date.now()}));
      await clearPage.waitForFunction(()=>!document.querySelector('.x-role-badge'));await clearPage.waitForTimeout(180);assert.equal(await clearPage.locator('.x-role-badge').count(),0);
      await description.evaluate(node=>node.replaceWith(node.cloneNode(true)));
      await clearPage.evaluate(bio=>window.emitProfiles([{handle:'ada_local',bio}]),bio);
      await assertCompanyOnly();
      await clearPage.locator('.profile .x-role-badge button').press('Enter');await clearPage.locator('#x-role-details:visible').waitFor();
      assert.equal(await clearPage.locator('#x-role-details .x-role-company-name').innerText(),'OpenAI');assert.equal(await clearPage.locator('#x-role-details .x-role-company-role').count(),0);
      assert.doesNotMatch(await clearPage.locator('#x-role-details').innerText(),/founder mode|huggingface|Observed public bio/i);
      await clearPage.screenshot({path:evidence+'/company-only-after-clear.png',fullPage:false});
    } finally {await clearPage.close();}
  });
  await check('normalized work claims, product aliases and employer lists render on fresh profile and feed owners without changing evidence',async()=>{
    const description=page.locator('.profile [data-testid="UserDescription"]');
    for(const [bio,companies,roles,avatarCount=companies.length] of [
      ['Plugins, MCP, Skills at @OpenAI.\n\nPrev Director of Engineering @Shopify, co-founder and CEO @Stellate (acq. by Shopify).',['OpenAI'],['Plugins, MCP, Skills']],
      ['Safety, Alignment, Evals at @OpenAI',['OpenAI'],['Safety, Alignment, Evals']],
      ['product @chatgpt, people-first',['OpenAI'],['Product']],
      ['head of design @x & @spacexsi',['X','xSI'],['Head of Design']],
      ['head of design @x & @SpaceX',['X','SpaceX'],['Head of Design']],
      ['Head of dev ex @OpenAI',['OpenAI'],['Head of Developer Experience']],
      ['Currently at @OpenAI',['OpenAI'],[]],
      ['Customer Success @OpenAI',['OpenAI'],['Customer Success']],
      ['VP @ Meta',['Meta'],['VP']],
      ['VP@Meta',['Meta'],['VP']],
      ['Codex + ChatGPT Work\n@openai',['OpenAI'],['Codex + ChatGPT Work']],
      ['Codex DX\n@Openai',['OpenAI'],['Codex Developer Experience']],
      ['shipping at openai',['OpenAI'],[]],
      ['browsers & browser use for Codex & ChatGPT\n@openai',['OpenAI'],['Browser & Browser Use']],
      ['director | product design | tesla',['Tesla'],['Director, Product Design']],
      ['Post-training\n@OpenAI',['OpenAI'],['Post-training']],
      ['Leading AI @Tesla',['Tesla'],['Leading AI']],
      ['Leading Self-Driving @Tesla',['Tesla'],['Leading Self-Driving']],
      ['Manufacturing at Tesla',['Tesla'],['Manufacturing']],
      ['Ops @ Tesla, DJ @ night',['Tesla'],['Operations']],
      ['Vehicle Service @Tesla',['Tesla'],['Vehicle Service']],
      ['Software @ Tesla Optimus.',['Tesla'],['Software']],
      ['Customer Support @OpenAI',['OpenAI'],['Customer Support']],
      ['Customer Experience @OpenAI',['OpenAI'],['Customer Experience']],
      ['Client Services at @prismworks',['prismworks'],['Client Services'],0],
      ['Partner @a16z',['a16z'],['Partner'],0],
      ['Product Owner @OpenAI',['OpenAI'],['Product Owner']],
      ['AI Architect at @QuartzFields, @SpaceXSI Ambassador, Claude Community Ambassador, Founder of Indigo Harbor. Often found hiking or drawing maps.',['QuartzFields','Indigo Harbor'],['AI Architect','Founder'],0],
      ['Engineer @OpenAI, @SpaceXSI Ambassador',['OpenAI'],['Engineer']],
      ['Engineer @OpenAI, @Stripe Designer',['OpenAI'],['Engineer']],
      ['Engineer @OpenAI, @Stripe Hobbyist',['OpenAI'],['Engineer']],
      ['Engineer @OpenAI, @Stripe weekend warrior',['OpenAI'],['Engineer']],
      ['Engineer @OpenAI, @Stripe CEO',['OpenAI','Stripe'],['Engineer','CEO']],
      ['Former Community Ambassador @Stripe, Engineer @OpenAI',['OpenAI'],['Engineer']],
      ['Engineer @OpenAI, Claude Community Ambassador',['OpenAI'],['Engineer']],
      ['Engineer @OpenAI & @Stripe',['OpenAI','Stripe'],['Engineer']],
      ['Engineer @OpenAI & @Stripe by day',['OpenAI','Stripe'],['Engineer']],
      ['Community Ambassador @OpenAI',[],[]],
      ['@SpaceXSI Ambassador',[],[]],
      ['Customer Success Engineer at @OpenAI',['OpenAI'],['Customer Success Engineer']],
      ['Customer Success Manager at @prismworks',['prismworks'],['Customer Success Manager'],0],
      ['Investor Relations Manager at @Stripe',['Stripe'],['Investor Relations Manager']],
      ['Engineer at Apple & Google',['Apple','Google'],['Engineer']],
      ['Engineer at OpenAI & Helio Dynamics',['OpenAI','Helio Dynamics'],['Engineer'],1],
      ['Engineer at Helio Dynamics & OpenAI',['Helio Dynamics','OpenAI'],['Engineer'],1],
      ['Engineer at OpenAI & Smith & Jones',['OpenAI','Smith & Jones'],['Engineer'],1],
      ['Product at ChatGPT & OpenAI',['OpenAI'],['Product']],
      ['Engineer @OpenAI | Science fiction writer',['OpenAI'],['Engineer']],
      ['Engineer @OpenAI | I write satire',['OpenAI'],['Engineer']],
      ['Engineer @OpenAI | fighting fake reviews',['OpenAI'],['Engineer']],
      ['Engineer @OpenAI, I write satire',['OpenAI'],['Engineer']],
      ['Engineer @OpenAI, fighting fake reviews',['OpenAI'],['Engineer']],
      ['Engineer @OpenAI, satire writer',['OpenAI'],['Engineer']],
      ['@OpenAI CEO, I write satire',['OpenAI'],['CEO']],
      ['Engineer @OpenAI, parody account',[],[]],
      ['Engineer @OpenAI, fake role',[],[]],
      ['Engineer @OpenAI, I am not affiliated',[],[]],
      ['Engineer @OpenAI, I am not really an engineer',[],[]],
      ['Engineer @OpenAI, I am a fake engineer',[],[]],
      ['@OpenAI CEO, fake affiliation',[],[]],
      ['Using ChatGPT for product research',[],[]],
      ['Weekend warrior @OpenAI',[],[]],
      ['Dad of two @OpenAI',[],[]],
      ['Interested in AI @OpenAI',[],[]],
      ['Hobbyist at @ChatGPT',[],[]],
      ['Life Partner at @ChatGPT',[],[]],
      ['Romantic Partner at @ChatGPT',[],[]],
      ['Account Owner at @ChatGPT',[],[]],
      ['Great design at @ChatGPT',[],[]],
      ['Great AI at @ChatGPT',[],[]],
      ['Developer great experience at @ChatGPT',[],[]],
      ['Reading about Engineer at @ChatGPT',[],[]],
      ['Interested in AI Engineer @OpenAI',[],[]],
      ['Satirical account | Engineer at @OpenAI',[],[]],
      ['Customer of @OpenAI',[],[]],
      ['World traveler @OpenAI',[],[]],
    ]){
      await description.evaluate((node,bio)=>{node.textContent=bio;},bio);await relay([{handle:'ada_local',bio}]);
      await eventually(async()=>{const snapshot=await page.evaluate(()=>window.__fixtureStore.xRoleCache);for(const handle of ['nia_local','ada_local'])assert.equal(snapshot?.find(record=>record.handle===handle)?.bio,bio);});
      for(const handle of ['nia_local','ada_local'])await eventually(async()=>{
        assert.equal(await badge(handle).count(),companies.length?1:0);
        if(!companies.length)return;
        assert.deepEqual(await badge(handle).locator('.x-role-role').allTextContents(),roles);
        const label=await badge(handle).getByRole('button').getAttribute('aria-label');for(const company of companies)assert.ok(label.includes(company));
        assert.equal(await badge(handle).locator('img').count(),avatarCount);
      });
      if(companies.length){
        await badge('nia_local').getByRole('button').press('Enter');await page.locator('#x-role-details:visible').waitFor();
        assert.deepEqual(await page.locator('#x-role-details .x-role-company-name').allTextContents(),companies);
        assert.deepEqual(await page.locator('#x-role-details .x-role-company-role').allTextContents(),roles);
        assert.doesNotMatch(await page.locator('#x-role-details').innerText(),/Observed public bio|people-first|From a public bio/);
        if(companies.join(',')==='X,SpaceX')await page.screenshot({path:evidence+'/shared-x-spacex.png',fullPage:false});
        if(bio.startsWith('AI Architect at @QuartzFields'))await page.screenshot({path:evidence+'/ambassador-ownership-fixed.png',fullPage:false});
        await page.keyboard.press('Escape');
      }
      await eventually(async()=>{const snapshot=await page.evaluate(()=>window.__fixtureStore.xRoleCache);assert.equal(snapshot?.find(record=>record.handle==='ada_local')?.bio,bio);});
    }
    await description.evaluate(node=>{node.textContent='Researcher at @AnthropicAI. Previously at @Google.';});await relay([{handle:'ada_local',bio:'Engineer at @OpenAI'}]);
    await eventually(async()=>assert.equal(await badge('ada_local').locator('.x-role-role').innerText(),'Engineer'));
  });
  await check('Business classification suppresses profiles without suppressing blue or government people and company-only bios',async()=>{
    const description=page.locator('.profile [data-testid="UserDescription"]');
    await relay([{handle:'nia_local',bio:'Engineer at @OpenAI',verifiedType:'business'}]);await eventually(async()=>assert.equal(await badge('nia_local').count(),0));
    await description.evaluate(node=>{node.textContent='Designer at @Figma';});await page.waitForTimeout(180);assert.equal(await badge('nia_local').count(),0);
    await relay([{handle:'nia_local',bio:'Designer at @Figma',verifiedType:'blue'}]);await eventually(async()=>assert.equal(await badge('nia_local').locator('.x-role-role').innerText(),'Designer'));
    await relay([{handle:'nia_local',bio:'OpenAI',verifiedType:'government'}]);await eventually(async()=>{assert.equal(await badge('nia_local').count(),1);assert.equal(await badge('nia_local').locator('.x-role-role').count(),0);});
    await description.evaluate(node=>{node.textContent='Researcher at @AnthropicAI. Previously at @Google.';});
    await eventually(async()=>assert.equal(await badge('nia_local').locator('.x-role-role').innerText(),'Researcher'));
  });
  await check('300ms hover intent rejects a passing pointer; entering the card preserves it through 120ms grace',async()=>{
    await badge('ada_local').hover();await page.waitForTimeout(150);
    assert.equal(await page.locator('#x-role-details:visible').count(),0);
    await page.mouse.move(5,5);await page.waitForTimeout(350);
    assert.equal(await page.locator('#x-role-details:visible').count(),0);
    await badge('ada_local').hover();await page.locator('#x-role-details:visible').waitFor();
    assert.match(await page.locator('#x-role-details .x-role-company-role').innerText(),/^Engineer$/);
    assert.match(await page.locator('#x-role-details').innerText(),/Self-described/);
    await page.locator('#x-role-details').hover();await page.waitForTimeout(180);
    assert.equal(await page.locator('#x-role-details:visible').count(),1);
    await page.mouse.move(5,5);await page.locator('#x-role-details').waitFor({state:'hidden'});
  });
  await check('removed appearance preferences cannot disable hover or add an info icon',async()=>{
    await page.evaluate(()=>chrome.storage.local.set({xRoleSettings:{consentGranted:true,enabled:true,showRole:true,size:'large',background:false,hovercardTrigger:'click',showInfoIcon:true,theme:'light'}}));
    assert.equal(await badge('ada_local').locator('.x-hover-hint').count(),0);
    assert.equal(await badge('ada_local').getAttribute('data-size'),'small');assert.equal(await badge('ada_local').getAttribute('data-background'),'true');
    await badge('ada_local').hover();await page.locator('#x-role-details:visible').waitFor();
    await page.mouse.move(5,5);await page.locator('#x-role-details').waitFor({state:'hidden'});
  });
  await check('click pins; Escape closes; keyboard activates and restores focus',async()=>{
    const button=badge('ada_local').getByRole('button');await button.click();await page.locator('#x-role-details:visible').waitFor();
    assert.equal(await button.getAttribute('aria-expanded'),'true');await page.keyboard.press('Escape');
    await page.locator('#x-role-details').waitFor({state:'hidden'});await button.focus();await page.keyboard.press('Enter');
    await page.getByRole('button',{name:'Close affiliation details'}).waitFor();assert.equal(await page.getByRole('button',{name:'Close affiliation details'}).evaluate(e=>e===document.activeElement),true);
    await relay([{handle:'ada_local',bio:'Senior Engineer at @OpenAI'}]);
    await eventually(async()=>{
      assert.match(await page.locator('#x-role-details').innerText(),/Senior Engineer/);
      assert.equal(await page.locator('#x-role-details:visible').count(),1);
      assert.equal(await page.getByRole('button',{name:'Close affiliation details'}).evaluate(e=>e===document.activeElement),true);
    });
    await page.keyboard.press('Escape');assert.equal(await button.evaluate(e=>e===document.activeElement),true);
  });
  await page.screenshot({path:evidence+'/desktop-dark.png',fullPage:true});
  await check('profile placement and observed-avatar card match the upstream shell metrics',async()=>{
    const savedAppearanceBeforeTheme=await page.evaluate(()=>window.__fixtureStore.xRoleSettings);
    assert.equal(await page.locator('[data-testid="UserName"] .profile-name .x-role-badge').count(),1);
    await badge('nia_local').getByRole('button').press('Enter');await page.locator('#x-role-details:visible').waitFor();
    assert.match(await page.locator('#x-role-details').innerText(),/Nia Rivera/);
    const metrics=await page.locator('#x-role-details').evaluate(card=>{
      const cs=getComputedStyle(card),header=card.querySelector('.x-posed-card-header'),body=card.querySelector('.x-posed-card-body'),avatar=card.querySelector('.x-posed-card-avatar');
      return {width:Math.round(card.getBoundingClientRect().width),radius:cs.borderRadius,fontSize:cs.fontSize,headerPadding:header&&getComputedStyle(header).padding,bodyPadding:body&&getComputedStyle(body).padding,avatarWidth:avatar&&avatar.getBoundingClientRect().width,avatarRadius:avatar&&getComputedStyle(avatar).borderRadius};
    });
    assert.equal(metrics.width,340);assert.equal(metrics.radius,'12px');assert.equal(metrics.fontSize,'13px');
    assert.equal(metrics.headerPadding,'14px 16px 12px');assert.equal(metrics.bodyPadding,'0px 14px 8px');assert.equal(metrics.avatarWidth,48);assert.equal(metrics.avatarRadius,'8px');
    await page.screenshot({path:evidence+'/matched-card-dark.png',fullPage:false});await page.keyboard.press('Escape');
    await page.getByRole('button',{name:'Light / dark'}).click();await eventually(async()=>assert.equal(await page.locator('html').getAttribute('data-x-role-theme'),'light'));
    await badge('nia_local').getByRole('button').press('Enter');await page.locator('#x-role-details:visible').waitFor();
    assert.equal(await page.locator('#x-role-details').evaluate(e=>getComputedStyle(e).backgroundColor),'rgb(255, 255, 255)');
    assert.deepEqual(await page.evaluate(()=>window.__fixtureStore.xRoleSettings),savedAppearanceBeforeTheme);
    await page.screenshot({path:evidence+'/matched-card-light.png',fullPage:false});await page.keyboard.press('Escape');
    await page.getByRole('button',{name:'Light / dark'}).click();await eventually(async()=>assert.equal(await page.locator('html').getAttribute('data-x-role-theme'),'dark'));
  });
  await check('company-only drops role; company switch updates open card; former/empty removes badge',async()=>{
    await relay([{handle:'ada_local',bio:'OpenAI (@OpenAI)'}]);await eventually(async()=>assert.equal(await badge('ada_local').locator('.x-role-role').count(),0));
    await badge('ada_local').getByRole('button').click();
    await relay([{handle:'ada_local',bio:'Designer at @Figma'}]);
    await eventually(async()=>assert.match(await page.locator('#x-role-details').innerText(),/Figma/));
    assert.doesNotMatch(await page.locator('#x-role-details').innerText(),/OpenAI/);
    await relay([{handle:'ada_local',bio:'Previously designer at @Figma'}]);await eventually(async()=>assert.equal(await badge('ada_local').count(),0));
    assert.equal(await page.locator('#x-role-details:visible').count(),0);
    await relay([{handle:'ada_local',bio:'Engineer @OpenAI'}]);await eventually(async()=>assert.equal(await badge('ada_local').count(),1));
    await relay([{handle:'ada_local',bio:''}]);await eventually(async()=>assert.equal(await badge('ada_local').count(),0));
  });
  await check('terminal ex, abbreviated past dates and future appointments cannot create current badges',async()=>{
    for (const bio of ['Engineer @OpenAI (ex)','Engineer at OpenAI (2021–23)','Incoming engineer at Google','Future CEO at OpenAI']) {
      await relay([{handle:'ada_local',bio}]);await page.waitForTimeout(160);assert.equal(await badge('ada_local').count(),0,bio);
    }
    await relay([{handle:'ada_local',bio:'Engineer @OpenAI | Incoming engineer at Google'}]);
    await eventually(async()=>assert.equal(await badge('ada_local').count(),1));
    assert.match(await badge('ada_local').getByRole('button').getAttribute('aria-label'),/Engineer at OpenAI/);
    assert.doesNotMatch(await badge('ada_local').getByRole('button').getAttribute('aria-label'),/Google/);
  });
  await check('current work descriptors display explicitly without former employers or raw bio',async()=>{
    await relay([{handle:'ada_local',bio:'Developer Experience, SDKs, Tools @OpenAI - prev. SWE @Figma - Web Platform @Adobe'}]);
    await eventually(async()=>{
      assert.equal(await badge('ada_local').count(),1);
      assert.equal(await badge('ada_local').locator('.x-role-role').innerText(),'Developer Experience');
    });
    const label=await badge('ada_local').getByRole('button').getAttribute('aria-label');
    assert.match(label,/Developer Experience at OpenAI/);assert.doesNotMatch(label,/Figma|Adobe|Engineer|SDKs|Tools/);
    await badge('ada_local').getByRole('button').click();await page.locator('#x-role-details:visible').waitFor();
    const cardText=await page.locator('#x-role-details').innerText();
    assert.match(cardText,/Developer Experience/);assert.match(cardText,/Observed /);
    assert.doesNotMatch(cardText,/Observed public bio|SDKs|Tools|Figma|Adobe|employment verification|From a public bio/);
    assert.equal(await page.locator('#x-role-details time').getAttribute('datetime') !== null,true);
    assert.equal(await page.locator('#x-role-details [title]').count(),0);
    await eventually(async()=>assert.match(await page.evaluate(()=>window.__fixtureStore.xRoleCache.find(o=>o.handle==='ada_local').bio),/SDKs, Tools/));
    await page.screenshot({path:evidence+'/compact-work-descriptor-card.png',fullPage:false});
    assert.equal(await page.locator('#x-role-details .x-role-company-name').count(),1);
    await page.keyboard.press('Escape');
  });
  await check('live-style block mention wrappers preserve the work function instead of splitting bio clauses',async()=>{
    const description=page.locator('.profile [data-testid="UserDescription"]');
    await description.evaluate(node=>{
      const values=[['span','Developer Experience, SDKs, Tools '],['div','@OpenAI'],['span',' - prev. SWE '],['div','@Figma'],['span',' - Web Platform '],['div','@Adobe']];
      node.replaceChildren(...values.map(([tag,text])=>{const part=document.createElement(tag);part.textContent=text;return part;}));
    });
    assert.match(await description.innerText(),/Tools\s*\n@OpenAI/);
    await eventually(async()=>assert.equal(await badge('nia_local').locator('.x-role-role').innerText(),'Developer Experience'));
    assert.doesNotMatch(await badge('nia_local').getByRole('button').getAttribute('aria-label'),/Figma|Adobe/);
    await badge('nia_local').getByRole('button').press('Enter');await page.locator('#x-role-details:visible').waitFor();
    assert.equal(await page.locator('#x-role-details .x-role-company-name').innerText(),'OpenAI');
    assert.equal(await page.locator('#x-role-details .x-role-company-role').innerText(),'Developer Experience');
    await page.screenshot({path:evidence+'/wrapped-bio-role-card.png',fullPage:false});
    await page.keyboard.press('Escape');
    await description.evaluate(node=>{node.textContent='Researcher at @AnthropicAI. Previously at @Google.';});
    await eventually(async()=>assert.equal(await badge('nia_local').locator('.x-role-role').innerText(),'Researcher'));
  });
  await check('company-first executive bios render the stated role without hobby text',async()=>{
    for(const [bio,company] of [
      ['@vercel CEO','Vercel'],
      ['Shopify CEO by day, gardener in the evening, hobby coder at night.','Shopify'],
    ]){
      await relay([{handle:'ada_local',bio}]);
      await eventually(async()=>assert.match(await badge('ada_local').getByRole('button').getAttribute('aria-label'),new RegExp('CEO at '+company)));
      assert.equal(await badge('ada_local').count(),1);
      assert.equal(await badge('ada_local').locator('.x-role-role').innerText(),'CEO');
      await badge('ada_local').getByRole('button').press('Enter');await page.locator('#x-role-details:visible').waitFor();
      assert.equal(await page.locator('#x-role-details .x-role-company-name').innerText(),company);
      assert.equal(await page.locator('#x-role-details .x-role-company-role').innerText(),'CEO');
      assert.doesNotMatch(await page.locator('#x-role-details').innerText(),/Dad|hacker|Aspiring|Observed public bio|employment verification/);
      assert.ok(await page.locator('#x-role-details time').getAttribute('datetime'));
      await page.keyboard.press('Escape');
    }
  });
  await check('sampled multiple current affiliations retain local roles and drop them for company-only bios',async()=>{
    await relay([{handle:'ada_local',bio:'@Stripe CEO, @ArcInstitute cofounder.'}]);
    await eventually(async()=>assert.deepEqual(await badge('ada_local').locator('.x-role-role').allTextContents(),['CEO','Cofounder']));
    assert.equal(await badge('ada_local').locator('.x-role-affiliation').count(),2);
    assert.equal(await badge('ada_local').locator('.x-role-affiliation').nth(1).locator('.x-role-company-text').innerText(),'Arc Institute');
    await badge('ada_local').getByRole('button').press('Enter');await page.locator('#x-role-details:visible').waitFor();
    assert.deepEqual(await page.locator('#x-role-details .x-role-company-name').allTextContents(),['Stripe','Arc Institute']);
    assert.deepEqual(await page.locator('#x-role-details .x-role-company-role').allTextContents(),['CEO','Cofounder']);
    assert.ok(await page.locator('#x-role-details time').getAttribute('datetime'));
    assert.doesNotMatch(await page.locator('#x-role-details').innerText(),/Observed public bio|@Stripe CEO|employment verification/);
    await page.keyboard.press('Escape');
    await relay([{handle:'ada_local',bio:'@Stripe | @ArcInstitute'}]);
    await eventually(async()=>{
      assert.equal(await badge('ada_local').locator('.x-role-company-mark').count(),1);
      assert.equal(await badge('ada_local').locator('.x-role-company-text').innerText(),'Arc Institute');
      assert.equal(await badge('ada_local').locator('.x-role-role').count(),0);
    });
    await relay([{handle:'ada_local',bio:'Investor in @Stripe and @ArcInstitute'}]);
    await eventually(async()=>assert.equal(await badge('ada_local').count(),0));
  });
  await check('reported design, voice-area and everything-scope bios display only supported current labels',async()=>{
    const description=page.locator('.profile [data-testid="UserDescription"]');
    await description.evaluate(node=>{
      node.innerHTML='<span>Design at </span><div><a href="/meta">@meta</a></div><span>. Founded Cue (acq @reddit). Ex @spacexsi, </span><div><a href="/google">@google</a></div><span>, @discord, @coatuemgmt.</span>';
    });
    await eventually(async()=>assert.match(await badge('nia_local').getByRole('button').getAttribute('aria-label'),/Design at Meta/));
    assert.equal(await badge('nia_local').locator('.x-role-role').innerText(),'Design');
    assert.doesNotMatch(await badge('nia_local').getByRole('button').getAttribute('aria-label'),/Google|SpaceX|xSI|Reddit/);
    for(const [bio,role] of [['voice @openai','Voice'],['everything @openAI | prev @figma | graduate of @FixtureUni',null]]){
      await description.evaluate((node,bio)=>{node.textContent=bio;},bio);
      await eventually(async()=>{
        assert.equal(await badge('nia_local').locator('.x-role-affiliation').count(),1);
        assert.equal(await badge('nia_local').locator('.x-role-role').count(),role?1:0);
        if(role)assert.equal(await badge('nia_local').locator('.x-role-role').innerText(),role);
        assert.match(await badge('nia_local').getByRole('button').getAttribute('aria-label'),/OpenAI/);
      });
      await badge('nia_local').getByRole('button').press('Enter');await page.locator('#x-role-details:visible').waitFor();
      assert.equal(await page.locator('#x-role-details .x-role-company-name').innerText(),'OpenAI');
      assert.equal(await page.locator('#x-role-details .x-role-company-role').count(),role?1:0);
      if(role)assert.equal(await page.locator('#x-role-details .x-role-company-role').innerText(),role);
      assert.doesNotMatch(await page.locator('#x-role-details').innerText(),/voice @openai|everything|cline|UWMadison|Observed public bio|employment verification/i);
      assert.ok(await page.locator('#x-role-details time').getAttribute('datetime'));
      await page.keyboard.press('Escape');
    }
    await description.evaluate(node=>{node.textContent='Researcher at @AnthropicAI. Previously at @Google.';});
    await eventually(async()=>assert.equal(await badge('nia_local').locator('.x-role-role').innerText(),'Researcher'));
  });
  await check('hidden identity remnants cannot own or cache a visible profile bio, including a recycled profile row',async()=>{
    await page.evaluate(()=>{
      const profile=document.createElement('section');profile.id='visibility-profile';
      profile.innerHTML='<div data-testid="UserName"><div dir="ltr">Visible Owner</div><a hidden href="/stale_owner"><span>@stale_owner</span></a><div><span>@visible_owner</span></div></div><div data-testid="UserDescription">Engineer at @OpenAI</div>';
      document.querySelector('main').prepend(profile);
    });
    await eventually(async()=>{assert.equal(await badge('visible_owner').count(),1);assert.equal(await badge('stale_owner').count(),0);assert.equal(await page.evaluate(()=>window.__fixtureStore.xRoleCache?.some(record=>record.handle==='visible_owner'&&record.bio==='Engineer at @OpenAI')),true);});
    assert.equal(await page.evaluate(()=>window.__fixtureStore.xRoleCache?.some(record=>record.handle==='stale_owner')||false),false);
    await page.evaluate(()=>{const identity=document.querySelector('#visibility-profile [data-testid="UserName"]');identity.hidden=true;identity.innerHTML='<span>@hidden_owner</span>';document.querySelector('#visibility-profile [data-testid="UserDescription"]').textContent='Designer at @Figma';});
    await eventually(async()=>assert.equal(await page.locator('#visibility-profile .x-role-badge').count(),0));
    await page.evaluate(()=>{const identity=document.querySelector('#visibility-profile [data-testid="UserName"]');identity.hidden=false;identity.innerHTML='<div dir="ltr">Recycled Owner</div><a aria-hidden="true" href="/stale_owner"><span>@stale_owner</span></a><div><a href="/recycled_owner"><span>@recycled_owner</span></a></div>';document.querySelector('#visibility-profile [data-testid="UserDescription"]').textContent='Researcher at @AnthropicAI';});
    await eventually(async()=>{assert.equal(await badge('recycled_owner').count(),1);assert.equal(await badge('visible_owner').count(),0);assert.equal(await badge('stale_owner').count(),0);assert.equal(await page.evaluate(()=>window.__fixtureStore.xRoleCache?.some(record=>record.handle==='recycled_owner'&&record.bio==='Researcher at @AnthropicAI')),true);});
    assert.equal(await page.evaluate(()=>window.__fixtureStore.xRoleCache?.some(record=>record.handle==='hidden_owner'||record.handle==='stale_owner')||false),false);
    await page.screenshot({path:evidence+'/visible-owner-recycled.png',fullPage:false});
    await page.evaluate(()=>{document.getElementById('visibility-profile').innerHTML='<div><div data-testid="UserName" hidden><span>@absent_owner</span></div><div data-testid="UserDescription">Designer at @Figma</div></div><div><div data-testid="UserName"><div dir="ltr">Nearby Owner</div><span>@nearby_owner</span></div></div>';});
    await relay([{handle:'owner_tick',bio:'OpenAI'}]);
    await eventually(async()=>assert.equal(await page.evaluate(()=>window.__fixtureStore.xRoleCache?.some(record=>record.handle==='owner_tick')||false),true));
    assert.equal(await page.locator('#visibility-profile .x-role-badge').count(),0);
    assert.equal(await page.evaluate(()=>window.__fixtureStore.xRoleCache?.some(record=>record.handle==='absent_owner'||record.handle==='nearby_owner')||false),false);
    await page.screenshot({path:evidence+'/visible-owner-barrier.png',fullPage:false});
    await page.evaluate(()=>document.getElementById('visibility-profile').remove());
  });
  await check('a previously unseen SPA profile renders its visible Software at Tesla bio without a cached record or relay',async()=>{
    assert.equal(await badge('cold_software').count(),0);
    assert.equal(await page.evaluate(()=>window.__fixtureStore.xRoleCache?.some(record=>record.handle==='cold_software')||false),false);
    await page.evaluate(()=>{
      const profile=document.createElement('section');profile.id='cold-software-profile';
      profile.innerHTML='<div data-testid="UserName"><div dir="ltr">Cold Software</div><div><span>@cold_software</span></div></div><div data-testid="UserDescription">software <div><a href="/Tesla">@Tesla</a></div> · ex-AWS · build stuff &amp; help people · opinions are my own</div>';
      document.querySelector('main').prepend(profile);
    });
    await eventually(async()=>assert.match(await badge('cold_software').getByRole('button').getAttribute('aria-label'),/Software at Tesla/));
    assert.equal(await badge('cold_software').locator('.x-role-role').innerText(),'Software');
    assert.doesNotMatch(await badge('cold_software').getByRole('button').getAttribute('aria-label'),/AWS|Amazon/);
    await eventually(async()=>assert.equal(await page.evaluate(()=>window.__fixtureStore.xRoleCache?.some(record=>record.handle==='cold_software'&&record.affiliations[0]?.role==='Software')||false),true));
    await badge('cold_software').getByRole('button').press('Enter');await page.locator('#x-role-details:visible').waitFor();
    assert.equal(await page.locator('#x-role-details .x-role-company-name').innerText(),'Tesla');
    assert.equal(await page.locator('#x-role-details .x-role-company-role').innerText(),'Software');
    await page.screenshot({path:evidence+'/cold-software-card.png',fullPage:false});
    await page.keyboard.press('Escape');
    await page.evaluate(()=>document.getElementById('cold-software-profile').remove());
    await eventually(async()=>assert.equal(await badge('cold_software').count(),0));
  });
  await check('unseen companies and work areas render useful text fallbacks through visible profile evidence',async()=>{
    assert.equal(await badge('release_owner').count(),0);
    assert.equal(await page.evaluate(()=>window.__fixtureStore.xRoleCache?.some(record=>record.handle==='release_owner')||false),false);
    await page.evaluate(()=>{
      const profile=document.createElement('section');profile.id='release-profile';
      profile.innerHTML='<div data-testid="UserName"><div dir="ltr">Release Holdout</div><div><span>@release_owner</span></div></div><div data-testid="UserDescription"></div>';
      document.querySelector('main').prepend(profile);
    });
    const description=page.locator('#release-profile [data-testid="UserDescription"]');
    for(const [bio,company,role,hasAvatar] of [
      ['Trust & Safety @OpenAI','OpenAI','Trust & Safety',true],
      ['Creator Product @MacRumors','MacRumors','Creator Product',true],
      ['Robotics @northstarworks','northstarworks','Robotics',false],
      ['Principal Engineer at Helio Dynamics','Helio Dynamics','Principal Engineer',false],
      ['Hardware Systems at Meridian Labs','Meridian Labs','Hardware Systems',false],
      ['Product Designer at Northstar International Research Infrastructure Collective','Northstar International Research Infrastructure Collective','Product Designer',false],
    ]){
      await description.evaluate((node,bio)=>{node.textContent=bio;},bio);
      await eventually(async()=>assert.equal(await badge('release_owner').locator('.x-role-role').innerText(),role));
      assert.equal(await badge('release_owner').locator('img').count(),hasAvatar?1:0);
      if(!hasAvatar)assert.match(await badge('release_owner').innerText(),new RegExp(company,'i'));
      await badge('release_owner').getByRole('button').press('Enter');await page.locator('#x-role-details:visible').waitFor();
      assert.match(await page.locator('#x-role-details .x-role-company-name').innerText(),new RegExp(company,'i'));
      assert.equal(await page.locator('#x-role-details .x-role-company-role').innerText(),role);
      assert.ok(await page.locator('#x-role-details time').getAttribute('datetime'));
      assert.doesNotMatch(await page.locator('#x-role-details').innerText(),/Observed public bio|employment verification/);
      if(!hasAvatar)assert.equal(await page.locator('#x-role-details .x-role-company-avatar').count(),0);
      await page.keyboard.press('Escape');
    }
    await page.setViewportSize({width:360,height:800});
    await badge('release_owner').scrollIntoViewIfNeeded();
    const bounds=await badge('release_owner').boundingBox();assert.ok(bounds&&bounds.x>=0&&bounds.x+bounds.width<=360);
    await badge('release_owner').getByRole('button').click();await page.locator('#x-role-details:visible').waitFor();
    assert.equal(await page.locator('#x-role-details .x-role-company-name').innerText(),'Northstar International Research Infrastructure Collective');
    const cardBounds=await page.locator('#x-role-details').boundingBox();assert.ok(cardBounds&&cardBounds.x>=0&&cardBounds.x+cardBounds.width<=360);
    assert.equal(await page.locator('#x-role-details').evaluate(node=>node.scrollWidth<=node.clientWidth),true);
    await page.screenshot({path:evidence+'/unknown-company-mobile.png',fullPage:false});
    await page.keyboard.press('Escape');
    await description.evaluate(node=>{node.textContent='Engineer @OpenAI | Robotics @northstarworks | Principal Engineer at Helio Dynamics';});
    await eventually(async()=>assert.equal(await badge('release_owner').locator('.x-role-affiliation').count(),3));
    await badge('release_owner').getByRole('button').click();await page.locator('#x-role-details:visible').waitFor();
    assert.equal(await page.locator('#x-role-details .x-role-company-name').count(),3);
    await page.keyboard.press('Escape');await page.setViewportSize({width:1200,height:1000});
    for(const bio of ['Former Robotics @northstarworks','Using @northstarworks','Engineer at home','@unknown_person']){
      await description.evaluate((node,bio)=>{node.textContent=bio;},bio);
      await eventually(async()=>assert.equal(await badge('release_owner').count(),0));
    }
    await page.evaluate(()=>document.getElementById('release-profile').remove());
  });
  await check('explicit product areas display as labels while consumer and former-product mentions abstain',async()=>{
    for(const [bio,company,area] of [
      ['Codex App @OpenAI','OpenAI','Codex App'],
      ['Claude @AnthropicAI','Anthropic','Claude'],
      ['API @OpenAI','OpenAI','API'],
    ]){
      await relay([{handle:'ada_local',bio}]);
      await eventually(async()=>assert.equal(await badge('ada_local').locator('.x-role-role').innerText(),area));
      await badge('ada_local').getByRole('button').press('Enter');await page.locator('#x-role-details:visible').waitFor();
      assert.equal(await page.locator('#x-role-details .x-role-company-name').innerText(),company);
      assert.equal(await page.locator('#x-role-details .x-role-company-role').innerText(),area);
      assert.ok(await page.locator('#x-role-details time').getAttribute('datetime'));
      assert.doesNotMatch(await page.locator('#x-role-details').innerText(),/Observed public bio|employment verification/);
      if(area==='Codex App')await page.screenshot({path:evidence+'/product-area-card.png',fullPage:false});
      await page.keyboard.press('Escape');
    }
    for(const [bio,areas,companies] of [
      ['Codex App @OpenAI, Claude Code @AnthropicAI',['Codex App','Claude Code'],['OpenAI','Anthropic']],
      ['Research @Meta, API @OpenAI',['Research','API'],['Meta','OpenAI']],
      ['Research @Meta / Codex App @OpenAI',['Research','Codex App'],['Meta','OpenAI']],
    ]){
      await relay([{handle:'ada_local',bio}]);
      await eventually(async()=>assert.deepEqual(await badge('ada_local').locator('.x-role-role').allTextContents(),areas));
      await badge('ada_local').getByRole('button').press('Enter');await page.locator('#x-role-details:visible').waitFor();
      assert.deepEqual(await page.locator('#x-role-details .x-role-company-name').allTextContents(),companies);
      assert.deepEqual(await page.locator('#x-role-details .x-role-company-role').allTextContents(),areas);
      await page.keyboard.press('Escape');
    }
    await relay([{handle:'ada_local',bio:'Research @Meta, https://example.com/Codex App @OpenAI'}]);
    await eventually(async()=>assert.deepEqual(await badge('ada_local').locator('.x-role-role').allTextContents(),['Research']));
    assert.match(await badge('ada_local').getByRole('button').getAttribute('aria-label'),/Meta/);
    assert.doesNotMatch(await badge('ada_local').getByRole('button').getAttribute('aria-label'),/OpenAI/);
    await relay([{handle:'ada_local',bio:'Engineer @OpenAI, (2019–2022), Research @Meta'}]);
    await eventually(async()=>assert.deepEqual(await badge('ada_local').locator('.x-role-role').allTextContents(),['Research']));
    assert.match(await badge('ada_local').getByRole('button').getAttribute('aria-label'),/Meta/);
    assert.doesNotMatch(await badge('ada_local').getByRole('button').getAttribute('aria-label'),/OpenAI/);
    for(const bio of ['Using Codex App @OpenAI','Codex App @OpenAI (former)','Claude @AnthropicAI fan','Codex App @AnthropicAI','https://example.com/Engineer @OpenAI','www.example.com/?tag=x,Claude @AnthropicAI']){
      await relay([{handle:'ada_local',bio}]);await page.waitForTimeout(160);
      assert.equal(await badge('ada_local').count(),0,bio);
    }
  });
  await check('repeated renders deduplicate; recycled identities cannot retain old badge',async()=>{
    await relay([{handle:'ada_local',bio:'Engineer @OpenAI'},{handle:'ben_local',bio:'Designer @Figma'}]);
    for(let i=0;i<6;i++)await relay([{handle:'ada_local',bio:'Engineer @OpenAI'}]);
    await eventually(async()=>assert.equal(await badge('ada_local').count(),1));await page.getByRole('button',{name:'Recycle first post'}).click();
    await eventually(async()=>{assert.equal(await badge('ada_local').count(),0);assert.equal(await badge('ben_local').count(),2);});
    assert.equal(await page.locator('#timeline article').first().locator('.x-role-badge').count(),1);
    await page.getByRole('button',{name:'SPA rerender'}).click();await eventually(async()=>assert.equal(await badge('ben_local').count(),2));
    assert.equal(await page.locator('a .x-role-badge').count(),0);
  });
  await check('display-name handles cannot redirect profile bio ownership',async()=>{
    await page.evaluate(()=>{
      const node=document.createElement('section');node.id='ambiguous';
      node.innerHTML='<div data-testid="UserName"><div><span>@OpenAI</span></div><div><span>@bob</span></div></div><div data-testid="UserDescription">Engineer at @Apple</div>';
      document.querySelector('main').append(node);
    });
    await page.waitForTimeout(250);assert.equal(await badge('openai').count(),0);assert.equal(await page.locator('#ambiguous .x-role-badge').count(),0);
    await page.locator('#ambiguous').evaluate(e=>e.remove());
  });
  await check('light theme and live display settings preserve native controls',async()=>{
    await page.getByRole('button',{name:'Light / dark'}).click();await eventually(async()=>assert.equal(await page.locator('html').getAttribute('data-x-role-theme'),'light'));
    await page.evaluate(()=>chrome.storage.local.set({xRoleSettings:{consentGranted:true,enabled:true,showRole:false,size:'large',background:false,theme:'system'}}));
    await eventually(async()=>assert.equal(await page.locator('.x-role-role').count(),0));assert.equal(await badge('ben_local').first().getAttribute('data-size'),'small');
    assert.equal(await badge('ben_local').first().getAttribute('data-background'),'true');await page.getByRole('button',{name:'Follow',exact:true}).first().click();
  });
  await page.screenshot({path:evidence+'/desktop-light.png',fullPage:true});
  await check('pause suppresses collection and badges; clear remains clear until new evidence',async()=>{
    await page.evaluate(()=>chrome.storage.local.set({xRoleSettings:{consentGranted:true,enabled:false}}));await eventually(async()=>assert.equal(await page.locator('.x-role-badge').count(),0));
    await relay([{handle:'ada_local',bio:'Engineer @Apple'}]);
    await page.evaluate(()=>chrome.storage.local.set({xRoleSettings:{consentGranted:true,enabled:true}}));
    await page.evaluate(()=>chrome.storage.local.set({xRoleCache:[],xRoleCacheClearedAt:Date.now()}));
    await eventually(async()=>assert.equal(await page.locator('.x-role-badge').count(),0));
    await page.waitForTimeout(500);assert.equal(await page.locator('.x-role-badge').count(),0);
    await relay([{handle:'ben_local',bio:'Engineer @Apple'}]);await eventually(async()=>assert.equal(await badge('ben_local').count(),2));
  });
  await check('mobile touch sheet stays within viewport and dismisses outside',async()=>{
    await page.setViewportSize({width:375,height:812});await page.emulateMedia({colorScheme:'light'});
    // CSS pointer media follows context capabilities; mobile touch is separately tested below.
    await badge('ben_local').first().getByRole('button').click();await page.locator('#x-role-details:visible').waitFor();
    const rect=await page.locator('#x-role-details').boundingBox();assert.ok(rect.x>=0&&rect.x+rect.width<=375);assert.ok(rect.y>=0&&rect.y+rect.height<=812);
    await page.screenshot({path:evidence+'/mobile.png',fullPage:false});await page.mouse.click(5,5);await page.locator('#x-role-details').waitFor({state:'hidden'});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  });
  await check('settings persist and clear cache controls work',async()=>{
    await page.goto(origin+'/dist/options.html');await page.getByRole('heading',{name:'Role-X',exact:true,level:1}).waitFor();
    assert.equal(await page.locator('select,[name=background],[name=showInfoIcon],#preview-info').count(),0);
    assert.equal(await page.locator('.preview-company img').count(),0);
    await page.emulateMedia({colorScheme:'dark'});await eventually(async()=>assert.equal(await page.locator('html').getAttribute('data-x-role-theme'),'dark'));
    await page.screenshot({path:evidence+'/settings-default-dark.png',fullPage:true});
    await page.getByLabel('Show role beside company').uncheck();
    await eventually(async()=>assert.deepEqual(await page.evaluate(()=>window.__fixtureStore.xRoleSettings),{consentGranted:true,enabled:true,showRole:false}));
    await page.emulateMedia({colorScheme:'light'});await eventually(async()=>assert.equal(await page.locator('html').getAttribute('data-x-role-theme'),'light'));
    await page.getByRole('button',{name:'Clear bios'}).click();await page.getByRole('status').filter({hasText:'Saved bios cleared'}).waitFor();
    await page.screenshot({path:evidence+'/settings.png',fullPage:true});
  });
  await check('settings error follows system theme without a successful storage read',async()=>{
    const failing = await browser.newContext({colorScheme:'light'});
    try {
      await failing.route('**/*', route => route.request().url().startsWith(origin+'/') ? route.continue() : route.abort());
      await failing.addInitScript(() => { window.chrome = {runtime:{id:'test'},storage:{local:{async get(){throw new Error('fixture read failure');}},onChanged:{addListener(){}}}}; });
      const errorPage=await failing.newPage();
      await errorPage.goto(origin+'/dist/options.html');
      await errorPage.getByRole('status').filter({hasText:'Could not read local settings'}).waitFor();
      assert.equal(await errorPage.locator('html').getAttribute('data-x-role-theme'),'light');
      await errorPage.emulateMedia({colorScheme:'dark'});
      await eventually(async()=>assert.equal(await errorPage.locator('html').getAttribute('data-x-role-theme'),'dark'));
    } finally { await failing.close(); }
  });
  const mobile = await browser.newContext({viewport:{width:375,height:812},isMobile:true,hasTouch:true,colorScheme:'dark'});
  await mobile.addInitScript(({origin,observedCompanies})=>{window.fixtureCompanies=observedCompanies;window.chrome={
    runtime:{getURL:path=>`${origin}/dist/${path}`},
    storage:{local:{async get(){return {xRoleSettings:{consentGranted:true,enabled:true},xRoleAppearancePresetVersion:1};},async set(){}},onChanged:{addListener(){},removeListener(){}}}
  };},{origin,observedCompanies});
  await mobile.route('**/*',route=>{const url=route.request().url();if(url.startsWith(origin+'/'))return route.continue();if(avatarUrls.has(url))return route.fulfill({status:200,contentType:'image/png',headers:{'access-control-allow-origin':'*'},body:avatarPng});unexpected.push(url);return route.abort();});
  const touch=await mobile.newPage();touch.on('pageerror',error=>errors.push(error.message));touch.on('console',message=>{if(['error','warning'].includes(message.type()))errors.push(message.text());});await touch.goto(origin+'/tests/fixture.html');
  await touch.getByRole('button',{name:'Observe bios'}).tap();await touch.locator('.x-role-badge[data-handle="ada_local"] button').tap();
  await touch.locator('#x-role-details:visible').waitFor();
  await check('real touch pointer opens bottom sheet with accessible close',async()=>{
    assert.equal(await touch.evaluate(()=>matchMedia('(hover: none)').matches),true);
    const rect=await touch.locator('#x-role-details').boundingBox();assert.ok(rect.x>=0&&rect.x+rect.width<=375);assert.ok(rect.y>=0&&rect.y+rect.height<=812);
    await touch.locator('#x-role-details img').first().evaluate(img=>img.decode());await touch.waitForTimeout(200);
    await touch.screenshot({path:evidence+'/touch.png',fullPage:false});await touch.getByRole('button',{name:'Close affiliation details'}).tap();await touch.locator('#x-role-details').waitFor({state:'hidden'});
  });
  await mobile.close();
  await check('no app console/page errors or unexpected external requests',async()=>{assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[]);assert.deepEqual(bundledRequests,[]);});
  await writeFile(evidence+'/result.json',JSON.stringify({browser:await browser.version(),origin,viewports:['1200x1000','375x812 touch and pointer'],browserPlugin:'absent; regular Playwright',checks,errors,unexpected,screenshots:['technoking-easter-egg-wide.png','technoking-easter-egg-narrow.png','technoking-easter-egg-narrow-bottom.png','leading-native-people-wide.png','leading-native-people-narrow.png','company-avatar-color-light.png','desktop-dark.png','matched-card-dark.png','matched-card-light.png','desktop-light.png','mobile.png','settings-default-dark.png','settings.png','touch.png']},null,2));
  console.log(`${checks.length} browser flows passed. Evidence: ${evidence}`);
} catch(error) {
  await page.screenshot({path:evidence+'/failure.png',fullPage:true}).catch(()=>{});
  await writeFile(evidence+'/failure.html',await page.content()).catch(()=>{});
  console.error('Fixture state:',await page.evaluate(()=>({badges:[...document.querySelectorAll('.x-role-badge')].map(e=>({handle:e.dataset.handle,text:e.textContent})),store:window.__fixtureStore})).catch(()=>({})));
  throw error;
} finally {await browser.close();await new Promise(resolve=>server.close(resolve));}
