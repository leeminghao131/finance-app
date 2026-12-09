import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const read=name=>readFileSync(new URL("../src/"+name,import.meta.url),"utf8");
test("cosmic loading remains behind the original identity and complete snapshot gates",()=>{
  const app=read("App.jsx");
  assert.match(app,/if \(authLoading\) \{\s*return <FinanceCosmicLoadingScreen phase="auth"/);
  assert.match(app,/if \(!session\) \{\s*return <AuthScreen \/>/);
  assert.match(app,/if \(\(!initialDataReady \|\| verifiedDataOwnerId!==user\?\.id\) && !\(isActivityProtocolEnvironment&&mountedDataOwnerId===user\?\.id\)\) \{/);
  assert.match(app,/const suspendVerifiedDashboard=!initialDataReady\|\|verifiedDataOwnerId!==user\?\.id/);
  assert.match(app,/FinanceOverlaySuspensionContext.Provider value=\{suspendVerifiedDashboard\} key=\{user\?\.id\}/);
  assert.match(app,/style=\{suspendVerifiedDashboard\?\{display:"none"\}:undefined\}/);
  assert.match(read("FinanceOverlay.jsx"),/style=\{suspended\?\{display:"none"\}:undefined\}/);
  assert.match(app,/onRetry=\{\(\)=>loadCloudData\(\)\}/);
  assert.match(app,/onSignOut=\{signOut\}/);
});
test("cosmic loader is presentation only, no timers, cache, mutation or network",()=>{
  const screen=read("FinanceCosmicLoadingScreen.jsx"),css=read("financeCosmicLoadingScreen.css");
  assert.doesNotMatch(screen,/setTimeout|setInterval|requestAnimationFrame|fetch\(|supabase|indexedDB|localStorage|\.insert\(|\.update\(|\.delete\(/);
  assert.match(screen,/onClick=\{onRetry\}/);
  assert.match(screen,/onClick=\{onSignOut\}/);
  assert.match(screen,/status&&<p>\{status\}/);
  assert.match(screen,/progress&&<p data-i18n-ignore>\{progress\}/);
  assert.match(css,/prefers-reduced-motion:reduce/);
  assert.match(css,/animation-play-state:paused/);
  assert.doesNotMatch(css,/WebGL|backdrop-filter|@import|url\(/);
});
