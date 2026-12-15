// Same modern wire for synchronous, App and Task calls. No interactive service required.
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { server, suite } from './lib.mjs';
const { check, done } = suite('continuations');
let hits = 0;
const web = createServer((r,s) => {
  if (r.url === '/count') hits++;
  s.setHeader('content-type','text/html');
  s.end('<title>QA</title><button onclick="fetch(\'/count\')">Count</button>');
});
await new Promise(r=>web.listen(0,'127.0.0.1',r));
const url = 'http://127.0.0.1:' + web.address().port;
const cmd = server();
const child = spawn(cmd.command,cmd.args,{env:{...process.env,FASTQA_DIR:mkdtempSync(path.join(tmpdir(),'fq-wire-')),FASTQA_STRUCTURED:'1', FASTQA_VAR_password:'canarySecret'},stdio:['pipe','pipe','inherit']});
const pending = new Map();
createInterface({input:child.stdout}).on('line',line=>{
  const msg=JSON.parse(line);
  pending.get(msg.id)?.(msg.result ?? msg.error);
  pending.delete(msg.id);
});
let seq=0;
const apps={'io.modelcontextprotocol/ui':{mimeTypes:['text/html;profile=mcp-app']}};
const tasks={'io.modelcontextprotocol/tasks':{}};
const req=(method,params={},extensions={},elicitation={form:{}})=>new Promise(resolve=>{
  const id=++seq;
  const _meta={'io.modelcontextprotocol/protocolVersion':'2026-07-28','io.modelcontextprotocol/clientInfo':{name:'fixture',version:'1'},'io.modelcontextprotocol/clientCapabilities':{extensions,elicitation}};
  pending.set(id,resolve);
  child.stdin.write(JSON.stringify({id,method,jsonrpc:'2.0',params:{...params,_meta}})+String.fromCharCode(10));
});
const call=(name,args,ext,extra={},forms)=>req('tools/call',{name,arguments:args,...extra},ext,forms);
const act=(args,ext,extra,forms)=>call('act',args,ext,extra,forms);
const open=async()=>{await call('close',{});return call('open',{url,fresh:true,plan:['Check the receipt']},apps);};
const input=(r,answer)=>({requestState:r.requestState,inputResponses:{ask:{action:'accept',content:{answer}}}});
const text=r=>r?.content?.[0]?.text??r?.message??'';
const ask={do:'ask',value:'Which label?',target:'blue|green'};
const good={do:'expect_title',value:'QA'}, bad={...good,value:'wrong',timeout:200};
const script={script:"return await qa.ask('Which label?',{choices:['blue','green']})"};
const app=r=>r?._meta?.['io.github.vnkk8.fastqa/run'];
const poll=async taskId=>{
  for(let i=0;i<200;i++){
    const t=await req('tasks/get',{taskId},tasks);
    if(t.status!=='working')return t;
    await new Promise(r=>setTimeout(r,50));
  }
  throw Error('task timeout');
};
const timeout=setTimeout(()=>{child.kill();process.exit(1)},150000);
try {
  await req('server/discover');
  await open();
  for(const args of [script,{steps:[ask,good]}]){
    const r=await act(args,apps);
    check('Apps + form preserves intermediate '+Object.keys(args)[0],r.resultType==='input_required' && !!r.inputRequests?.ask && !r.content, text(r));
    if(r.requestState){
      const a=await act(args,apps,input(r,'blue'));
      check('complete alone has view',!!app(a)?.view && /PASSED/.test(text(a)),text(a));
    }
    await open();
  }
  const seqAsk={script:"await qa.ask('One?');return await qa.ask('Two?')"};
  const first=await act(seqAsk);
  const next=await act({run:{op:'resume',id:'R-2',checkpoint:'C-1',value:'one'}},{},{},{url:{}});
  check('portable answer reaches second question',/Two/.test(text(next)),text(next));
  const old=await act(seqAsk,{},input(first,'stale'));
  check('delayed answer cannot answer second checkpoint',/Nothing ran/.test(text(old)),text(old));
  await open();
  const aa=await act(script,tasks);
  const wa=await poll(aa.taskId);
  await open();
  const bb=await act(script,tasks);
  const wb=await poll(bb.taskId);
  await req('tasks/cancel',{taskId:aa.taskId},tasks);
  await req('tasks/update',{taskId:bb.taskId,inputResponses:{'ask-1':input({},'green').inputResponses.ask}},tasks);
  const res=await poll(bb.taskId);
  check('cancel of old task cannot cancel replacement',wa.status==='input_required' && wb.status==='input_required' && /returned: "green"/.test(text(res.result)),text(res.result));
  await open();
  const b={steps:[bad,ask,good],keep_going:true,plan_item:1};
  const r=await act(b);
  const final=await act(b,{},input(r,'blue'));
  check('earlier failure survives a native round',final.structuredContent?.assertions.failed===1 && final.structuredContent?.execution.status==='failed' && /FAILED/.test(text(final)),text(final).slice(0,200));
  const review={view:'review',ask:true};
  const form=await call('evidence',review,apps);
  check('Apps preserves review form',form.resultType==='input_required',text(form));
  await open();
  const secret=await act({steps:[{...ask,target:'blue|canarySecret'}]});
  check('sensitive choice never enters form',!JSON.stringify(secret).includes('canarySecret')&&!secret.inputRequests);
  const mal={steps:[ask,{do:'click',target:'Count'}]};
  const f=await act(mal);
  const changed=await act({steps:[{do:'click',target:'Count'}]},apps,input(f,'blue'));
  check('a changed resend cannot substitute steps or consume a form',!hits && /Nothing ran/.test(text(changed)),text(changed));
  const invalid=await act(mal,{},input(f,'purple'));
  check('invalid choice does not consume question or execute',!hits&&!/PASSED/.test(text(invalid)),text(invalid).slice(0,100));
  const valid=await act(mal,{},input(f,'green'));
  check('valid retry executes once',hits===1 && /PASSED/.test(text(valid)),text(valid).slice(0,120));
  await open();
  const a=await act({steps:[good,{do:'pause'},bad],plan_item:1},apps);
  check('paused step counts',a.structuredContent?.execution.status==='paused'&&a.structuredContent?.execution.actionCount===1,JSON.stringify(a.structuredContent?.execution));
  await act({resume:a.structuredContent.execution.batchId});
  const summary=await call('evidence',{view:'review'});
  check('scope after resume',!/1 passed/.test(text(summary)),text(summary).slice(0,150));
  const fail=await act({script:"await expect(page.locator('title')).toHaveText('Wrong',{timeout:200});"},apps);
  check('failed single script has failed panel',app(fail)?.view?.status==='failed',String(app(fail)?.view?.status));
  const t=await act(script,{...apps,...tasks});
  const wt=await poll(t.taskId);
  check('Tasks + Apps needs input',wt.status==='input_required',JSON.stringify(wt).slice(0,160));
  if(wt.status==='input_required')await req('tasks/cancel',{taskId:t.taskId},tasks);
  await open();
  const guarded={script:`const vote = await qa.ask("Continue?", {choices:["yes","no"]});
    if (vote !== "yes") return "stopped";
    await page.getByRole("button",{name:"Count"}).click();
    return "counted";`};
  for (const action of ['no','decline','cancel','yes']) {
    const start=await act(guarded,apps);
    const response=action==='yes'||action==='no'?input(start,action):{requestState:start.requestState,inputResponses:{ask:{action}}};
    const before=hits;
    const result=await act(guarded,apps,response);
    check('explicit branch on '+action,hits===before+Number(action==='yes')&&text(result).includes(action==='yes'?'counted':'stopped'),text(result).slice(0,120));
    const replay=await act(guarded,apps,response);
    check('duplicate '+action+' executes nothing',hits===before+Number(action==='yes')&&/Nothing ran/.test(text(replay)),text(replay).slice(0,120));
  }
  for(const action of ['no','decline','cancel']){
    const informational={steps:[{do:'ask',value:'Is this expected?',target:'yes|no'},{do:'click',target:'Count'}]};
    const before=hits;
    const f=await act(informational);
    const response=action==='no'?input(f,action):{requestState:f.requestState,inputResponses:{ask:{action}}};
    const result=await act(informational,{},response);
    check('informational step continues on '+action,hits===before+1 && /PASSED/.test(text(result)),text(result).slice(0,120));
  }
  await open();
  const mixed={steps:[good,ask,bad,ask,good],keep_going:true};
  const r1=await act(mixed,apps), r2=await act(mixed,apps,input(r1,'green'));
  const r3=await act(mixed,apps,input(r2,'blue'));
  const stats=r3.structuredContent;
  check('two answers preserve exact assertion counts', stats?.assertions.passed===2&&stats.assertions.failed===1&&stats.execution.status==='failed',text(r3).slice(0,140));
  const stale=await call('evidence',review,apps);
  const fields=stale.inputRequests?.ask?.requestedSchema?.properties ?? stale.inputRequests?.ask?.params?.requestedSchema?.properties;
  if (fields) {
    const id=Object.keys(fields)[0];
    await call('evidence',{mark:{id:'C-1',as:'expected'}},apps);
    const resend=await call('evidence',review,apps,{requestState:stale.requestState,inputResponses:{ask:{action:'accept',content:{[id]:'bug'}}}});
    check('stale review cannot replace a mark',/Nothing was marked|Nothing ran/.test(text(resend)),text(resend).slice(0,120));
  } else check('review fields available',false,JSON.stringify(stale).slice(0,300));
  await call('close',{});
}finally{clearTimeout(timeout);child.stdin.end();web.close();web.closeAllConnections()}
process.exitCode=done()?1:0;
