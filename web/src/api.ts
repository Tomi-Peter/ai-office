import {SUPABASE_URL,PUBLISHABLE_KEY,SITE_URL} from "./config";
import {createOfficeAuth} from "./auth.js";
import {assertStatusAuthority,isReportStatus} from "./statuses";
const common={"apikey":PUBLISHABLE_KEY,"Content-Type":"application/json"};
function apiError(data:any,status:number){return new Error(typeof data?.message==="string"?data.message:typeof data?.msg==="string"?data.msg:"요청 실패 (HTTP "+status+")");}
export const officeAuth=createOfficeAuth({url:SUPABASE_URL,key:PUBLISHABLE_KEY,siteUrl:SITE_URL});
const access=officeAuth.access;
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
  if(!valid(b.summary,1,300)||!valid(b.detail??"",0,4000)||!isReportStatus(b.status))throw new Error("보고 입력을 확인하세요.");
  // This browser path writes as the authenticated office owner ("오피스 관리자").
  // Agent self-report never passes through the owner UI; the shared validator from
  // ./statuses still rejects any non-owner attempt to declare 완료 / QA_PASS.
  assertStatusAuthority("owner",b.status);
  await rest("ai_office_reports","POST",{agent:"오피스 관리자",department:"운영",status:b.status,summary:clean(b.summary),detail:clean(b.detail)||null});return {ok:true};
 }
 if(path==="agent"){
  const name=clean(b.name),department=clean(b.department);if(!valid(name,1,80)||!valid(department,1,80)||["전체","오피스 관리자"].includes(name))throw new Error("에이전트 이름과 부서를 확인하세요.");
  const token=hex(crypto.getRandomValues(new Uint8Array(32))),token_hash=hex(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(token))));
  await rest("ai_office_agents","POST",{name,department,token_hash});return {ok:true,name,department,token,apikey:PUBLISHABLE_KEY,url:SUPABASE_URL};
 }
 if(path==="activate-pickle"){
  const token=hex(crypto.getRandomValues(new Uint8Array(32))),token_hash=hex(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(token))));
  const result=await rest("rpc/ai_office_activate_pickle","POST",{new_hash:token_hash},true);
  if(result!==true)throw new Error("최초 연결 키가 이미 발급되었거나 관리자 인증을 확인해야 합니다.");
  return {ok:true,name:"Pickle",department:"개발",token,apikey:PUBLISHABLE_KEY,url:SUPABASE_URL};
 }
 if(path==="delete-agent"){
  if(typeof b.id!=="string"||!/^[0-9a-f-]{36}$/i.test(b.id))throw new Error("잘못된 에이전트 ID");
  const result=await rest("rpc/ai_office_delete_agent","POST",{agent_id:b.id},true);
  if(result!==true)throw new Error("삭제할 수 없습니다. 목록을 새로고침해 주세요.");
  return {ok:true};
 }
 if(path==="revoke"){
  if(typeof b.id!=="string"||!/^[0-9a-f-]{36}$/i.test(b.id))throw new Error("잘못된 에이전트 ID");
  const records=await rest("ai_office_agents?id=eq."+encodeURIComponent(b.id)+"&select=id,active","PATCH",{active:false},true);if(!Array.isArray(records)||records.length!==1||records[0].active!==false)throw new Error("비활성화 결과를 확인할 수 없습니다.");return {ok:true};
 }
 throw new Error("지원하지 않는 요청");
}
const REPORT_ID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export type ReportDeleteErrorCode="invalid_id"|"auth"|"forbidden"|"not_found"|"no_row"|"ambiguous"|"bad_response"|"server"|"network";
export class ReportDeleteError extends Error{
 readonly code:ReportDeleteErrorCode;
 constructor(code:ReportDeleteErrorCode,message:string){super(message);this.name="ReportDeleteError";this.code=code}
}
// Deletes exactly one report through PostgREST with the owner's Supabase Auth session.
// Success is reported only for HTTP 2xx AND exactly one returned row whose id matches the request.
export async function deleteReport(id:string):Promise<{ok:true;id:string}>{
 if(typeof id!=="string"||!REPORT_ID.test(id))throw new ReportDeleteError("invalid_id","보고서 ID 형식이 올바르지 않아 삭제하지 않았습니다.");
 const target=id.toLowerCase();
 let token:string;
 try{token=await access()}catch{throw new ReportDeleteError("auth","로그인 세션이 없거나 만료되었습니다. 다시 로그인한 뒤 시도해 주세요.")}
 let r:Response;
 try{
  r=await fetch(SUPABASE_URL+"/rest/v1/ai_office_reports?id=eq."+target+"&select=id",{method:"DELETE",headers:{...common,Authorization:"Bearer "+token,Prefer:"return=representation"},signal:AbortSignal.timeout(10000)});
 }catch(e){
  const timedOut=e instanceof DOMException&&(e.name==="TimeoutError"||e.name==="AbortError");
  throw new ReportDeleteError("network",timedOut?"삭제 요청 시간이 초과되었습니다. 목록을 확인한 뒤 다시 시도해 주세요.":"네트워크 오류로 삭제하지 못했습니다. 연결을 확인한 뒤 다시 시도해 주세요.");
 }
 if(r.status===401)throw new ReportDeleteError("auth","로그인이 만료되었습니다. 다시 로그인한 뒤 시도해 주세요.");
 if(r.status===403)throw new ReportDeleteError("forbidden","이 보고서를 삭제할 권한이 없습니다.");
 if(r.status===404)throw new ReportDeleteError("not_found","이미 삭제되었거나 찾을 수 없는 보고서입니다.");
 if(!r.ok)throw new ReportDeleteError("server","보고서를 삭제하지 못했습니다 (HTTP "+r.status+"). 잠시 후 다시 시도해 주세요.");
 let rows:unknown;
 try{rows=await r.json()}catch{throw new ReportDeleteError("bad_response","삭제 결과를 확인하지 못했습니다. 목록을 새로고침해 확인해 주세요.")}
 if(!Array.isArray(rows))throw new ReportDeleteError("bad_response","삭제 결과를 확인하지 못했습니다. 목록을 새로고침해 확인해 주세요.");
 if(rows.length===0)throw new ReportDeleteError("no_row","삭제된 보고서가 없습니다. 이미 삭제되었거나 삭제 권한이 없을 수 있습니다.");
 if(rows.length!==1)throw new ReportDeleteError("ambiguous","예상과 다른 삭제 결과라 삭제를 확정하지 않았습니다. 목록을 새로고침해 확인해 주세요.");
 const deletedId=(rows[0] as {id?:unknown})?.id;
 if(typeof deletedId!=="string"||deletedId.toLowerCase()!==target)throw new ReportDeleteError("ambiguous","삭제된 보고서 ID가 요청과 달라 삭제를 확정하지 않았습니다. 목록을 새로고침해 확인해 주세요.");
 return {ok:true,id:deletedId};
}
// Re-exported so callers that only import the API layer still get the synced 6-status list
// and the shared transition authority validator.
export {REPORT_STATUS_VALUES,isReportStatus,REPORT_STATUS_META,statusTone,statusLabel,isOwnerOnlyStatus,isQaPassDeclaration,canSetReportStatus,assertStatusAuthority,StatusAuthorityError,statusSourceLabel,actorKindLabel,STATUS_AUTHORITY_NOTE} from "./statuses";
