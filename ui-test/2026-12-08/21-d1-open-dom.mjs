// D1: в DOM открытой проверки нет ключа ответа (только порядок вариантов)
import { chromium } from "playwright";
import http from "node:http";
const API="http://127.0.0.1:8789";
let queue=[];
const srv=http.createServer((req,res)=>{let b="";req.on("data",c=>b+=c);req.on("end",()=>{
  res.setHeader("content-type","application/json");
  if(!req.url?.endsWith("/chat/completions")){res.end(JSON.stringify({data:[{id:"fake"}]}));return;}
  const next=queue.shift()??{content:"конец"};
  res.end(JSON.stringify({choices:[{message:{role:"assistant",...next}}],finish_reason:next.tool_calls?"tool_calls":"stop"}));
});});
await srv.listen(8010,"127.0.0.1");
const j=async(p,i)=>await(await fetch(API+p,i)).json();
const putP=async(presets,active)=>await j("/v1/providers",{method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify({presets,active})});
let cur=await j("/v1/providers");
const before=cur.presets.filter(p=>!p.name?.startsWith("zz"));
cur=await putP([...before,{name:"zzD1",base:"http://127.0.0.1:8010/v1",model:"fake"}],cur.active);
cur=await putP(cur.presets,cur.presets.find(p=>p.name==="zzD1").id);
const id=(await j("/v1/sessions",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({title:"zz-d1"})})).id;
queue=[
 {tool_calls:[{id:"a",type:"function",function:{name:"aim_set",arguments:JSON.stringify({aim:"индексация",ready_when:"объясню"})}}]},
 {tool_calls:[{id:"p",type:"function",function:{name:"phase_set",arguments:JSON.stringify({phase:"probing"})}}]},
 {tool_calls:[{id:"c",type:"function",function:{name:"check_ask",arguments:JSON.stringify({prompt:"с какого индекса список?",options:["с нуля","с единицы"],correct_index:0,reference:"эталон: индексация с нуля"})}}]},
 {content:"жду"},
];
const br=await chromium.launch();const page=await br.newPage();
await page.goto("http://127.0.0.1:4200/#"+id,{waitUntil:"networkidle"});
await page.locator("button",{hasText:"Начать урок"}).click();
await page.waitForSelector(".check:not(.check-history) .option",{timeout:30000});
const html=await page.locator(".check").last().innerHTML();
const wire=(await j(`/v1/sessions/${id}/events`)).events.find(e=>e.type==="check").payload;
// the slider carries min="0", so the pattern must look for the key and the
// reference themselves, not for any quoted digit
const hits = ["correct", "\u0022reference\u0022", "correct_index", "эталон", "индексация с нуля"]
  .filter((p) => new RegExp(p).test(html));
console.log(JSON.stringify({
  open: true,
  domHits: hits,
  wireHasKey: "correct_index" in wire || "reference" in wire,
  pass: hits.length === 0 && !("correct_index" in wire) && !("reference" in wire),
}));
const del=await fetch(`${API}/v1/sessions/${id}`,{method:"DELETE"});
await putP(before,"prv_legacy");
await br.close();srv.close();
console.log("deleted",del.status);
