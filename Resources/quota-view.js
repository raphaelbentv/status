// Cadran et calendrier des quotas, partagés par le popup et la fenêtre, avec les détails d'un compte, la courbe et les coûts (comme quota-core.js : une seule copie,
// pour que les deux montrent la même chose). Produit du HTML, sans toucher au DOM ; l'habillage est dans
// quota-view.css. La page fournit `chooseAccount(id)`, appelée par un clic sur une ligne du calendrier.
(function(root){
const I=root.StatusI18n,t=root.t;
const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const {isSession,isWeekly,isCodexSpark,isScopedWeekly,mainWeekly,isFable,used,isConnected,isLive,exhaustAt}=root.StatusQuota;
const PROVIDERS={openai:'OpenAI',claude:'Claude'};
// Teinte de chaque fournisseur : posée par la page, dont les jetons de couleur diffèrent.
const INK={openai:'var(--blue)',claude:'var(--orange)'};
const fin=v=>typeof v==='number'&&Number.isFinite(v);
const reset=w=>{
  if(!w?.resetsAt)return '—';
  const s=w.resetsAt-Date.now()/1000;
  if(s<=0)return t('d.reset');
  const d=Math.floor(s/86400),h=Math.floor(s%86400/3600),m=Math.floor(s%3600/60);
  if(d>0)return t('d.in',{v:`${d} ${t('unit.day')} ${h} ${t('unit.hour')}`});
  if(h>0)return t('d.in',{v:`${h} ${t('unit.hour')} ${String(m).padStart(2,'0')}`});
  return t('d.in',{v:`${m} ${t('unit.min')}`});
};
// « À sec vers jeu. 14 h » : seulement si le rythme actuel épuise la fenêtre avant son renouvellement.
const exhaustLine=(w,cls='exhaust')=>{const at=exhaustAt(w);return at?`<div class="${cls}">${esc(t('q.exhaust',{at:I.date(Math.round(at/3600)*3600000,{weekday:'short',hour:'numeric'})}))}</div>`:''};
const ageLabel=timestamp=>{if(!timestamp)return '';const min=Math.max(0,Math.round((Date.now()/1000-timestamp)/60));return min<1?t('d.now'):min<60?t('d.agoMin',{n:min}):t('d.agoHour',{n:Math.round(min/60)})};
// `pace` (0–100) : petit trait à l'endroit où serait un quota consommé régulièrement.
function ring(size,width,value,color,inner='',cls='',attrs='',pace=null){
  const r=(size-width)/2,c=2*Math.PI*r,v=Math.max(0,Math.min(100,fin(value)?value:0)),len=v/100*c;
  return `<span class="ring${cls?' '+cls:''}" style="width:${size}px;height:${size}px"${attrs}><svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" aria-hidden="true"><circle cx="${size/2}" cy="${size/2}" r="${r}" style="stroke:var(--track)" stroke-width="${width}"/>${v>0?`<circle cx="${size/2}" cy="${size/2}" r="${r}" style="stroke:${color}" stroke-width="${width}" stroke-dasharray="${len.toFixed(2)} ${(c-len).toFixed(2)}"/>`:''}${fin(pace)?`<circle class="pace" cx="${size/2}" cy="${size/2}" r="${r}" stroke-width="${width+4}" stroke-dasharray="2 ${(c-2).toFixed(2)}" stroke-dashoffset="${(1-pace/100*c).toFixed(2)}"/>`:''}</svg>${inner?`<span class="in">${inner}</span>`:''}</span>`;
}
// Gravité d'après la consommation : orange dès 80 %, rouge dès 95 %.
const quotaSev=value=>value===null||!fin(value)?'':value>=95?'crit':value>=80?'warn':'';
const quotaColor=(value,ink)=>({crit:'var(--crit)',warn:'var(--warn)'}[quotaSev(value)]||ink);
// Anneau d'une fenêtre de quota : il se vide à mesure que le quota est consommé, comme le chiffre qu'il
// entoure. Rien sans valeur : pas de jauge inventée.
// Part qui resterait en consommant au même rythme du début à la fin : au-dessus, il y a de la marge.
function idealLeft(w){
  const minutes=fin(w?.durationMinutes)?w.durationMinutes:isSession(w)?300:isWeekly(w)?10080:null;
  if(!minutes||!w.resetsAt)return null;
  const left=(w.resetsAt-Date.now()/1000)/60/minutes*100;
  return left>0&&left<=100?left:null;
}
function quotaRing(window,ink,size,width,inner='',cls=''){
  const value=used(window);
  if(value===null||!fin(value))return '';
  const pace=size>40?idealLeft(window):null;
  return ring(size,width,100-value,quotaColor(value,ink),inner,cls,`${pace===null?'':` title="${t('pop.pace',{v:I.pct(Math.round(pace))})}"`} role="meter" aria-label="${t('menu.remaining',{label:esc(I.label(window.label)||window.windowId||'Quota')})}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${100-value}" aria-valuetext="${t('menu.valueText',{used:I.pct(value),left:I.pct(100-value)})}"`,pace);
}
// « 6 j 12 h » : la durée seule, l'endroit où elle s'affiche dit déjà qu'il s'agit du renouvellement.
const resetShort=w=>{
  if(!w?.resetsAt)return '—';
  const s=w.resetsAt-Date.now()/1000;
  if(s<=0)return t('d.reset');
  const d=Math.floor(s/86400),h=Math.floor(s%86400/3600),m=Math.floor(s%3600/60);
  return d>0?`${d} ${t('unit.day')} ${h} ${t('unit.hour')}`:h>0?`${h} ${t('unit.hour')} ${String(m).padStart(2,'0')}`:`${m} ${t('unit.min')}`;
};
// Grand décompte : les unités s'effacent derrière les chiffres (« 17 h 12 »).
const bigTime=text=>/^\d/.test(text)?text.replace(/ ?(\p{L}+) ?/gu,'<small>$1</small>'):text;
function accountSummary(account){
  const connected=isConnected(account.provider,account);
  const windows=(account.windows||[]).filter(w=>!(account.provider==='openai'&&isCodexSpark(w))&&!isFable(w)&&!isScopedWeekly(w)&&isLive(w));
  const weekly=connected?mainWeekly(windows):null,value=used(weekly),ideal=weekly?idealLeft(weekly):null;
  return {account,connected,weekly,session:connected?windows.find(isSession)||null:null,left:value===null||!fin(value)?null:100-value,
    // Points d'avance sur un rythme régulier ; négatif : le quota part plus vite que le temps.
    margin:value===null||ideal===null?null:Math.round(100-value-ideal),ink:quotaColor(value,INK[account.provider]),sev:quotaSev(value)};
}
// Même ordre que le tableau de bord : prochain renouvellement d'abord.
const summaries=accounts=>(accounts||[]).map(accountSummary).sort((a,b)=>StatusQuota.compareByReset(a.account,b.account));
const DAY=86400000;
function renewalDay(ms){
  const day=v=>new Date(v).setHours(0,0,0,0),diff=Math.round((day(ms)-day(Date.now()))/DAY);
  return diff<=0?t('d.today'):diff===1?t('d.tomorrow'):I.date(ms,{weekday:'long'});
}
const meter=x=>`role="meter" aria-label="${t('menu.remaining',{label:esc(I.label(x.weekly.label)||x.weekly.windowId||'Quota')})}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${x.left}" aria-valuetext="${t('menu.valueText',{used:I.pct(100-x.left),left:I.pct(x.left)})}"`;
const paceText=x=>x.margin===null?'':x.margin<0?t('pop.fast',{n:-x.margin}):t('pop.margin',{n:x.margin});
// ── Aspect choisi dans Général (même réglage pour la fenêtre et le popup) ──
const LAYOUTS=['calendar','bars','rings'],DIALS=['arcs','ticks','half','level','digits'];
// « theme » garde la matière du thème ; hatch, blocks, slant, cursor, neon, line et pill sont les jauges d'origine.
const SHAPES=['theme','tube','pill','line','neon','hatch','blocks','slant','cursor','knob','needle','beads','ticks','stairs','heat'];
const STYLE={layout:'calendar',shape:'theme',dial:'arcs'};
function setStyle(style){
  STYLE.layout=LAYOUTS.includes(style?.layout)?style.layout:'calendar';
  STYLE.shape=SHAPES.includes(style?.shape)?style.shape:'theme';
  STYLE.dial=DIALS.includes(style?.dial)?style.dial:'arcs';
}
// Jauge droite : la partie allumée est ce qui reste. Sur le calendrier elle est calée à droite (vers le
// renouvellement) ; pleine largeur, elle part de la gauche. `at` : position et largeur en style CSS.
function gauge(left,ink,{shape=STYLE.shape,at='',attrs='',fromLeft=false}={}){
  const side=fromLeft?' from-left':'';
  return shape==='theme'?`<span class="tube${side}" style="${at}"${attrs}><i style="width:${left}%;background:${ink};color:${ink}"></i></span>`
    :`<span class="bar g-${shape}${side}" style="${at};color:${ink}"${attrs}><i style="width:${left}%"></i></span>`;
}
// Les autres cadrans ne montrent que le compte choisi : un seul chiffre, une seule forme.
function dialShape(x,size,style){
  const c=size/2,left=x.left??0;
  if(style==='digits')return '';
  if(style==='level'){  // niveau : le disque se vide par le haut
    const r=c-2,y=c+r-2*r*left/100,id='lv-'+size+'-'+left;
    return `<svg class="flat" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" aria-hidden="true"><clipPath id="${id}"><circle cx="${c}" cy="${c}" r="${r-3}"/></clipPath><circle cx="${c}" cy="${c}" r="${r}" style="stroke:${x.ink}" stroke-width="1.5"/><g clip-path="url(#${id})"><rect x="0" y="0" width="${size}" height="${size}" style="fill:var(--fill)"/><rect x="0" y="${y.toFixed(1)}" width="${size}" height="${size}" style="fill:${x.ink}" opacity=".38"/><rect x="0" y="${y.toFixed(1)}" width="${size}" height="1.5" style="fill:${x.ink}"/></g></svg>`;
  }
  const width=size*(style==='half'?.09:.12),r=c-width/2-1;
  if(style==='half'){  // compteur ouvert en bas, avec son curseur
    const a=v=>(150+240*v/100)*Math.PI/180,pt=v=>`${(c+r*Math.cos(a(v))).toFixed(2)} ${(c+r*Math.sin(a(v))).toFixed(2)}`;
    const arc=(from,to)=>`M${pt(from)}A${r} ${r} 0 ${(to-from)*2.4>180?1:0} 1 ${pt(to)}`;
    const [kx,ky]=pt(left).split(' ');
    return `<svg class="flat" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" aria-hidden="true"><path d="${arc(0,100)}" fill="none" style="stroke:var(--track)" stroke-width="${width}" stroke-linecap="round"/>${left>0?`<path d="${arc(0,left)}" fill="none" style="stroke:${x.ink}" stroke-width="${width}" stroke-linecap="round"/>`:''}<circle cx="${kx}" cy="${ky}" r="${(width*.72).toFixed(2)}" style="fill:var(--text);stroke:none"/></svg>`;
  }
  const n=40,lit=Math.round(left/100*n);  // graduations
  return `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" aria-hidden="true">${Array.from({length:n},(_,k)=>{const g=k/n*2*Math.PI,q=(d)=>`${(c+d*Math.cos(g)).toFixed(2)} ${(c+d*Math.sin(g)).toFixed(2)}`;return `<path d="M${q(r-width/2)}L${q(r+width/2)}" style="stroke:${k<lit?x.ink:'var(--track)'}" stroke-width="${(size*.026).toFixed(2)}" stroke-linecap="round"/>`}).join('')}</svg>`;
}
// Cadran : un arc par compte, le premier à se renouveler dehors. Au-delà de trois, les arcs deviendraient
// illisibles : seul le compte choisi reste, les autres sont sur le calendrier.
function dial(rows,x,size=112,style=STYLE.dial){
  const width=Math.round(size*.054),gap=Math.round(size*.027),c=size/2,shown=rows.filter(r=>r.weekly);
  const arcs=(shown.length>3?shown.filter(r=>r===x):shown).map((r,i)=>{
    const radius=c-width/2-i*(width+gap),L=2*Math.PI*radius,len=r.left/100*L,ideal=idealLeft(r.weekly),far=r===x?'':' class="far"';
    const at=`cx="${c}" cy="${c}" r="${radius}"`;
    return `<circle ${at}${far} style="stroke:var(--track)" stroke-width="${width}"/>${r.left>0?`<circle ${at}${far} style="stroke:${r.ink}" stroke-width="${width}" stroke-dasharray="${len.toFixed(2)} ${(L-len).toFixed(2)}"/>`:''}${ideal!==null&&r===x?`<circle class="pace" ${at} stroke-width="${width+4}" stroke-dasharray="2 ${(L-2).toFixed(2)}" stroke-dashoffset="${(1-ideal/100*L).toFixed(2)}"/>`:''}`;
  }).join('')||`<circle cx="${c}" cy="${c}" r="${c-width/2}" style="stroke:var(--track)" stroke-width="${width}"/>`;
  const ideal=x.weekly?idealLeft(x.weekly):null;
  return `<span class="ring dial r-big d-${style}" style="width:${size}px;height:${size}px"${ideal===null?'':` title="${t('pop.pace',{v:I.pct(Math.round(ideal))})}"`}${x.weekly?' '+meter(x):''}>${style==='arcs'?`<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" aria-hidden="true">${arcs}</svg>`:dialShape(x,size,style)}<span class="in"><b class="value ${x.sev}">${x.left===null?'—':`${x.left}<small>%</small>`}</b></span></span>`;
}
function hero(rows,x,size){
  const a=x.account,w=x.weekly,ms=w?w.resetsAt*1000:0,name=`<b>${esc(a.label||PROVIDERS[a.provider])}</b>`;
  const old=a.stale||(a.capturedAt&&Date.now()/1000-a.capturedAt>1800);
  // La fraîcheur ne s'affiche que si elle change la lecture : une mesure en direct se passe de mention.
  const note=!x.connected?t('menu.notConnected'):a.liveSource?'':old?t('menu.stale',{v:ageLabel(a.capturedAt)}):a.capturedAt?'':t('menu.waiting');
  return `<div class="hero">${dial(rows,x,size)}<div><div class="count r-big"><b>${w?bigTime(resetShort(w)):'—'}</b></div>
    <div class="who">${w?t('pop.renews',{name,day:renewalDay(ms),time:I.date(ms,{hour:'2-digit',minute:'2-digit'})}):name}</div>
    ${w&&!exhaustAt(w)&&x.margin!==null?`<div class="note${x.margin<0?' fast':''}">${paceText(x)}</div>`:''}${w?exhaustLine(w,'note exhaust'):''}
    ${note?`<div class="note${old&&x.connected?' stale':''}">${note}</div>`:''}</div></div>`;
}
// Fenêtre de 7 jours posée sur le calendrier : la partie allumée est ce qui reste. Elle commence avant
// « maintenant » s'il y a de la marge, après si le quota part trop vite.
function lane(x,on){
  const a=x.account,w=x.weekly,days=w?(w.resetsAt-Date.now()/1000)/86400:0,span=w?(fin(w.durationMinutes)&&w.durationMinutes>0?w.durationMinutes/1440:7):0;
  const from=Math.max(0,50+(days-span)/14*100),to=Math.min(100,50+days/14*100);
  const tip=w?`${t('menu.renewal',{v:reset(w)})}${x.margin===null?'':' · '+paceText(x)}`:'';
  return `<button type="button" class="lane${on?' on':''}" aria-pressed="${Boolean(on)}" data-f="lane-${esc(a.accountId)}" data-id="${esc(a.accountId)}" title="${esc(tip)}" onclick="chooseAccount(this.dataset.id)"><span class="lane-h"><span class="k app" title="${esc(a.label)}">${esc(a.label)}</span>${x.margin!==null&&x.margin<0?`<span class="fast">${t('pop.tooFast')}</span>`:''}<span class="when">${w?resetShort(w):x.connected?'':t('menu.notConnected')}</span><span class="v ${x.sev}">${x.left===null?'—':I.pct(x.left)}</span></span>${w?`<span class="axis">${gauge(x.left,x.ink,{at:`left:${from.toFixed(2)}%;width:${(to-from).toFixed(2)}%`,attrs:' '+meter(x)})}</span>`:''}</button>`;
}
// Barre pleine largeur, comme à l'origine : ce qui reste, et l'heure du renouvellement. Le petit trait marque
// où en serait une consommation régulière.
function barRow(x,on){
  const a=x.account,w=x.weekly,ideal=w?idealLeft(w):null;
  const when=w?`${resetShort(w)} · ${I.date(w.resetsAt*1000,{weekday:'short',hour:'2-digit',minute:'2-digit'})}`:x.connected?'':t('menu.notConnected');
  return `<button type="button" class="lane wide${on?' on':''}" aria-pressed="${Boolean(on)}" data-f="lane-${esc(a.accountId)}" data-id="${esc(a.accountId)}" title="${esc(paceText(x))}" onclick="chooseAccount(this.dataset.id)"><span class="lane-h"><span class="k app" title="${esc(a.label)}">${esc(a.label)}</span><span class="v ${x.sev}">${x.left===null?'—':I.pct(x.left)}</span></span>${w?`<span class="axis full">${gauge(x.left,x.ink,{at:'left:0;width:100%',attrs:' '+meter(x),fromLeft:true})}${ideal===null?'':`<u style="left:${ideal.toFixed(2)}%"></u>`}</span>`:''}<span class="lane-f"><span class="when">${when}</span>${x.margin!==null&&x.margin<0?`<span class="fast">${t('pop.tooFast')}</span>`:''}</span></button>`;
}
// Un anneau par compte.
function ringCell(x,on){
  const a=x.account,w=x.weekly,value=`<b class="value ${x.sev}">${x.left===null?'—':`${x.left}<small>%</small>`}</b>`;
  return `<button type="button" class="lane cell${on?' on':''}" aria-pressed="${Boolean(on)}" data-f="lane-${esc(a.accountId)}" data-id="${esc(a.accountId)}" title="${esc(paceText(x))}" onclick="chooseAccount(this.dataset.id)">${w&&x.left!==null?quotaRing(w,INK[a.provider],72,6,value):ring(72,6,0,'',value)}<span class="k app" title="${esc(a.label)}">${esc(a.label)}</span><span class="when">${w?resetShort(w):x.connected?'':t('menu.notConnected')}</span></button>`;
}
// Tous les comptes, dans la disposition choisie.
function lanes(rows,x,layout=STYLE.layout){
  const on=r=>r===x&&rows.length>1;
  if(layout==='bars')return rows.map(r=>barRow(r,on(r))).join('');
  if(layout==='rings')return `<div class="cells">${rows.map(r=>ringCell(r,on(r))).join('')}</div>`;
  return rows.map(r=>lane(r,on(r))).join('')+(rows.some(r=>r.weekly)?dayScale():'');
}
function dayScale(){
  const today=new Date().setHours(12,0,0,0);
  const cells=Array.from({length:13},(_,i)=>{const d=new Date(today);d.setDate(d.getDate()+i-6);return {d,x:50+(d-Date.now())/DAY/14*100,today:i===6}}).filter(c=>c.x>1&&c.x<99);
  return `<div class="days" aria-hidden="true"><span class="now">${t('pop.now')}</span>${cells.map(c=>`<span${c.today?' class="today"':''} style="left:${c.x.toFixed(2)}%">${I.date(c.d,{weekday:'narrow'})}</span>`).join('')}</div>`;
}
// ── Détails d'un compte, courbe et coûts : la fenêtre, et le popup à son niveau le plus complet ──
// Les sous-quotas par modèle (Fable) et Spark ne sont pas affichés : seul le volume général compte.
const windowsFor=(providerId,account)=>{const windows=(account?.windows||[]).filter(w=>!isScopedWeekly(w)&&!/fable/i.test(`${w.windowId||''} ${w.label||''}`));return providerId==='openai'?windows.filter(w=>isWeekly(w)&&!isCodexSpark(w)):windows};
// Clé d'historique d'une fenêtre : elle porte l'identifiant du compte, jamais son nom — renommer
// un compte ne doit pas décrocher ses courbes.
const historyKey=(account,w)=>`${account.provider}:${account.accountId}:${w.windowId||w.label}`;
// Le coût équivalent API vient des logs locaux de `claude` et `codex`, qui ne portent aucune
// identité de compte : il est à l'échelle de la machine. L'afficher sur chaque carte le ferait
// compter plusieurs fois ; il reste donc au niveau du fournisseur, explicitement étiqueté.
// Un état de reset reste affichable deux heures après son observation (TMManualResetMaxAge côté
// natif) : la page Utilisation de Claude n'est relue qu'une fois par demi-heure, et une lecture
// ratée ne doit pas faire disparaître des crédits qui existent toujours.
const RESET_MAX_AGE=7200;
const resetFresh=reset=>Number.isFinite(reset.observedAt)&&Date.now()/1000-reset.observedAt<RESET_MAX_AGE&&reset.observedAt<=Date.now()/1000+5;
function manualResetLine(w,account){
  const primary=account.provider==='openai'?w.primaryLimit!==false&&isWeekly(w):!isScopedWeekly(w)&&(isWeekly(w)||String(w.windowId)==='five_hour');
  if(!primary)return '';
  const reset=account.manualReset||{},fresh=resetFresh(reset);
  const status=fresh?reset.status:'unknown';
  if(status==='available'){
    if(account.provider==='claude'&&reset.scope==='weekly'&&!isWeekly(w))return '';
    if(account.provider==='claude'&&reset.scope==='session'&&isWeekly(w))return '';
    const count=Number.isInteger(reset.count)&&reset.count>0?t('reset.availableN',{n:reset.count}):t('reset.available');
    const detail=account.provider==='claude'&&reset.scope==='unknown'?t('reset.scopeUnknown'):'';
    return `<div class="manual-reset available">${t('reset.manual')}${count}${detail}${resetExpiries(reset)}</div>`;
  }
  return '';  // « aucun » ou « non vérifié » n'aide à rien décider
}
// Réinitialisations Fable (Claude) : liste propre, affichée comme les crédits de reset OpenAI.
function fableResetBlock(account){
  const reset=account.manualReset||{},credits=Array.isArray(reset.fableCredits)?reset.fableCredits:[];
  if(account.provider!=='claude'||!resetFresh(reset)||!credits.length)return '';
  // Le titre de chaque crédit (« Réinitialisation Fable ») répéterait l'en-tête de la liste.
  return `<div class="manual-reset available">${t('reset.fable')}${t('reset.availableN',{n:credits.length})}${resetExpiries({credits:credits.map(({title,...c})=>c)})}</div>`;
}
// Expiration des resets manuels : date et délai de chaque crédit (OpenAI), ou la mention lue sur
// la page Usage de Claude. Rien quand la source ne la donne pas — jamais de date supposée.
// Jours calendaires locaux jusqu'à ts (secondes) : une échéance ce soir est « aujourd'hui », pas « demain ».
function calendarDays(ts){const day=d=>new Date(d.getFullYear(),d.getMonth(),d.getDate()).getTime();
  return Math.round((day(new Date(ts*1000))-day(new Date()))/86400000);}
function resetExpiries(reset){
  const credits=Array.isArray(reset.credits)?reset.credits:[];
  if(credits.length){
    const fmt=ts=>{const days=calendarDays(ts),at=new Date(ts*1000);
      // L'année n'est écrite que si elle diffère de l'année en cours (« 9 mars 2027 »).
      const far=at.getFullYear()!==new Date().getFullYear();
      // 23:59:59 = la sonde Claude n'a lu qu'une date : aucune heure limite à afficher.
      const dateOnly=at.getHours()===23&&at.getMinutes()===59&&at.getSeconds()===59;
      return `${I.date(ts*1000,{day:'numeric',month:'short',...(far?{year:'numeric'}:{}),...(dateOnly?{}:{hour:'2-digit',minute:'2-digit'})})} (${days<=0?t('d.today'):days===1?t('d.tomorrow'):t('d.inDays',{n:days})})`;};
    // « sans expiration » n'a de sens que pour OpenAI (champ explicite) ; une mention Claude non
    // convertie en date est reprise telle quelle, et une ligne sans information est omise.
    const rows=credits.map(c=>{const title=(c.title?esc(c.title)+' · ':'')+(c.usable===false?'<span class="reset-later">'+t('reset.unusable')+'</span> · ':'');
      if(Number.isFinite(c.expiresAt))return `<li class="${c.expiresAt-Date.now()/1000<3*86400?'soon':''}">${title}${t('reset.expires',{date:fmt(c.expiresAt)})}</li>`;
      if(c.expiryText)return `<li>${title}${t('reset.expiry',{text:esc(c.expiryText)})}</li>`;
      return c.resetType?`<li>${title}${t('reset.noExpiry')}</li>`:'';}).filter((row,i,all)=>row&&all.indexOf(row)===i);  // échéances identiques : une seule ligne, le nombre est dans le titre
    return rows.length?`<ul class="reset-expiries">${rows.join('')}</ul>`:'';
  }
  return reset.expiryText?`<span class="reset-expiry"> · ${esc(reset.expiryText)}</span>`:'';
}
// Un compte dans la vue Volumes : ses fenêtres, sa fraîcheur, son erreur éventuelle.
// Prochaine facturation de l'abonnement. « vers le » quand la date est reportée d'une échéance
// passée (jeton OpenAI pas encore rafraîchi) : utile pour s'organiser, pas une date contractuelle.
function billingParts(account){
  const b=account?.billing;
  if(b?.status!=='known'||!Number.isFinite(b.nextAt))return null;
  const at=new Date(b.nextAt*1000),days=calendarDays(b.nextAt),date=I.date(at,{day:'numeric',month:'long'});
  return {days,estimated:Boolean(b.estimated),date,when:days<=0?t('d.today'):days===1?t('d.tomorrow'):t('d.inDays',{n:days}),
    plan:b.plan?esc(String(b.plan).replace(/^\w/,c=>c.toUpperCase())):'',tip:t(b.estimated?'billing.estimatedTip':'billing.tip')};
}
function billingLine(account){
  const b=billingParts(account);
  return b?`<div class="billing-line ${b.days<=3?'soon':''}" title="${b.tip}">${t(b.estimated?'billing.around':'billing.on',{date:b.date})} · ${b.when}${b.plan?' · '+b.plan:''}</div>`:'';
}
// Rebuilds one window's series from the rolling history file and draws it as an inline sparkline.
// The last point is emphasised so "where am I now" reads without hunting.
function quotaSparkline(history,key,color){
  const pts=(history||[]).map(row=>({t:row.t,v:row.p?.[key]})).filter(p=>typeof p.v==='number');
  if(pts.length<2)return '';
  const recent=pts.slice(-60);
  const w=132,h=26,max=100;
  const x=i=>i/(recent.length-1)*w;
  const y=v=>h-(v/max)*h;
  const line=recent.map((p,i)=>`${i?'L':'M'}${x(i).toFixed(1)},${y(p.v).toFixed(1)}`).join(' ');
  const area=`${line} L${w},${h} L0,${h} Z`;
  const last=recent[recent.length-1];
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" style="--c:${color}">
    <path class="area" d="${area}"/><path class="line" d="${line}"/>
    <circle class="tip" cx="${w}" cy="${y(last.v).toFixed(1)}" r="2"/></svg>`;
}
// Coût équivalent API (feature 16). « usage terminal » partout : le web n'est pas journalisé.
// Deux devises côte à côte. L'euro vient d'un taux daté (costs.eurPerUsd), pas d'un appel réseau.
// Montants en chiffres entiers avec séparateur de milliers (« 79 739 $ »), jamais abrégés en « k ».
// Sous 10, deux décimales pour ne pas afficher « 9 $ » quand c'est 9,00.
const fmt1=(v,currency)=>I.money(v,currency,v>=10?0:2);
// Toujours en millions de tokens, homogène d'une ligne à l'autre : une décimale sous le milliard,
// entier avec séparateur de milliers au-delà (« 9 741 M » plutôt que « 9.7 G »).
const fmtTokens=v=>{if(v==null)return '';const m=v/1e6;return `${m>=1000?I.num(Math.round(m),0):I.num(m,1)} M`;};
// Infobulle des tarifs standard, par million de tokens, pour les modèles présents dans la fenêtre.
function tariffTitle(prices){
  const models=Object.keys(prices||{});
  if(!models.length)return '';
  const lines=models.map(m=>t('tariff.line',{model:m,input:prices[m].input,output:prices[m].output,cacheRead:prices[m].cacheRead,cacheWrite:prices[m].cacheWrite,extra:prices[m].cacheWrite1h?t('tariff.extra',{v:prices[m].cacheWrite1h}):''}));
  return t('tariff.title')+'\n'+lines.join('\n');
}
// Tableau Modèle | Tokens | Coût, trié par coût décroissant (côté natif) ; non tarifés en fin, coût «—».
function modelBreakdown(d,rate){
  return (d.breakdown||[]).map(r=>`<tr class="model-row${r.cost==null?' unpriced':''}"><td>${esc(r.model)}</td><td class="num">${fmtTokens(r.tokens)}</td>${costCells(r.cost,rate)}</tr>`).join('');
}
// Une colonne par devise ; les euros seulement si le taux est connu.
const costCells=(v,rate)=>{return `<td class="num">${v==null?'—':fmt1(v,'USD')}</td>${rate?`<td class="num">${v==null?'—':fmt1(v*rate,'EUR')}</td>`:''}`};
// Vue « 7 jours » (feature 7) : superpose les fenêtres hebdomadaires des deux fournisseurs sur
// une semaine glissante, à partir de l'historique horodaté. OpenAI y figure au même titre que
// Claude (feature 11), puisque l'historique stocke les deux.
// Une série par compte et par fenêtre hebdomadaire. Les clés en dur d'avant le multi-comptes ne
// pouvaient nommer qu'un compte par fournisseur ; la couleur vient du fournisseur, nuancée par le
// rang du compte pour que deux comptes Claude restent distinguables.
// Les thèmes n'exposent que --chart-a et --chart-b : au-delà du premier compte, la couleur du
// fournisseur est déclinée par rang plutôt que de pointer des jetons qui n'existent pas — une
// variable absente donnerait une courbe invisible, sans rien signaler.
const seriesColor=(providerId,rank)=>rank===0?INK[providerId]
  :`color-mix(in oklab, ${INK[providerId]} ${Math.max(30,100-rank*22)}%, var(--chart-a))`;
function weeklySeriesFor(data){
  const out=[];
  Object.keys(PROVIDERS).forEach(id=>{
    (data?.accounts||[]).filter(a=>a.provider===id).forEach((account,rank)=>{
      windowsFor(id,account).filter(isWeekly).forEach(w=>{
        const suffix=isScopedWeekly(w)?` ${I.label(w.label)}`:'';
        out.push({key:historyKey(account,w),label:`${account.label}${suffix}`,
                  color:isScopedWeekly(w)?'var(--chart-b)':seriesColor(id,rank)});
      });
    });
  });
  return out;
}
// `data` et non le seul historique : les séries se déduisent des comptes, et aller les chercher
// dans un état global rendait la fonction dépendante d'un état invisible depuis sa signature.
function weeklyChart(data){
  const history=data?.history;
  if(!history||history.length<2)return '';
  const now=Date.now()/1000, start=now-7*86400, W=920, H=150;
  const x=ts=>(ts-start)/(now-start)*W;
  const y=v=>H-(v/100)*H;
  const series=weeklySeriesFor(data).map(s=>{
    const pts=history.map(r=>({t:r.t,v:r.p?.[s.key]})).filter(p=>p.t>=start&&typeof p.v==='number');
    return {...s,pts};
  }).filter(s=>s.pts.length>1);
  if(!series.length)return '';
  const paths=series.map(s=>{
    const line=s.pts.map((p,i)=>`${i?'L':'M'}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join(' ');
    return `<path fill="none" stroke="${s.color}" stroke-width="2" stroke-linejoin="round" vector-effect="non-scaling-stroke" d="${line}"/>`;
  }).join('');
  // Repères de jours : une ligne verticale discrète par 24 h.
  let grid='';
  for(let d=1;d<7;d++){const gx=x(start+d*86400);grid+=`<line x1="${gx}" y1="0" x2="${gx}" y2="${H}" stroke="var(--line)" stroke-width="1" vector-effect="non-scaling-stroke"/>`}
  for(const v of [25,50,75])grid+=`<line x1="0" y1="${y(v)}" x2="${W}" y2="${y(v)}" stroke="var(--line)" stroke-width="1" vector-effect="non-scaling-stroke"/>`;
  const days=Array.from({length:8},(_,d)=>`<span>${d===7?t('pop.now'):I.date((start+d*86400)*1000,{weekday:'short'})}</span>`).join('');
  const legend=series.map(s=>`<span class="wk-leg"><i style="background:${s.color}"></i>${esc(s.label)}</span>`).join('');
  return `<div class="weekly"><div class="wk" title="${t('weekly.sub')}"><div class="wk-y"><span>${I.pct(100)}</span><span>${I.pct(50)}</span><span>${I.pct(0)}</span></div>
    <svg class="wk-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${grid}${paths}</svg><div class="wk-x">${days}</div></div><div class="wk-legend">${legend}</div></div>`;
}
// Un groupe de lignes par fournisseur : son total, puis ses modèles.
function costRows(c,id,period){
  if(!c||c.scanning)return '';
  const d=id==='openai'?c.codex:c.claude,rate=c.eurPerUsd;
  if(!d)return '';
  // Repli sur l'ancien format (payload d'une version antérieure) : mieux vaut le total 8 jours seul qu'un bloc vide.
  const p=d.periods?.[period]||(d.total8d!=null?{total:d.total8d,breakdown:d.breakdown,prices:d.prices,unpricedTokens:d.unpricedTokens}:null);
  if(!p||p.total==null)return '';
  const partial=Number(p.unpricedTokens)>0,title=tariffTitle(p.prices),tokens=(p.breakdown||[]).reduce((sum,r)=>sum+(r.tokens||0),0);
  return `<tbody style="--provider:${INK[id]}"><tr class="total"${title?` title="${esc(title)}"`:''}><td><span><i class="dot"></i>${PROVIDERS[id]}${partial?`<span class="cost-warn">${t('cost.partial').replace(/^[\s·]+/,'')}</span>`:''}</span></td><td class="num">${tokens?fmtTokens(tokens):''}</td>${costCells(p.total,rate)}</tr>${modelBreakdown(p,rate)}${partial?`<tr class="model-row"><td colspan="4" class="cost-warn">${t('cost.unpriced',{n:Math.round(p.unpricedTokens/1e6)})}</td></tr>`:''}</tbody>`;
}
function costTable(c,period){
  const body=Object.keys(PROVIDERS).map(id=>costRows(c,id,period)).join('');
  return body?`<table class="model-table"><thead><tr><th>${t('cost.model')}</th><th>${t('cost.tokens')}</th><th>USD</th>${c.eurPerUsd?'<th>EUR</th>':''}</tr></thead>${body}</table>`:'';
}
root.StatusQuotaView={LAYOUTS,SHAPES,DIALS,STYLE,setStyle,gauge,lanes,PROVIDERS,INK,fin,ring,quotaSev,quotaColor,idealLeft,quotaRing,exhaustLine,reset,resetShort,bigTime,ageLabel,summaries,accountSummary,dial,windowsFor,historyKey,calendarDays,manualResetLine,fableResetBlock,resetExpiries,billingParts,billingLine,quotaSparkline,fmtTokens,tariffTitle,modelBreakdown,weeklySeriesFor,weeklyChart,costRows,costTable,hero,lane,dayScale,paceText};
})(typeof window!=='undefined'?window:globalThis);
