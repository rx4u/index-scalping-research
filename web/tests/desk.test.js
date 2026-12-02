import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {evaluate, group, sessionOpen} from "../public/rules.js";
import handler, {totp} from "../api/market.js";

const archive=JSON.parse(readFileSync(new URL("../public/archive.json",import.meta.url)));
test("archived November 30 breakout matches the Python replay",()=>{
  const day=archive.sessions.find(x=>x.date==="2026-11-30");
  assert.equal(day.candles.length,375);
  assert.equal(day.history,14);
  assert.deepEqual(day.events.map(x=>[x.minute,x.side,x.type,x.close]),[[255,"Long","Entry",25949.55]]);
});
test("ignore active candle and suppress checks after missing minute",()=>{
  const date="2026-12-02", start=sessionOpen(date), prev=[];
  for(let k=14;k>=1;k--)
    for(let i=0;i<375;i++) prev.push([start-k*86400000+i*60000,100,101,99,100]);
  for(let i=0;i<=15;i++) if(i!==7) prev.push([start+i*60000,100,103,99,102]);
  const now=start+15*60000;
  const days=group(prev,now);
  assert.equal(days.get(date).size,14);
  assert.equal(evaluate(days,date,now).events.length,0);
});
test("TOTP computes the six-digit suffix of the RFC 6238 vector",()=>{
  assert.equal(totp("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ",59000),"287082");
});
test("endpoint refuses requests without configured credentials and access code",async()=>{
  const names=["SAHI_KEY_ID","SAHI_API_SECRET","SAHI_TOTP_SEED","DESK_ACCESS_CODE"];
  const before=names.map(k=>process.env[k]);
  const res={setHeader(){},status(n){this.code=n;return this;},json(value){this.value=value;}};
  try{
    for(const k of names) delete process.env[k];
    await handler({method:"GET",headers:{}},res);
    assert.equal(res.code,503);
    for(const k of names) process.env[k]="test-credential-placeholder-24";
    await handler({method:"GET",headers:{}},res);
    assert.equal(res.code,401);
    await handler({method:"POST",headers:{}},res);
    assert.equal(res.code,405);
  }finally{
    names.forEach((k,i)=>before[i]===undefined?delete process.env[k]:process.env[k]=before[i]);
  }
});
test("authorized request sends read-only scope and renders a market snapshot",async()=>{
  const names=["SAHI_KEY_ID","SAHI_API_SECRET","SAHI_TOTP_SEED","DESK_ACCESS_CODE"];
  const before=names.map(k=>process.env[k]);
  const originalFetch=globalThis.fetch, originalNow=Date.now;
  const date="2026-11-30", open=sessionOpen(date), now=open+15*60000+1000;
  const synthetic=(at,n,close)=>Array.from({length:n},(_,i)=>[at+i*60000,10000,close,10000,close]);
  function reply(data){return {ok:true,json:async()=>data};}
  const calls=[];
  try{
    [process.env.SAHI_KEY_ID,process.env.SAHI_API_SECRET,process.env.SAHI_TOTP_SEED,process.env.DESK_ACCESS_CODE]=
      ["fixture","fixture","GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ","test-access-code-placeholder"];
    Date.now=()=>now;
    globalThis.fetch=async (address,opts)=>{
      const url=new URL(address);
      calls.push(url.pathname);
      if (url.pathname.endsWith("/token")){
        assert.deepEqual(JSON.parse(opts.body).scopes,["marketdata.read"]);
        return reply({access_token:"fixture",scope:"marketdata.read",expires_at:new Date(now+3600000).toISOString()});
      }
      assert.equal(opts.headers.Authorization,"Bearer fixture");
      if (url.pathname.endsWith("/candles")){
        assert.equal(url.searchParams.get("include_partial"),"false");
        return reply({candles:Number(url.searchParams.get("from"))===open?synthetic(open,16,10200):
          Array.from({length:14},(_,i)=>synthetic(open-(i+1)*86400000,375,10000)).flat(),has_more:false});
      }
      if (url.pathname.endsWith("/optionchain"))
        return reply({expiry:"2026-12-08",strikes:[{strike:10000,ce:{instrument_id:2},pe:{instrument_id:3}}]});
      assert.equal(url.searchParams.get("i"),"2,3");
      const q={best_buys:[{price:100,qty:65}],best_sells:[{price:105,qty:65}]};
      return reply({data:{"2":q,"3":q}});
    };
    const res={setHeader(){},status(n){this.code=n;return this;},json(value){this.value=value;}};
    await handler({method:"GET",headers:{"x-desk-code":process.env.DESK_ACCESS_CODE}},res);
    assert.equal(res.value.candles.length,15);
    assert.equal(res.value.events[0].side,"Long");
    assert.equal(res.value.quotes[0].ask,1.05);
    assert.deepEqual(calls,["/api/v1/apikeys/token","/v1/marketdata/candles","/v1/marketdata/candles",
      "/v1/marketdata/optionchain","/v1/marketdata/quotes"]);
  }finally{
    globalThis.fetch=originalFetch; Date.now=originalNow;
    names.forEach((k,i)=>before[i]===undefined?delete process.env[k]:process.env[k]=before[i]);
  }
});
