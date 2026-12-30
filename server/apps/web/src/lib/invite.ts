import { androidApplicationId, REFERRAL_CODE_PATTERN, toPublicBrand, type Brand, type Locale, type StoreId } from '@app/shared';
import { ui } from '../content/ui';
import { brandConfig } from './brand';
import { dir, fill } from './i18n';
import { liveStores } from './stores';

/** The invite page's address: `/i/<code>` on the links host, all of them served by `/i/index.html`. */
export const INVITE_PATH = '/i/';

/** A store the app is published in, as the invite page's script offers it. */
export interface InviteStore {
  id: StoreId;
  name: string;
  button: string;
  listingUrl: string;
  /** The application id the store's build is published under, for the `intent://` open. */
  package: string | undefined;
  /** The listing passes `referrer=ref_<code>` on to the installed app (Google Play's install referrer). */
  referrer: boolean;
}

export interface InviteTexts {
  dir: 'rtl' | 'ltr';
  title: string;
  lead: string;
  kind: string;
  code: string;
  copy: string;
  copied: string;
  noScript: string;
  /** From the store to where the code is entered. */
  steps: string[];
  open: string;
  missing: string;
  soon: string;
  /** The live stores in the locale's order. */
  stores: InviteStore[];
}

/** What the page's script reads, all of it from the brand and the build's environment. */
export interface InviteData {
  defaultLocale: Locale;
  /** The host the app handles invite links on (`domains.links`, or PUBLIC_LINKS_URL). */
  linksHost: string;
  /** REFERRAL_CODE_PATTERN's source. */
  pattern: string;
  locales: Partial<Record<Locale, InviteTexts>>;
}

export function inviteData(config: Brand = brandConfig): InviteData {
  const publicBrand = toPublicBrand(config);
  const locales: Partial<Record<Locale, InviteTexts>> = {};
  for (const locale of publicBrand.locales) {
    const strings = ui[locale];
    locales[locale] = {
      dir: dir(locale),
      title: fill(locale, strings.inviteTitle),
      lead: fill(locale, strings.inviteLead),
      kind: strings.inviteKind,
      code: strings.inviteCode,
      copy: strings.inviteCopy,
      copied: strings.inviteCopied,
      noScript: strings.inviteNoScript,
      steps: strings.inviteSteps.map((step) => fill(locale, step)),
      open: strings.inviteOpen,
      missing: strings.inviteMissing,
      soon: fill(locale, strings.downloadSoon),
      stores: liveStores(publicBrand, locale).map((store) => ({
        id: store.id,
        name: strings.stores[store.id].name,
        button: strings.stores[store.id].button,
        listingUrl: store.listingUrl,
        package: androidApplicationId(config, store.id),
        referrer: store.id === 'play',
      })),
    };
  }
  return { defaultLocale: publicBrand.defaultLocale, linksHost: config.domains.links, pattern: REFERRAL_CODE_PATTERN.source, locales };
}

/**
 * The page's logic, plain ES5 so any browser runs it: the visitor's language
 * among the brand's, the code from the path (spaces and dashes dropped, upper
 * case, as the app reads it), each store's link (Play's with the install
 * referrer) and, on Android, one `intent://` open per application id that
 * falls back to that store's listing when the app is not installed.
 */
export const INVITE_LOGIC = `function invite(d,path,langs,android){
var locale=d.defaultLocale,i,c;
for(i=0;i<langs.length;i++){c=String(langs[i]).slice(0,2).toLowerCase();if(Object.prototype.hasOwnProperty.call(d.locales,c)){locale=c;break;}}
var t=d.locales[locale],m=/^\\/i\\/([^\\/]+)\\/?$/.exec(path),code='';
if(m){try{code=decodeURIComponent(m[1]);}catch(e){code='';}}
code=code.replace(/[\\s-]/g,'').toUpperCase();
if(!new RegExp(d.pattern).test(code))code='';
var stores=[],opens=[],seen={};
for(i=0;i<t.stores.length;i++){
var s=t.stores[i],href=s.listingUrl;
if(code&&s.referrer)href+=(href.indexOf('?')<0?'?':'&')+'referrer='+encodeURIComponent('ref_'+code);
stores.push({id:s.id,label:s.button,href:href});
if(code&&android&&s.package&&!seen[s.package]){seen[s.package]=1;opens.push({id:s.id,name:s.name,href:'intent://'+d.linksHost+'/i/'+code+'#Intent;scheme=https;package='+s.package+';S.browser_fallback_url='+encodeURIComponent(href)+';end'});}
}
return {locale:locale,texts:t,code:code,stores:stores,opens:opens};
}`;

/**
 * The page's whole inline script: the logic, the data, and the page's
 * elements filled from them. The code can be copied where the browser lets
 * a page do that; it is in large letters either way.
 */
export function inviteScript(data: InviteData): string {
  const json = JSON.stringify(data).replace(/</g, '\\u003c');
  return `(function(){${INVITE_LOGIC}
var r=invite(${json},location.pathname,navigator.languages||[navigator.language||''],/Android/i.test(navigator.userAgent||''));
var doc=document,root=doc.documentElement,t=r.texts,i,a,li;
function el(n){return doc.querySelector('[data-invite="'+n+'"]');}
root.lang=r.locale;root.dir=t.dir;doc.title=t.title;
el('title').textContent=t.title;el('lead').textContent=t.lead;el('kind').textContent=t.kind;el('code-label').textContent=t.code;
el('soon').textContent=t.soon;el('missing').textContent=t.missing;
var steps=el('steps');steps.textContent='';steps.hidden=!r.code||!r.stores.length;
for(i=0;i<t.steps.length;i++){li=doc.createElement('li');li.textContent=t.steps[i];steps.appendChild(li);}
if(r.code){el('code').textContent=r.code;el('code-box').hidden=false;}else{el('missing-box').hidden=false;}
var copy=el('copy'),label=el('code-label'),board=navigator.clipboard;
function said(copied){label.textContent=copied?t.copied:t.code;copy.className=copied?'copied':'';}
copy.setAttribute('aria-label',t.copy);
if(r.code&&board&&board.writeText){copy.hidden=false;copy.onclick=function(){board.writeText(r.code).then(function(){said(true);setTimeout(function(){said(false);},2000);},function(){copy.hidden=true;});};}
var list=el('stores');list.textContent='';
for(i=0;i<r.stores.length;i++){li=doc.createElement('li');a=doc.createElement('a');a.className='button store';a.href=r.stores[i].href;a.rel='noopener';a.setAttribute('data-store',r.stores[i].id);a.textContent=r.stores[i].label;li.appendChild(a);list.appendChild(li);}
var opens=el('opens');
for(i=0;i<r.opens.length;i++){li=doc.createElement('li');a=doc.createElement('a');a.className='button secondary';a.href=r.opens[i].href;a.textContent=r.opens.length>1?t.open+' · '+r.opens[i].name:t.open;li.appendChild(a);opens.appendChild(li);}
el('opens-box').hidden=r.opens.length===0;
})();`;
}
