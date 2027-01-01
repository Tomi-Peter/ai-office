import {useEffect,useRef,useState} from "react";
import {WIDTH,HEIGHT,roster,walkable,pathTo,drawRoom,drawScene,loadOfficeSprites,type Point} from "./pixelOffice";
import {UI_STATUS_VALUES,displayStatus} from "./statuses";
import type {OfficeAssignment} from "./githubSource";
type Task={id:string;repoLabel?:string;status:string;summary:string;githubUrl?:string};
type Sync={status:string;fetchedAt:string|null;stale:boolean;retryAt:string|null};
const syncTime=(s:string)=>new Intl.DateTimeFormat("ko-KR",{timeZone:"Asia/Seoul",month:"short",day:"numeric",hour:"2-digit",minute:"2-digit"}).format(new Date(s));
const NEAR=66;
export default function Metaverse({tasks,assignments,sync,onBack}:{tasks:Task[];assignments:OfficeAssignment[];sync:Sync;onBack:()=>void}){
 const canvas=useRef<HTMLCanvasElement>(null),characters=useRef(roster.map(c=>({...c}))),route=useRef<Point[]>([]),selectedRef=useRef<string|null>(null),manual=useRef<string|null>(null);
 const [selected,setSelected]=useState<string|null>(null);
 const current=characters.current.find(c=>c.id===selected);
 const select=(id:string|null)=>{if(selectedRef.current===id)return;selectedRef.current=id;setSelected(id)};
 const move=(p:Point,who:string|null=null)=>{const a=characters.current[0];a.pose="idle";manual.current=who;select(who);route.current=pathTo(a,p)};
 useEffect(()=>{
  const c=canvas.current;if(!c)return;const g=c.getContext("2d");if(!g)return;loadOfficeSprites();const bg=document.createElement("canvas");bg.width=WIDTH;bg.height=HEIGHT;drawRoom(bg.getContext("2d")!);
  let frame=0,last=performance.now();
  const tick=(t:number)=>{
   const a=characters.current[0],dt=Math.min(40,t-last);last=t;const point=route.current[0];
   if(point){const dx=point.x-a.x,dy=point.y-a.y,d=Math.hypot(dx,dy),speed=dt*.15;a.pose="walk";a.dir=Math.abs(dx)>Math.abs(dy)?dx>0?"right":"left":dy>0?"down":"up";
    if(d<=speed){a.x=point.x;a.y=point.y;route.current.shift()}else if(walkable(a.x+dx/d*speed,a.y+dy/d*speed)){a.x+=dx/d*speed;a.y+=dy/d*speed}else route.current=[];
   }else if(a.pose==="walk")a.pose="idle";
   const nearest=characters.current.slice(1).map(agent=>({agent,d:Math.hypot(a.x-agent.x,a.y-agent.y)})).filter(v=>v.d<NEAR).sort((a,b)=>a.d-b.d)[0];
   if(!manual.current)select(nearest?.agent.id??null);
   drawScene(g,bg,characters.current,selectedRef.current??"tomi",t);frame=requestAnimationFrame(tick)
  };
  frame=requestAnimationFrame(tick);return()=>cancelAnimationFrame(frame)
 },[]);
 const onKey=(e:React.KeyboardEvent)=>{const d:Record<string,number[]>={ArrowUp:[0,-24],w:[0,-24],ArrowDown:[0,24],s:[0,24],ArrowLeft:[-24,0],a:[-24,0],ArrowRight:[24,0],d:[24,0]};if(d[e.key]){e.preventDefault();const a=characters.current[0];move({x:a.x+d[e.key][0],y:a.y+d[e.key][1]})}};
 const approach=(id:string)=>{const a=characters.current.find(c=>c.id===id);if(!a)return;if(id==="tomi"){manual.current=id;select(id);return}move({x:a.x+38,y:a.y+12},id)};
 const onMap=(e:React.MouseEvent<HTMLCanvasElement>)=>{const b=e.currentTarget.getBoundingClientRect(),x=(e.clientX-b.left)*WIDTH/b.width,y=(e.clientY-b.top)*HEIGHT/b.height;
  const hit=characters.current.map(a=>({a,d:Math.hypot(a.x-x,a.y-35-y)})).filter(({a})=>Math.abs(a.x-x)<Math.max(32,19*WIDTH/b.width)&&y>a.y-87&&y<a.y+40).sort((a,b)=>a.d-b.d)[0];
  if(hit)approach(hit.a.id);else move({x,y});e.currentTarget.focus({preventScroll:true})};
 const haveData=!!sync.fetchedAt;
 const gameTasks=tasks.filter(t=>t.repoLabel==="sword-rune");
 const work=current?assignments.filter(a=>a.agent===current.id):[];
 const badge=sync.status==="ok"&&!sync.stale?"GitHub 동기화":sync.status==="idle"?"GitHub 조회 중":sync.status==="rate_limited"?"GitHub 조회 한도":sync.status==="offline"?"오프라인":"GitHub 조회 실패";
 return <section className="metaOffice" aria-label="가상 사무실">
  <div className="metaToolbar"><div className="metaSync" role="status"><i className={sync.status==="ok"&&!sync.stale?"good":""}/><div><b>{badge}</b><small>{haveData?((sync.stale||sync.status!=="ok")?"마지막 성공 · ":"")+syncTime(sync.fetchedAt!):"조회된 데이터 없음"}</small></div></div></div>
  <div className="metaStage"><div className="metaViewport"><canvas ref={canvas} width={WIDTH} height={HEIGHT} className="metaCanvas" tabIndex={0} onClick={onMap} onKeyDown={onKey} aria-label="도트 사무실. 바닥을 터치하거나 방향키로 이동. 직원에게 가까이 가면 업무 정보 표시"/></div>
   <div className="metaMapFoot"><span>바닥을 터치해 이동 · 직원에게 다가가 업무 확인</span></div>
   {current&&<section className="metaRole" aria-label={current.name+" 업무 정보"} aria-live="polite">
    <div className="metaRoleHead"><div><h3>{current.name}</h3><p>{current.role}</p></div><button className="metaBtn metaClose" aria-label="업무 정보 닫기" onClick={()=>{manual.current="dismissed";select(null)}}>×</button></div>
    <div className="metaWorkHead"><strong>담당 업무</strong><small>GitHub 원문 기준{sync.stale?" · 이전 조회":""}</small></div>
    {work.length?<ul className="metaWorkList">{work.slice(0,5).map(a=><li key={a.url}><a href={a.url} target="_blank" rel="noopener noreferrer">{a.title}</a><div><small>{a.repoLabel==="sword-rune"?"Sword & Rune":"AI Office"} · <a href={a.evidenceUrl} target="_blank" rel="noopener noreferrer">담당 근거</a></small><span className="metaWorkStatus">{a.status??"상태 표지 없음"}</span></div></li>)}</ul>:<p className="metaEmptyWork">{haveData?"현재 조회 범위에 담당자로 명시된 업무가 없습니다.":"GitHub를 조회한 뒤 담당 업무를 표시합니다."}</p>}
    <small className="metaPresence">역할과 문서상 담당 업무이며 실제 접속 상태는 확인되지 않습니다.</small>
   </section>}
  </div>
  <section className="metaProjects"><div className="metaProjectHead"><h2>Sword &amp; Rune 상황판</h2><button className="metaBtn" onClick={onBack}>업무 보고</button></div><div className="metaProject"><div className="metaStatuses">{UI_STATUS_VALUES.map(s=><span key={s}><small>{s}</small><b>{haveData?gameTasks.filter(t=>displayStatus(t.status)===s).length:"–"}</b></span>)}</div></div><small>GitHub 표준 상태 표지 기준 · {haveData?gameTasks.length+"건 조회":"조회 성공 후 표시"}</small></section>
 </section>
}
