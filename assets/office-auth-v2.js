// Supabase Auth client. No passwords or private keys are stored in the app.
export function createOfficeAuth({url,key,siteUrl}) {
  const headers={apikey:key,"Content-Type":"application/json"};
  const storageKey="ai-office:session:v2", preferenceKey="ai-office:remember:v2";
  const storage=(persistent)=>{try{return persistent?window.localStorage:window.sessionStorage}catch{return null}};
  const get=(s,k)=>{try{return s?.getItem(k)??null}catch{return null}};
  const put=(s,k,v)=>{try{if(v===null)s?.removeItem(k);else s?.setItem(k,v)}catch{}};
  let session=null, remembered=false, authorized=false, pending=null;
  const valid=(x)=>x&&typeof x.access_token==="string"&&x.access_token&&typeof x.refresh_token==="string"&&x.refresh_token&&Number.isFinite(Number(x.expires_at));
  function read(persistent){try{const x=JSON.parse(get(storage(persistent),storageKey)||"null");return valid(x)?x:null}catch{return null}}
  function clear(){put(storage(true),storageKey,null);put(storage(false),storageKey,null)}
  function save(){if(!authorized||!session)return;put(storage(!remembered),storageKey,null);put(storage(remembered),storageKey,JSON.stringify(session))}
  function parse(d){const x={access_token:d?.access_token,refresh_token:d?.refresh_token,expires_at:Number(d?.expires_at??Math.floor(Date.now()/1000)+Number(d?.expires_in??3600))};if(!valid(x))throw Error("인증 세션을 받지 못했습니다.");return x}
  async function request(path,method="GET",body,token){
    const r=await fetch(url+"/auth/v1/"+path,{method,headers:{...headers,...(token?{Authorization:"Bearer "+token}:{})},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(15000)});
    const d=await r.json().catch(()=>null);
    if(!r.ok){
      const msg=r.status===429?"인증 요청 횟수 제한입니다. 잠시 후 다시 시도해 주세요.":typeof d?.message==="string"?d.message:typeof d?.msg==="string"?d.msg:"인증 요청 실패 (HTTP "+r.status+")";
      throw Error(msg);
    }
    return d;
  }
  function capture(){
    const p=new URLSearchParams(location.hash.slice(1));
    if(p.has("access_token")||p.has("error")){
      history.replaceState(null,"",location.pathname+location.search);
      if(p.has("error"))return {kind:"none",notice:"인증 링크가 만료되었거나 이미 사용되었습니다. 새 링크를 요청해 주세요."};
      try {
        session=parse({access_token:p.get("access_token"),refresh_token:p.get("refresh_token"),expires_at:Number(p.get("expires_at"))||undefined,expires_in:p.get("expires_in")||3600});
        remembered=get(storage(false),preferenceKey)==="1";authorized=false;clear();return {kind:"magic"};
      }catch{return {kind:"none",notice:"유효한 인증 정보를 받지 못했습니다."}}
    }
    session=read(false);remembered=false;
    if(!session){session=read(true);remembered=!!session}
    return {kind:session?"stored":"none"};
  }
  async function access(){
    if(!session)throw Error("로그인 세션이 없습니다.");
    if(remembered&&authorized){const latest=read(true);if(latest)session=latest;else{session=null;authorized=false;throw Error("로그아웃되었습니다.")}}
    if(session.expires_at>Math.floor(Date.now()/1000)+60)return session.access_token;
    if(!pending){
      const refresh=async()=>{
        if(remembered&&authorized){const latest=read(true);if(!latest)throw Error("로그아웃되었습니다.");session=latest}
        if(!session)throw Error("로그인 세션이 없습니다.");
        if(session.expires_at>Math.floor(Date.now()/1000)+60)return session.access_token;
        const old=session;
        const d=await request("token?grant_type=refresh_token","POST",{refresh_token:old.refresh_token});
        if(!session||session!==old)throw Error("로그인 세션이 변경되었습니다.");
        session=parse(d);save();return session.access_token;
      };
      pending=(remembered&&navigator.locks?navigator.locks.request("ai-office:auth-refresh",refresh):refresh()).finally(()=>{pending=null});
    }
    return pending;
  }
  async function validateOwner(){
    const token=await access();
    await request("user","GET",undefined,token);
    const r=await fetch(url+"/rest/v1/rpc/ai_office_is_owner",{method:"POST",headers:{...headers,Authorization:"Bearer "+token},body:"{}",signal:AbortSignal.timeout(15000)});
    if(!r.ok||await r.json()!==true)throw Error("등록된 오피스 관리자 이메일만 이용할 수 있습니다.");
    authorized=true;save();
  }
  async function signIn(email,password,remember){
    const d=await request("token?grant_type=password","POST",{email,password});
    session=parse(d);remembered=remember;authorized=false;clear();
    try{await validateOwner()}catch(e){await logout();throw e}
  }
  async function sendMagicLink(email,remember){
    put(storage(false),preferenceKey,remember?"1":"0");
    await request("otp?redirect_to="+encodeURIComponent(siteUrl),"POST",{email,create_user:false});
  }
  async function setPassword(password,remember){
    if(!authorized)throw Error("먼저 본인 인증을 완료해 주세요.");
    if(password.length<12)throw Error("비밀번호는 12자 이상이어야 합니다.");
    const token=await access();
    await request("user","PUT",{password},token);
    remembered=remember;save();
  }
  async function logout(){
    const token=session?.access_token;session=null;authorized=false;remembered=false;clear();
    if(token)try{await request("logout?scope=local","POST",{},token)}catch{}
  }
  return {capture,access,validateOwner,signIn,sendMagicLink,setPassword,logout};
}
