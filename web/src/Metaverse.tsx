import {useEffect,useRef,useState} from "react";
import {WIDTH,HEIGHT,roster,walkable,pathTo,drawRoom,drawScene,drawCharacter,type Character,type Point,type Pose} from "./pixelOffice";
import {UI_STATUS_VALUES,displayStatus} from "./statuses";
type Task={id:string;repoLabel?:string;status:string;summary:string;githubUrl?:string};
type Sync={status:string;fetchedAt:string|null;stale:boolean;retryAt:string|null};
const syncTime=(s:string)=>new Intl.DateTimeFormat("ko-KR",{timeZone:"Asia/Seoul",month:"short",day:"numeric",hour:"2-digit",minute:"2-digit"}).format(new Date(s));
export default function Metaverse({tasks,sync,onBack}:{tasks:Task[];sync:Sync;onBack:()=>void}){
 const canvas=useRef<HTMLCanvasElement>(null),portrait=useRef<HTMLCanvasElement>(null),characters=useRef(roster.map(c=>({...c}))),route=useRef<Point[]>([]),selection=useRef("tomi"),pending=useRef<Pose>("idle");
 const [selected,setSelected]=useState("tomi"),[female,setFemale]=useState(false),[zoom,setZoom]=useState(1),[pose,setPose]=useState<Pose>("idle");
 const current=characters.current.find(c=>c.id===selected)!;
 const select=(id:string)=>{selection.current=id;setSelected(id)};
 const move=(p:Point)=>{const a=characters.current[0];pending.current="idle";a.pose="idle";setPose("idle");route.current=pathTo(a,p)};
 const doPose=(p:Pose)=>{const a=characters.current[0];if(p==="idle"){route.current=[];pending.current="idle";a.pose="idle";setPose("idle");return}
  const dest=p==="sit"?{x:308,y:392}:{x:177,y:166};route.current=pathTo(a,dest);pending.current=p;select("tomi");setPose(p);};
 useEffect(()=>{const c=canvas.current;if(!c)return;const g=c.getContext("2d");if(!g)return;const bg=document.createElement("canvas");bg.width=WIDTH;bg.height=HEIGHT;drawRoom(bg.getContext("2d")!);
 let frame=0,last=performance.now();const tick=(t:number)=>{const a=characters.current[0],dt=Math.min(40,t-last);last=t;const point=route.current[0];if(point){const dx=point.x-a.x,dy=point.y-a.y,d=Math.hypot(dx,dy),speed=dt*.12;a.pose="walk";a.dir=Math.abs(dx)>Math.abs(dy)?dx>0?"right":"left":dy>0?"down":"up";if(d<=speed){a.x=point.x;a.y=point.y;route.current.shift()}else if(walkable(a.x+dx/d*speed,a.y+dy/d*speed)){a.x+=dx/d*speed;a.y+=dy/d*speed}else route.current=[]}
 else if(a.pose==="walk"||a.pose!==pending.current){a.pose=pending.current;if(a.pose!=="idle"){a.dir="down"}}drawScene(g,bg,characters.current,selection.current,t);frame=requestAnimationFrame(tick)};
 frame=requestAnimationFrame(tick);return()=>cancelAnimationFrame(frame)},[]);
 useEffect(()=>{const c=portrait.current,g=c?.getContext("2d");if(!g||!c)return;g.clearRect(0,0,c.width,c.height);drawCharacter(g,{...current,x:32,y:82,dir:"down",pose:"idle"},0,1.75)},[selected,female]);
 const onKey=(e:React.KeyboardEvent)=>{const d:Record<string,number[]>={ArrowUp:[0,-24],w:[0,-24],ArrowDown:[0,24],s:[0,24],ArrowLeft:[-24,0],a:[-24,0],ArrowRight:[24,0],d:[24,0]};if(d[e.key]){e.preventDefault();const a=characters.current[0];move({x:a.x+d[e.key][0],y:a.y+d[e.key][1]})}};
 const onMap=(e:React.MouseEvent<HTMLCanvasElement>)=>{const b=e.currentTarget.getBoundingClientRect(),x=(e.clientX-b.left)*WIDTH/b.width,y=(e.clientY-b.top)*HEIGHT/b.height;const a=[...characters.current].reverse().find(c=>Math.abs(c.x-x)<26&&y>c.y-85&&y<c.y+12);if(a)select(a.id);else move({x,y});e.currentTarget.focus({preventScroll:true})};
 const changeAvatar=()=>{characters.current[0].female=!female;setFemale(!female);select("tomi")};
 const haveData=!!sync.fetchedAt;
 const states=["sword-rune","ai-office"].map(repo=>({repo,items:tasks.filter(t=>t.repoLabel===repo)}));
 const badge=sync.status==="ok"&&!sync.stale?"GitHub 동기화":sync.status==="idle"?"GitHub 조회 중":sync.status==="rate_limited"?"GitHub 조회 한도":sync.status==="offline"?"오프라인":"GitHub 조회 실패";
 return <section className="metaOffice" aria-label="가상 사무실">
  <div className="metaToolbar"><div className="metaSync" role="status"><i className={sync.status==="ok"&&!sync.stale?"good":""}/><div><b>{badge}</b><small>{haveData?((sync.stale||sync.status!=="ok")?"마지막 성공 · ":"")+syncTime(sync.fetchedAt!):"조회된 데이터 없음"}</small></div></div><div className="metaControls"><button className="metaBtn" onClick={()=>setZoom(z=>Math.max(1,z-.5))} disabled={zoom===1} aria-label="축소">−</button><button className="metaBtn" onClick={()=>setZoom(z=>Math.min(2,z+.5))} disabled={zoom===2} aria-label="확대">+</button><button className="metaBtn" onClick={changeAvatar}>토미 · {female?"여성":"남성"}</button></div></div>
  <div className="metaStage"><div className="metaViewport"><canvas ref={canvas} width={WIDTH} height={HEIGHT} className={"metaCanvas zoom"+zoom*10} tabIndex={0} onClick={onMap} onKeyDown={onKey} aria-label="도트 사무실 지도: 바닥을 터치하거나 방향키와 WASD로 이동"/></div>
    <div className="metaMapFoot"><span>바닥 터치 · 방향키 / WASD 이동</span><span>{Math.round(zoom*100)}%</span></div></div>
  <div className="metaInfo">
   <section className="metaPeople"><div className="metaPortrait"><canvas ref={portrait} width={64} height={90} aria-hidden="true"/><div><strong>{current.name}</strong><p>{current.role}</p><small>{selected==="tomi"?"내 아바타 · 로컬 조작":"역할 배치 · 실제 접속/개인 업무 상태 미확인"}</small></div></div>
   <div className="metaPeopleList" aria-label="캐릭터 선택">{roster.map(c=><button key={c.id} className={"metaBtn "+(c.id===selected?"selected":"")} onClick={()=>select(c.id)} aria-pressed={c.id===selected}>{c.name}</button>)}</div>
   <div className="metaPeopleList" aria-label="토미의 동작"><button className="metaBtn" aria-pressed={pose==="idle"} onClick={()=>doPose("idle")}>대기</button><button className="metaBtn" aria-pressed={pose==="sit"} onClick={()=>doPose("sit")}>앉기</button><button className="metaBtn" aria-pressed={pose==="type"} onClick={()=>doPose("type")}>타이핑</button></div></section>
   <section className="metaProjects"><div className="metaProjectHead"><h2>프로젝트 상황판</h2><button className="metaBtn" onClick={onBack}>업무 보고</button></div>{states.map(({repo,items})=><div className="metaProject" key={repo}><h3>{repo==="sword-rune"?"Sword & Rune":"AI Office"} <small>{haveData?items.length+"건":"미조회"}</small></h3><div className="metaStatuses">{UI_STATUS_VALUES.map(s=><span key={s}><small>{s}</small><b>{haveData?items.filter(t=>displayStatus(t.status)===s).length:"–"}</b></span>)}</div></div>)}<small>GitHub 표준 상태 표지 기준 · {haveData?"조회된 업무만 집계":"조회 성공 후 표시"}</small></section>
  </div>
 </section>
}
