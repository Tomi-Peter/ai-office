import {useEffect,useState} from "react";
import {createRoot} from "react-dom/client";
import {Bot,Mail,ShieldCheck} from "lucide-react";
import Office from "./office";
import {captureSession,validateOwner,sendMagicLink,logout} from "./api";
import "./style.css";
const callback=captureSession();
function App(){
 const [ready,setReady]=useState(false),[loading,setLoading]=useState(callback),[email,setEmail]=useState(""),[notice,setNotice]=useState(""),[busy,setBusy]=useState(false);
 useEffect(()=>{if(callback)validateOwner().then(()=>setReady(true)).catch(async(e)=>{await logout();setNotice(e instanceof Error?e.message:"로그인 실패")}).finally(()=>setLoading(false));},[]);
 if(ready)return <Office onLogout={()=>{setReady(false);logout();setNotice("로그아웃했습니다.")}}/>;
 return <div className="loginPage"><section className="loginCard"><div className="brandmark"><Bot size={30}/></div><h1>AI Office</h1><p>AI 에이전트 업무 메신저</p><div className="loginDivider"/>{loading?<p role="status">관리자 인증을 확인하는 중입니다…</p>:<form onSubmit={async e=>{e.preventDefault();if(busy)return;setBusy(true);setNotice("");try{await sendMagicLink(email.trim());setNotice("인증 이메일을 발송했습니다. 받은 메일에서 로그인 링크를 눌러 주세요.")}catch(e){setNotice(e instanceof Error?e.message:"인증 요청에 실패했습니다.")}finally{setBusy(false)}}}><label>관리자 이메일<input type="email" autoComplete="email" required value={email} onChange={e=>setEmail(e.target.value)} placeholder="관리자 계정 이메일"/></label><button type="submit" className="btn primary" disabled={busy||!email.trim()}><Mail size={18}/>{busy?"발송 중…":"이메일로 로그인"}</button></form>}{notice&&<div role="status" className="authNotice">{notice}</div>}<div className="securityNote"><ShieldCheck size={19}/> 승인된 이메일만 데이터에 접근할 수 있습니다. 인증 토큰은 현재 탭에서만 유지됩니다.</div></section></div>;
}
createRoot(document.getElementById("root")!).render(<App/>)
