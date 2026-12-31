const url="https://urghqmfpwhbzzgnijomx.supabase.co";
const code=new URLSearchParams(location.hash.slice(1)).get("code")||"";
history.replaceState(null,"",location.pathname);
const button=document.getElementById("claim"),notice=document.getElementById("notice");
function message(s){notice.hidden=false;notice.textContent=s}
if(!/^[0-9a-f]{64}$/.test(code)){button.disabled=true;message("유효한 복구 링크가 필요합니다. 영훈님께 발급된 링크를 다시 열어 주세요.")}
document.getElementById("recover").addEventListener("submit",async(e)=>{
 e.preventDefault();if(button.disabled)return;button.disabled=true;button.textContent="관리자 확인 중…";
 try {
  const r=await fetch(url+"/functions/v1/ai-office-owner-recovery",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({code}),cache:"no-store",signal:AbortSignal.timeout(15000)});
  const d=await r.json();
  if(!r.ok)throw Error(r.status===403||r.status===410?"이미 사용했거나 만료된 복구 링크입니다.": "복구 요청을 처리하지 못했습니다. 새 링크를 요청해 주세요.");
  const l=new URL(d.link);
  if(l.origin!==url||l.pathname!=="/auth/v1/verify"||l.searchParams.get("redirect_to")!=="https://tomi-peter.github.io/ai-office/")throw Error("잘못된 인증 링크입니다.");
  location.replace(l.href);
 }catch(e){message(e instanceof Error?e.message:"복구 요청을 처리하지 못했습니다.");button.textContent="복구 요청 실패";}
});
