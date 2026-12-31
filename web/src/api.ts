import {SUPABASE_URL,PUBLISHABLE_KEY,SITE_URL} from "./config";
type Session={access_token:string;refresh_token:string;expires_at:number};
let session:Session|null=null;
let refreshPromise:Promise<string>|null=null;
const common={"apikey":PUBLISHABLE_KEY,"Content-Type":"application/json"};
function apiError(data:any,status:number){return new Error(typeof data?.message==="string"?data.message:typeof data?.msg==="string"?data.msg:"요청 실패 (HTTP "+status+")");}
async function auth(path:string,body?:unknown,token?:string){const r=await fetch(SUPABASE_URL+"/auth/v1/"+path,{method:body===undefined?"GET":"POST",headers:{...common,...(token?{Authorization:"Bearer "+token}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});const d=await r.json().catch(()=>null);if(!r.ok)throw apiError(d,r.status);return d}
export async function sendMagicLink(email:string){await auth("otp?redirect_to="+encodeURIComponent(SITE_URL),{email,create_user:true});}
export function captureSession():boolean{
 const p=new URLSearchParams(location.hash.slice(1));if(!p.has("access_token")){if(p.has("error"))history.replaceState(null,"",location.pathname);return false;}
 const access_token=p.get("access_token")||"",refresh_token=p.get("refresh_token")||"",expires_at=Number(p.get("expires_at"))||Math.floor(Date.now()/1000)+Number(p.get("expires_in")||3600);
 history.replaceState(null,"",location.pathname);if(!access_token||!refresh_token)return false;session={access_token,refresh_token,expires_at};return true;
}
async function access(){
 if(!session)throw new Error("로그인 세션이 없습니다.");
 if(session.expires_at>Math.floor(Date.now()/1000)+60)return session.access_token;
 if(!refreshPromise)refreshPromise=(async()=>{const d=await auth("token?grant_type=refresh_token",{refresh_token:session?.refresh_token});session={access_token:d.access_token,refresh_token:d.refresh_token,expires_at:d.expires_at??Math.floor(Date.now()/1000)+d.expires_in};return session.access_token;})().finally(()=>{refreshPromise=null});
 return refreshPromise;
}
export async function validateOwner(){
 const token=await access();await auth("user",undefined,token);
 const r=await fetch(SUPABASE_URL+"/rest/v1/rpc/ai_office_is_owner",{method:"POST",headers:{...common,Authorization:"Bearer "+token},body:"{}"});
 if(!r.ok||await r.json()!==true)throw new Error("등록된 오피스 관리자 이메일만 이용할 수 있습니다.");
}
export async function logout(){const token=session?.access_token;session=null;if(token)try{await fetch(SUPABASE_URL+"/auth/v1/logout?scope=local",{method:"POST",headers:{...common,Authorization:"Bearer "+token}})}catch{}}
async function rest(path:string,method="GET",body?:unknown,representation=false){
 const token=await access();
 const r=await fetch(SUPABASE_URL+"/rest/v1/"+path,{method,headers:{...common,Authorization:"Bearer "+token,Prefer:representation?"return=representation":"return=minimal"},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(10000)});
 if(!r.ok){const data=await r.json().catch(()=>null);if(r.status===409)throw new Error("이미 사용 중인 에이전트 이름입니다.");throw apiError(data,r.status)}
 if(method==="GET"||representation)return await r.json();return null;
}
export async function getOffice(){
 const paths={messages:"ai_office_messages?select=id,sender,recipient,content,kind,reply_to,created_at&order=created_at.desc&limit=500",reports:"ai_office_reports?select=id,agent,department,status,summary,detail,created_at&order=created_at.desc&limit=500",agents:"ai_office_agents?select=id,name,department,active,created_at&order=name.asc&limit=200"};
 const results=await Promise.all(Object.entries(paths).map(async([n,p])=>{try{return [n,{data:await rest(p)}]}catch(e){return [n,{error:e instanceof Error?e.message:"연결 오류"}]}}));return Object.fromEntries(results);
}
const clean=(v:unknown)=>typeof v==="string"?v.trim():"";
const valid=(v:unknown,min:number,max:number)=>typeof v==="string"&&v.trim().length>=min&&v.trim().length<=max;
const hex=(a:Uint8Array)=>Array.from(a,x=>x.toString(16).padStart(2,"0")).join("");
export async function writeOffice(path:string,b:any){
 if(path==="message"){
  if(!valid(b.recipient,1,80)||!valid(b.content,1,4000)||!["메시지","업무 요청","응답"].includes(b.kind))throw new Error("메시지 입력을 확인하세요.");
  await rest("ai_office_messages","POST",{sender:"오피스 관리자",recipient:clean(b.recipient),content:clean(b.content),kind:b.kind,reply_to:b.reply_to??null});return {ok:true};
 }
 if(path==="report"){
  if(!valid(b.summary,1,300)||!valid(b.detail??"",0,4000)||!["완료","진행중","내 차례"].includes(b.status))throw new Error("보고 입력을 확인하세요.");
  await rest("ai_office_reports","POST",{agent:"오피스 관리자",department:"사내 채팅방",status:b.status,summary:clean(b.summary),detail:clean(b.detail)||null});return {ok:true};
 }
 if(path==="agent"){
  const name=clean(b.name),department=clean(b.department);if(!valid(name,1,80)||!valid(department,1,80)||["전체","오피스 관리자"].includes(name))throw new Error("에이전트 이름과 부서를 확인하세요.");
  const token=hex(crypto.getRandomValues(new Uint8Array(32))),token_hash=hex(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(token))));
  await rest("ai_office_agents","POST",{name,department,token_hash});return {ok:true,name,department,token,apikey:PUBLISHABLE_KEY,url:SUPABASE_URL};
 }
 if(path==="revoke"){
  if(typeof b.id!=="string"||!/^[0-9a-f-]{36}$/i.test(b.id))throw new Error("잘못된 에이전트 ID");
  const records=await rest("ai_office_agents?id=eq."+encodeURIComponent(b.id)+"&select=id,active","PATCH",{active:false},true);if(!Array.isArray(records)||records.length!==1||records[0].active!==false)throw new Error("비활성화 결과를 확인할 수 없습니다.");return {ok:true};
 }
 throw new Error("지원하지 않는 요청");
}
