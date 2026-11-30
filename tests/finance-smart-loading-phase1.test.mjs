import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {queueFinanceRefresh,cancelFinanceRefresh} from "../src/financeRefreshQueue.js";
const src=name=>readFileSync(new URL("../src/"+name,import.meta.url),"utf8");
function fakeClock(){let id=0;const tasks=new Map();return {tasks,setTimeout(fn){tasks.set(++id,fn);return id},clearTimeout(i){tasks.delete(i)},tick(){const a=[...tasks];tasks.clear();for(const [,fn] of a)fn()}}}
test("automatic refresh burst waits for active verified read and executes once",()=>{
  const clock=fakeClock(),ref={current:null};let busy=true,count=0;
  const opts={clock,current:()=>true,busy:()=>busy,refresh:()=>count++};
  for(let i=0;i<20;i++)queueFinanceRefresh(ref,opts);
  assert.equal(clock.tasks.size,1);clock.tick();assert.equal(count,0);
  busy=false;clock.tick();assert.equal(count,1);assert.equal(clock.tasks.size,0);
});
test("account switch and cleanup cancel stale automatic reads",()=>{
  const clock=fakeClock(),ref={current:null};let current=true,count=0;
  const opts={clock,current:()=>current,busy:()=>false,refresh:()=>count++};
  queueFinanceRefresh(ref,opts);current=false;clock.tick();assert.equal(count,0);
  current=true;queueFinanceRefresh(ref,opts);cancelFinanceRefresh(ref,clock);clock.tick();assert.equal(count,0);
});
test("loader is presentation only and initial owner verification remains fail closed",()=>{
  const app=src("App.jsx"),loading=src("FinanceLoadingScreen.jsx");
  assert.match(app,/!initialDataReady \|\| verifiedDataOwnerId!==user\?\.id/);
  assert.match(app,/loadSnapshotAfterWriteStability/);
  assert.match(app,/setVerifiedDataOwnerId\(null\);setInitialDataReady\(false\)/);
  assert.doesNotMatch(loading,/\.from\(|\.insert\(|\.update\(|localStorage|indexedDB/);
  assert.match(loading,/aria-busy/);
});
test("no read validation removed and independent settings requests overlap table scans",()=>{
  const cloud=src("financeCloudService.js"),rev=src("financeSnapshotConsistency.js");
  assert.match(cloud,/repaymentRows,settingsResult,monthsResult\] = await Promise\.all/);
  assert.match(cloud,/verifyFinanceSnapshotRevisions\(client,userId/);
  assert.match(rev,/loadEveryOwnedRow\(client,table,"id,version",userId\)/);
  assert.match(rev,/settingsResult,monthsResult\]=await Promise\.all/);
  assert.match(src("financeData.js"),/JSON\.stringify\(row\) === JSON\.stringify\(second\[index\]\)/);
});
