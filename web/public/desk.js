import {CHECKS, clock, indiaDate, sessionOpen} from "./rules.js";

const el = id => document.getElementById(id);
const format = new Intl.NumberFormat("en-IN", {minimumFractionDigits:2,maximumFractionDigits:2});
const num = n => n == null ? "—" : format.format(n);
const time = new Intl.DateTimeFormat("en-IN",{timeZone:"Asia/Kolkata",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
const pollMs = 5000, journalKey = "nifty-desk-paper-v1", alertKey = "nifty-desk-alerts-v1";
let archive = [], selected, current, access, generation=0, timer, activeCell;
let lastShown = new Set(readLocal(alertKey, [])), trades = readLocal(journalKey, []);

function readLocal(key, fallback) {
  try {return JSON.parse(localStorage.getItem(key)) ?? fallback;} catch {return fallback;}
}
function store(key,value) {
  try {localStorage.setItem(key,JSON.stringify(value)); return true;} catch {return false;}
}
function row(body, values) {
  const item=body.insertRow();
  for (const value of values) {
    const cell=item.insertCell();
    if (value instanceof Node) cell.append(value);
    else cell.textContent=value;
  }
  return item;
}

function chart() {
  const canvas=el("plot"), ctx=canvas.getContext("2d"), factor=window.devicePixelRatio||1;
  const w=canvas.clientWidth,h=canvas.clientHeight,l=13,t=15,r=65,b=24;
  canvas.width=w*factor; canvas.height=h*factor; ctx.scale(factor,factor);
  const candles=current?.candles??[], checks=current?.checks??[];
  if (!candles.length || w<=l+r) return;
  const date=current.date, start=sessionOpen(date), values=[...candles.flatMap(row=>[row[2],row[3]]), ...checks.flatMap(x=>[x.upper,x.lower])];
  const low=Math.min(...values),high=Math.max(...values),pad=Math.max(1,(high-low)*.06);
  const x=m=>l+m*(w-l-r)/375;
  const y=p=>t+(high+pad-p)*(h-t-b)/(high-low+2*pad);
  ctx.font="12px system-ui";
  for(let i=0;i<=4;i++){
    const p=low-pad+(high-low+2*pad)*i/4;
    ctx.strokeStyle="#283a30";ctx.beginPath();ctx.moveTo(l,y(p));ctx.lineTo(w-r+2,y(p));ctx.stroke();
    ctx.fillStyle="#a7b9ae";ctx.fillText(num(p),w-r+7,y(p)+4);
  }
  for(const m of [0,75,165,255,345]){
    ctx.fillStyle="#a7b9ae";ctx.fillText(clock(m),x(m),h-6);
  }
  function line(items,color,dash=[]){
    ctx.strokeStyle=color;ctx.lineWidth=1.7;ctx.setLineDash(dash);ctx.beginPath();
    items.forEach(([m,p],i)=>i?ctx.lineTo(x(m),y(p)):ctx.moveTo(x(m),y(p)));
    ctx.stroke();ctx.setLineDash([]);
  }
  line(candles.map(c=>[(c[0]-start)/60000,c[4]]),"#92e5a9");
  line(checks.map(c=>[c.minute,c.upper]),"#e8b779",[5,4]);
  line(checks.map(c=>[c.minute,c.lower]),"#ffa798",[5,4]);
  for(const event of current.events){
    ctx.beginPath();ctx.fillStyle=event.side==="Long"?"#b6ffcd":"#ffa798";
    ctx.arc(x(event.minute-1),y(event.close),4,0,Math.PI*2);ctx.fill();
  }
  if(activeCell){
    const m=(activeCell[0]-start)/60000;
    ctx.strokeStyle="#a7b9ae";ctx.setLineDash([3,3]);ctx.beginPath();
    ctx.moveTo(x(m),t);ctx.lineTo(x(m),h-b);ctx.stroke();ctx.setLineDash([]);
  }
}

function drawMarket(data, live=false) {
  if (!data) return;
  current=data;activeCell=null;
  el("price").textContent=num(data.candles.at(-1)?.[4]);
  el("chartDate").textContent=data.date+" · completed one-minute candles";
  el("mode").textContent=live?"Sahi · session":"Archive replay";
  el("mode").classList.toggle("delayed",!live);
  if (!live) el("feed").textContent="Historical data · replay only";
  const checks=data.checks.at(-1);
  el("upper").textContent=num(checks?.upper);
  el("lower").textContent=num(checks?.lower);
  el("position").textContent=live&&data.events.length?data.events.at(-1).side+" paper":"Flat";
  const next=CHECKS.find(m=>sessionOpen(data.date)+m*60000>Date.now());
  el("next").textContent=data.history<14?"Fewer than 14 complete prior sessions":
    live&&next!=null?"Next check "+clock(next)+" IST":"09:30–15:00 IST checks";
  el("events").replaceChildren();
  if(!data.events.length){
    const empty=document.createElement("p");empty.textContent="No breakout in the available candles.";
    el("events").append(empty);
  }
  for(const e of [...data.events].reverse()){
    const node=document.createElement("div");node.className="event";
    const label=document.createElement("strong");label.textContent=e.side+" "+e.type.toLowerCase();
    if(e.side==="Short") label.className="short";
    const amount=document.createElement("span");amount.textContent=num(e.close);
    const stamp=document.createElement("p");stamp.textContent=time.format(e.timestamp)+" IST";
    node.append(label,amount,stamp);el("events").append(node);
  }
  el("quotes").replaceChildren();
  el("quoteStatus").textContent=live?(data.quotes.length?"Nearest expiry · strike closest to the last index candle.":"No option quote available."):
    "Connect Sahi during the session to see CE and PE quotes.";
  for(const q of live?data.quotes:[]){
    const usable=q.bid!=null&&q.ask!=null&&q.ask>=q.bid;
    const button=document.createElement("button");button.type="button";button.textContent="Use in journal";button.disabled=!usable;
    button.onclick=()=>{
      const f=el("trade").elements; f.kind.value=q.kind;f.strike.value=q.strike;
      f.expiry.value=q.expiry;f.entry.value=q.ask;
      document.getElementById("journal").scrollIntoView({behavior:"smooth"});
    };
    row(el("quotes"),[q.kind,num(q.strike),q.expiry,num(q.bid)+" / "+(q.bidSize??"—"),
      num(q.ask)+" / "+(q.askSize??"—"),usable?num(q.ask-q.bid):"—",button]);
  }
  chart();
}

async function poll(id) {
  if (!access || id!==generation) return;
  try{
    const res=await fetch("/api/market",{headers:{"X-Desk-Code":access},cache:"no-store"});
    const data=await res.json();
    if (id!==generation) return;
    if(!res.ok){
      if(res.status===401||res.status===503) disconnect();
      else {el("mode").textContent="Feed interrupted";el("mode").classList.add("delayed");}
      el("feed").textContent=data.error??"Sahi feed unavailable.";
      return;
    }
    el("feed").textContent=data.outsideSession?"Sahi connected · outside regular market hours":
      data.candles.length?"Sahi snapshot "+time.format(data.fetchedAt)+" IST · paper alerts only":
      "Waiting for completed market candles.";
    if(!data.outsideSession){
      drawMarket(data,true);
      const latest=data.candles.at(-1)?.[0];
      if (!latest || Date.now()-latest>180000){
        el("mode").textContent="Waiting for fresh candles";
        el("mode").classList.add("delayed");
        el("quotes").replaceChildren();
        el("quoteStatus").textContent="Quote display paused while index candles are stale.";
        return;
      }
      for(const e of data.events){
        const age=Date.now()-e.timestamp;
        if(e.timestamp>connectedAt && age>=0 && age<90000 && !lastShown.has(e.timestamp) &&
           window.Notification?.permission==="granted"){
          lastShown.add(e.timestamp);
          store(alertKey,[...lastShown].slice(-60));
          new Notification("Nifty paper "+e.type.toLowerCase(),{body:e.side+" at "+num(e.close)+" · "+time.format(e.timestamp)+" IST"});
        }
      }
    } else drawArchiveStatus();
  }catch{
    if(id===generation){
      el("feed").textContent="Could not connect to the Sahi endpoint. Retrying.";
      el("mode").textContent="Feed interrupted";el("mode").classList.add("delayed");
    }
  }finally{
    if(access&&id===generation) timer=setTimeout(()=>poll(id),pollMs);
  }
}
let connectedAt=0;
function drawArchiveStatus(){
  const notice=el("feed").textContent;
  drawMarket(selected);
  el("feed").textContent=notice;
}
function disconnect(){
  access=null;generation++;clearTimeout(timer);
  el("connect").textContent="Connect Sahi";el("sessions").disabled=false;drawMarket(selected);
}
el("connect").onclick=()=>access?disconnect():el("login").showModal();
el("cancel").onclick=()=>el("login").close();
el("credentials").onsubmit=e=>{
  e.preventDefault();access=el("code").value;
  el("code").value="";el("login").close();
  connectedAt=Date.now();
  el("connect").textContent="Disconnect";
  el("sessions").disabled=true;
  el("feed").textContent="Connecting to Sahi…";
  poll(++generation);
};
el("notifications").onclick=async()=>{
  if(!window.Notification){el("notifications").textContent="Alerts unavailable";return;}
  try {
    const result=await Notification.requestPermission();
    el("notifications").textContent=result==="granted"?"Alerts enabled":"Notifications blocked";
  } catch {el("notifications").textContent="Alerts unavailable";}
};
if(window.Notification?.permission==="granted") el("notifications").textContent="Alerts enabled";

el("plot").onpointermove=e=>{
  const candles=current?.candles??[];
  if(!candles.length)return;
  const canvas=el("plot"),m=Math.min(374,Math.max(0,Math.round((e.offsetX-13)*375/Math.max(1,canvas.clientWidth-78))));
  const target=sessionOpen(current.date)+m*60000;
  activeCell=candles.reduce((a,b)=>Math.abs(b[0]-target)<Math.abs(a[0]-target)?b:a);
  el("cursor").textContent=time.format(activeCell[0])+" IST · "+num(activeCell[4]);chart();
};
el("plot").onpointerleave=()=>{activeCell=null;chart();};
new ResizeObserver(chart).observe(el("plot"));

function drawTrades(){
  el("trades").replaceChildren();
  for(const t of [...trades].reverse()){
    row(el("trades"),[t.kind+" "+t.strike+" · "+t.expiry,num(t.entry),num(t.exit),t.units,num(t.fee),num(t.net)]);
  }
  if(!trades.length) row(el("trades"),["No paper trades saved."]);
  el("export").disabled=!trades.length;
}
el("trade").onsubmit=e=>{
  e.preventDefault();
  const f=Object.fromEntries(new FormData(e.target));
  const t={date:indiaDate(Date.now()),kind:f.kind,strike:Number(f.strike),expiry:f.expiry,
    entry:Number(f.entry),units:Number(f.units),exit:Number(f.exit),fee:Number(f.fee)};
  t.net=Math.round(((t.exit-t.entry)*t.units-t.fee)*100)/100;
  if(!store(journalKey,[...trades,t])) {alert("Could not save the trade in this browser.");return;}
  trades.push(t);drawTrades();e.target.reset();
};
el("export").onclick=()=>{
  const fields=["date","kind","strike","expiry","entry","units","exit","fee","net"];
  const url=URL.createObjectURL(new Blob([[fields.join(","),...trades.map(t=>fields.map(k=>t[k]).join(","))].join("\n")],{type:"text/csv"}));
  const link=document.createElement("a");link.href=url;link.download="nifty-paper-trades.csv";link.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
};
drawTrades();
try {
  const response=await fetch("/archive.json");
  if(!response.ok) throw new Error("Archive unavailable");
  archive=(await response.json()).sessions.reverse();
  for(const session of archive) el("sessions").add(new Option(session.date,session.date));
  selected=archive[0];drawMarket(selected);
  el("sessions").onchange=()=>{selected=archive.find(s=>s.date===el("sessions").value);drawMarket(selected);};
}catch{el("feed").textContent="Archive unavailable. Connect Sahi to use the session feed.";}
