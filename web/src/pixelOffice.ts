// Original pixel art and collision map. Coordinates are logical pixels; artwork is rendered nearest-neighbour.
export const WIDTH=768, HEIGHT=512;
export type Direction="down"|"up"|"left"|"right";
export type Pose="idle"|"walk"|"sit"|"type";
export type Character={id:string;name:string;role:string;x:number;y:number;dir:Direction;female:boolean;pose:Pose;accent:string};
export const roster:Character[]=[
 {id:"tomi",name:"토미",role:"총괄 · 의사결정",x:384,y:264,dir:"down",female:false,pose:"idle",accent:"#f6c75e"},
 {id:"pickle",name:"피클",role:"Sword & Rune 개발 · 자체 QA · 실행 PM",x:138,y:153,dir:"down",female:false,pose:"idle",accent:"#67d5e6"},
 {id:"chatgpt",name:"ChatGPT",role:"기술 자문 · 분석 · 선택적 QA",x:625,y:153,dir:"down",female:true,pose:"idle",accent:"#c794ee"},
 {id:"muse",name:"뮤즈",role:"도트·UI 디자인 보조 · 자료 제작",x:139,y:352,dir:"down",female:true,pose:"idle",accent:"#f6c75e"},
];
export type Point={x:number;y:number};
type Box=[number,number,number,number];
const solid:Box[]=[
 [0,0,768,47],[0,0,16,512],[752,0,16,512],[0,496,768,16],
 [20,77,28,51],[192,64,45,48],[64,90,133,45],
 [530,90,133,45],[682,64,50,50],[716,123,30,45],
 [282,58,204,82], [24,196,225,18],[518,196,230,18],
 [20,236,46,49],[194,240,49,52],[64,286,134,49],
 [24,395,226,19],[254,401,114,42],[291,452,52,24],
 [411,407,48,57],[521,235,226,19],[550,294,158,52],
 [521,379,226,16],[703,407,36,54],[536,399,98,32],
];
export function walkable(x:number,y:number){return x>=22&&x<=746&&y>=56&&y<=488&&!solid.some(([a,b,w,h])=>x>a-10&&x<a+w+10&&y>b-5&&y<b+h+8)}
export function pathTo(start:Point,end:Point):Point[]{
 const step=8, p0={x:Math.round(start.x/step),y:Math.round(start.y/step)},p1={x:Math.round(end.x/step),y:Math.round(end.y/step)},key=(p:Point)=>p.x+","+p.y;
 const q=[p0],from=new Map<string,Point|null>([[key(p0),null]]);let best=p0;
 for(let i=0;i<q.length;i++){const p=q[i];if(Math.hypot(p.x-p1.x,p.y-p1.y)<Math.hypot(best.x-p1.x,best.y-p1.y))best=p;if(key(p)===key(p1))break;
 for(const [dx,dy] of [[1,0],[-1,0],[0,1],[0,-1]]){const n={x:p.x+dx,y:p.y+dy},k=key(n);if(!from.has(k)&&walkable(n.x*step,n.y*step)){from.set(k,p);q.push(n)}}}
 const result:Point[]=[];while(from.get(key(best))){result.unshift({x:best.x*step,y:best.y*step});best=from.get(key(best))!}return result;
}
function rect(g:CanvasRenderingContext2D,x:number,y:number,w:number,h:number,c:string){g.fillStyle=c;g.fillRect(Math.round(x),Math.round(y),w,h)}
function text(g:CanvasRenderingContext2D,s:string,x:number,y:number,c="#e9e9ec",size=13){g.font="bold "+size+"px system-ui,sans-serif";g.textAlign="center";g.fillStyle=c;g.fillText(s,x,y)}
function pixelShape(g:CanvasRenderingContext2D,rows:string[],palette:Record<string,string>,x:number,y:number){rows.forEach((row,j)=>{for(let i=0;i<row.length;i++){const c=palette[row[i]];if(c)rect(g,x+i,y+j,1,1,c)}})}
const hairRows=[
 "..........OOOOOOOO..............",
 ".......OOOHHHHHHHHOO............",
 ".....OOHHHHhHHHHHHHOO...........",
 "....OHHhhhHHHHhHHHHHHOO.........",
 "...OHhhHHHHhhhhHHHHHHHOO........",
 "..OHHHHhhhHHHHHHHhHHHHHHO.......",
 ".OHHHhhHHHHHHHHHHHhHHHHHHO......",
 ".OHHHHHHHHHHHHHHhHHHHHHHHHO.....",
 "OHHHHHHHHHHHHHHHHHHHHHHHHHO.....",
 "OHHhHHHHHHHHHHHHHHHHHHHHHHHO....",
 "OHHHHHHHHHHHHHHHHHHHHHHHHHHO....",
 ".OHHHHHHHHHHHHHHHHHHHHHHHHHO....",
];
const skin="#f5c59d", shade="#d89173", light="#ffddba", ink="#201d2a";
// Asset prepared from the original character direction, three facing rows.
const spriteBounds=[
 [[147,19,328,334],[467,18,650,334],[794,19,979,334],[1111,18,1289,334]],
 [[157,375,328,690],[481,375,653,690],[798,379,980,690],[1120,377,1292,690]],
 [[153,734,333,1062],[474,734,649,1061],[796,734,980,1061],[1117,734,1289,1062]]
];
let spriteSheet:HTMLImageElement|null=null;
export function loadOfficeSprites(){
 if(spriteSheet)return;
 const img=new Image();img.src=new URL("./office-sprites.webp",document.baseURI).href;spriteSheet=img;
}
function drawAssetSprite(g:CanvasRenderingContext2D,a:Character,t:number):boolean{
 const sheet=spriteSheet;if(!sheet?.complete||sheet.naturalWidth!==724)return false;
 const col=roster.findIndex(c=>c.id===a.id);if(col<0)return false;
 const row=a.dir==="up"?2:a.dir==="left"||a.dir==="right"?1:0;
 const [l,top,r,b]=spriteBounds[row][col],sx=Math.floor((l-3)/2),sy=Math.floor((top-3)/2),sw=Math.ceil((r+3)/2)-sx,sh=Math.ceil((b+3)/2)-sy;
 const h=79,w=Math.round(h*sw/sh),phase=a.pose==="walk"?Math.floor(t/125)%4:0,bob=phase===1||phase===3?1:0,flip=a.dir==="right";
 g.save();g.imageSmoothingEnabled=false;g.translate(Math.round(a.x),Math.round(a.y-bob));if(flip)g.scale(-1,1);
 const x=-Math.round(w/2),y=-h;
 if(a.pose==="walk"&&row!==1){
  const upper=Math.round(sh*.78),dh=Math.round(h*upper/sh),half=Math.floor(sw/2),dw=Math.round(w*half/sw),step=phase===1?2:phase===3?-2:0;
  g.drawImage(sheet,sx,sy,sw,upper,x,y,w,dh);
  g.drawImage(sheet,sx,sy+upper,half,sh-upper,x,y+dh-step,dw,h-dh+step);
  g.drawImage(sheet,sx+half,sy+upper,sw-half,sh-upper,x+dw,y+dh+step,w-dw,h-dh-step);
 }else g.drawImage(sheet,sx,sy,sw,sh,x,y,w,h);
 g.restore();return true;
}
export function drawCharacter(g:CanvasRenderingContext2D,a:Character,t:number,scale=1.65){
 if(drawAssetSprite(g,a,t))return;
 const left=Math.round(a.x-15*scale),top=Math.round(a.y-(a.pose==="sit"||a.pose==="type"?36:43)*scale);
 g.save();g.translate(left,top);g.scale(scale,scale);
 const isBack=a.dir==="up",side=a.dir==="left"||a.dir==="right",f=a.female;
 if(a.dir==="left"){g.translate(30,0);g.scale(-1,1)}
 const dark=a.id==="muse"?"#312c48":a.id==="pickle"?"#252c3d":"#272638";
 const suit=a.id==="muse"?"#d2a348":a.id==="pickle"?"#545365":a.id==="chatgpt"?"#4c4b60":"#3c3a4c";
 const hi=a.id==="muse"?"#f4ce6a":a.id==="pickle"?"#8b879d":"#666477";
 const hair=a.id==="muse"?"#c5a47e":"#503b3c",hairHi=a.id==="muse"?"#f1d8a8":"#896058";
 const r=(x:number,y:number,w:number,h:number,c:string)=>rect(g,x,y,w,h,c);
 // footwear and small walking cycle, with visible silhouette
 const phase=a.pose==="walk"?Math.floor(t/135)%4:0, lift=phase===1?2:phase===3?-2:0;
 if(f){r(3,12,24,18,ink);r(4,12,22,17,hair);r(4,20,4,8,hairHi);r(23,19,3,9,hairHi)}
 if(a.pose==="sit"||a.pose==="type"){r(5,35,21,8,ink);r(7,36,17,6,dark);r(5,41,8,3,ink);r(19,41,8,3,ink)}
 else{r(7,33,17,7,ink);r(8,34,15,5,dark);r(8,38,7,7+lift,ink);r(17,38,7,7-lift,ink);r(9,38,5,5+lift,suit);r(18,38,5,5-lift,suit);r(7,43+lift,8,3,a.id==="pickle"||a.id==="muse"?"#efeff5":"#966e5d");r(17,43-lift,8,3,a.id==="pickle"||a.id==="muse"?"#efeff5":"#966e5d")}
 // jacket, collar, arms
 r(8,24,15,15,ink);r(6,27,19,10,ink);r(8,25,15,12,suit);r(8,25,3,10,hi);r(21,26,2,10,dark);
 if(!isBack){r(12,24,8,9,"#e7e2df");r(14,25,4,4,shade);r(15,29,2,7,dark);r(12,34,8,4,"#b5b0b9");}
 else {r(12,26,9,6,dark);r(13,27,7,6,hi)}
 if(a.id==="tomi"&&!isBack){r(11,27,2,8,"#a68963");r(20,27,2,8,"#a68963")}
 if(a.id==="muse"){r(9,26,3,8,hi);r(21,26,2,8,hi);r(21,29,3,4,"#d58fcb")}
 const arm=a.pose==="type"?Math.floor(t/160)%2:0;
 r(4,27,5,10,ink);r(23,27,5,10,ink);r(5,28,3,6,hi);r(24,28,3,6,suit);r(5,34-arm,3,4,skin);r(24,34+arm,3,4,skin);
 // head, large but visibly pixel-art (layered irregular hair tiles)
 r(6,10,21,15,ink);r(4,14,4,8,ink);r(25,14,4,8,ink);r(5,15,3,6,shade);r(25,15,3,6,shade);r(7,11,19,13,skin);r(8,12,17,7,light);r(8,22,17,2,shade);r(11,24,11,1,ink);
 pixelShape(g,hairRows,{O:ink,H:hair,h:hairHi},1,0);
 if(isBack){r(5,9,23,13,ink);r(6,9,21,11,hair);r(7,10,4,8,hairHi);r(12,13,3,5,hairHi);r(10,21,13,2,hair);if(f)r(5,21,23,7,hair)}
 else {
 r(3,9,7,6,hair);r(5,8,5,7,hair);r(10,8,4,5,hair);r(16,7,4,5,hair);r(23,8,4,8,hair);
 if(side){r(20,14,3,4,ink);r(20,14,1,2,"#fff7ed");r(23,19,3,2,shade);r(12,19,4,2,shade)}
 else {r(10,14,3,4,ink);r(20,14,3,4,ink);r(10,14,1,1,"#fff5ee");r(20,14,1,1,"#fff5ee");r(8,19,4,2,"#e29b81");r(22,19,3,2,"#e29b81");r(15,20,3,1,shade)}
 if(a.id==="tomi"||a.id==="chatgpt"){r(7,12,9,2,ink);r(18,12,9,2,ink);r(7,14,2,5,ink);r(15,14,2,5,ink);r(18,14,2,5,ink);r(25,14,2,5,ink);r(8,18,8,2,ink);r(19,18,7,2,ink);r(15,14,5,2,ink);r(9,14,3,1,"#f7eadf");r(20,14,3,1,"#f7eadf")}
 }
 if(a.id==="pickle"){r(3,7,2,8,"#5d6679");r(27,7,2,8,"#5d6679");r(2,13,5,8,ink);r(25,13,5,8,ink);r(3,14,3,5,"#60d5eb");r(26,14,3,5,"#60d5eb")}
 if(f&&a.id==="tomi"){r(2,16,4,15,hair);r(25,16,4,15,hair);r(3,16,2,3,"#d79ac5");r(26,16,2,3,"#d79ac5")}
 if(a.id==="muse"){r(5,1,22,3,ink);r(4,4,25,5,"#352e49");r(5,4,20,2,"#514766");r(8,2,6,6,"#e7ac43");r(18,2,6,6,"#e7ac43");r(10,4,3,3,"#554761");r(20,4,3,3,"#554761")}
 g.restore();
}
function plant(g:CanvasRenderingContext2D,x:number,y:number,s=1){g.save();g.translate(x,y);g.scale(s,s);const r=(x:number,y:number,w:number,h:number,c:string)=>rect(g,x,y,w,h,c);r(2,24,24,8,"#716157");r(5,25,18,16,"#ac826b");r(7,27,4,11,"#d3ae8b");r(13,12,3,16,"#315b43");[[2,10,12,8],[15,8,15,8],[6,2,11,12],[17,0,9,12],[0,17,12,7],[18,16,13,7]].forEach(([a,b,w,h],i)=>{r(a,b,w,h,"#2f613e");r(a+1,b+1,w-3,h-3,i%2?"#84ad64":"#568e53")});g.restore()}
function shelf(g:CanvasRenderingContext2D,x:number,y:number,w=43){rect(g,x,y,w,55,"#3d373c");rect(g,x+3,y+3,w-6,49,"#91705a");for(let j=0;j<3;j++){rect(g,x+6,y+6+j*15,w-12,12,"#514344");for(let k=0;k<5;k++){rect(g,x+8+k*5,y+8+j*15,4,9-(k+j)%3,["#c5a279","#839da0","#d09a85","#8b92b0","#b8b598"][(j+k)%5])}}}
function monitor(g:CanvasRenderingContext2D,x:number,y:number,w=40){rect(g,x,y,w,25,"#2b3040");rect(g,x+3,y+3,w-6,19,"#42627b");rect(g,x+5,y+5,w-10,4,"#6996b6");for(let k=0;k<4;k++)rect(g,x+6,y+10+k*2,(w-14)*(k%2?0.62:0.92),1,["#9de0c5","#c2a6ef","#e3c686","#88c8ef"][k]);rect(g,x+w/2-2,y+25,4,6,"#33394a");rect(g,x+w/2-10,y+30,20,3,"#494655")}
function desk(g:CanvasRenderingContext2D,x:number,y:number,design=false){rect(g,x+5,y+34,127,15,"#8b858b");rect(g,x+4,y+29,128,15,"#6d5148");rect(g,x+4,y+30,5,17,"#473d43");rect(g,x+126,y+30,6,17,"#473d43");rect(g,x,y,133,34,"#5c4643");rect(g,x+2,y+2,129,28,"#d5ae85");rect(g,x+3,y+3,127,3,"#f2d2aa");monitor(g,x+6,y-17,39);monitor(g,x+48,y-24,41);monitor(g,x+92,y-13,32);rect(g,x+49,y+15,36,10,"#655f6e");rect(g,x+52,y+16,30,7,"#e2d9c8");for(let k=0;k<9;k++)rect(g,x+53+k*3,y+18,2,2,"#827882");rect(g,x+97,y+18,7,9,"#f4f0d3");rect(g,x+105,y+20,3,4,"#f4f0d3");if(design){rect(g,x+14,y+16,24,13,"#7a578c");rect(g,x+16,y+18,9,9,"#d0a5d4");rect(g,x+26,y+18,10,9,"#f2c090")}}
function chair(g:CanvasRenderingContext2D,x:number,y:number){rect(g,x-13,y-13,26,25,"#383544");rect(g,x-10,y-10,20,15,"#66657a");rect(g,x-9,y+5,18,6,"#4a495b");rect(g,x-12,y+11,24,3,"#3a3745")}
function sofa(g:CanvasRenderingContext2D,x:number,y:number){rect(g,x,y,112,40,"#57414a");rect(g,x+3,y+3,106,34,"#ac7869");rect(g,x+8,y+6,96,14,"#cb9584");for(let i=0;i<3;i++){rect(g,x+8+i*32,y+22,30,12,"#d7a293");rect(g,x+8+i*32,y+32,30,2,"#9b665c")}rect(g,x+2,y+8,6,27,"#8d5d56");rect(g,x+104,y+8,6,27,"#8d5d56")}
function tag(g:CanvasRenderingContext2D,name:string,x:number,y:number,w:number){rect(g,x-w/2,y-16,w,22,"#353449");rect(g,x-w/2+2,y-14,w-4,18,"#222b3d");text(g,name,x,y,"#e9e9f5",13)}
function floor(g:CanvasRenderingContext2D,x:number,y:number,w:number,h:number,color:string){rect(g,x,y,w,h,color);for(let n=x;n<x+w;n+=24)rect(g,n,y,1,h,"#00000010");for(let n=y;n<y+h;n+=24)rect(g,x,n,w,1,"#ffffff12")}
export function drawRoom(g:CanvasRenderingContext2D){
 rect(g,0,0,WIDTH,HEIGHT,"#514e5e");floor(g,16,45,736,451,"#b9a9ab");
 // skyline windows and deep wall trim
 rect(g,16,5,736,42,"#343c50");for(let x=22;x<746;x+=60){rect(g,x,7,55,36,"#8ab2cc");rect(g,x+2,9,51,30,"#a5cbdf");for(let j=0;j<5;j++){let h=8+((x+j*19)%18);rect(g,x+3+j*10,40-h,8,h,"#7391ba");rect(g,x+5+j*10,42-h,2,2,"#b6d6e3")}rect(g,x+2,10,2,30,"#d2eced");rect(g,x,39,55,4,"#384358")}
 rect(g,16,44,736,7,"#716573");
 for(const [x,y,w,h,c] of [[20,54,232,143,"#b8babb"],[516,54,232,143,"#b3b8c4"],[20,218,232,176,"#c9b5ba"],[516,220,232,156,"#b9bac8"],[254,398,242,97,"#c0aea7"]] as [number,number,number,number,string][]){floor(g,x,y,w,h,c)}
 for(const [x,y,w,h] of [[16,196,234,18],[518,196,234,18],[16,395,234,18],[518,235,234,14],[518,379,234,14]]){rect(g,x,y,w,h,"#544b5e");rect(g,x+2,y+2,w-4,6,"#c4b4b8");rect(g,x+2,y+h-4,w-4,3,"#7f7484")}
 rect(g,281,58,206,81,"#514650");rect(g,284,61,200,75,"#6b5c63");rect(g,291,67,186,62,"#e5dad0");text(g,"Sword & Rune",384,87,"#3e4157",18);text(g,"프로젝트 상황판",384,109,"#5d566a",13);rect(g,311,118,144,3,"#9daeb4");
 shelf(g,196,61);shelf(g,685,60);shelf(g,197,240);shelf(g,412,409);desk(g,64,91);desk(g,530,91);desk(g,64,287,true);
 chair(g,138,166);chair(g,625,166);chair(g,139,365);
 plant(g,24,75,1);plant(g,218,151,.75);plant(g,718,124,.9);plant(g,23,238,1.15);plant(g,209,348,.9);plant(g,487,151,.9);plant(g,501,432,.9);plant(g,708,408,1);plant(g,363,424,.7);
 // meeting table, chairs, whiteboard
 rect(g,536,399,98,31,"#4d485c");rect(g,539,402,92,24,"#aac7db");rect(g,543,405,83,18,"#c3e2e6");for(let i=0;i<4;i++)rect(g,548+i*19,414-i*2,14,2,"#6c95bd");
 rect(g,550,294,158,52,"#6a514b");rect(g,553,297,152,46,"#d6b08b");rect(g,557,300,144,4,"#ebcda9");for(let i=0;i<3;i++){chair(g,568+i*55,281);chair(g,568+i*55,360)}rect(g,614,307,28,20,"#e7e0da");rect(g,620,312,16,2,"#a2aad1");
 sofa(g,254,401);rect(g,290,452,53,25,"#695657");rect(g,293,454,47,20,"#d6b18c");rect(g,307,457,15,10,"#f3e7d5");
 // rugs and room signage (signs on the wall rather than floating state badges)
 tag(g,"개발실",132,65,96);tag(g,"분석 · 기술실",626,65,130);tag(g,"디자인 스튜디오",136,252,145);tag(g,"회의실",631,264,100);tag(g,"라운지",314,394,92);tag(g,"회의 자료",638,402,105);
 rect(g,353,477,62,4,"#8d7f87");
}
export function drawScene(g:CanvasRenderingContext2D,background:HTMLCanvasElement,chars:Character[],selected:string,t:number){
 g.imageSmoothingEnabled=false;g.drawImage(background,0,0);
 for(const a of [...chars].sort((a,b)=>a.y-b.y)){
 const x=Math.round(a.x),y=Math.round(a.y);
 g.fillStyle="#3f3c4b55";g.beginPath();g.ellipse(x,y+6,22,8,0,0,Math.PI*2);g.fill();
 if(a.id===selected){g.strokeStyle=a.accent;g.lineWidth=2;g.beginPath();g.ellipse(x,y+7,27,11,0,0,Math.PI*2);g.stroke()}
 drawCharacter(g,a,t);
 const w=a.name==="ChatGPT"?90:64;
 const labelY=a.id==="tomi"?y-87:y+18;
 rect(g,x-w/2,labelY,w,22,"#171e30");rect(g,x-w/2,labelY,3,22,a.accent);text(g,a.name,x,labelY+15,"#f1edf1",13);
 }
}
