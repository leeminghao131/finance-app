// A single trailing automatic refresh, without restarting a running verified read.
// Explicit user refreshes/conflict recovery still use the original loadCloudData.
export function cancelFinanceRefresh(ref,clock=globalThis){
  if(ref.current!==null)clock.clearTimeout(ref.current);
  ref.current=null;
}
export function queueFinanceRefresh(ref,{current,busy,refresh,wait=350,clock=globalThis}){
  if(!current()||ref.current!==null)return;
  const tick=()=>{
    ref.current=null;
    if(!current())return;
    if(busy()){ref.current=clock.setTimeout(tick,wait);return;}
    refresh();
  };
  ref.current=clock.setTimeout(tick,wait);
}
