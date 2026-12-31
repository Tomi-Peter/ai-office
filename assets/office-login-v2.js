// Shared UI used by the source build and the deployed static bundle.
export function createLoginApp(React,Office,icons,auth) {
  const {createElement:h,useEffect,useState}=React;
  const {Bot,Mail,ShieldCheck}=icons;
  const initial=auth.capture();
  return function App(){
    const [screen,setScreen]=useState(initial.kind==="none"?"login":"checking");
    const [email,setEmail]=useState(""),[password,setPassword]=useState(""),[repeat,setRepeat]=useState("");
    const [remember,setRemember]=useState(true),[busy,setBusy]=useState(false),[notice,setNotice]=useState(initial.notice||"");
    useEffect(()=>{
      if(initial.kind!=="none")auth.validateOwner().then(()=>setScreen(initial.kind==="magic"?"setup":"office")).catch(async e=>{await auth.logout();setNotice(e.message||"로그인 실패");setScreen("login")});
    },[]);
    const change=(next)=>{setScreen(next);setNotice("");setPassword("");setRepeat("")};
    const action=async(e)=>{
      e.preventDefault();if(busy)return;setBusy(true);setNotice("");
      try{
        if(screen==="setup"){
          if(password!==repeat)throw Error("비밀번호가 일치하지 않습니다.");
          await auth.setPassword(password,remember);change("office");
        }else if(screen==="magic"){
          await auth.sendMagicLink(email.trim(),remember);setNotice("인증 메일을 요청했습니다. Gmail 업데이트 탭도 확인해 주세요. 새 링크는 한 번만 사용할 수 있습니다.");
        }else{
          await auth.signIn(email.trim(),password,remember);change("office");
        }
      }catch(e){setNotice(e instanceof Error?e.message:"인증 요청에 실패했습니다.")}
      finally{setBusy(false)}
    };
    if(screen==="office")return h(Office,{onLogout:()=>{auth.logout();change("login");setNotice("로그아웃했습니다.")}});
    const input=(label,props)=>h("label",null,label,h("input",props));
    const rememberControl=h("label",{className:"rememberLogin"},h("input",{type:"checkbox",checked:remember,onChange:e=>setRemember(e.target.checked)}),h("span",null,"이 개인 기기에서 로그인 유지"));
    const form=screen==="checking"?h("p",{role:"status"},"관리자 인증을 확인하는 중입니다…"):h("form",{onSubmit:action},
      screen==="setup"?h("div",null,h("h2",null,"비밀번호 설정"),h("p",null,"다음 로그인부터 이메일과 비밀번호를 사용하세요.")):input("관리자 이메일",{type:"email",autoComplete:"username",required:true,value:email,onChange:e=>setEmail(e.target.value),placeholder:"관리자 계정 이메일"}),
      screen!=="magic"?input(screen==="setup"?"새 비밀번호 (12자 이상)":"비밀번호",{type:"password",autoComplete:screen==="setup"?"new-password":"current-password",required:true,minLength:screen==="setup"?12:undefined,value:password,onChange:e=>setPassword(e.target.value),placeholder:screen==="setup"?"12자 이상":"비밀번호 입력"}):null,
      screen==="setup"?input("비밀번호 확인",{type:"password",autoComplete:"new-password",required:true,minLength:12,value:repeat,onChange:e=>setRepeat(e.target.value)}):null,
      rememberControl,
      h("button",{type:"submit",className:"btn primary",disabled:busy||screen==="setup"&&(!password||!repeat)||screen!=="setup"&&!email.trim()||screen==="login"&&!password},screen==="magic"?h(Mail,{size:18}):null,busy?"처리 중…":screen==="setup"?"비밀번호 저장":screen==="magic"?"인증 메일 보내기":"로그인"),
      screen==="setup"?h("button",{type:"button",className:"btn",disabled:busy,onClick:()=>change("office")},"나중에 설정"):h("button",{type:"button",className:"btn",disabled:busy,onClick:()=>change(screen==="magic"?"login":"magic")},screen==="magic"?"비밀번호로 로그인":"최초 접속 / 비밀번호 잊음")
    );
    return h("div",{className:"loginPage"},h("section",{className:"loginCard"},
      h("div",{className:"brandmark"},h(Bot,{size:30})),h("h1",null,"AI Office"),h("p",null,"AI 에이전트 업무 메신저"),h("div",{className:"loginDivider"}),form,
      notice?h("div",{role:"status",className:"authNotice"},notice):null,
      h("div",{className:"securityNote"},h(ShieldCheck,{size:19}),"승인된 관리자만 접근할 수 있습니다. 공용 기기에서는 로그인 유지를 해제하세요.")
    ));
  };
}
