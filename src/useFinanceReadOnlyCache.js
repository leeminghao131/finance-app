import {useEffect,useRef,useState} from "react";
import {getCacheGrant,enablePrivateSnapshot,clearPrivateSnapshot,openFinanceSnapshot,savePrivateSnapshot} from "./financePrivateSnapshotCache.js";

// Never hydrate the editable dashboard or its raw incremental cache from disk.
export function useFinanceReadOnlyCache({enabled,client,owner,liveOwner}){
  const [state,setState]=useState({owner:null,optedIn:false,view:null,notice:""});
  const [busy,setBusy]=useState(false);
  const previousOwner=useRef(null),accepted=useRef(null),generation=useRef(0);
  const current=(id,g)=>enabled&&!!id&&liveOwner.current===id&&generation.current===g;
  useEffect(()=>{
    const old=previousOwner.current;previousOwner.current=owner||null;
    if(old&&old!==owner)void clearPrivateSnapshot(old).catch(()=>{});
    const g=++generation.current;accepted.current=null;
    setState({owner,optedIn:false,view:null,notice:""});setBusy(false);
    let active=true;
    if(enabled&&owner&&client){
      void (async()=>{
        const grant=await getCacheGrant(owner);
        if(!active||!current(owner,g)||!grant)return;
        // Cold launch requires online Supabase identity verification. An
        // unverified local session alone may not unlock financial cache.
        const {data,error}=await client.auth.getUser();
        if(error||data?.user?.id!==owner||!active||!current(owner,g))return;
        const view=await openFinanceSnapshot(grant,owner);
        if(!active||!current(owner,g))return;
        setState(s=>s.owner===owner?{...s,optedIn:true,view:s.view&&s.view.verifiedAt>=(view?.verifiedAt||0)?s.view:view}:s);
      })().catch(()=>{});
    }
    return ()=>{active=false;};
  },[enabled,client,owner]);
  function accept(id,snapshot,asOf){
    const g=generation.current;if(!current(id,g))return;
    // Spread excludes the non-enumerable raw incremental read sidecar.
    const value={schema:1,owner:id,verifiedAt:Date.now(),asOf,snapshot:{...snapshot}};
    accepted.current=value;
    setState(s=>s.owner===id?{...s,view:value}:s);
    void savePrivateSnapshot(value,()=>current(id,g)).catch(()=>{});
  }
  async function toggle(){
    if(!enabled||!owner||!client||busy||liveOwner.current!==owner)return;
    const g=++generation.current;
    setBusy(true);
    try{
      if(state.owner===owner&&state.optedIn){
        await clearPrivateSnapshot(owner);
        if(current(owner,g))setState(s=>({...s,optedIn:false,notice:"Local snapshot cleared / 本地快照已清除"}));
      }else{
        const {data,error}=await client.auth.getUser();
        if(error||data?.user?.id!==owner||!current(owner,g))throw Error("Identity not verified");
        if(!await enablePrivateSnapshot(owner,()=>current(owner,g)))return;
        const value=accepted.current;
        if(value?.owner===owner)await savePrivateSnapshot(value,()=>current(owner,g));
        if(current(owner,g))setState(s=>({...s,optedIn:true,notice:"Private-device snapshot enabled / 私人设备快照已启用"}));
      }
    }catch{
      if(current(owner,g))setState(s=>({...s,notice:"Local cache unavailable / 本地缓存不可用"}));
    }finally{if(current(owner,g))setBusy(false);}
  }
  function forget(id){
    generation.current++;accepted.current=null;setState({owner:null,optedIn:false,view:null,notice:""});
    if(id)void clearPrivateSnapshot(id).catch(()=>{});
  }
  const visible=enabled&&owner&&liveOwner.current===owner&&state.owner===owner;
  return {accept,toggle,forget,busy,view:visible?state.view:null,optedIn:visible&&state.optedIn,notice:visible?state.notice:""};
}
