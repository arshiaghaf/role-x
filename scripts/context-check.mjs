/** Context-reload regression in a disposable browser, with synthetic APIs only. */
import { chromiumOptions, evidenceDirectory } from './browser-fixture.mjs';
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const root=resolve(fileURLToPath(new URL('..',import.meta.url)));
const runtimeDir=resolve(root,process.env.X_ROLE_BUILD_DIR||'dist');
const evidence = await evidenceDirectory('context');
const baseline=process.env.X_ROLE_CONTEXT_BASELINE==='1';
const {version}=JSON.parse(await readFile(resolve(root,'package.json'),'utf8'));
const mime={'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.png':'image/png'};
const server=createServer(async(req,res)=>{
  try{
    const pathname=new URL(req.url,'http://localhost').pathname;
    if(pathname==='/favicon.ico'){res.writeHead(204).end();return;}
    if(!/^\/(?:tests\/fixture\.html|dist\/(?:content\.js|passive\.js|content\.css|companies\/[a-z0-9_-]+\.svg|icons\/icon64\.png))$/.test(pathname)){res.writeHead(404).end();return;}
    const inRuntime=pathname.startsWith('/dist/');
    const base=inRuntime?runtimeDir:root;
    const file=resolve(base,inRuntime?pathname.slice(6):'.'+pathname);
    if(!file.startsWith(base+sep)){res.writeHead(404).end();return;}
    res.writeHead(200,{'content-type':mime[extname(file)]});res.end(await readFile(file));
  }catch{res.writeHead(404).end();}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin='http://127.0.0.1:'+server.address().port;
const browser=await chromium.launch({headless:true,
  ...chromiumOptions,
  args:['--disable-background-networking']});
const results=[],unexpected=[];
async function eventually(fn){
  let failure;for(let i=0;i<60;i++){try{await fn();return;}catch(error){failure=error;await new Promise(resolve=>setTimeout(resolve,50));}}
  throw failure;
}
try{
  for(const mode of ['runtime-loss','storage-sync','storage-async','unrelated-sync']){
    const context=await browser.newContext({viewport:{width:1100,height:900}});
    await context.route('**/*',route=>{
      if(route.request().url().startsWith(origin+'/'))return route.continue();
      unexpected.push(route.request().url());return route.abort();
    });
    await context.addInitScript(({origin,mode})=>{
      const state={xRoleCache:[],xRoleSettings:{consentGranted:true,enabled:true,showRole:true}},listeners=new Set();
      const clone=value=>value===undefined?undefined:structuredClone(value);
      const probe=window.__contextProbe={failed:false,calls:0,enabled:[],state};
      window.addEventListener('x-role:enabled',event=>probe.enabled.push(JSON.parse(event.detail).enabled));
      const failure=()=>new Error(mode==='unrelated-sync'?'Synthetic unrelated asset failure':'Extension context invalidated.');
      const nativeStyle=window.getComputedStyle.bind(window);
      window.getComputedStyle=(...args)=>{if(probe.failed&&mode==='unrelated-sync')throw failure();return nativeStyle(...args);};
      window.chrome={
        runtime:{get id(){return probe.failed&&mode==='runtime-loss'?undefined:'synthetic-x-role';},getURL(path){
          probe.calls++;
          if(probe.failed&&(mode==='asset-sync'||mode==='unrelated-sync'))throw failure();
          return origin+'/dist/'+path;
        }},
        storage:{local:{
          get(keys){
            probe.calls++;
            if(probe.failed&&mode==='storage-sync')throw failure();
            if(probe.failed&&mode==='storage-async')return Promise.reject(failure());
            const list=keys==null?Object.keys(state):Array.isArray(keys)?keys:[keys];
            return Promise.resolve(Object.fromEntries(list.map(key=>[key,clone(state[key])])));
          },
          async set(values){
            probe.calls++;
            const changes={};for(const[key,value]of Object.entries(values)){changes[key]={oldValue:clone(state[key]),newValue:clone(value)};state[key]=clone(value);}
            for(const listener of listeners)listener(changes,'local');
          }
        },onChanged:{addListener:listener=>listeners.add(listener),removeListener:listener=>listeners.delete(listener)}}
      };
    },{origin,mode});
    const page=await context.newPage(),errors=[];
    page.on('pageerror',error=>errors.push({message:error.message,stack:error.stack}));
    await page.goto(origin+'/tests/fixture.html');
    await page.locator('.profile .x-role-badge').waitFor();
    if(!baseline)assert.equal(await page.locator('html').getAttribute('data-x-role-version'),version);
    await eventually(async()=>assert.ok((await page.evaluate(()=>window.__contextProbe.state.xRoleCache)).length>0));
    const previousCache=await page.evaluate(()=>JSON.stringify(window.__contextProbe.state.xRoleCache));
    await page.evaluate(()=>{
      window.__contextProbe.failed=true;
      document.querySelector('.profile [data-testid="UserDescription"]').textContent='Engineer at @Apple';
    });
    if(mode==='unrelated-sync'){
      await eventually(async()=>assert.ok(errors.some(error=>error.message==='Synthetic unrelated asset failure')));
      assert.notEqual(await page.locator('html').getAttribute('data-x-role-state'),'invalidated');
    }else if(baseline){
      if(mode==='storage-async'){
        await page.waitForTimeout(650);
        assert.ok(await page.locator('.x-role-badge').count()>0);
        assert.notEqual(await page.locator('html').getAttribute('data-x-role-state'),'invalidated');
      }else await eventually(async()=>assert.ok(errors.some(error=>/Extension context invalidated/.test(error.message))));
    }else{
      await eventually(async()=>assert.equal(await page.locator('html').getAttribute('data-x-role-state'),'invalidated'));
      assert.equal(await page.locator('.x-role-badge,#x-role-details:visible').count(),0);
      assert.equal(await page.evaluate(()=>window.__contextProbe.enabled.at(-1)),false);
      assert.deepEqual(errors,[]);
      assert.equal(await page.evaluate(()=>JSON.stringify(window.__contextProbe.state.xRoleCache)),previousCache);
      const calls=await page.evaluate(()=>window.__contextProbe.calls);
      await page.getByRole('button',{name:'Observe bios',exact:true}).click();
      await page.getByRole('button',{name:'Light / dark',exact:true}).click();
      await page.waitForTimeout(500);
      assert.equal(await page.evaluate(()=>window.__contextProbe.calls),calls);
      assert.equal(await page.locator('.x-role-badge').count(),0);
      assert.equal(await page.locator('body').evaluate(e=>e.classList.contains('light')),true);
    }
    results.push({mode,errors,version:await page.locator('html').getAttribute('data-x-role-version'),state:await page.locator('html').getAttribute('data-x-role-state')});
    console.log('PASS '+mode+(mode==='unrelated-sync'?' unrelated failure remains visible':baseline?' baseline reproduction':' scoped shutdown'));
    await context.close();
  }
  assert.deepEqual(unexpected,[]);
  await writeFile(evidence+(baseline?'/baseline.json':'/result.json'),JSON.stringify({baseline,results,unexpected},null,2));
}finally{
  await browser.close();
  await new Promise(resolve=>server.close(resolve));
}
