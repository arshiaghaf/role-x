/** Synthetic colorful public company images. Never contact X or a real logo service. */
import {deflateSync} from 'node:zlib';
const identities = [['OpenAI','openai'],['AnthropicAI','anthropic'],['Apple','apple'],['Google','google'],['Microsoft','microsoft'],['Meta','meta'],['Amazon','amazon'],['NVIDIA','nvidia'],['Tesla','tesla'],['SpaceX','spacex'],['SpaceXSI','xsi'],['Neuralink','neuralink'],['Starlink','starlink'],['boringcompany','boring-company'],['X','x'],['Stripe','stripe'],['Vercel','vercel'],['GitHub','github'],['Figma','figma'],['NotionHQ','notion'],['Linear','linear'],['Cloudflare','cloudflare'],['Netflix','netflix'],['Shopify','shopify'],['Salesforce','salesforce'],['Adobe','adobe'],['MacRumors','macrumors']];
export const observedCompanies=identities.map(([handle,id],index)=>({handle,accountId:String(1000+index),avatarUrl:`https://pbs.twimg.com/profile_images/123/${id}.png`}));
export const companyUsers=observedCompanies.map(({handle,accountId,avatarUrl})=>({__typename:'User',rest_id:accountId,core:{screen_name:handle},avatar:{image_url:avatarUrl},verification:{verified_type:'Business'}}));
function crc(b){let v=0xffffffff;for(const x of b){v^=x;for(let n=0;n<8;n++)v=(v>>>1)^(v&1?0xedb88320:0);}return(v^0xffffffff)>>>0;}
function chunk(t,d){const tag=Buffer.from(t),s=Buffer.alloc(4),c=Buffer.alloc(4);s.writeUInt32BE(d.length);c.writeUInt32BE(crc(Buffer.concat([tag,d])));return Buffer.concat([s,tag,d,c]);}
const size=32,raw=Buffer.alloc((size*4+1)*size);for(let y=0;y<size;y++)for(let x=0;x<size;x++){const p=y*(size*4+1)+1+x*4;raw.set(x<16?[233,43,91,255]:[24,182,219,255],p);}
const ih=Buffer.alloc(13);ih.writeUInt32BE(size);ih.writeUInt32BE(size,4);ih[8]=8;ih[9]=6;
export const avatarPng=Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',ih),chunk('IDAT',deflateSync(raw)),chunk('IEND',Buffer.alloc(0))]);
