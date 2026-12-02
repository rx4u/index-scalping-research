import {createHmac, timingSafeEqual} from "node:crypto";
import {evaluate, group, indiaDate, sessionOpen} from "../public/rules.js";

const AUTH = "https://apis.sahi.com/api/v1/apikeys/token";
const DATA = "https://direct.sahi.com/v1/marketdata";
const NIFTY = 10854;
let token, warmup, authRequest, historyRequest, recent, marketRequest;
const configured = () => ["SAHI_KEY_ID", "SAHI_API_SECRET", "SAHI_TOTP_SEED", "DESK_ACCESS_CODE"].every(k => process.env[k]);

export function totp(seed, now = Date.now()) {
  if (!/^[A-Z2-7]+=*$/i.test(seed)) throw new Error("Invalid seed format");
  let bits = 0, n = 0;
  const bytes = [];
  for (const char of seed.toUpperCase().replace(/=+$/, "")) {
    bits = (bits << 5) | "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(char);
    n += 5;
    if (n >= 8) { n -= 8; bytes.push((bits >> n) & 255); }
  }
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(now / 30000)));
  const hash = createHmac("sha1", Buffer.from(bytes)).update(counter).digest();
  return String((hash.readUInt32BE(hash[19] & 15) & 0x7fffffff) % 1000000).padStart(6, "0");
}

async function json(url, options) {
  const res = await fetch(url, {...options, redirect: "error", signal: AbortSignal.timeout(7000)});
  if (!res.ok) throw new Error("Sahi HTTP " + res.status);
  return res.json();
}

async function accessToken() {
  if (token?.until > Date.now() + 30000) return token.value;
  authRequest ??= (async () => {
    const reply = await json(AUTH, {method: "POST", headers: {"Content-Type":"application/json"},
      body: JSON.stringify({key_id:process.env.SAHI_KEY_ID, secret:process.env.SAHI_API_SECRET,
        totp:totp(process.env.SAHI_TOTP_SEED), scopes:["marketdata.read"]})});
    if (!reply.access_token || reply.scope !== "marketdata.read") throw new Error("Unexpected token scope");
    token = {value:reply.access_token, until:Date.parse(reply.expires_at)};
    return token.value;
  })().finally(() => { authRequest = null; });
  return authRequest;
}

async function read(endpoint, params) {
  const value = await accessToken();
  return json(DATA + endpoint + "?" + new URLSearchParams(params), {headers:{Authorization:"Bearer " + value}});
}

const getCandles = (from,to) => read("/candles", {instrument_id:NIFTY,size:"1m",from,to,include_partial:"false"});
const points = rows => rows.map(([t,o,h,l,c]) => [t,o/100,h/100,l/100,c/100]);

async function history(opening, date) {
  if (warmup?.date === date) return warmup.days;
  historyRequest ??= (async () => {
    const from = opening - 35 * 86400000;
    let to = opening - 1;
    const rows = [];
    for (let page = 0; page < 12; page++) {
      const data = await getCandles(from,to);
      rows.push(...data.candles);
      const days = group(points(rows),opening);
      if ([...days.values()].filter(d => d.size === 375).length >= 14 || !data.has_more) {
        warmup = {date,days};
        return days;
      }
      const next = Math.min(...data.candles.map(c=>c[0])) - 1;
      if (!Number.isFinite(next) || next >= to || next < from) break;
      to = next;
      await new Promise(resolve => setTimeout(resolve,550));
    }
    throw new Error("Incomplete Sahi history");
  })().finally(() => {historyRequest = null;});
  return historyRequest;
}

async function optionQuotes(spot) {
  const chain = await read("/optionchain", {underlying_id:NIFTY});
  const target = chain.strikes.filter(r=>r.ce?.instrument_id && r.pe?.instrument_id)
    .sort((a,b)=>Math.abs(a.strike/100-spot)-Math.abs(b.strike/100-spot))[0];
  if (!target) return [];
  const reply = await read("/quotes",{i:[target.ce.instrument_id,target.pe.instrument_id].join(",")});
  return [["CE",target.ce],["PE",target.pe]].map(([kind,leg]) => {
    const q=reply.data[String(leg.instrument_id)];
    const best=(levels,bid)=> (levels??[]).filter(x=>x.price>0&&x.qty>0)
      .sort((a,b)=>bid?b.price-a.price:a.price-b.price)[0];
    const b=best(q?.best_buys,true), a=best(q?.best_sells,false);
    return {kind,expiry:chain.expiry,strike:target.strike/100,bid:b?.price/100||null,
      ask:a?.price/100||null,bidSize:b?.qty??null,askSize:a?.qty??null};
  });
}

async function market(now) {
  const date=indiaDate(now), opening=sessionOpen(date);
  if (now<opening || now>=opening+375*60000) return {outsideSession:true,date};
  const dates=new Map(await history(opening,date));
  const page=await getCandles(opening,now);
  dates.set(date,group(points(page.candles),now).get(date)??new Map());
  const data=evaluate(dates,date,now);
  let quotes=[];
  if (data.candles.length) {
    try { quotes=await optionQuotes(data.candles.at(-1)[4]); } catch { /* A quote failure leaves index signals available. */ }
  }
  return {...data,quotes,fetchedAt:Date.now()};
}

export default async function handler(req,res) {
  res.setHeader("Cache-Control","no-store");
  if (req.method!=="GET") return res.status(405).json({error:"Method not allowed"});
  if (!configured()) return res.status(503).json({error:"Sahi server credentials are not configured."});
  const expected=Buffer.from(process.env.DESK_ACCESS_CODE);
  const supplied=Buffer.from(req.headers["x-desk-code"]??"");
  if (expected.length<24 || supplied.length!==expected.length || !timingSafeEqual(expected,supplied)) {
    return res.status(401).json({error:"Invalid desk access code."});
  }
  try {
    const now=Date.now();
    if (recent && now-recent.now<12000) return res.json(recent.data);
    marketRequest ??= market(now).then(data=>{recent={now,data}; return data;}).finally(()=>{marketRequest=null;});
    return res.json(await marketRequest);
  } catch {
    return res.status(502).json({error:"Sahi market data is temporarily unavailable. Check the server configuration."});
  }
}
